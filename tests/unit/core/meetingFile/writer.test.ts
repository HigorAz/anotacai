import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { readFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  parseMeeting,
  renderTranscript,
  serializeMeeting,
  updateFront,
} from '../../../../src/core/meetingFile/format.ts';
import { readOwnedSection } from '../../../../src/core/meetingFile/sections.ts';
import { MeetingWriter, type WriteResult, type WriterIo } from '../../../../src/core/meetingFile/writer.ts';
import { markEchoedPhrases } from '../../../../src/core/transcript/merge.ts';
import type { Phrase } from '../../../../src/shared/types.ts';
import { EDITED, FRONT } from './samples.ts';

const onWindows = process.platform === 'win32';
const ID = FRONT.id;
const STARTED = '2026-11-24T15:00:00-03:00';
const NAME = '2026-11-24 1500 Client Cadence.md';
const phrases: Phrase[] = [
  { channel: 'others', start: 19, end: 22, text: 'Olá', speaker: 'Ana Souza' },
  { channel: 'me', start: 12, end: 14, text: 'oi' },
];
// What the real writer makes of them: a time since the start of the recording, as format.test.ts checks.
const LINES = renderTranscript(STARTED, phrases);
/** A file as writeTranscript leaves it: with the start of the recording its lines count from. */
const withStart = (text: string, startedAt = STARTED): string =>
  updateFront(text, { recording_start: startedAt });

let root: string;
let folder: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'anotacai-writer-'));
  folder = join(root, 'meetings');
  mkdirSync(folder);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const put = (name: string, text: string | Buffer): string => {
  const path = join(folder, name);
  writeFileSync(path, text);
  return path;
};
const get = (path: string): string => readFileSync(path, 'utf8');
const failure = (r: WriteResult) => {
  if (r.ok) throw new Error('expected a failure');
  expect(r.warning).not.toBe('');
  return r;
};
const success = (r: WriteResult) => {
  if (!r.ok) throw new Error(`${r.code}: ${r.warning}`);
  return r;
};
const errno = (code: string) => Object.assign(new Error(code), { code });
/** Nothing left behind, not even a temporary file. */
const expectOnly = (...names: string[]) => expect(readdirSync(folder).sort()).toEqual(names.sort());
const transcriptOf = (path: string) => readOwnedSection(get(path), 'Transcript');

test('creates a meeting file and fills its transcript from phrases in any order', async () => {
  const writer = new MeetingWriter(folder);
  const made = success(await writer.create(FRONT, { 'My notes': 'mine' }));
  expect(basename(made.path)).toBe(NAME);
  expect(get(made.path)).toBe(serializeMeeting(FRONT, { 'My notes': 'mine' }));
  expect(success(await writer.writeTranscript(ID, phrases, STARTED))).toEqual({
    ok: true,
    path: made.path,
    changed: true,
  });
  expect(transcriptOf(made.path)).toBe(LINES);
  expect(success(await writer.writeTranscript(ID, phrases, STARTED)).changed).toBe(false);
  expectOnly(NAME);
});

test('live: a phrase that becomes marked later changes only its own line', async () => {
  const path = put('a.md', EDITED);
  const writer = new MeetingWriter(folder);
  const text = 'vamos fechar o relatório do trimestre até sexta-feira';
  const write = async (heard: Phrase[]) => {
    success(await writer.writeTranscript(ID, markEchoedPhrases(heard), STARTED));
    return get(path);
  };
  const file = (...lines: string[]) =>
    withStart(EDITED.replace('[15:00:01] Me: old', () => lines.join('\n')));
  const own: Phrase = { channel: 'me', start: 3, end: 5, text: 'oi' };
  const mine: Phrase = { channel: 'me', start: 10.2, end: 15.2, text };
  const reply: Phrase = { channel: 'me', start: 20, end: 22, text: 'combinado' };
  const theirs: Phrase = { channel: 'others', start: 10, end: 15, text, speaker: 'Ana Souza' };
  // The other side is transcribed after the microphone, so the echo shows only then.
  const line = (heard: Phrase): string => renderTranscript(STARTED, [heard]);
  expect(await write([own, mine, reply])).toBe(file(line(own), line(mine), line(reply)));
  const marked = file(
    line(own),
    line(theirs), // the new phrase
    line({ ...mine, echo: true }), // the only line that changes
    line(reply),
  );
  expect(await write([own, mine, reply, theirs])).toBe(marked);
  success(await writer.writeTranscript(ID, [own, mine, reply, theirs], STARTED)); // not marked yet
  const before = get(path).split('\n');
  const after = (await write([own, mine, reply, theirs])).split('\n');
  expect(after).toHaveLength(before.length);
  expect(after.filter((l, i) => l !== before[i])).toEqual([line({ ...mine, echo: true })]);
  const again = await writer.writeTranscript(ID, markEchoedPhrases([own, mine, reply, theirs]), STARTED);
  expect(success(again).changed).toBe(false);
  expect(get(path)).toBe(marked);
});

test.each([
  ['7 minutes after the scheduled start', '2026-11-24T15:07:00-03:00'],
  ['before the scheduled start', '2026-11-24T14:59:45.5-03:00'],
  ['across midnight', '2026-11-24T23:59:45-03:00'],
  ['in another offset', '2026-11-24T23:30:00+05:30'],
])('transcript times count from the recording start, whenever it was: %s', async (_name, startedAt) => {
  const path = put('a.md', EDITED);
  success(await new MeetingWriter(folder).writeTranscript(ID, phrases, startedAt));
  // The clock time of the line a file of an older version had is written again as a time since the start.
  expect(get(path)).toBe(
    withStart(
      EDITED.replace('[15:00:01] Me: old', () => LINES),
      startedAt,
    ),
  ); // frontmatter start included
});

test('the scheduled start in the file does not matter for the transcript, even when it cannot be read', async () => {
  const text = EDITED.replace(/^start: .*$/m, 'start: tomorrow');
  const path = put('a.md', text);
  success(await new MeetingWriter(folder).writeTranscript(ID, phrases, STARTED));
  expect(get(path)).toBe(withStart(text.replace('[15:00:01] Me: old', () => LINES)));
});

test.each([
  '',
  'soon',
  '2026-11-24',
  '15:00:00',
  '2026-11-24T15:00:00',
  '2026-11-24T24:00:00Z',
  '2026-02-30T15:00:00Z',
  '2026-13-01T15:00:00Z',
])('an invalid startedAt is refused and the file is left untouched: %j', async (startedAt) => {
  const path = put('a.md', EDITED);
  for (const list of [phrases, []]) {
    const result = failure(await new MeetingWriter(folder).writeTranscript(ID, list, startedAt));
    expect(result).toMatchObject({ code: 'invalid-started-at', path });
  }
  expect(get(path)).toBe(EDITED);
  expectOnly('a.md');
});

test('updates frontmatter and sections in one write and leaves every other byte alone', async () => {
  const path = put('mine.md', EDITED);
  const writer = new MeetingWriter(folder);
  success(
    await writer.update(ID, { front: { summary: 'done' }, sections: { Summary: 'new', 'Action items': '' } }),
  );
  expect(get(path)).toBe(
    EDITED.replace('summary: off', 'summary: done')
      .replace('old summary', 'new')
      .replace('- [ ] old item\n', ''),
  );
});

test('two meetings in the same minute get two files', async () => {
  const writer = new MeetingWriter(folder);
  const other = { ...FRONT, id: 'uid-2', title: 'CLIENT cadence' };
  const made = await Promise.all([writer.create(FRONT), writer.create(other)]);
  expect(made.map((m) => basename(success(m).path))).toEqual([NAME, '2026-11-24 1500 CLIENT cadence (2).md']);
});

test('create does not touch an existing file with the same id or the same name', async () => {
  put(NAME, 'my own note');
  const writer = new MeetingWriter(folder);
  const made = success(await writer.create(FRONT));
  expect(basename(made.path)).toBe('2026-11-24 1500 Client Cadence (2).md');
  expect(get(join(folder, NAME))).toBe('my own note');
  expect(failure(await writer.create(FRONT))).toMatchObject({ code: 'already-exists', path: made.path });
});

test('the file is still found after the owner renames it', async () => {
  const writer = new MeetingWriter(folder);
  const made = success(await writer.create(FRONT));
  put('another.md', serializeMeeting({ ...FRONT, id: 'uid-2' }, {}));
  const renamed = join(folder, 'Renamed by me.MD');
  renameSync(made.path, renamed);
  expect(success(await writer.writeTranscript(ID, phrases, STARTED)).path).toBe(renamed);
  mkdirSync(join(folder, 'clients', 'x'), { recursive: true });
  const moved = join(folder, 'clients', 'x', 'moved.md');
  renameSync(renamed, moved);
  expect(success(await writer.writeTranscript(ID, [], STARTED)).path).toBe(moved);
  expect(transcriptOf(moved)).toBe('');
  // Renamed again, and another meeting now has the name this one was last seen under.
  const last = join(folder, 'last.md');
  renameSync(moved, last);
  writeFileSync(moved, serializeMeeting({ ...FRONT, id: 'uid-3' }, {}));
  success(await writer.writeTranscript(ID, phrases, STARTED));
  expect(transcriptOf(last)).toBe(LINES);
  expect(transcriptOf(moved)).toBe('');
  // A new writer (the app was restarted) finds it too.
  expect(success(await new MeetingWriter(folder).writeTranscript(ID, phrases, STARTED)).path).toBe(last);
});

test('a file renamed between read and write is found again', async () => {
  const path = put('a.md', EDITED);
  const renamed = join(folder, 'b.md');
  let reads = 0;
  const io = {
    readFile: async (p: string) => {
      const bytes = await readFile(p);
      if (p === path && ++reads === 1) renameSync(path, renamed);
      return bytes;
    },
  };
  expect(success(await new MeetingWriter(folder, io).writeTranscript(ID, phrases, STARTED)).path).toBe(
    renamed,
  );
  expect(transcriptOf(renamed)).toBe(LINES);
  expectOnly('b.md');
});

test('folders that start with a dot, links and other files are not searched', async () => {
  mkdirSync(join(folder, '.trash'));
  put('.trash/old.md', EDITED);
  put('copy.txt', EDITED);
  if (!onWindows) symlinkSync(join(folder, '.trash', 'old.md'), join(folder, 'link.md'));
  expect(failure(await new MeetingWriter(folder).writeTranscript(ID, phrases, STARTED)).code).toBe(
    'not-found',
  );
});

test('two files with the same id are reported and neither is written', async () => {
  const a = put('a.md', EDITED);
  const b = put('a copy.md', EDITED);
  expect(failure(await new MeetingWriter(folder).writeTranscript(ID, phrases, STARTED)).code).toBe(
    'duplicate-id',
  );
  expect([get(a), get(b)]).toEqual([EDITED, EDITED]);
});

test('a file the owner deleted is not created again', async () => {
  const writer = new MeetingWriter(folder);
  rmSync(success(await writer.create(FRONT)).path);
  expect(failure(await writer.writeTranscript(ID, phrases, STARTED)).code).toBe('not-found');
  expectOnly();
});

test('a file with a missing marker is left untouched and reported', async () => {
  const broken = EDITED.replace('<!-- /anotacai:transcript -->\n', '');
  const path = put('a.md', broken);
  const result = failure(await new MeetingWriter(folder).writeTranscript(ID, phrases, STARTED));
  expect(result).toMatchObject({ code: 'marker-missing', path });
  expect(get(path)).toBe(broken);
  expectOnly('a.md');
});

test.each([
  ['bad YAML', EDITED.replace('summary: off', 'summary: [off')],
  ['a duplicated key', EDITED.replace('summary: off', 'summary: off\nsummary: done')],
  ['no closing line', `---\nid: "${ID}" # me\ntitle: x\n`],
  ['no opening line', EDITED.slice(4)],
])('broken frontmatter returns an error and writes nothing: %s', async (_name, text) => {
  const path = put('a.md', text);
  const fresh = failure(await new MeetingWriter(folder).writeTranscript(ID, phrases, STARTED));
  expect(fresh).toMatchObject({ code: 'broken-frontmatter', path });
  expect(get(path)).toBe(text);

  // The same when it breaks after the writer has already used it.
  writeFileSync(path, EDITED);
  const writer = new MeetingWriter(folder);
  success(await writer.writeTranscript(ID, phrases, STARTED));
  writeFileSync(path, text);
  expect(failure(await writer.update(ID, { front: { summary: 'done' } })).code).toBe('broken-frontmatter');
  expect(failure(await writer.create(FRONT)).code).toBe('broken-frontmatter');
  expect(get(path)).toBe(text);
  expectOnly('a.md');
});

test('lines the owner added to the transcript are kept and reported', async () => {
  const text = EDITED.replace('[15:00:01] Me: old\n', '[15:00:01] Me: old\n\n## Decisions\nShip it\n');
  const path = put('a.md', text);
  const result = failure(await new MeetingWriter(folder).writeTranscript(ID, phrases, STARTED));
  expect(result).toMatchObject({ code: 'transcript-edited', path });
  expect(get(path)).toBe(text);
  expectOnly('a.md');
});

test('a writer that knows the file notices a second one with the same id', async () => {
  const path = put('a.md', EDITED);
  const writer = new MeetingWriter(folder);
  success(await writer.writeTranscript(ID, phrases, STARTED));
  const before = get(path);
  put('copy.md', EDITED);
  expect(failure(await writer.writeTranscript(ID, [], STARTED)).code).toBe('duplicate-id');
  expect([get(path), get(join(folder, 'copy.md'))]).toEqual([before, EDITED]);
  // Also when a file that was seen before takes the id.
  put('copy.md', serializeMeeting({ ...FRONT, id: 'uid-2' }, {}));
  success(await writer.writeTranscript(ID, [], STARTED));
  put('copy.md', EDITED);
  expect(failure(await writer.writeTranscript(ID, phrases, STARTED)).code).toBe('duplicate-id');
});

test('a file that takes the id with the same size and modification time is noticed', async () => {
  put('a.md', EDITED);
  const copy = put('copy.md', EDITED.replace(ID, ID.replace('uid-1', 'uid-2')));
  utimesSync(copy, 1_700_000_000, 1_700_000_000);
  const writer = new MeetingWriter(folder);
  success(await writer.writeTranscript(ID, phrases, STARTED));
  const before = statSync(copy);
  await new Promise((resolve) => setTimeout(resolve, 100));
  writeFileSync(copy, EDITED);
  utimesSync(copy, 1_700_000_000, 1_700_000_000);
  const after = statSync(copy);
  expect([after.size, after.mtimeMs, after.ino]).toEqual([before.size, before.mtimeMs, before.ino]);
  expect(failure(await writer.writeTranscript(ID, [], STARTED)).code).toBe('duplicate-id');
});

test('an id with a lone surrogate is found again, and the same write changes nothing', async () => {
  const id = 'id\uD83D';
  const writer = new MeetingWriter(folder);
  success(await writer.create({ ...FRONT, id, title: 'a\uD83D' }));
  success(await writer.writeTranscript(id, phrases, STARTED));
  expect(success(await writer.writeTranscript(id, phrases, STARTED)).changed).toBe(false);
  expect(success(await writer.update(id, { front: { title: 'a\uD83D' } })).changed).toBe(false);
  expect(failure(await writer.create({ ...FRONT, id })).code).toBe('already-exists');
});

test('a file that becomes another meeting between the look and the read is not written', async () => {
  const path = put('a.md', EDITED);
  const other = serializeMeeting({ ...FRONT, id: 'uid-3' }, {});
  let armed = false;
  const io: Partial<WriterIo> = {
    readFile: async (p) => {
      if (armed) writeFileSync(p, other);
      armed = false;
      return readFile(p);
    },
  };
  const writer = new MeetingWriter(folder, io);
  success(await writer.writeTranscript(ID, [], STARTED));
  expect(failure(await writer.writeTranscript('nobody', [], STARTED)).code).toBe('not-found'); // now it is known
  armed = true;
  expect(failure(await writer.writeTranscript(ID, phrases, STARTED)).code).toBe('not-found');
  expect(get(path)).toBe(other);
});

test('a known path that became a folder is searched again', async () => {
  const path = put('a.md', EDITED);
  const writer = new MeetingWriter(folder);
  success(await writer.writeTranscript(ID, phrases, STARTED));
  const moved = join(folder, 'b.md');
  renameSync(path, moved);
  mkdirSync(path);
  expect(success(await writer.writeTranscript(ID, [], STARTED)).path).toBe(moved);
  rmSync(moved);
  expect(failure(await writer.writeTranscript(ID, phrases, STARTED)).code).toBe('not-found');
  expect(readdirSync(path)).toEqual([]);
});

test.skipIf(onWindows)('a known path that became a link is searched again, and the link stays', async () => {
  const path = put('a.md', EDITED);
  const writer = new MeetingWriter(folder);
  success(await writer.writeTranscript(ID, phrases, STARTED));
  const outside = join(root, 'outside.md');
  renameSync(path, outside);
  const before = get(outside);
  symlinkSync(outside, path);
  expect(failure(await writer.writeTranscript(ID, [], STARTED)).code).toBe('not-found');
  expect(get(outside)).toBe(before);
  const back = put('b.md', EDITED);
  expect(success(await writer.writeTranscript(ID, phrases, STARTED)).path).toBe(back);
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
});

test.skipIf(onWindows)('a file that becomes a link while it is written is not replaced', async () => {
  const path = put('a.md', EDITED);
  const outside = join(root, 'outside.md');
  let reads = 0;
  const io = {
    readFile: async (p: string) => {
      const bytes = await readFile(p);
      if (p === path && ++reads === 1) {
        renameSync(path, outside);
        symlinkSync(outside, path);
      }
      return bytes;
    },
  };
  expect(failure(await new MeetingWriter(folder, io).writeTranscript(ID, phrases, STARTED)).code).toBe(
    'not-found',
  );
  expect(get(outside)).toBe(EDITED);
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  expectOnly('a.md');
});

test.skipIf(onWindows)('a file that becomes a link right before the rename is not replaced', async () => {
  const path = put('a.md', EDITED);
  const outside = join(root, 'outside.md');
  const io: Partial<WriterIo> = {
    sync: async () => {
      if (existsSync(outside)) return;
      renameSync(path, outside);
      symlinkSync(outside, path);
    },
  };
  expect(failure(await new MeetingWriter(folder, io).writeTranscript(ID, phrases, STARTED)).code).toBe(
    'not-found',
  );
  expect(get(outside)).toBe(EDITED);
  expect(lstatSync(path).isSymbolicLink()).toBe(true);
  expectOnly('a.md');
});

test.each([
  ['an empty id', { id: '' }],
  ['a blank id', { id: '  ' }],
  ['an impossible start', { start: '2026-02-30T15:00:00Z' }],
  ['an impossible end', { end: '2026-13-01T15:00:00Z' }],
])('create refuses %s and makes nothing', async (_name, wrong) => {
  const missing = join(root, 'new');
  const made = await new MeetingWriter(missing).create({ ...FRONT, ...wrong }, {}, { createFolder: true });
  expect(failure(made).code).toBe('invalid-field');
  expect(readdirSync(root)).toEqual(['meetings']);
});

test('a folder that vanishes right before the rename is reported as missing', async () => {
  put('a.md', EDITED);
  const away = `${folder}-away`;
  const io = {
    rename: async (from: string, to: string) => {
      if (existsSync(folder)) renameSync(folder, away);
      await rename(from, to);
    },
  };
  expect(failure(await new MeetingWriter(folder, io).writeTranscript(ID, phrases, STARTED)).code).toBe(
    'folder-missing',
  );
  expect(get(join(away, 'a.md'))).toBe(EDITED);
  renameSync(away, folder);
  const created = await new MeetingWriter(folder, io).create({ ...FRONT, id: 'uid-2' });
  expect(failure(created).code).toBe('folder-missing');
});

test('a name that another program takes first is not overwritten', async () => {
  const path = put(NAME, 'somebody else');
  const made = success(await new MeetingWriter(folder, { listNames: async () => [] }).create(FRONT));
  expect(basename(made.path)).toBe('2026-11-24 1500 Client Cadence (2).md');
  expect(get(path)).toBe('somebody else');
});

test('a temporary name that is already in use is neither overwritten nor removed', async () => {
  const path = put('a.md', EDITED);
  const taken = put('.anotacai-same.tmp', 'somebody else');
  const io = { newId: () => 'same' };
  expect(failure(await new MeetingWriter(folder, io).writeTranscript(ID, phrases, STARTED)).code).toBe('io');
  expect(get(taken)).toBe('somebody else');
  expect(get(path)).toBe(EDITED);
});

test('a new file that another program filled before ours was ready is kept', async () => {
  const path = join(folder, NAME);
  const { io } = lockedRename('ENOSPC', 1000, () => writeFileSync(path, 'somebody else'));
  failure(await new MeetingWriter(folder, { ...io, platform: 'linux' }).create(FRONT));
  expect(get(path)).toBe('somebody else');
  expectOnly(NAME);
});

test('the content reaches the disk before the rename', async () => {
  put('a.md', EDITED);
  const steps: string[] = [];
  const io: Partial<WriterIo> = {
    sync: async (file) => {
      steps.push(`sync ${(await file.stat()).size > 0}`);
      await file.sync();
    },
    rename: async (from, to) => {
      steps.push('rename');
      await rename(from, to);
    },
  };
  success(await new MeetingWriter(folder, io).writeTranscript(ID, phrases, STARTED));
  expect(steps).toEqual(['sync true', 'rename']);
});

test('a file that is not UTF-8 is left untouched', async () => {
  const bytes = Buffer.concat([Buffer.from(EDITED), Buffer.from([0x0a, 0xe9, 0x0a])]);
  const path = put('a.md', bytes);
  expect(failure(await new MeetingWriter(folder).writeTranscript(ID, phrases, STARTED)).code).toBe(
    'not-utf8',
  );
  expect(readFileSync(path).equals(bytes)).toBe(true);
});

test('a byte order mark and Windows line endings survive', async () => {
  const text = `\uFEFF${EDITED.replace(/\n/g, '\r\n')}`;
  const path = put('a.md', text);
  success(await new MeetingWriter(folder).writeTranscript(ID, phrases, STARTED));
  expect(get(path)).toBe(withStart(text.replace('[15:00:01] Me: old', () => LINES.replace('\n', '\r\n'))));
});

test('a broken file elsewhere in the folder does not stop the right one', async () => {
  put('broken.md', '---\nid: [\n---\n');
  put('plain.md', 'no frontmatter');
  put('empty.md', '');
  const path = put('a.md', EDITED);
  expect(success(await new MeetingWriter(folder).writeTranscript(ID, phrases, STARTED)).path).toBe(path);
});

test('Review Focus 5: missing folder: the transcript stays in app data and a warning is raised', async () => {
  const missing = join(root, 'unplugged', 'meetings');
  const writer = new MeetingWriter(missing);
  for (const call of [
    () => writer.create(FRONT),
    () => writer.writeTranscript(ID, phrases, STARTED),
    () => writer.update(ID, { sections: { Summary: 'x' } }),
  ]) {
    const result = failure(await call());
    expect(result.code).toBe('folder-missing');
    expect(result.warning).toContain(missing);
  }
  // Nothing was made anywhere else.
  expect(readdirSync(root)).toEqual(['meetings']);
  expectOnly();

  const made = success(await writer.create(FRONT, {}, { createFolder: true }));
  expect(made.path).toBe(join(missing, NAME));
});

test('Review Focus 5: a folder that disappears during the meeting is reported, and works again when it is back', async () => {
  const writer = new MeetingWriter(folder);
  success(await writer.create(FRONT));
  renameSync(folder, `${folder}-away`);
  expect(failure(await writer.writeTranscript(ID, phrases, STARTED)).code).toBe('folder-missing');
  expect(readdirSync(root)).toEqual(['meetings-away']);
  renameSync(`${folder}-away`, folder);
  expect(transcriptOf(success(await writer.writeTranscript(ID, phrases, STARTED)).path)).toBe(LINES);
});

test('a folder path that is a file counts as missing', async () => {
  const file = put('file', 'x');
  expect(failure(await new MeetingWriter(file).create(FRONT, {}, { createFolder: true })).code).toBe(
    'folder-missing',
  );
  expect(get(file)).toBe('x');
});

test.skipIf(onWindows || process.getuid?.() === 0)('a folder that is not writable is reported', async () => {
  const path = put('a.md', EDITED);
  chmodSync(folder, 0o555);
  try {
    const writer = new MeetingWriter(folder);
    expect(failure(await writer.writeTranscript(ID, phrases, STARTED)).code).toBe('folder-not-writable');
    expect(failure(await writer.create({ ...FRONT, id: 'uid-2' })).code).toBe('folder-not-writable');
  } finally {
    chmodSync(folder, 0o755);
  }
  expect(get(path)).toBe(EDITED);
  expectOnly('a.md');
});

test('a file the owner made read-only is left alone', async () => {
  const path = put('a.md', EDITED);
  chmodSync(path, 0o444);
  try {
    if (process.getuid?.() === 0) return;
    expect(failure(await new MeetingWriter(folder).writeTranscript(ID, phrases, STARTED)).code).toBe(
      'file-read-only',
    );
    expect(get(path)).toBe(EDITED);
    expectOnly('a.md');
  } finally {
    chmodSync(path, 0o644);
  }
});

test.skipIf(onWindows)('the file keeps its permissions', async () => {
  const path = put('a.md', EDITED);
  chmodSync(path, 0o660);
  success(await new MeetingWriter(folder).writeTranscript(ID, phrases, STARTED));
  expect(statSync(path).mode & 0o777).toBe(0o660);
});

/** Edits the file right after the writer reads it, `times` times. */
function ownerTypes(path: string, times: number): Partial<WriterIo> {
  let reads = 0;
  return {
    readFile: async (p) => {
      const bytes = await readFile(p);
      if (p === path && reads++ < times * 2 && reads % 2 === 1)
        writeFileSync(path, `${bytes}\nowner edit ${reads}`);
      return bytes;
    },
  };
}

test('Review Focus 5: file changed on disk between read and write is re-read, not overwritten', async () => {
  const path = put('a.md', EDITED);
  success(await new MeetingWriter(folder, ownerTypes(path, 2)).writeTranscript(ID, phrases, STARTED));
  const text = get(path);
  expect(text.endsWith('\nowner edit 1\nowner edit 3')).toBe(true);
  expect(transcriptOf(path)).toBe(LINES);
  expectOnly('a.md');
});

test('Review Focus 5: a file that keeps changing is reported, with every owner edit kept', async () => {
  const path = put('a.md', EDITED);
  const result = failure(
    await new MeetingWriter(folder, ownerTypes(path, 1000)).writeTranscript(ID, phrases, STARTED),
  );
  expect(result).toMatchObject({ code: 'changed-on-disk', path });
  expect(get(path).startsWith(`${EDITED}\nowner edit 1\nowner edit 3`)).toBe(true);
  expect(transcriptOf(path)).toBe('[15:00:01] Me: old');
  expectOnly('a.md');
});

test('Review Focus 5: an edit that breaks a marker while writing is kept and reported', async () => {
  const path = put('a.md', EDITED);
  const cut = EDITED.replace('<!-- anotacai:transcript -->\n', '');
  let reads = 0;
  const io = {
    readFile: async (p: string) => {
      const bytes = await readFile(p);
      if (p === path && ++reads === 1) writeFileSync(path, cut);
      return bytes;
    },
  };
  expect(failure(await new MeetingWriter(folder, io).writeTranscript(ID, phrases, STARTED)).code).toBe(
    'marker-missing',
  );
  expect(get(path)).toBe(cut);
});

/** Windows behaviour on any OS: rename fails `times` times with `code`. */
function lockedRename(code: string, times: number, onFail: () => void = () => {}) {
  const waits: number[] = [];
  let calls = 0;
  const io: Partial<WriterIo> = {
    platform: 'win32',
    sleep: async (ms) => void waits.push(ms),
    rename: async (from, to) => {
      if (calls++ < times) {
        onFail();
        throw errno(code);
      }
      await rename(from, to);
    },
  };
  return { io, waits };
}

test.each(['EBUSY', 'EPERM', 'EACCES'])('Review Focus 5: a locked file is retried on %s', async (code) => {
  const path = put('a.md', EDITED);
  const { io, waits } = lockedRename(code, 3);
  success(await new MeetingWriter(folder, io).writeTranscript(ID, phrases, STARTED));
  expect(transcriptOf(path)).toBe(LINES);
  expect(waits).toHaveLength(3);
  expect(Math.max(...waits)).toBeLessThanOrEqual(1000);
  expectOnly('a.md');
});

test('Review Focus 5: a file that stays locked is reported, untouched, with no temporary file left', async () => {
  const path = put('a.md', EDITED);
  const { io, waits } = lockedRename('EBUSY', 1000);
  const result = failure(await new MeetingWriter(folder, io).writeTranscript(ID, phrases, STARTED));
  expect(result).toMatchObject({ code: 'locked', path });
  expect(waits.length).toBeGreaterThan(3);
  expect(get(path)).toBe(EDITED);
  expectOnly('a.md');
});

test('Review Focus 5: what the owner saved while the file was locked is not overwritten', async () => {
  const path = put('a.md', EDITED);
  let saved = false;
  const { io } = lockedRename('EBUSY', 1, () => {
    if (!saved) writeFileSync(path, `${EDITED}\nsaved while locked`);
    saved = true;
  });
  success(await new MeetingWriter(folder, io).writeTranscript(ID, phrases, STARTED));
  expect(get(path).endsWith('\nsaved while locked')).toBe(true);
  expect(transcriptOf(path)).toBe(LINES);
});

test('a read that fails because of a lock is retried on Windows', async () => {
  const path = put('a.md', EDITED);
  let calls = 0;
  const io: Partial<WriterIo> = {
    platform: 'win32',
    sleep: async () => {},
    readFile: async (p) => {
      if (calls++ < 2) throw errno('EBUSY');
      return readFile(p);
    },
  };
  success(await new MeetingWriter(folder, io).writeTranscript(ID, phrases, STARTED));
  expect(transcriptOf(path)).toBe(LINES);
});

test('a file that cannot be read stops an update that may be about it, never a new meeting', async () => {
  const path = put('a.md', EDITED);
  const io: Partial<WriterIo> = {
    platform: 'win32',
    sleep: async () => {},
    readFile: async (p) => {
      if (p === path) throw errno('EBUSY');
      return readFile(p);
    },
  };
  const writer = new MeetingWriter(folder, io);
  expect(failure(await writer.writeTranscript(ID, phrases, STARTED))).toMatchObject({ code: 'locked', path });
  const made = success(await writer.create({ ...FRONT, id: 'uid-2' }));
  expect(success(await writer.writeTranscript('uid-2', phrases, STARTED)).path).toBe(made.path);
});

test('other errors, and locks on other systems, are not retried', async () => {
  const path = put('a.md', EDITED);
  for (const [platform, code, expected] of [
    ['win32', 'ENOSPC', 'io'],
    ['darwin', 'EBUSY', 'io'],
    ['linux', 'EACCES', 'folder-not-writable'],
  ] as const) {
    const { io, waits } = lockedRename(code, 1000);
    const result = failure(
      await new MeetingWriter(folder, { ...io, platform }).writeTranscript(ID, phrases, STARTED),
    );
    expect(result.code).toBe(expected);
    expect(waits).toEqual([]);
    expect(get(path)).toBe(EDITED);
    expectOnly('a.md');
  }
});

test('when the first write of a new file fails, nothing is left in the folder', async () => {
  const { io } = lockedRename('ENOSPC', 1000);
  expect(failure(await new MeetingWriter(folder, { ...io, platform: 'linux' }).create(FRONT)).code).toBe(
    'io',
  );
  expectOnly();
});

test.runIf(onWindows)(
  'Review Focus 5: a locked file on Windows is retried',
  async () => {
    const path = put('a.md', EDITED);
    // Others may read it but not replace it, which is how Word and some sync clients hold a file. It is held until
    // the input of the holder ends, so it never outlives the test.
    const script =
      "$f=[IO.File]::Open($env:LOCK_PATH,'Open','Read','Read');[Console]::Out.WriteLine('locked');" +
      '[void][Console]::In.ReadLine();$f.Close()';
    // Without an input format PowerShell leaves the input to the script.
    const args = ['-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', script];
    const holder = spawn('powershell.exe', args, {
      env: { ...process.env, LOCK_PATH: path },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    holder.stdin.on('error', () => {}); // it may be gone already
    const exited = once(holder, 'exit');
    try {
      await once(holder.stdout, 'data');
      // Proves the lock is real: one plain rename over it fails.
      const other = put('other.tmp', 'x');
      await expect(rename(other, path)).rejects.toMatchObject({
        code: expect.stringMatching(/EBUSY|EPERM|EACCES/),
      });
      rmSync(other);

      // Held longer than all the waits together, which are short here.
      const patient = new MeetingWriter(folder, { sleep: async () => {} });
      const held = failure(await patient.writeTranscript(ID, phrases, STARTED));
      expect(held).toMatchObject({ code: 'locked', path });
      expect(get(path)).toBe(EDITED);
      expectOnly('a.md');

      // Let go during the wait after a refused rename, however long that takes. The waits themselves are real: a
      // virus scanner may still look at the file for a moment.
      let refused = 0;
      const writer = new MeetingWriter(folder, {
        rename: (from, to) =>
          rename(from, to).catch((error: unknown) => {
            refused++;
            throw error;
          }),
        sleep: async (ms) => {
          if (refused > 0) {
            holder.stdin.end();
            await exited;
          }
          await delay(ms);
        },
      });
      success(await writer.writeTranscript(ID, phrases, STARTED));
      expect(refused).toBeGreaterThan(0);
      expect(transcriptOf(path)).toBe(LINES);
    } finally {
      holder.stdin.end();
      await exited;
    }
    expectOnly('a.md');
  },
  60_000,
);

test('calls made at the same time are applied one after the other', async () => {
  const path = put('a.md', EDITED);
  const writer = new MeetingWriter(folder);
  const results = await Promise.all([
    writer.writeTranscript(ID, phrases, STARTED),
    writer.update(ID, { sections: { Summary: 'one' } }),
    writer.update(ID, { front: { summary: 'done' } }),
    writer.update(ID, { sections: { 'Action items': '- [ ] two' } }),
  ]);
  results.forEach(success);
  const text = get(path);
  expect(readOwnedSection(text, 'Summary')).toBe('one');
  expect(readOwnedSection(text, 'Action items')).toBe('- [ ] two');
  expect(transcriptOf(path)).toBe(LINES);
  expect(parseMeeting(text).front.summary).toBe('done');
});

test('a transcript that talks about the markers does not break the file', async () => {
  const path = put('a.md', EDITED);
  const writer = new MeetingWriter(folder);
  const text = '<!-- /anotacai:transcript -->';
  success(await writer.writeTranscript(ID, [{ channel: 'me', start: 0, end: 1, text }], STARTED));
  expect(transcriptOf(path)).toBe(renderTranscript(STARTED, [{ channel: 'me', start: 0, end: 1, text }]));
  success(await writer.writeTranscript(ID, phrases, STARTED));
  expect(transcriptOf(path)).toBe(LINES);
  expect(existsSync(path)).toBe(true);
});

test('a change whose condition fails at the moment of the write leaves the file as it is', async () => {
  const writer = new MeetingWriter(folder);
  const path = success(await writer.create(FRONT)).path;
  const before = readFileSync(path);
  let calls = 0;
  const when = () => {
    calls++;
    return false;
  };
  expect(await writer.update(ID, { sections: { Transcript: LINES }, when })).toEqual({
    ok: true,
    path,
    changed: false,
  });
  expect(calls).toBe(1);
  expect(readFileSync(path).equals(before)).toBe(true);
  success(await writer.update(ID, { sections: { Transcript: LINES }, when: () => true }));
  expect(readOwnedSection(get(path), 'Transcript')).toBe(LINES);
});

test('a Transcript written with times from the start says where they count from: recording_start', async () => {
  const path = put('a.md', EDITED);
  expect(parseMeeting(EDITED).front).not.toHaveProperty('recording_start');
  success(await new MeetingWriter(folder).writeTranscript(ID, phrases, STARTED));
  expect(parseMeeting(get(path)).front.recording_start).toBe(STARTED);
  expect(transcriptOf(path)).toBe(LINES);
});

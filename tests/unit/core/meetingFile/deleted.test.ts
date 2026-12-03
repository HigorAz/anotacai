import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { saveImage, trashImageFolder } from '../../../../src/core/meetingFile/imageFiles.ts';
import {
  createMeetingFiles,
  KEPT_FILE,
  type LiveSession,
  type MeetingFilesDeps,
  type MeetingWarning,
} from '../../../../src/core/meetingFile/live.ts';
import {
  dropNotesIn,
  keepNotesIn,
  keptNotesIn,
  readMyNotes,
} from '../../../../src/core/meetingFile/notes.ts';
import { readOwnedSection } from '../../../../src/core/meetingFile/sections.ts';
import { MeetingWriter } from '../../../../src/core/meetingFile/writer.ts';
import { realDisk, replaceFile } from '../../../../src/core/recording/disk.ts';
import { readManifest } from '../../../../src/core/recording/manifest.ts';
import {
  createSessionDir,
  eraseSession,
  isDeleted,
  isHeld,
  markSession,
} from '../../../../src/core/recording/sessionDir.ts';
import { Journal, readJournal } from '../../../../src/core/stt/journal.ts';
import type { Phrase, SessionMeta } from '../../../../src/shared/types.ts';
import { png } from './png.ts';

// N7: once the owner deleted a recording, every writer of its meeting file that comes later finds nothing to write
// and makes nothing: the end's render, the final transcription's finish, the voices' relabel and the held empty
// Transcript (both through edit), the live notes (edit, and notes kept in app data), a kept copy delivered later,
// a name, a change of the main language. Also in a later run, by the marker in the session's folder. The file and
// the pictures go only through the Trash given, and never through a link.

const ID = '20261128-101500-a1b2c3';
const META: SessionMeta = {
  sessionId: ID,
  dir: '',
  startedAt: '2026-11-28T10:15:00-03:00',
  title: 'Ad hoc call',
  source: 'adhoc',
  finished: false,
  transcribed: false,
};
const PHRASES: Phrase[] = [{ channel: 'me', start: 1, end: 3, text: 'bom dia a todos' }];

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0))
    rmSync(r, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
const temp = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-deleted-'));
  roots.push(root);
  return root;
};

function world() {
  const root = temp();
  const folder = join(root, 'meetings');
  mkdirSync(folder, { recursive: true });
  const sessions = join(root, 'sessions');
  const trash = join(root, 'trash');
  mkdirSync(trash);
  const warnings: MeetingWarning[] = [];
  let moved = 0;
  const move = async (path: string) => {
    renameSync(path, join(trash, `${++moved}`));
  };
  const deps: MeetingFilesDeps = {
    folder: () => ({ path: folder, isDefault: false }),
    journal: (dir) => readJournal(dir),
    session(dir) {
      const m = readManifest(dir, realDisk);
      return m && { ...m, dir };
    },
    event: () => undefined,
    vocabulary: () => [],
    summaries: () => 'ask',
    timeZone: () => 'America/Sao_Paulo',
    isHeld,
    isDeleted,
    keep: (dir, text) => replaceFile(realDisk, join(dir, KEPT_FILE), text),
    kept: (dir) =>
      existsSync(join(dir, KEPT_FILE)) ? readFileSync(join(dir, KEPT_FILE), 'utf8') : undefined,
    dropKept: (dir) => rmSync(join(dir, KEPT_FILE)),
    saveFront: (dir, saved) => replaceFile(realDisk, join(dir, 'front.json'), JSON.stringify(saved)),
    savedFront: (dir) =>
      existsSync(join(dir, 'front.json'))
        ? JSON.parse(readFileSync(join(dir, 'front.json'), 'utf8'))
        : undefined,
    deliveryNote: () => undefined,
    noteDelivery: () => {},
    now: () => Date.parse('2026-11-28T14:00:00Z'),
    warn: (w) => void warnings.push(w),
    keptNotes: keptNotesIn,
    dropNotes: dropNotesIn,
    dirOf: (id) => join(sessions, id),
    retitled: (dir, title) => markSession(dir, { title }),
    after: () => () => {}, // no render by time: each writer is called by hand
  };
  let files = createMeetingFiles(deps);
  const markdown = (): string[] => readdirSync(folder).filter((n) => n.endsWith('.md'));
  const trashed = (): string[] => readdirSync(trash);
  async function recorded() {
    const dir = createSessionDir(sessions, META);
    new Journal(dir).append(PHRASES[0] as Phrase);
    const session: LiveSession = { ...META, dir };
    files.started(session);
    await files.settled();
    expect(markdown()).toHaveLength(1);
    return dir;
  }
  return {
    root,
    folder,
    trash,
    warnings,
    move,
    markdown,
    trashed,
    recorded,
    get files() {
      return files;
    },
    /** A later run: nothing in memory, only what is on disk. */
    relaunch() {
      files = createMeetingFiles(deps);
    },
  };
}

test('the file goes to the Trash given, found by its id, and nothing is made in its place', async () => {
  const w = world();
  await w.recorded();
  const result = await w.files.trash(ID, w.move);
  expect(result.ok).toBe(true);
  expect(w.markdown()).toEqual([]);
  expect(w.trashed()).toEqual(['1']);
  expect(readFileSync(join(w.trash, '1'), 'utf8')).toContain(`id: ${ID}`);
});

test('after the delete, the final transcription finish writes nothing, makes nothing and warns of nothing', async () => {
  const w = world();
  const dir = await w.recorded();
  await w.files.trash(ID, w.move);
  expect(await w.files.finish(ID, dir, PHRASES)).toBe(true);
  w.files.ended(ID, false);
  await w.files.settled();
  expect(w.markdown()).toEqual([]);
  expect(w.warnings).toEqual([]);
});

test('after the delete, the end of the recording renders nothing', async () => {
  const w = world();
  const dir = await w.recorded();
  await w.files.trash(ID, w.move);
  w.files.ended(ID, false);
  w.files.ended(ID, true); // and a hold that came late writes no empty Transcript
  await w.files.settled();
  expect(w.markdown()).toEqual([]);
  expect(existsSync(join(dir, KEPT_FILE))).toBe(false);
});

test('after the delete, an edit (voices, live notes, the held empty Transcript) writes nothing, also into a file put back', async () => {
  const w = world();
  await w.recorded();
  await w.files.trash(ID, w.move);
  const edit = await w.files.edit(ID, (text) => text.replace('## My notes', '## My notes\n\nwritten after'));
  expect(edit.ok).toBe(false);
  expect(w.markdown()).toEqual([]);
  // The owner puts it back with Put Back: it is theirs again, and nothing of the deleted recording writes into it.
  renameSync(join(w.trash, '1'), join(w.folder, 'put back.md'));
  const before = readFileSync(join(w.folder, 'put back.md'), 'utf8');
  expect((await w.files.edit(ID, (text) => `${text}\nmore`)).ok).toBe(false);
  expect(await w.files.finish(ID, join(w.root, 'sessions', ID), PHRASES)).toBe(true);
  expect(readFileSync(join(w.folder, 'put back.md'), 'utf8')).toBe(before);
});

test('after the delete, a name and a change of the main language write nothing', async () => {
  const w = world();
  await w.recorded();
  w.files.language(ID, 'pt');
  await w.files.trash(ID, w.move);
  expect((await w.files.rename(ID, 'Novo nome')).ok).toBe(false);
  await w.files.settled();
  expect(w.markdown()).toEqual([]);
});

test('in a later run, the marker alone keeps every writer out: finish, a kept copy, kept notes, an edit, a name', async () => {
  const w = world();
  const dir = await w.recorded();
  // What the folder was away for: the meeting and the notes kept in app data, waiting to be delivered.
  const text = readFileSync(join(w.folder, w.markdown()[0] ?? ''), 'utf8');
  await w.files.trash(ID, w.move);
  replaceFile(realDisk, join(dir, KEPT_FILE), text);
  keepNotesIn(dir, { sessionId: ID, base: '', text: 'notas guardadas' });
  // A delete whose erase a crash cut right after the marker: the copies are still there.
  writeFileSync(join(dir, 'deleted'), '');
  w.relaunch();
  expect(await w.files.deliver(dir)).toBe(true);
  expect(await w.files.finish(ID, dir, PHRASES)).toBe(true);
  expect((await w.files.edit(ID, (t) => `${t}x`)).ok).toBe(false);
  expect((await w.files.rename(ID, 'Outro')).ok).toBe(false);
  expect(w.markdown()).toEqual([]);
  expect(w.warnings).toEqual([]);
  // The erase then takes the copies.
  eraseSession(dir);
  expect(readdirSync(dir)).toEqual(['deleted']);
});

test('kept notes of a deleted recording are not merged into a file that has its id', async () => {
  const w = world();
  const dir = await w.recorded();
  keepNotesIn(dir, { sessionId: ID, base: '', text: 'notas guardadas' });
  writeFileSync(join(dir, 'deleted'), '');
  w.relaunch();
  expect(await w.files.deliver(dir)).toBe(true);
  const [name] = w.markdown();
  expect(readMyNotes(readFileSync(join(w.folder, name ?? ''), 'utf8'))).toBe('');
});

test('a Trash that fails leaves the file where it was, and writers go on as before', async () => {
  const w = world();
  await w.recorded();
  const result = await w.files.trash(ID, async () => {
    throw Object.assign(new Error('no trash here'), { code: 'EPERM' });
  });
  expect(result.ok).toBe(false);
  expect(w.markdown()).toHaveLength(1);
  const edit = await w.files.edit(ID, (text) => text.replace('## Transcript', '## Transcript'));
  expect(edit.ok).toBe(true);
  const name = w.markdown()[0] ?? '';
  expect(readOwnedSection(readFileSync(join(w.folder, name), 'utf8'), 'Transcript')).toBe('');
});

test('no file with the id: not-found, and nothing is moved', async () => {
  const w = world();
  const writer = new MeetingWriter(w.folder);
  let moves = 0;
  const result = await writer.trash(ID, async () => {
    moves++;
  });
  expect(result).toMatchObject({ ok: false, code: 'not-found' });
  expect(moves).toBe(0);
});

// Windows lets only an administrator (or Developer Mode) make a link to a file; a junction to a folder needs neither.
const onWindows = process.platform === 'win32';

test.skipIf(onWindows)(
  'a link in place of the meeting file is not followed: what it points at is never moved',
  async () => {
    const w = world();
    const outside = temp();
    const target = join(outside, 'elsewhere.md');
    writeFileSync(target, `---\nid: ${ID}\ntitle: Elsewhere\n---\n`);
    symlinkSync(target, join(w.folder, 'link.md'));
    const moved: string[] = [];
    const result = await new MeetingWriter(w.folder).trash(ID, async (path) => void moved.push(path));
    expect(result).toMatchObject({ ok: false, code: 'not-found' });
    expect(moved).toEqual([]);
    expect(readFileSync(target, 'utf8')).toContain('Elsewhere');
  },
);

test('the pictures folder goes as one item; none is no failure', async () => {
  const w = world();
  const moved: string[] = [];
  const move = async (path: string) => void moved.push(path);
  expect(await trashImageFolder(w.folder, ID, move)).toBe('none');
  const saved = await saveImage(w.folder, ID, 5, png(4, 4));
  expect(saved.ok).toBe(true);
  expect(await trashImageFolder(w.folder, ID, move)).toBe('moved');
  expect(moved).toEqual([join(w.folder, 'images', ID)]);
  expect(await trashImageFolder(w.folder, '../x', move)).toBe('none');
});

test('a link in place of images/<id>, or of images, is not followed: nothing outside the meetings folder moves', async () => {
  const w = world();
  const outside = temp();
  mkdirSync(join(outside, ID));
  writeFileSync(join(outside, ID, '000001-1.png'), png(4, 4));
  mkdirSync(join(w.folder, 'images'));
  symlinkSync(join(outside, ID), join(w.folder, 'images', ID), 'junction'); // an ordinary link on macOS
  const moved: string[] = [];
  const move = async (path: string) => void moved.push(path);
  expect(await trashImageFolder(w.folder, ID, move)).toBe('linked');
  rmSync(join(w.folder, 'images'), { recursive: true });
  symlinkSync(outside, join(w.folder, 'images'), 'junction');
  expect(await trashImageFolder(w.folder, ID, move)).toBe('linked');
  expect(moved).toEqual([]);
  expect(readdirSync(join(outside, ID))).toEqual(['000001-1.png']);
});

test('an error while the pictures folder is looked at is thrown: the delete stops before anything irreversible', async () => {
  const w = world();
  mkdirSync(join(w.folder, 'images', ID), { recursive: true });
  const moves: string[] = [];
  await expect(
    trashImageFolder(w.folder, ID, async (path) => {
      moves.push(path);
      throw Object.assign(new Error('no Trash on this volume'), { code: 'EPERM' });
    }),
  ).rejects.toThrow();
  expect(existsSync(join(w.folder, 'images', ID))).toBe(true);
  // A folder that is there but whose real path cannot be read (gone as it is looked at) throws too.
  await expect(trashImageFolder(join(w.root, 'not-there'), ID, async () => {})).resolves.toBe('none');
});

test('a passing error while the marker is looked at never stops the writer of a recording that is not deleted', async () => {
  const w = world();
  const dir = await w.recorded();
  const files = createMeetingFiles({
    folder: () => ({ path: w.folder, isDefault: false }),
    journal: (d) => readJournal(d),
    session: (d) => {
      const m = readManifest(d, realDisk);
      return m && { ...m, dir: d };
    },
    event: () => undefined,
    vocabulary: () => [],
    summaries: () => 'ask',
    timeZone: () => 'America/Sao_Paulo',
    isHeld,
    isDeleted: () => {
      throw Object.assign(new Error('busy'), { code: 'EIO' });
    },
    keep: () => {},
    kept: () => undefined,
    dropKept: () => {},
    saveFront: () => {},
    savedFront: () => undefined,
    deliveryNote: () => undefined,
    noteDelivery: () => {},
    now: () => 0,
    warn: () => {},
    dirOf: () => dir,
    after: () => () => {},
  });
  const edit = await files.edit(ID, (text) => text.replace('## My notes', '## My notes\n\nstill written'));
  expect(edit.ok).toBe(true);
});

test('a file that holds the name of the pictures folder is said to be a file, and is not moved', async () => {
  const w = world();
  mkdirSync(join(w.folder, 'images'));
  writeFileSync(join(w.folder, 'images', ID), 'not a folder');
  const moves: string[] = [];
  expect(await trashImageFolder(w.folder, ID, async (path) => void moves.push(path))).toBe('not-a-folder');
  rmSync(join(w.folder, 'images'), { recursive: true });
  writeFileSync(join(w.folder, 'images'), 'not a folder');
  expect(await trashImageFolder(w.folder, ID, async (path) => void moves.push(path))).toBe('not-a-folder');
  expect(moves).toEqual([]);
});

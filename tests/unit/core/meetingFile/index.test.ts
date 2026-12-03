import {
  chmodSync,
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
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { serializeMeeting } from '../../../../src/core/meetingFile/format.ts';
import {
  buildIndex,
  type IndexOptions,
  MAX_FILE_BYTES,
  MAX_FILES,
  parseActionItems,
  readMeeting,
} from '../../../../src/core/meetingFile/index.ts';
import { MeetingWriter } from '../../../../src/core/meetingFile/writer.ts';
import type { MeetingFront } from '../../../../src/shared/types.ts';
import { EDITED, FRONT } from './samples.ts';

const onWindows = process.platform === 'win32';
const SECRET = 'salary-of-ana-99';

let root: string;
let folder: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'anotacai-index-'));
  folder = join(root, 'meetings');
  mkdirSync(folder);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const meeting = (id: string, over: Partial<MeetingFront> = {}, sections = {}): string =>
  serializeMeeting({ ...FRONT, id, title: `Meeting ${id}`, ...over }, sections);
const put = (name: string, text: string | Buffer): string => {
  const path = join(folder, name);
  writeFileSync(path, text);
  return path;
};
const ids = async (options?: IndexOptions) => (await buildIndex(folder, options)).meetings.map((m) => m.id);
const skippedNames = async (options?: IndexOptions) =>
  (await buildIndex(folder, options)).skipped.map((s) => basename(s.path));
/** Counts bytes and calls; `before` runs before each chunk is read. */
function reading(before: (call: number, position: number) => void = () => {}) {
  const seen = { calls: 0, bytes: 0 };
  const options: IndexOptions = {
    readChunk: async (file, buffer, position) => {
      before(++seen.calls, position);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
      seen.bytes += bytesRead;
      return bytesRead;
    },
  };
  return { seen, options };
}

test('index picks up a new file and drops a deleted one', async () => {
  const a = put('a.md', meeting('a'));
  expect(await ids()).toEqual(['a']);
  put('b.md', meeting('b'));
  expect((await ids()).sort()).toEqual(['a', 'b']);
  rmSync(a);
  expect(await buildIndex(folder)).toEqual({
    meetings: [{ ...FRONT, id: 'b', title: 'Meeting b', path: join(folder, 'b.md') }],
    skipped: [],
  });
});

test('newest first, whatever the offsets and the file names', async () => {
  put('a.md', meeting('old', { start: '2026-11-24T10:00:00-03:00' })); // 13:00Z
  put('b.md', meeting('new', { start: '2026-11-24T14:00:00Z' }));
  put('c.md', meeting('older', { start: '2026-11-24T15:00:00+05:30' })); // 09:30Z
  expect(await ids()).toEqual(['new', 'old', 'older']);
});

test.each([
  ['no frontmatter', `# ${SECRET}\n`],
  ['an empty file', ''],
  ['frontmatter that is not closed', `---\nid: ${SECRET}\ntitle: ${SECRET}\n`],
  ['YAML that does not parse', `---\nid: "${SECRET}\n  - ${SECRET}: [\n---\n`],
  ['YAML that refers to nothing', `---\nid: *${SECRET}\n---\n`],
  ['YAML that is a list', `---\n- ${SECRET}\n---\n`],
  ['a key with a wrong value', meeting('x').replace('source: calendar', `source: ${SECRET}`)],
  ['a start that is not a time', meeting('x').replace(/^start: .*$/m, `start: ${SECRET}`)],
  ['no id', meeting('x').replace(/^id: .*\n/m, '')],
  [
    'bytes that are not UTF-8',
    Buffer.concat([Buffer.from(`---\nid: ${SECRET}`), Buffer.from([0xff, 0xfe, 10]), Buffer.from('---\n')]),
  ],
])('a hand-broken file is skipped and reported, others still load: %s', async (_name, text) => {
  put('good.md', meeting('good'));
  const path = put('bad.md', text);
  const index = await buildIndex(folder);
  expect(index.meetings.map((m) => m.id)).toEqual(['good']);
  expect(index.skipped).toEqual([{ path, reason: expect.stringMatching(/\S/) }]);
  expect(index.skipped[0]?.reason).not.toContain(SECRET);
  put('bad.md', meeting('mended'));
  expect((await ids()).sort()).toEqual(['good', 'mended']);
});

/** A file in a subfolder, which is made. */
const putIn = (sub: string, name: string, text: string): string => {
  mkdirSync(join(folder, sub), { recursive: true });
  return put(join(sub, name), text);
};

test('briefs, hidden and temporary files and other kinds of files are not read', async () => {
  putIn('briefs', 'x.md', meeting('brief'));
  putIn(join('briefs', 'old'), 'x.md', meeting('brief 2'));
  putIn('.hidden', 'x.md', meeting('hidden folder'));
  putIn(join('a', '.hidden'), 'x.md', meeting('hidden folder 2'));
  put('.hidden.md', meeting('hidden'));
  put('.anotacai-1.tmp', meeting('temp'));
  put('a.md.tmp', meeting('temp 2'));
  put('a.tmp.md', meeting('temp 3'));
  put('~$a.md', meeting('lock'));
  put('a.md~', meeting('backup'));
  put('a.txt', meeting('text'));
  put('Upper.MD', meeting('upper'));
  expect(await buildIndex(folder)).toMatchObject({ meetings: [{ id: 'upper' }], skipped: [] });
  rmSync(join(folder, 'briefs'), { recursive: true });
  putIn('Briefs', 'x.md', meeting('brief'));
  expect(await ids()).toEqual(['upper']);
});

test('a meeting moved to a subfolder stays in the index, and is the one the writer finds', async () => {
  const path = put('a.md', meeting('a'));
  expect((await buildIndex(folder)).meetings).toMatchObject([{ id: 'a', path }]);
  mkdirSync(join(folder, 'clients', '2026'), { recursive: true });
  const moved = join(folder, 'clients', '2026', 'a.md');
  renameSync(path, moved);
  expect(await buildIndex(folder)).toMatchObject({ meetings: [{ id: 'a', path: moved }], skipped: [] });
  const result = await new MeetingWriter(folder).update('a', { sections: { Summary: 'x' } });
  expect(result).toEqual({ ok: true, path: moved, changed: true });
  rmSync(join(folder, 'clients'), { recursive: true });
  expect(await ids()).toEqual([]);
});

test('the index and the writer find the same meetings, whatever the names of the folders', async () => {
  const subs = [
    '',
    'folder.md',
    'archive',
    join('archive', 'briefs'),
    'ação (1) #2',
    join('a', 'b', 'c', 'd', 'e'),
  ];
  for (const [i, sub] of subs.entries()) putIn(sub, 'x.md', meeting(`m${i}`));
  expect((await ids()).sort()).toEqual(subs.map((_, i) => `m${i}`));
  for (const { id, path } of (await buildIndex(folder)).meetings) {
    expect(await new MeetingWriter(folder).update(id, { sections: { Summary: 'x' } })).toMatchObject({
      path,
    });
  }
});

test('folders more than 5 levels deep are not read, and reported', async () => {
  putIn(join('1', '2', '3', '4', '5'), 'x.md', meeting('five'));
  putIn(join('1', '2', '3', '4', '5', '6', '7'), 'x.md', meeting('seven'));
  expect(await buildIndex(folder)).toMatchObject({
    meetings: [{ id: 'five' }],
    skipped: [
      { path: join(folder, '1', '2', '3', '4', '5', '6'), reason: expect.stringMatching(/5 levels/) },
    ],
  });
});

test('two files with one id in different folders are both skipped', async () => {
  const paths = [put('a.md', meeting('same')), putIn('old', 'a.md', meeting('same', { title: SECRET }))];
  putIn('old', 'b.md', meeting('other'));
  const index = await buildIndex(folder);
  expect(index.meetings.map((m) => m.id)).toEqual(['other']);
  expect(index.skipped.map((s) => s.path).sort()).toEqual([...paths].sort());
  for (const { reason } of index.skipped) expect(reason).toMatch(/same id/);
  rmSync(join(folder, 'old', 'a.md'));
  expect((await ids()).sort()).toEqual(['other', 'same']);
});

test('the limit counts the files of all folders, and keeps the newest names wherever they are', async () => {
  put('2026-11-21 1500 A.md', meeting('21'));
  put('2026-11-23 1500 A.md', meeting('23'));
  putIn('z', '2026-11-20 1500 A.md', meeting('20'));
  putIn(join('a', 'b'), '2026-11-24 1500 A.md', meeting('24'));
  const index = await buildIndex(folder, { maxFiles: 2 });
  expect(index.meetings.map((m) => m.id).sort()).toEqual(['23', '24']);
  expect(index.skipped).toEqual([{ path: folder, reason: expect.stringMatching(/\b2\b.*\b2\b/) }]);
});

test('over the limit, names that start with a date come first, newest first, then the others by name', async () => {
  for (const name of ['zebra', 'alpha', '2026-11-23 1500 A', '2026-13-99 A', '20261124 A', '2026-11-291 A']) {
    put(`${name}.md`, meeting(name));
  }
  putIn('old', '2026-11-22 1500 A.md', meeting('2026-11-22'));
  const kept = async (maxFiles: number) => (await ids({ maxFiles })).sort();
  expect(await kept(1)).toEqual(['2026-11-23 1500 A']);
  expect(await kept(2)).toEqual(['2026-11-22', '2026-11-23 1500 A']);
  // Not dates, so by name.
  expect(await kept(3)).toEqual(['2026-11-22', '2026-11-23 1500 A', '2026-11-291 A']);
  expect(await kept(4)).toEqual(['2026-11-22', '2026-11-23 1500 A', '2026-11-291 A', '2026-13-99 A']);
  expect(await kept(6)).toEqual([
    '2026-11-22',
    '2026-11-23 1500 A',
    '2026-11-291 A',
    '2026-13-99 A',
    '20261124 A',
    'alpha',
  ]);
  for (const name of ['2026-11-23 1500 A', '2026-11-291 A']) rmSync(join(folder, `${name}.md`));
  put('2026-11-291 B.md', meeting('three digits'));
  expect(await kept(1)).toEqual(['2026-11-22']);
});

test('a file in a subfolder is remembered too, and dropped with its folder', async () => {
  putIn('old', 'a.md', meeting('a'));
  await buildIndex(folder);
  const { seen, options } = reading();
  expect(await ids(options)).toEqual(['a']);
  expect(seen.calls).toBe(0);
  rmSync(join(folder, 'old'), { recursive: true });
  expect(await buildIndex(folder)).toEqual({ meetings: [], skipped: [] });
});

test('a linked folder is not followed', async () => {
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'x.md'), meeting('outside'));
  symlinkSync(outside, join(folder, 'linked'), 'junction'); // an ordinary link on macOS
  mkdirSync(join(folder, 'sub'));
  symlinkSync(folder, join(folder, 'sub', 'loop'), 'junction');
  put('a.md', meeting('a'));
  expect(await ids()).toEqual(['a']);
});

test.skipIf(onWindows)('a folder that cannot be read is reported, the others still load', async () => {
  putIn('closed', 'x.md', meeting('closed'));
  putIn('open', 'x.md', meeting('open'));
  chmodSync(join(folder, 'closed'), 0o000);
  const index = await buildIndex(folder);
  chmodSync(join(folder, 'closed'), 0o700);
  expect(index).toMatchObject({
    meetings: [{ id: 'open' }],
    skipped: [{ path: join(folder, 'closed'), reason: expect.stringContaining('cannot be read') }],
  });
});

test.skipIf(onWindows)('a link is not followed', async () => {
  const outside = join(root, 'outside.md');
  writeFileSync(outside, meeting('outside'));
  symlinkSync(outside, join(folder, 'link.md'));
  expect(await buildIndex(folder)).toEqual({
    meetings: [],
    skipped: [{ path: join(folder, 'link.md'), reason: expect.stringContaining('link') }],
  });
  expect(await readMeeting(join(folder, 'link.md'))).toMatchObject({
    ok: false,
    reason: expect.stringContaining('link'),
  });
});

test.skipIf(onWindows)('a file that turns into a link between two looks is not followed', async () => {
  const path = put('a.md', meeting('a'));
  expect(await ids()).toEqual(['a']);
  const outside = join(root, 'outside.md');
  writeFileSync(outside, meeting('outside'));
  rmSync(path);
  symlinkSync(outside, path);
  expect(await ids()).toEqual([]);
});

test('a file that did not change is not read again', async () => {
  put('a.md', meeting('a'));
  put('broken.md', 'no frontmatter');
  const first = reading();
  const index = await buildIndex(folder, first.options);
  expect(first.seen.calls).toBeGreaterThan(0);
  const second = reading();
  expect(await buildIndex(folder, second.options)).toEqual(index);
  expect(second.seen.calls).toBe(0);
});

test('a change is noticed by size or by time alone', async () => {
  const path = put('a.md', meeting('a'));
  const at = new Date('2026-11-01T10:00:00Z');
  utimesSync(path, at, at);
  expect(await ids()).toEqual(['a']);
  writeFileSync(path, meeting('longer id'));
  utimesSync(path, at, at); // same time, other size
  expect(await ids()).toEqual(['longer id']);
  writeFileSync(path, meeting('longer ix'));
  utimesSync(path, at, new Date('2026-11-01T10:00:01Z')); // other time, same size
  expect(await ids()).toEqual(['longer ix']);
});

test('what a caller does to the result does not change the next one', async () => {
  put('a.md', meeting('a'));
  const index = await buildIndex(folder);
  for (const m of index.meetings) {
    m.title = 'changed';
    m.attendees.length = 0;
    if (m.organizer) m.organizer.name = 'changed';
  }
  const [again] = (await buildIndex(folder)).meetings;
  expect(again).toMatchObject({ title: 'Meeting a', attendees: FRONT.attendees, organizer: FRONT.organizer });
});

test('a file that changes while being read is read again once', async () => {
  const path = put('a.md', meeting('before'));
  const { seen, options } = reading((call) => {
    if (call === 1) writeFileSync(path, meeting('after the change'));
  });
  expect(await ids(options)).toEqual(['after the change']);
  expect(seen.calls).toBeGreaterThan(1);
});

test('a half-written file that is finished while being read is not reported as broken', async () => {
  const path = put('a.md', '---\nid: a');
  let done = false;
  const options: IndexOptions = {
    readChunk: async (file, buffer, position) => {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
      if (!done) writeFileSync(path, meeting('a'));
      done = true;
      return bytesRead;
    },
  };
  expect(await buildIndex(folder, options)).toMatchObject({ meetings: [{ id: 'a' }], skipped: [] });
});

test('a file that keeps changing is skipped and reported, and loads once it is quiet', async () => {
  const path = put('a.md', meeting('a'));
  const { seen, options } = reading((call, position) => {
    if (position === 0) writeFileSync(path, meeting(`a${'a'.repeat(call)}`));
  });
  expect(await buildIndex(folder, options)).toEqual({
    meetings: [],
    skipped: [{ path, reason: expect.stringContaining('changing') }],
  });
  expect(seen.calls).toBe(4); // two reads, each of one chunk and the end
  expect(await ids()).toHaveLength(1);
});

test('a file deleted while being read is dropped, not reported', async () => {
  const path = put('a.md', meeting('a'));
  const { options } = reading(() => rmSync(path, { force: true }));
  expect(await buildIndex(folder, options)).toEqual({ meetings: [], skipped: [] });
});

test('a file over 5 MB is skipped with a reason without being read, one of 5 MB loads', async () => {
  expect(MAX_FILE_BYTES).toBe(5 * 1024 * 1024);
  const pad = (id: string, size: number) => {
    const text = meeting(id);
    return text + 'x'.repeat(size - Buffer.byteLength(text));
  };
  put('fits.md', pad('fits', MAX_FILE_BYTES));
  const path = put('large.md', pad('large', MAX_FILE_BYTES + 1));
  const { seen, options } = reading();
  expect(await buildIndex(folder, options)).toMatchObject({
    meetings: [{ id: 'fits' }],
    skipped: [{ path, reason: expect.stringContaining('5 MB') }],
  });
  expect(seen.bytes).toBeLessThan(64 * 1024); // the transcript is not read for the index
  expect(await readMeeting(join(folder, 'fits.md'))).toMatchObject({ ok: true });
  expect(await readMeeting(path)).toMatchObject({ ok: false, reason: expect.stringContaining('5 MB') });
});

test('more files than the limit: the last names are kept and the rest is reported', async () => {
  expect(MAX_FILES).toBe(5000);
  for (const day of ['21', '22', '23', '24']) put(`2026-11-${day} 1500 A.md`, meeting(day));
  expect((await ids({ maxFiles: 4 })).sort()).toEqual(['21', '22', '23', '24']);
  const index = await buildIndex(folder, { maxFiles: 3 });
  expect(index.meetings.map((m) => m.id).sort()).toEqual(['22', '23', '24']);
  expect(index.skipped).toEqual([
    { path: folder, reason: expect.stringMatching(/\b1\b.*\b3\b|\b3\b.*\b1\b/) },
  ]);
});

test('two files with one id are both skipped with a reason, until one is gone', async () => {
  const a = put('a.md', meeting('same'));
  const b = put('b.md', meeting('same', { title: SECRET }));
  put('c.md', meeting('other'));
  for (let i = 0; i < 2; i++) {
    const index = await buildIndex(folder); // the second time from the cache
    expect(index.meetings.map((m) => m.id)).toEqual(['other']);
    expect(index.skipped).toEqual([a, b].map((path) => ({ path, reason: expect.stringMatching(/same id/) })));
    expect(JSON.stringify(index.skipped)).not.toContain(SECRET);
  }
  rmSync(b);
  expect((await ids()).sort()).toEqual(['other', 'same']);
});

test('a missing folder is reported', async () => {
  const gone = join(root, 'gone');
  expect(await buildIndex(gone)).toEqual({
    meetings: [],
    skipped: [{ path: gone, reason: expect.stringContaining('missing') }],
  });
  const file = put('a.md', meeting('a'));
  expect((await buildIndex(file)).skipped).toHaveLength(1);
});

/** As text, since a title this long would be cut when it is written. */
const titled = (id: string, title: string): string =>
  meeting(id, { title: 'TITLE' }).replace('title: TITLE', () => `title: ${title}`);

test.each([0, 1, 2, 3])('frontmatter of any length is read whole (%i bytes over)', async (extra) => {
  // The end of the first step falls inside a character of 2 or 4 bytes, or between two.
  for (const c of ['ã', '👩']) {
    const title = 'x'.repeat(extra) + c.repeat(7000); // 14 or 28 KB, over the end of the first step
    put('long.md', titled('long', title));
    expect(await buildIndex(folder)).toMatchObject({ meetings: [{ title }], skipped: [] });
  }
  rmSync(join(folder, 'long.md'));
  // The closing line around the end of the first step.
  const head = Buffer.byteLength(titled('edge', '').split('\n---\n')[0] ?? '');
  for (let shift = -8; shift <= 8; shift++) {
    const title = 'x'.repeat(16 * 1024 - head + shift - extra);
    put('edge.md', titled('edge', title));
    expect(await buildIndex(folder)).toMatchObject({ meetings: [{ title }], skipped: [] });
    rmSync(join(folder, 'edge.md'));
  }
});

test('a line that only starts like the closing one does not close the frontmatter at the end of a chunk', async () => {
  // The first 16 KB end right after `---`, in the middle of a line.
  const start = '---\nid: a\nnote: |\n';
  const fill = '  x\n'.repeat(Math.floor((16 * 1024 - 3 - start.length) / 4) - 1);
  const pad = `  ${'y'.repeat(16 * 1024 - 3 - start.length - fill.length - 3)}\n`;
  const text = `${start}${fill}${pad}---x: 1\n${meeting('a').split('\n').slice(2).join('\n')}`;
  expect(text.slice(16 * 1024 - 3, 16 * 1024 + 1)).toBe('---x');
  put('a.md', text);
  expect(await buildIndex(folder)).toMatchObject({ meetings: [{ id: 'a' }], skipped: [] });
});

test.each([
  ['its size alone', 'longer', new Date('2026-11-01T10:00:00Z')],
  ['its time alone', 'after.', new Date('2026-11-01T10:00:05Z')],
])('a change while being read is noticed by %s', async (_name, id, time) => {
  const path = put('a.md', meeting('before'));
  const at = new Date('2026-11-01T10:00:00Z');
  utimesSync(path, at, at);
  const text = meeting(id) + (id === 'longer' ? 'more' : '');
  expect(text.length === meeting('before').length).toBe(id === 'after.');
  let done = false;
  const options: IndexOptions = {
    readChunk: async (file, buffer, position) => {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
      if (!done) {
        writeFileSync(path, text);
        utimesSync(path, at, time);
      }
      done = true;
      return bytesRead;
    },
  };
  expect(await ids(options)).toEqual([id]);
});

test('frontmatter over 64 KB is skipped with a reason, of 64 KB it loads', async () => {
  const size = Buffer.byteLength(meeting('a', { title: 'x' }).split('\n---\n')[0] ?? '') + 4; // with the closing line
  // Written as text: serializeMeeting refuses what could not be read back.
  const of = (bytes: number) =>
    meeting('a', { title: 'x' }).replace('title: x', `title: ${'x'.repeat(bytes - size)}`);
  const path = put('a.md', of(64 * 1024));
  expect((await ok(path)).front.id).toBe('a');
  expect(await ids()).toEqual(['a']);
  put('a.md', of(64 * 1024 + 1));
  const reason = expect.stringContaining('64 KB');
  const { seen, options } = reading();
  expect(await buildIndex(folder, options)).toEqual({ meetings: [], skipped: [{ path, reason }] });
  expect(seen.bytes).toBeLessThanOrEqual(64 * 1024);
  expect(await readMeeting(path)).toEqual({ ok: false, reason });
  put('a.md', of(64 * 1024 + 1).replaceAll('\n', '\r\n'));
  expect(await readMeeting(path)).toEqual({ ok: false, reason });
});

test('frontmatter that never closes is given up on early', async () => {
  put('a.md', `---\nid: a\n${'x: 1\n'.repeat(900_000)}`);
  const { seen, options } = reading();
  expect(await skippedNames(options)).toEqual(['a.md']);
  expect(seen.bytes).toBeLessThanOrEqual(64 * 1024);
});

test('nothing in the folder is written', async () => {
  put('a.md', meeting('a'));
  put('edited.md', EDITED);
  put('broken.md', '---\nid: [');
  const state = () =>
    readdirSync(folder).map((name) => {
      const { mtimeMs, size, ino } = statSync(join(folder, name));
      return [name, mtimeMs, size, ino, readFileSync(join(folder, name), 'hex')];
    });
  const before = state();
  await buildIndex(folder);
  for (const name of readdirSync(folder)) await readMeeting(join(folder, name));
  expect(state()).toEqual(before);
});

test('open and done items parsed with owners', () => {
  const section = [
    '- [ ] Send the plan (Ana Souza)',
    '- [x] Book the room (Bruno)',
    '- [X] Pay the invoice',
    'Text that is not an item',
    '- A plain bullet',
    '* [ ] With a star  ',
    '+ [x] With a plus (Me)',
    '    - [ ] Indented (Ana)',
    '\t- [ ] After a tab',
    '-   [ ]   Spaced out',
  ].join('\n');
  const expected = [
    { text: 'Send the plan', done: false, owner: 'Ana Souza', meetingId: 'm' },
    { text: 'Book the room', done: true, owner: 'Bruno', meetingId: 'm' },
    { text: 'Pay the invoice', done: true, meetingId: 'm' },
    { text: 'With a star', done: false, meetingId: 'm' },
    { text: 'With a plus', done: true, owner: 'Me', meetingId: 'm' },
    { text: 'Indented', done: false, owner: 'Ana', meetingId: 'm' },
    { text: 'After a tab', done: false, meetingId: 'm' },
    { text: 'Spaced out', done: false, meetingId: 'm' },
  ];
  expect(parseActionItems(section, 'm')).toEqual(expected);
  expect(parseActionItems(section.replace(/\n/g, '\r\n'), 'm')).toEqual(expected);
});

test.each([
  [
    '- [ ] Use **bold** and [a link](https://example.com/a_b) `code`',
    'Use **bold** and [a link](https://example.com/a_b) `code`',
    undefined,
  ],
  ['- [ ] See [the plan](https://example.com)', 'See [the plan](https://example.com)', undefined],
  ['- [ ] Call f(x)', 'Call f(x)', undefined],
  ['- [ ] Ask (Ana) about it', 'Ask (Ana) about it', undefined],
  ['- [ ] Ask (Ana) about it (Bruno Lima)', 'Ask (Ana) about it', 'Bruno Lima'],
  ['- [ ] Nested (Ana (Sales))', 'Nested (Ana (Sales))', undefined],
  ['- [ ] Empty ()', 'Empty ()', undefined],
  ['- [ ] Blank ( )', 'Blank ( )', undefined],
  ['- [ ] (Ana)', '(Ana)', undefined],
  ['- [ ] Trailing space ( Ana )  ', 'Trailing space', 'Ana'],
  ['- [ ] Not closed (Ana', 'Not closed (Ana', undefined],
  ['- [ ] Emoji 👩‍💻 (Zoë)', 'Emoji 👩‍💻', 'Zoë'],
  ['- [ ] A\u2028B', 'A\u2028B', undefined],
])('item text keeps its Markdown, the owner is what is in brackets at the end: %s', (line, text, owner) => {
  expect(parseActionItems(line)).toEqual([
    { text, done: false, meetingId: '', ...(owner === undefined ? {} : { owner }) },
  ]);
});

test.each([
  '- [ ]',
  '- [ ]   ',
  '- [] no space',
  '- [y] other letter',
  '- [ ]no space after',
  '-[ ] no space before',
  '1. [ ] numbered',
  '> - [ ] quoted',
  'text - [ ] in the middle',
  '```\n- [ ] in a fence\n```',
  '~~~md\n- [x] in a fence\n~~~',
  '- a list\n  ```\n  - [ ] in a fence in a list\n  ```',
  '```\n- [ ] in a fence that is not closed',
  '````\n```\n- [ ] still in\n````',
])('not an item: %j', (section) => {
  expect(parseActionItems(section)).toEqual([]);
});

test('items after a fence count again', () => {
  expect(parseActionItems('```\n- [ ] no\n```\n- [ ] yes').map((i) => i.text)).toEqual(['yes']);
});

test.each([
  ['<!--\n- [ ] hidden\n-->\n- [ ] seen'],
  ['<!-- note\n\n- [ ] hidden\n\n```\n- [ ] hidden\n--> - [ ] hidden\n- [ ] seen'],
  ['   <!--\n- [ ] hidden\n   -->\n- [ ] seen'],
  ['- <!--\n  - [ ] hidden\n  -->\n- [ ] seen'],
  ['> <!--\n> - [ ] hidden\n- [ ] hidden\n> -->\n- [ ] seen'],
  ['- [ ] seen\n<!-- - [ ] hidden -->\n'],
  ['<!-- one -->\n- [ ] seen'],
  ['<!-->\n- [ ] seen'],
  ['```\n<!--\n```\n- [ ] seen'],
  ['- [ ] seen\n<!-- never closed\n- [ ] hidden\n'],
])('items inside an HTML comment do not count: %j', (section) => {
  for (const text of [section, section.replaceAll('\n', '\r\n')]) {
    expect(parseActionItems(text).map((i) => i.text)).toEqual(['seen']);
  }
});

test('a comment in the text of an item does not hide the items after it', () => {
  expect(parseActionItems('- [ ] a <!-- x -->\n- [ ] b <!-- y\n- [ ] c').map((i) => i.text)).toEqual([
    'a <!-- x -->',
    'b <!-- y',
    'c',
  ]);
});

test('a very long line is read in linear time', () => {
  for (const c of [' ', '(', ')', '[', '- [ ] ', ' (a']) {
    parseActionItems(`- [ ] x${c.repeat(1_000_000)}`);
    parseActionItems(`${c.repeat(1_000_000)}x`);
  }
}, 10_000);

const ok = async (path: string) => {
  const result = await readMeeting(path);
  if (!result.ok) throw new Error(result.reason);
  return result.meeting;
};

test.each([
  ['LF', (s: string) => s],
  ['CRLF', (s: string) => s.replace(/\n/g, '\r\n')],
  ['a BOM', (s: string) => `\uFEFF${s}`],
])('one meeting is read with its summary, notes and action items: %s', async (_name, change) => {
  const path = put(
    'a.md',
    change(
      meeting(
        'a',
        {},
        {
          Summary: 'We agreed.\n\n## My notes\nnot the notes',
          'Action items': '- [ ] Send it (Ana)\n- [x] Done',
          'My notes': `first\n\n### smaller heading\n\`\`\`\n## in a fence\n\`\`\`\nlast`,
          Transcript: `[15:00:01] Me: ${SECRET}`,
        },
      ),
    ),
  );
  expect(await ok(path)).toEqual({
    front: { ...FRONT, id: 'a', title: 'Meeting a', path },
    summary: 'We agreed.\n\n## My notes\nnot the notes',
    notes: 'first\n\n### smaller heading\n```\n## in a fence\n```\nlast',
    actionItems: [
      { text: 'Send it', done: false, owner: 'Ana', meetingId: 'a' },
      { text: 'Done', done: true, meetingId: 'a' },
    ],
    problems: [],
  });
});

test('items outside the Action items section do not count', async () => {
  const text = meeting('a', {}, { Summary: '- [ ] in summary', 'My notes': '- [ ] in notes' });
  expect((await ok(put('a.md', text))).actionItems).toEqual([]);
});

test('notes end at the next heading of the owner', async () => {
  expect((await ok(put('a.md', EDITED))).notes).toBe('notes with trailing spaces   \n\n\tand a tab');
});

test('a section that cannot be told apart is empty and reported, the rest is read', async () => {
  const text = meeting('a', {}, { Summary: 'kept', Transcript: '[15:00:01] Me: a' });
  const gone = text.replace(/## Action items\n[\s\S]*?\/anotacai:action-items -->\n/, '');
  const found = await ok(put('a.md', gone));
  expect(found).toMatchObject({ summary: 'kept', actionItems: [] });
  expect(found.problems.map((p) => p.section)).toEqual(['Action items']);

  const broken = await ok(put('a.md', text.replace('<!-- /anotacai:summary -->\n', '')));
  expect(broken).toMatchObject({ summary: '', notes: '', actionItems: [] });
  expect(broken.problems.map((p) => p.section)).toEqual(['Summary', 'Action items', 'My notes']);
});

test('an open code block in the notes does not turn the transcript into notes', async () => {
  const text = meeting('a', {}, { Transcript: `[15:00:01] Me: ${SECRET}` });
  const found = await ok(put('a.md', text.replace('## My notes\n', '## My notes\n```\ncode\n')));
  expect(found.notes).toBe('');
  expect(JSON.stringify(found)).not.toContain(SECRET);
  expect(found.problems.map((p) => p.section)).toContain('My notes');
});

test('a transcript whose markers the owner removed does not become notes', async () => {
  const text = meeting('a', {}, { 'My notes': 'mine', Transcript: `[15:00:01] Me: ${SECRET}` });
  const found = await ok(put('a.md', text.replace(/<!-- \/?anotacai:transcript -->\n/g, '')));
  expect(found.notes).toBe('mine');
});

test('reading one meeting that is gone or broken gives a reason without its content', async () => {
  for (const path of [join(folder, 'gone.md'), put('broken.md', `---\nsource: ${SECRET}\n`)]) {
    const result = await readMeeting(path);
    expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/\S/) });
    expect(JSON.stringify(result)).not.toContain(SECRET);
  }
});

test('one meeting that changes while being read is read again once', async () => {
  const path = put('a.md', meeting('a', {}, { Summary: 'before' }));
  const { options } = reading((call) => {
    if (call === 1) writeFileSync(path, meeting('a', {}, { Summary: 'after, longer' }));
  });
  expect(await readMeeting(path, options)).toMatchObject({ ok: true, meeting: { summary: 'after, longer' } });
});

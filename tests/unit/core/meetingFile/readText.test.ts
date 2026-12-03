import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { serializeMeeting } from '../../../../src/core/meetingFile/format.ts';
import {
  buildIndex,
  type IndexOptions,
  MAX_FILE_BYTES,
  readMeeting,
  readTextFile,
} from '../../../../src/core/meetingFile/index.ts';
import { FRONT } from './samples.ts';

const onWindows = process.platform === 'win32';
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'anotacai-read-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const put = (name: string, text: string | Buffer): string => {
  writeFileSync(join(root, name), text);
  return join(root, name);
};

test('a transcript is read only when it is asked for', async () => {
  const path = put('a.md', serializeMeeting(FRONT, { Transcript: '[15:00:01] Me: words' }));
  const without = await readMeeting(path);
  expect(without.ok && 'transcript' in without.meeting).toBe(false);
  const withIt = await readMeeting(path, { transcript: true });
  expect(withIt.ok && withIt.meeting.transcript).toBe('[15:00:01] Me: words');
});

test('a transcript that cannot be told from the rest is a problem, and only when it is asked for', async () => {
  const path = put(
    'a.md',
    '---\nid: a\ntitle: T\nstart: 2026-11-24T10:00:00Z\nsource: adhoc\nsummary: off\n---\n## My notes\nmine\n',
  );
  const sections = async (transcript: boolean) => {
    const result = await readMeeting(path, { transcript });
    return result.ok ? result.meeting.problems.map((p) => p.section) : [];
  };
  expect(await sections(false)).toEqual(['Summary', 'Action items']);
  expect(await sections(true)).toEqual(['Summary', 'Action items', 'Transcript']);
});

test('readTextFile reads text, and refuses what is not a plain text file', async () => {
  expect(await readTextFile(put('a.json', '\ufeffaé\r\n'))).toEqual({ ok: true, text: '\ufeffaé\r\n' });
  expect(await readTextFile(put('b.json', Buffer.from([0xff])))).toEqual({
    ok: false,
    gone: false,
    reason: 'The file is not UTF-8 text.',
  });
  expect(await readTextFile(put('c.json', Buffer.alloc(MAX_FILE_BYTES + 1, 32)))).toMatchObject({
    ok: false,
    gone: false,
  });
  mkdirSync(join(root, 'd.json'));
  expect(await readTextFile(join(root, 'd.json'))).toEqual({
    ok: false,
    gone: false,
    reason: 'It is not a file.',
  });
  expect(await readTextFile(join(root, 'e.json'))).toEqual({
    ok: false,
    gone: true,
    reason: 'The file is gone.',
  });
  if (!onWindows) {
    symlinkSync(join(root, 'a.json'), join(root, 'l.json'));
    expect(await readTextFile(join(root, 'l.json'))).toMatchObject({ ok: false, gone: false });
  }
});

test('action items up to a number are read, and how many more there are', async () => {
  const path = put(
    'a.md',
    serializeMeeting(FRONT, { 'Action items': '- [ ] one\n- [x] two\n- text\n- [ ] three' }),
  );
  const read = async (options: object) => {
    const result = await readMeeting(path, options);
    return result.ok ? [result.meeting.actionItems.length, result.meeting.moreItems] : [];
  };
  expect(await read({})).toEqual([3, undefined]);
  expect(await read({ maxItems: 3 })).toEqual([3, undefined]);
  expect(await read({ maxItems: 2 })).toEqual([2, 1]);
  expect(await read({ maxItems: 0 })).toEqual([0, 3]);
});

test('a file of too many lines is not read', async () => {
  const path = put('a.md', serializeMeeting(FRONT, { 'My notes': 'x\n'.repeat(100) }));
  expect(await readMeeting(path, { maxLines: 50 })).toEqual({
    ok: false,
    reason: 'The file has too many lines.',
  });
  const lines = serializeMeeting(FRONT, { 'My notes': 'x\n'.repeat(100) }).split('\n').length;
  expect((await readMeeting(path, { maxLines: lines })).ok).toBe(true);
  expect((await readMeeting(path, { maxLines: lines - 1 })).ok).toBe(false);
  expect((await readMeeting(path)).ok).toBe(true);
});

const meeting = (notes: string) => serializeMeeting(FRONT, { 'My notes': notes });
test('a file is read whole, in few reads of about its size', async () => {
  const text = meeting('n'.repeat(100_000));
  const sizes: number[] = [];
  const result = await readMeeting(put('a.md', text), {
    readChunk: async (file, buffer, position) => {
      sizes.push(buffer.length);
      return (await file.read(buffer, 0, Math.min(buffer.length, 30_000), position)).bytesRead;
    },
  });
  expect(result.ok && result.meeting.notes.length).toBe(100_000);
  expect(Math.max(...sizes)).toBeLessThan(text.length + 10_000);
});

test.skipIf(onWindows)(
  'a file that is not inside the folder by real path is not read, however it was reached',
  async () => {
    const folder = join(root, 'notes');
    mkdirSync(join(folder, 'sub'), { recursive: true });
    mkdirSync(join(root, 'out'));
    writeFileSync(join(root, 'out', 'a.md'), meeting('salary'));
    writeFileSync(join(folder, 'sub', 'a.md'), meeting('mine'));
    const path = join(folder, 'sub', 'a.md');
    const inside = folder;
    const read = async (options: object) => JSON.stringify(await readMeeting(path, { inside, ...options }));
    expect(await read({})).toContain('mine');
    // By way of a linked folder.
    renameSync(join(folder, 'sub'), join(root, 'real'));
    symlinkSync(join(root, 'out'), join(folder, 'sub'));
    expect(await read({})).not.toContain('salary');
    expect((await readMeeting(path, { inside })).ok).toBe(false);
    // By way of one that is there only while the file is opened.
    rmSync(join(folder, 'sub'));
    renameSync(join(root, 'real'), join(folder, 'sub'));
    let opened = 0;
    const openFile = (file: string, flags: number) => {
      opened++;
      renameSync(join(folder, 'sub'), join(root, 'real'));
      symlinkSync(join(root, 'out'), join(folder, 'sub'));
      return open(file, flags);
    };
    const back: IndexOptions['readChunk'] = async (file, buffer, position) => {
      if (lstatSync(join(folder, 'sub')).isSymbolicLink()) {
        rmSync(join(folder, 'sub'));
        renameSync(join(root, 'real'), join(folder, 'sub'));
      }
      return (await file.read(buffer, 0, buffer.length, position)).bytesRead;
    };
    expect(await read({ readChunk: back, openFile })).not.toContain('salary');
    expect(opened).toBeGreaterThan(0);
    // A folder whose name starts with that of the notes folder is another one.
    mkdirSync(join(root, 'notes 2'));
    writeFileSync(join(root, 'notes 2', 'a.md'), meeting('salary'));
    expect((await readMeeting(join(root, 'notes 2', 'a.md'), { inside })).ok).toBe(false);
    // The notes folder itself may be a link.
    symlinkSync(folder, join(root, 'linked'));
    expect(
      (await readMeeting(join(root, 'linked', 'sub', 'a.md'), { inside: join(root, 'linked') })).ok,
    ).toBe(true);
  },
);

test.skipIf(onWindows)(
  'the index takes nothing from a folder that is a link only while a file is opened',
  async () => {
    const folder = join(root, 'notes');
    mkdirSync(join(folder, 'sub'), { recursive: true });
    mkdirSync(join(root, 'out'));
    const text = (title: string) => serializeMeeting({ ...FRONT, title }, {});
    writeFileSync(join(root, 'out', 'a.md'), text('salary'));
    writeFileSync(join(folder, 'sub', 'a.md'), text('mine'));
    let opened = 0;
    const index = await buildIndex(folder, {
      openFile: (file, flags) => {
        opened++;
        renameSync(join(folder, 'sub'), join(root, 'real'));
        symlinkSync(join(root, 'out'), join(folder, 'sub'));
        return open(file, flags);
      },
      readChunk: async (file, buffer, position) => {
        if (lstatSync(join(folder, 'sub')).isSymbolicLink()) {
          rmSync(join(folder, 'sub'));
          renameSync(join(root, 'real'), join(folder, 'sub'));
        }
        return (await file.read(buffer, 0, buffer.length, position)).bytesRead;
      },
    });
    expect(opened).toBeGreaterThan(0);
    expect(JSON.stringify(index)).not.toContain('salary');
    expect(index.skipped).toHaveLength(1);
    expect((await buildIndex(folder)).meetings.map((m) => m.title)).toEqual(['mine']);
  },
);

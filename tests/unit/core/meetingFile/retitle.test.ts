import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { parseMeeting } from '../../../../src/core/meetingFile/format.ts';
import { listImages, saveImage } from '../../../../src/core/meetingFile/imageFiles.ts';
import { imageLine, imagesInNotes } from '../../../../src/core/meetingFile/images.ts';
import { readMyNotes } from '../../../../src/core/meetingFile/notes.ts';
import { MANUAL_TITLE_MAX, manualTitle } from '../../../../src/core/meetingFile/retitle.ts';
import { MeetingWriter, type WriteResult } from '../../../../src/core/meetingFile/writer.ts';
import type { MeetingFront } from '../../../../src/shared/types.ts';
import { png } from './png.ts';
import { FRONT } from './samples.ts';

// A manual recording (source adhoc) is named by the owner when it stops, or later: the title in its frontmatter and
// the name of its file change together, the id and the date and time in front of the name stay.

const manual: MeetingFront = {
  id: 'rec-1',
  title: 'Ad hoc meeting',
  start: '2026-11-26T15:56:32-03:00',
  source: 'adhoc',
  attendees: [],
  languages: [],
  speakers: [],
  summary: 'off',
};
const FIRST = '2026-11-26 1556 Ad hoc meeting.md';
const BANK = '2026-11-26 1556 Call with the bank.md';

let root: string;
let folder: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'anotacai-retitle-'));
  folder = join(root, 'meetings');
  mkdirSync(folder);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

/** The names in the folder, temporary files included: nothing may be left behind. */
const names = (dir = folder) => readdirSync(dir).sort();
const frontOf = (path: string) => parseMeeting(readFileSync(path, 'utf8')).front;
const ok = (r: WriteResult) => {
  if (!r.ok) throw new Error(`${r.code}: ${r.warning}`);
  return r;
};

describe('manualTitle: what the owner typed, as a title', () => {
  test('spaces and line breaks are one space, the ends are trimmed, nothing left is no title', () => {
    expect(manualTitle('  Call   with\nthe\tbank  ')).toBe('Call with the bank');
    expect(manualTitle('   ')).toBeUndefined();
    expect(manualTitle('\u200B\u202E')).toBeUndefined();
  });

  test('it is cut at a visible character, never inside one', () => {
    const long = `${'a'.repeat(MANUAL_TITLE_MAX - 1)}👩‍💻 and more`;
    const title = manualTitle(long) ?? '';
    expect([...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(title)]).toHaveLength(
      MANUAL_TITLE_MAX,
    );
    expect(title.endsWith('👩‍💻')).toBe(true);
  });
});

describe('MeetingWriter.retitle', () => {
  test('the images of the notes are named by the id: after a new title their lines still point at them', async () => {
    const saved = await saveImage(folder, manual.id, 790, png(3, 2));
    if (!saved.ok) throw new Error(saved.code);
    const writer = new MeetingWriter(folder);
    ok(await writer.create(manual, { 'My notes': `first\n${imageLine(manual.id, saved.name, 790)}` }));
    const renamed = ok(await writer.retitle(manual.id, 'Call with the bank'));
    expect(names()).toEqual([BANK, 'images']);
    const lines = imagesInNotes(readMyNotes(readFileSync(renamed.path, 'utf8')) ?? '', manual.id);
    expect(lines).toEqual(['001310-1.png']);
    expect(await listImages(folder, manual.id)).toEqual(lines);
  });

  test('a manual recording gets the title and a file name to match, with its own date and time', async () => {
    const writer = new MeetingWriter(folder);
    ok(await writer.create(manual, { 'My notes': 'kept' }));
    expect(names()).toEqual([FIRST]);
    const renamed = ok(await writer.retitle(manual.id, 'Call with the bank'));
    expect(renamed).toEqual({ ok: true, path: join(folder, BANK), changed: true });
    expect(names()).toEqual([BANK]);
    expect(frontOf(renamed.path)).toMatchObject({
      id: 'rec-1',
      title: 'Call with the bank',
      start: manual.start,
    });
    expect(readFileSync(renamed.path, 'utf8')).toContain('kept');
    // Every writer still finds it by its id, this one and a new one.
    ok(await writer.edit(manual.id, (text) => `${text}one\n`));
    ok(await new MeetingWriter(folder).edit(manual.id, (text) => `${text}two\n`));
    expect(names()).toEqual([BANK]);
    expect(readFileSync(join(folder, BANK), 'utf8')).toMatch(/one\ntwo\n$/);
  });

  test('a title written whose file then cannot take its new name is still told', async () => {
    let told = 0;
    let failing = false;
    const writer = new MeetingWriter(
      folder,
      {
        listNames: async (dir) => {
          if (failing) throw Object.assign(new Error('EIO'), { code: 'EIO' });
          return readdirSync(dir);
        },
      },
      { changed: () => told++ },
    );
    ok(await writer.create(manual));
    expect(told).toBe(1);
    failing = true; // the move of the name reads the folder first, after the title is in the file
    expect((await writer.retitle(manual.id, 'Call with the bank')).ok).toBe(false);
    expect(frontOf(join(folder, FIRST)).title).toBe('Call with the bank');
    expect(told).toBe(2);
  });

  test('the writer tells when a file is made, named or moved out, and not for a write inside it', async () => {
    let told = 0;
    const writer = new MeetingWriter(folder, {}, { changed: () => told++ });
    ok(await writer.create(manual));
    expect(told).toBe(1);
    ok(await writer.update(manual.id, { front: { speakers: ['Ana Souza'] } }));
    ok(await writer.edit(manual.id, (text) => `${text}\nmore`));
    expect(told).toBe(1);
    ok(await writer.retitle(manual.id, 'Call with the bank'));
    expect(told).toBe(2);
    ok(await writer.retitle(manual.id, 'Call with the bank')); // the same name: nothing changed
    expect(told).toBe(2);
    expect((await writer.retitle('rec-9', 'Nobody')).ok).toBe(false);
    expect(told).toBe(2);
    const away = join(root, 'away.md');
    ok(await writer.trash(manual.id, async (path) => renameSync(path, away)));
    expect(told).toBe(3);
    // What listens cannot undo a write that is done.
    const loud = new MeetingWriter(
      folder,
      {},
      {
        changed: () => {
          throw new Error('listener');
        },
      },
    );
    ok(await loud.create({ ...manual, id: 'rec-2' }));
  });

  test('a name another file has gets a number; the same title again changes nothing', async () => {
    const writer = new MeetingWriter(folder);
    ok(await writer.create({ ...manual, id: 'rec-0', title: 'Call with the bank' }));
    ok(await writer.create(manual));
    ok(await writer.retitle(manual.id, 'Call with the bank'));
    const second = '2026-11-26 1556 Call with the bank (2).md';
    expect(names()).toEqual([second, BANK]);
    expect(frontOf(join(folder, second)).id).toBe('rec-1');
    expect(await writer.retitle(manual.id, 'Call with the bank')).toEqual({
      ok: true,
      path: join(folder, second),
      changed: false,
    });
    expect(names()).toEqual([second, BANK]);
  });

  test('only the case of the title changed: one file, under the new case', async () => {
    const writer = new MeetingWriter(folder);
    ok(await writer.create({ ...manual, title: 'Report' }));
    ok(await writer.retitle(manual.id, 'report'));
    expect(names()).toEqual(['2026-11-26 1556 report.md']);
    expect(frontOf(join(folder, '2026-11-26 1556 report.md')).title).toBe('report');
  });

  test('a file the owner moved into a folder is renamed where it is', async () => {
    const writer = new MeetingWriter(folder);
    ok(await writer.create(manual));
    mkdirSync(join(folder, 'calls'));
    renameSync(join(folder, FIRST), join(folder, 'calls', FIRST));
    const renamed = ok(await writer.retitle(manual.id, 'Call with the bank'));
    expect(renamed.path).toBe(join(folder, 'calls', BANK));
    expect(names()).toEqual(['calls']);
    expect(names(join(folder, 'calls'))).toEqual([BANK]);
  });

  test('a meeting or an import keeps its name: only manual recordings are renamed', async () => {
    const writer = new MeetingWriter(folder);
    ok(await writer.create(FRONT));
    ok(await writer.create({ ...manual, id: 'imp-1', source: 'import', title: 'Interview' }));
    const before = names();
    for (const id of [FRONT.id, 'imp-1']) {
      const refused = await writer.retitle(id, 'Something else');
      expect(refused).toMatchObject({ ok: false, code: 'not-manual' });
    }
    expect(names()).toEqual(before);
    expect(frontOf(join(folder, '2026-11-24 1500 Client Cadence.md')).title).toBe('Client Cadence');
  });

  test('an empty title is refused and nothing changes', async () => {
    const writer = new MeetingWriter(folder);
    ok(await writer.create(manual));
    expect(await writer.retitle(manual.id, '  \n ')).toMatchObject({ ok: false, code: 'invalid-field' });
    expect(names()).toEqual([FIRST]);
  });

  test('never written over a file it did not see: a name taken after the look gets a number', async () => {
    // The folder is listed before another program makes a file under the wanted name.
    let sneaked = false;
    const writer = new MeetingWriter(folder, {
      listNames: async (dir) => {
        const seen = readdirSync(dir);
        if (!sneaked && seen.includes(FIRST)) {
          sneaked = true;
          await new MeetingWriter(folder).create({ ...manual, id: 'rec-0', title: 'Call with the bank' });
        }
        return seen;
      },
    });
    ok(await writer.create(manual));
    ok(await writer.retitle(manual.id, 'Call with the bank'));
    expect(names()).toEqual(['2026-11-26 1556 Call with the bank (2).md', BANK]);
    expect(frontOf(join(folder, BANK)).id).toBe('rec-0');
  });

  test('a file renamed while a writer looks through the folder is found under its new name', async () => {
    const writer = new MeetingWriter(folder);
    ok(await writer.create(manual));
    // The first read of the old name finds it gone: it was renamed between the listing and the read.
    let renamedOnce = false;
    const looking = new MeetingWriter(folder, {
      readFile: async (path) => {
        if (!renamedOnce && path === join(folder, FIRST)) {
          renamedOnce = true;
          renameSync(path, join(folder, BANK));
          throw Object.assign(new Error('gone'), { code: 'ENOENT' });
        }
        return readFileSync(path);
      },
    });
    const edited = ok(await looking.edit(manual.id, (text) => `${text}found\n`));
    expect(edited.path).toBe(join(folder, BANK));
    expect(renamedOnce).toBe(true);
  });

  test('another writer racing the renames, 30 rounds: one file, no edit lost', {
    timeout: 20_000,
  }, async () => {
    const renamer = new MeetingWriter(folder);
    const editor = new MeetingWriter(folder);
    ok(await renamer.create(manual, { 'My notes': 'start' }));
    for (let round = 0; round < 30; round++) {
      const [renamed, edited] = await Promise.all([
        renamer.retitle(manual.id, `Name ${round % 2}`),
        editor.edit(manual.id, (text) => `${text}line-${round}\n`),
      ]);
      ok(renamed);
      ok(edited);
    }
    const files = names().filter((name) => name.endsWith('.md'));
    expect(names()).toEqual(files); // no temporary or reserved file left
    expect(files).toEqual(['2026-11-26 1556 Name 1.md']);
    const text = readFileSync(join(folder, files[0] ?? ''), 'utf8');
    const lost = Array.from({ length: 30 }, (_, round) => `line-${round}\n`).filter(
      (line) => !text.includes(line),
    );
    expect(lost).toEqual([]);
    expect(frontOf(join(folder, files[0] ?? '')).id).toBe('rec-1');
  });
});

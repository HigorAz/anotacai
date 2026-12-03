import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  dropNewImage,
  imageFolderOf,
  imagePathOf,
  listImages,
  readImageFile,
  readRegularFile,
  saveImage,
  stillImage,
} from '../../../../src/core/meetingFile/imageFiles.ts';
import {
  fitsLimits,
  imageLine,
  imageLineEdit,
  imageName,
  imagesInNotes,
  imageTime,
  isImageName,
  isMeetingId,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_NAME,
  MAX_IMAGES,
  pasteTakesImage,
  placeImageLine,
  pngSize,
  sortImages,
} from '../../../../src/core/meetingFile/images.ts';
import { noteStamp } from '../../../../src/core/noteStamps.ts';
import { isSafeName } from '../../../../src/core/recording/sessionDir.ts';
import { png } from './png.ts';

const onWindows = process.platform === 'win32';
const ID = 'b2f0c1d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d';

describe('the names, the line and the limits', () => {
  test('the name is the time of the line without its colons, and a count', () => {
    // [00:13:10] gives 001310-1.png: the form of the note stamps, so both read at the same count.
    expect(noteStamp(790)).toBe('[00:13:10] ');
    expect(imageName(790, new Set())).toBe('001310-1.png');
    expect(imageName(790, new Set(['001310-1.png', '001310-2.png']))).toBe('001310-3.png');
    // Where names do not tell cases apart, a name in another case is taken too.
    expect(imageName(790, new Set(['001310-1.PNG']))).toBe('001310-2.png');
    expect(imageName(90_005, new Set())).toBe('250005-1.png');
    expect(imageName(0.9, new Set())).toBe('000000-1.png');
    const full = new Set(Array.from({ length: MAX_IMAGES }, (_, i) => `001310-${i + 1}.png`));
    expect(imageName(790, full)).toBeUndefined();
  });

  test('the line is standard Markdown that points into the folder of the meeting, made from the id only', () => {
    expect(imageLine(ID, '001310-1.png', 790)).toBe(`[00:13:10] ![screenshot](images/${ID}/001310-1.png)`);
    for (const id of ['../x', 'a/b', '', '.hidden', 'con', 'x'.repeat(101), 'a b'])
      expect(() => imageLine(id, '001310-1.png', 790), id).toThrow(RangeError);
    for (const name of ['../001310-1.png', '001310-1.png/x', 'a.png', '001310-1.jpg'])
      expect(() => imageLine(ID, name, 790), name).toThrow(RangeError);
  });

  test("the names read from the notes are what the arguments check takes: at most 200, each of the app's form", () => {
    const many = Array.from(
      { length: 250 },
      (_, i) => `![s](images/${ID}/${String(i).padStart(6, '0')}-1.png)`,
    );
    const long = `![s](images/${ID}/${'1'.repeat(30)}-1.png)`;
    const found = imagesInNotes([long, ...many].join('\n'), ID);
    expect(found).toHaveLength(MAX_IMAGES);
    expect(found[0]).toBe('000000-1.png');
    expect(found.every((n) => n.length <= MAX_IMAGE_NAME && isImageName(n))).toBe(true);
    expect(isImageName(`${'1'.repeat(30)}-1.png`)).toBe(false);
    // A time past what a name holds gets no name, so the app never makes one the page could not ask for.
    expect(imageName(1000 * 3600, new Set())).toBe('10000000-1.png');
    expect(imageName(100_000 * 3600, new Set())).toBeUndefined();
  });

  test('a meeting id is a session id: the same rule as the folders of the sessions', () => {
    for (const id of [
      ID,
      'rec-1',
      'a',
      'A_b-9',
      '../a',
      'a/b',
      '',
      'con',
      'NUL',
      'com1',
      'a.b',
      'x'.repeat(100),
      'x'.repeat(101),
      '-a',
      'á',
    ])
      expect(isMeetingId(id), id).toBe(isSafeName(id));
  });

  test("only names of the app's own form are image names", () => {
    for (const name of ['001310-1.png', '1001310-200.png', '000000-9.png'])
      expect(isImageName(name), name).toBe(true);
    for (const name of [
      '001310-0.png',
      '001310-1000.png',
      '01310-1.png',
      '001310-1.PNG',
      '001310-1.png ',
      '../001310-1.png',
      'x001310-1.png',
      '001310-01.png',
    ])
      expect(isImageName(name), name).toBe(false);
    expect(imageTime('001310-1.png')).toBe('00:13:10');
    expect(imageTime('1001310-2.png')).toBe('100:13:10');
    expect(imageTime('a.png')).toBeUndefined();
  });

  test('the images of a meeting in the order they were taken', () => {
    expect(
      sortImages(['001310-10.png', 'notes.md', '000005-1.png', '001310-2.png', '1000000-1.png', '.x.tmp']),
    ).toEqual(['000005-1.png', '001310-2.png', '001310-10.png', '1000000-1.png']);
  });

  test('the size a PNG says it has is read without decoding it, and the limits', () => {
    expect(pngSize(png(3, 2))).toEqual({ width: 3, height: 2 });
    expect(pngSize(png(1, 1, { width: 100_000, height: 100_000 }))).toEqual({
      width: 100_000,
      height: 100_000,
    });
    expect(pngSize(Buffer.from('GIF89a................................'))).toBeUndefined();
    expect(pngSize(new Uint8Array(0))).toBeUndefined();
    expect(fitsLimits({ width: 6880, height: 2880 })).toBe(true); // a wide display at twice its points
    expect(fitsLimits({ width: 16_384, height: 3000 })).toBe(true);
    expect(fitsLimits({ width: 16_385, height: 1 })).toBe(false);
    expect(fitsLimits({ width: 10_000, height: 5001 })).toBe(false);
    expect(fitsLimits({ width: 0, height: 10 })).toBe(false);
  });

  test('an image is pasted only with no plain text beside it', () => {
    expect(pasteTakesImage(['Files'])).toBe(true);
    expect(pasteTakesImage(['image/png'])).toBe(true);
    expect(pasteTakesImage(['text/html', 'Files'])).toBe(true); // a browser's Copy Image
    // A copy from a spreadsheet or a document: the text is pasted as before.
    expect(pasteTakesImage(['text/plain', 'text/html', 'Files'])).toBe(false);
    expect(pasteTakesImage(['text/plain'])).toBe(false);
    expect(pasteTakesImage([])).toBe(false);
  });
});

describe('the image lines in the notes', () => {
  const line = imageLine(ID, '001310-1.png', 790);

  test("only lines of the app's own form that point into this meeting's folder are read", () => {
    const notes = [
      '[00:01:00] first note',
      line,
      `![my words](images/${ID}/001311-2.png)`, // the time taken out and the words changed: still the app's image
      line, // twice: shown once
      `[00:13:12] ![screenshot](images/other-meeting/001312-1.png)`,
      `[00:13:12] ![screenshot](images/${ID}/../other/001312-1.png)`,
      `[00:13:12] ![screenshot](images/${ID}/sub/001312-1.png)`,
      `[00:13:12] ![screenshot](/Users/x/images/${ID}/001312-1.png)`,
      `[00:13:12] ![screenshot](https://example.com/images/${ID}/001312-1.png)`,
      `[00:13:12] ![screenshot](file:///images/${ID}/001312-1.png)`,
      `[00:13:12] ![screenshot](./images/${ID}/001312-1.png)`,
      `[00:13:12] ![screenshot](images/${ID}/001312-1.png.md)`,
      `text before ![screenshot](images/${ID}/001313-1.png)`,
      `[00:13:14] ![screenshot](images/${ID}/001314-1.png) and text after`,
      `\`\`\`\n${line}`,
    ].join('\n');
    expect(imagesInNotes(notes, ID)).toEqual(['001310-1.png', '001311-2.png']);
    expect(imagesInNotes(notes, 'other-meeting')).toEqual(['001312-1.png']);
    expect(imagesInNotes(notes, '../x')).toEqual([]);
    expect(imagesInNotes('', ID)).toEqual([]);
  });

  test('on an empty line it is put there; after a line with text, on a new line; the caret ends on an empty line', () => {
    const put = (notes: string, caret: number) => {
      const { at, text } = imageLineEdit(notes, caret, 'IMG');
      const after = notes.slice(0, at) + text + notes.slice(at);
      return { after, caret: at + text.length };
    };
    const lineAt = (s: string, caret: number) =>
      s.slice(
        s.lastIndexOf('\n', caret - 1) + 1,
        s.indexOf('\n', caret) === -1 ? s.length : s.indexOf('\n', caret),
      );
    for (const [notes, caret, expected] of [
      ['', 0, 'IMG\n'],
      ['a\n', 2, 'a\nIMG\n'],
      ['a\n\nb', 2, 'a\nIMG\n\nb'],
      ['abc', 1, 'abc\nIMG\n'], // the caret inside a line: after the whole line
      ['abc', 3, 'abc\nIMG\n'],
      ['abc\ndef', 2, 'abc\nIMG\n\ndef'],
      ['abc\ndef', 99, 'abc\ndef\nIMG\n'],
    ] as const) {
      const r = put(notes, caret);
      expect(r.after, JSON.stringify(notes)).toBe(expected);
      expect(lineAt(r.after, r.caret), JSON.stringify(notes)).toBe('');
      expect(r.after.split('\n')).toContain('IMG');
    }
  });
});

describe('the line put in when the owner typed while the image was saved', () => {
  const LINE = 'IMG';
  // `|` is the caret, `[` and `]` a selection; at the paste and at the answer.
  const box = (marked: string) => {
    const caret = marked.indexOf('|');
    if (caret >= 0) return { value: marked.replace('|', ''), start: caret, end: caret };
    const start = marked.indexOf('[');
    const end = marked.indexOf(']') - 1;
    return { value: marked.replace('[', '').replace(']', ''), start, end };
  };
  const shown = (r: { at: number; text: string; start: number; end: number }, value: string) => {
    const after = value.slice(0, r.at) + r.text + value.slice(r.at);
    return r.start === r.end
      ? `${after.slice(0, r.start)}|${after.slice(r.start)}`
      : `${after.slice(0, r.start)}[${after.slice(r.start, r.end)}]${after.slice(r.end)}`;
  };
  test.each([
    ['nothing typed meanwhile: as at the paste', 'a\n|', 'a\n|', 'a\nIMG\n|'],
    ['typed on after the paste, on the same empty line', 'a\n|', 'a\nhello|', 'a\nhello|\nIMG'],
    ['typed on after the paste, on a line with text', 'abc|', 'abc def|', 'abc def|\nIMG'],
    ['typed on a later line', 'abc|', 'abc\nnext|', 'abc\nIMG\nnext|'],
    ['an earlier line edited', 'one\ntwo|', 'one more|\ntwo', 'one more|\ntwo\nIMG'],
    ['text deleted across the paste position', 'abc\ndef|\nghi', 'ab|hi', 'ab|hi\nIMG'],
    ['a selection after the place moves with it', 'a|\nb', 'a\n[b]', 'a\nIMG\n[b]'],
    [
      'an empty line that is still empty takes it, the caret on it moves after',
      'a\n|\nb',
      'x a\n|\nb',
      'x a\nIMG\n|\nb',
    ],
  ])('%s', (_name, pasted, now, expected) => {
    const at = box(pasted);
    const later = box(now);
    const r = placeImageLine(at, later, LINE);
    expect(shown(r, later.value)).toBe(expected);
    // Nothing the owner typed is lost or split.
    const after = later.value.slice(0, r.at) + r.text + later.value.slice(r.at);
    const lines = after.split('\n');
    for (const line of later.value.split('\n')) expect(lines).toContain(line);
    expect(after.split('\n')).toContain(LINE);
  });
});

describe('the images on disk', () => {
  let root: string;
  let meetings: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'anotacai-images-')));
    meetings = join(root, 'meetings');
    mkdirSync(meetings);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  test('saved as images/<id>/<time>-<n>.png in the meetings folder, never over another, and listed in order', async () => {
    const bytes = png(4, 3);
    expect(await saveImage(meetings, ID, 790, bytes)).toMatchObject({ ok: true, name: '001310-1.png' });
    expect(await saveImage(meetings, ID, 790, png(2, 2))).toMatchObject({ ok: true, name: '001310-2.png' });
    expect(await saveImage(meetings, ID, 5, png(2, 2))).toMatchObject({ ok: true, name: '000005-1.png' });
    const folder = join(meetings, 'images', ID);
    expect(imageFolderOf(meetings, ID)).toBe(folder);
    expect(readFileSync(join(folder, '001310-1.png'))).toEqual(bytes);
    // Nothing else is left there: no temporary copy.
    expect(readdirSync(folder).sort()).toEqual(['000005-1.png', '001310-1.png', '001310-2.png']);
    expect(await listImages(meetings, ID)).toEqual(['000005-1.png', '001310-1.png', '001310-2.png']);
    expect(await readImageFile(meetings, ID, '001310-1.png')).toEqual(bytes);
    expect(await imagePathOf(meetings, ID, '001310-1.png')).toBe(join(folder, '001310-1.png'));
    // A file of that name made by somebody else is never written over.
    writeFileSync(join(folder, '000006-1.png'), 'theirs');
    expect(await saveImage(meetings, ID, 6, png(1, 1))).toMatchObject({ ok: true, name: '000006-2.png' });
    expect(readFileSync(join(folder, '000006-1.png'), 'utf8')).toBe('theirs');
  });

  test('the path is made from the id only: an id that is not one is refused, and nothing is made', async () => {
    for (const id of ['../escape', 'a/b', '..', '', '/abs', 'con'])
      expect(await saveImage(meetings, id, 1, png(1, 1)), id).toEqual({ ok: false, code: 'io' });
    expect(() => imageFolderOf(meetings, '../escape')).toThrow(RangeError);
    expect(await listImages(meetings, '../escape')).toEqual([]);
    expect(readdirSync(meetings)).toEqual([]);
    expect(readdirSync(root).sort()).toEqual(['meetings']);
  });

  test('a meetings folder that is away refuses, and nothing is made anywhere', async () => {
    rmSync(meetings, { recursive: true });
    expect(await saveImage(meetings, ID, 1, png(1, 1))).toEqual({ ok: false, code: 'folder-missing' });
    expect(existsSync(meetings)).toBe(false);
  });

  test.skipIf(onWindows)('a meetings folder that cannot be written refuses', async () => {
    const { chmodSync } = await import('node:fs');
    chmodSync(meetings, 0o500);
    try {
      expect(await saveImage(meetings, ID, 1, png(1, 1))).toEqual({ ok: false, code: 'folder-not-writable' });
    } finally {
      chmodSync(meetings, 0o700);
    }
  });

  test.skipIf(onWindows)('no link on the way is followed out of the meetings folder', async () => {
    const outside = join(root, 'outside');
    mkdirSync(outside);
    // The images folder is a link elsewhere.
    symlinkSync(outside, join(meetings, 'images'));
    expect(await saveImage(meetings, ID, 1, png(1, 1))).toEqual({ ok: false, code: 'linked-folder' });
    // Nothing was made through it, not even a folder.
    expect(readdirSync(outside)).toEqual([]);
    expect(await listImages(meetings, ID)).toEqual([]);
    rmSync(join(meetings, 'images'));
    // The folder of the meeting is a link elsewhere.
    mkdirSync(join(meetings, 'images'));
    mkdirSync(join(outside, ID));
    writeFileSync(join(outside, ID, '000001-1.png'), png(1, 1));
    symlinkSync(join(outside, ID), join(meetings, 'images', ID));
    expect(await saveImage(meetings, ID, 2, png(1, 1))).toEqual({ ok: false, code: 'linked-folder' });
    expect(await listImages(meetings, ID)).toEqual([]);
    expect(await readImageFile(meetings, ID, '000001-1.png')).toBeUndefined();
    expect(readdirSync(join(outside, ID))).toEqual(['000001-1.png']);
    rmSync(join(meetings, 'images', ID));
    // An image that is a link to a file elsewhere is not read.
    mkdirSync(join(meetings, 'images', ID));
    symlinkSync(join(outside, ID, '000001-1.png'), join(meetings, 'images', ID, '000001-1.png'));
    expect(await readImageFile(meetings, ID, '000001-1.png')).toBeUndefined();
    expect(await imagePathOf(meetings, ID, '000001-1.png')).toBeUndefined();
    // And a name of that time is not made through the link.
    expect(await saveImage(meetings, ID, 1, png(1, 1))).toMatchObject({ ok: true, name: '000001-2.png' });
    expect(readdirSync(join(outside, ID))).toEqual(['000001-1.png']);
  });

  test.skipIf(onWindows)(
    'an image swapped for a link, a folder or a pipe after it was looked at is never read',
    async () => {
      const { execFileSync } = await import('node:child_process');
      const folder = join(meetings, 'images', ID);
      mkdirSync(folder, { recursive: true });
      const outside = join(root, 'secret.png');
      writeFileSync(outside, png(2, 2));
      symlinkSync(outside, join(folder, '000001-1.png'));
      mkdirSync(join(folder, '000002-1.png'));
      execFileSync('mkfifo', [join(folder, '000003-1.png')]);
      writeFileSync(join(folder, '000004-1.png'), png(1, 1));
      for (const name of ['000001-1.png', '000002-1.png', '000003-1.png'])
        expect(await readRegularFile(join(folder, name)), name).toBeUndefined();
      expect(await readRegularFile(join(folder, '000004-1.png'))).toEqual(png(1, 1));
    },
  );

  test.skipIf(onWindows)(
    'the folder swapped for a link between its check and the write: the file goes, refused',
    async () => {
      const outside = join(root, 'outside');
      mkdirSync(outside);
      const folder = join(meetings, 'images', ID);
      const result = await saveImage(meetings, ID, 1, png(1, 1), {
        async checked() {
          rmSync(folder, { recursive: true });
          symlinkSync(outside, folder);
        },
      });
      expect(result).toEqual({ ok: false, code: 'linked-folder' });
      expect(readdirSync(outside)).toEqual([]);
    },
  );

  test.skipIf(onWindows)(
    'the folder swapped for a link after the write, onto a file of the same name elsewhere: that file stays',
    async () => {
      const outside = join(root, 'outside');
      const moved = join(root, 'moved');
      const folder = join(meetings, 'images', ID);
      const result = await saveImage(meetings, ID, 1, png(1, 1), {
        async made() {
          renameSync(folder, moved);
          mkdirSync(outside);
          writeFileSync(join(outside, '000001-1.png'), 'theirs');
          symlinkSync(outside, folder);
        },
      });
      expect(result).toEqual({ ok: false, code: 'linked-folder' });
      expect(readFileSync(join(outside, '000001-1.png'), 'utf8')).toBe('theirs');
      // And dropNewImage keeps it too: it is not the file that was made.
      const made =
        readdirSync(moved).length === 1
          ? lstatSync(join(moved, '000001-1.png'), { bigint: true })
          : undefined;
      if (!made) throw new Error('the file made is not where it was moved');
      await dropNewImage(meetings, ID, { name: '000001-1.png', ino: made.ino, dev: made.dev });
      expect(readFileSync(join(outside, '000001-1.png'), 'utf8')).toBe('theirs');
    },
  );

  test.skipIf(onWindows)('right before an image is opened its real path is checked again', async () => {
    const saved = await saveImage(meetings, ID, 1, png(1, 1));
    if (!saved.ok) throw new Error(saved.code);
    const file = join(meetings, 'images', ID, saved.name);
    expect(await stillImage(meetings, ID, saved.name)).toBe(file);
    const outside = join(root, 'outside.png');
    writeFileSync(outside, png(1, 1));
    rmSync(file);
    symlinkSync(outside, file);
    expect(await stillImage(meetings, ID, saved.name)).toBeUndefined();
    rmSync(file);
    mkdirSync(file);
    expect(await stillImage(meetings, ID, saved.name)).toBeUndefined();
    expect(await stillImage(meetings, ID, '../x.png')).toBeUndefined();
  });

  test('a new image whose line could not go in is taken away by its name, and only that', async () => {
    const saved = await saveImage(meetings, ID, 1, png(1, 1));
    if (!saved.ok) throw new Error(saved.code);
    await saveImage(meetings, ID, 2, png(1, 1));
    await dropNewImage(meetings, ID, saved);
    await dropNewImage(meetings, '..', saved);
    expect(await listImages(meetings, ID)).toEqual(['000002-1.png']);
  });

  test('the limits: an empty image, one past 15 MB, and the 201st of a meeting are refused', async () => {
    expect(await saveImage(meetings, ID, 1, Buffer.alloc(0))).toEqual({ ok: false, code: 'not-an-image' });
    expect(await saveImage(meetings, ID, 1, Buffer.alloc(MAX_IMAGE_BYTES + 1))).toEqual({
      ok: false,
      code: 'too-many-bytes',
    });
    const folder = join(meetings, 'images', ID);
    mkdirSync(folder, { recursive: true });
    for (let i = 0; i < MAX_IMAGES - 1; i++)
      writeFileSync(join(folder, `${String(i).padStart(6, '0')}-1.png`), 'x');
    // Files of other names do not count.
    writeFileSync(join(folder, 'notes.txt'), 'x');
    expect(await saveImage(meetings, ID, 9000, png(1, 1))).toMatchObject({ ok: true, name: '023000-1.png' });
    expect(await saveImage(meetings, ID, 9001, png(1, 1))).toEqual({ ok: false, code: 'too-many' });
    expect(await listImages(meetings, ID)).toHaveLength(MAX_IMAGES);
  });

  test('an image name of another form is never read', async () => {
    await saveImage(meetings, ID, 1, png(1, 1));
    writeFileSync(join(meetings, 'secret.png'), 'x');
    for (const name of ['../../secret.png', '../000001-1.png', 'secret.png'])
      expect(await readImageFile(meetings, ID, name), name).toBeUndefined();
    expect(await readImageFile(meetings, '..', '000001-1.png')).toBeUndefined();
    expect(await readImageFile(meetings, ID, '000001-1.png')).toBeDefined();
  });
});

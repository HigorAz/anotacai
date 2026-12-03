import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  type ClipboardImage,
  clipboardPng,
  createLiveImages,
  type DecodedImage,
  type ImageSession,
} from '../../../src/core/liveImages.ts';
import { imagesInNotes, MAX_IMAGE_BYTES, pngSize } from '../../../src/core/meetingFile/images.ts';
import { png } from './meetingFile/png.ts';

// What the main process does at a paste into the live notes, with a clipboard and a decoder of the test's own:
// the clipboard is read only here, the image is encoded again, the limits hold, and nothing is saved when it is
// refused.

const STARTED = '2026-11-28T10:00:00Z';
const AT_13_10 = Date.parse(STARTED) + 790_000;

/** A decoder as the app's (Chromium's): the size from the header, and a new PNG of the pixels. */
const decode = (bytes: Buffer): DecodedImage | undefined => {
  const size = pngSize(bytes);
  return size && { ...size, png: () => png(Math.min(size.width, 8), Math.min(size.height, 8)) };
};

function clipboard(held: { text?: string; image?: Buffer }) {
  const reads: number[] = [];
  const board: ClipboardImage = {
    hasText: async () => (held.text ?? '') !== '',
    async imageBytes(limit) {
      reads.push(limit);
      if (held.image === undefined) return undefined;
      return held.image.length > limit ? 'too-large' : held.image;
    },
  };
  return { board, reads };
}

let root: string;
let meetings: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'anotacai-live-images-')));
  meetings = join(root, 'meetings');
  mkdirSync(meetings);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

function images(
  over: {
    session?: ImageSession | undefined;
    held?: { text?: string; image?: Buffer };
    /** Called at each look at the meetings folder, with how many came before. */
    looking?: (n: number) => void;
  } = {},
) {
  const { board, reads } = clipboard(over.held ?? { image: png(6, 4) });
  const logs: string[] = [];
  const opened: string[] = [];
  const asked: Buffer[] = [];
  let looks = 0;
  let pauses = 0;
  let session: ImageSession | undefined =
    'session' in over ? over.session : { id: 's1', startedAt: STARTED, typing: true, shown: true };
  const live = createLiveImages({
    folder: () => {
      over.looking?.(looks++);
      return meetings;
    },
    session: () => session,
    clipboard: () => board,
    decode,
    preview(bytes) {
      asked.push(bytes);
      return png(2, 1);
    },
    async open(path) {
      opened.push(path);
    },
    now: () => AT_13_10,
    log: (line) => logs.push(line),
    async pause() {
      pauses++;
    },
  });
  return {
    live,
    reads,
    logs,
    opened,
    asked,
    pauses: () => pauses,
    set: (next: ImageSession | undefined) => {
      session = next;
    },
  };
}

describe('a paste', () => {
  test('saves the image encoded again under the time of the line, and gives the line for the notes', async () => {
    const { live, logs } = images();
    const pasted = await live.paste();
    expect(pasted).toEqual({
      ok: true,
      name: '001310-1.png',
      line: '[00:13:10] ![screenshot](images/s1/001310-1.png)',
    });
    const saved = readFileSync(join(meetings, 'images', 's1', '001310-1.png'));
    // What is saved is the new PNG, not the bytes of the clipboard.
    expect(saved).toEqual(png(6, 4));
    expect(await live.paste()).toMatchObject({ ok: true, name: '001310-2.png' });
    // The line points at the image it saved, and only lines of that form are read back.
    expect(imagesInNotes(pasted.ok ? pasted.line : '', 's1')).toEqual(['001310-1.png']);
    // Counts and codes only.
    expect(logs).toEqual(['live: image added', 'live: image added']);
  });

  test('a held recording takes images as it takes notes; once it is over, or with none, nothing is read or saved', async () => {
    const held = images({ session: { id: 's1', startedAt: STARTED, typing: true, shown: true } });
    expect(await held.live.paste()).toMatchObject({ ok: true });
    for (const session of [undefined, { id: 's1', startedAt: STARTED, typing: false, shown: true }]) {
      const { live, reads, logs } = images({ session });
      expect(await live.paste()).toEqual({ ok: false, code: 'no-recording' });
      expect(reads).toEqual([]);
      expect(logs).toEqual(['live: image refused no-recording']);
    }
    expect(readdirSync(join(meetings, 'images', 's1'))).toEqual(['001310-1.png']);
  });

  test('text on the clipboard wins: no image is taken, and its bytes are not even read', async () => {
    const { live, reads } = images({ held: { text: 'a1\tb1', image: png(6, 4) } });
    // Its own code: the page saw no text, the main process did (the clipboard changed in between).
    expect(await live.paste()).toEqual({ ok: false, code: 'has-text' });
    expect(reads).toEqual([]);
    expect(readdirSync(meetings)).toEqual([]);
  });

  test('what is not an image is refused, and nothing is put anywhere', async () => {
    for (const image of [
      undefined,
      Buffer.alloc(0),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    ]) {
      const { live } = images({ held: image === undefined ? {} : { image } });
      expect(await live.paste()).toEqual({ ok: false, code: 'not-an-image' });
    }
    expect(readdirSync(meetings)).toEqual([]);
  });

  test('the limits: a huge bitmap is refused by its header before it is decoded; past 15 MB, before or after', async () => {
    const decoded: number[] = [];
    const counting = (bytes: Buffer) => {
      decoded.push(bytes.length);
      return decode(bytes);
    };
    const huge = png(1, 1, { width: 30_000, height: 30_000 });
    const board = (image: Buffer): ClipboardImage => clipboard({ image }).board;
    expect(await clipboardPng(board(huge), counting)).toEqual({ code: 'too-many-pixels' });
    expect(decoded).toEqual([]);
    // One whose header is small and whose pixels are not: refused once decoded, before it is encoded.
    let encoded = 0;
    const lying = () => ({ width: 20_000, height: 20_000, png: () => Buffer.from([encoded++]) });
    expect(await clipboardPng(board(png(2, 2)), lying)).toEqual({ code: 'too-many-pixels' });
    expect(encoded).toBe(0);
    // Too many bytes on the clipboard: not read at all.
    expect(await clipboardPng(board(Buffer.alloc(2 * MAX_IMAGE_BYTES + 1)), counting)).toEqual({
      code: 'too-many-bytes',
    });
    // The new PNG is past 15 MB.
    const big = () => ({ width: 4000, height: 4000, png: () => Buffer.alloc(MAX_IMAGE_BYTES + 1) });
    expect(await clipboardPng(board(png(2, 2)), big)).toEqual({ code: 'too-many-bytes' });
    const empty = () => ({ width: 4, height: 4, png: () => Buffer.alloc(0) });
    expect(await clipboardPng(board(png(2, 2)), empty)).toEqual({ code: 'not-an-image' });
    expect(readdirSync(meetings)).toEqual([]);
  });

  test('bytes that are not a PNG are refused before anything is decoded: a JPEG, a GIF, a header cut short', async () => {
    const jpeg = Buffer.from([
      0xff,
      0xd8,
      0xff,
      0xe0,
      0x00,
      0x10,
      0x4a,
      0x46,
      0x49,
      0x46,
      0x00,
      ...Array(30).fill(0),
    ]);
    const gif = Buffer.from(
      'GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff\x21\xf9\x04',
      'latin1',
    );
    const decoded: number[] = [];
    const never = (bytes: Buffer) => {
      decoded.push(bytes.length);
      return { width: 1, height: 1, png: () => png(1, 1) };
    };
    for (const bytes of [jpeg, gif, png(2, 2).subarray(0, 20)])
      expect(await clipboardPng(clipboard({ image: bytes }).board, never)).toEqual({ code: 'not-an-image' });
    expect(decoded).toEqual([]);
  });

  test('one paste at a time: 20 asks at once read and decode once, the others are busy and touch nothing', async () => {
    const decoded: number[] = [];
    const { board, reads } = clipboard({ image: png(6, 4) });
    let texts = 0;
    const counting: ClipboardImage = {
      hasText: async () => {
        texts++;
        return board.hasText();
      },
      imageBytes: board.imageBytes,
    };
    const live = createLiveImages({
      folder: () => meetings,
      session: () => ({ id: 's1', startedAt: STARTED, typing: true, shown: true }),
      clipboard: () => counting,
      decode(bytes) {
        decoded.push(bytes.length);
        return decode(bytes);
      },
      preview: () => undefined,
      async open() {},
      now: () => AT_13_10,
      log() {},
      async pause() {},
    });
    const all = await Promise.all(Array.from({ length: 20 }, () => live.paste()));
    expect(all.filter((r) => r.ok)).toHaveLength(1);
    expect(all.filter((r) => !r.ok && r.code === 'busy')).toHaveLength(19);
    expect([texts, reads.length, decoded.length]).toEqual([1, 1, 1]);
    expect(readdirSync(join(meetings, 'images', 's1'))).toEqual(['001310-1.png']);
    // Once it has ended, the next ask is served.
    expect(await live.paste()).toMatchObject({ ok: true, name: '001310-2.png' });
    expect(reads).toHaveLength(2);
  });

  test('the recording ended or the window closed while it was saved: the new image goes, and the answer says so', async () => {
    for (const after of [
      { id: 's1', startedAt: STARTED, typing: false, shown: true },
      { id: 's1', startedAt: STARTED, typing: true, shown: false },
      undefined,
    ]) {
      const { live, set, logs } = images({
        // The look of the save is the second: once it is made, the recording is over (or the window gone).
        looking: (n) => {
          if (n === 0) queueMicrotask(() => set(after));
        },
      });
      expect(await live.paste(), JSON.stringify(after)).toEqual({ ok: false, code: 'no-recording' });
      expect(logs).toEqual(['live: image refused no-recording']);
    }
    expect(readdirSync(join(meetings, 'images', 's1'))).toEqual([]);
  });

  test('a meetings folder that is away refuses: the image is not kept elsewhere and the window says why', async () => {
    rmSync(meetings, { recursive: true });
    const { live, logs } = images();
    expect(await live.paste()).toEqual({ ok: false, code: 'folder-missing' });
    expect(readdirSync(root)).toEqual([]);
    expect(logs).toEqual(['live: image refused folder-missing']);
  });

  test('two pastes one after the other take two names', async () => {
    const { live } = images();
    expect(await live.paste()).toMatchObject({ ok: true, name: '001310-1.png' });
    expect(await live.paste()).toMatchObject({ ok: true, name: '001310-2.png' });
  });
});

describe('the pictures under the notes and the click', () => {
  test("only names of the app's own form, of images there in this meeting's folder, one after the other", async () => {
    const { live, asked, set, pauses } = images();
    await live.paste();
    await live.paste();
    writeFileSync(join(meetings, 'secret.png'), png(1, 1));
    const shown = await live.previews(['001310-2.png', '../../secret.png', '000001-1.png', '001310-1.png']);
    expect(shown.map((p) => [p.name, p.time])).toEqual([
      ['001310-2.png', '00:13:10'],
      ['001310-1.png', '00:13:10'],
    ]);
    expect(shown[0]?.png).toEqual(new Uint8Array(png(2, 1)));
    expect(asked).toHaveLength(2);
    // Other work runs between two pictures: one pause after each.
    expect(pauses()).toBe(2);
    // One deleted since is not shown.
    rmSync(join(meetings, 'images', 's1', '001310-1.png'));
    expect(await live.previews(['001310-1.png', '001310-2.png'])).toHaveLength(1);
    // Another meeting: its own folder only.
    set({ id: 's2', startedAt: STARTED, typing: false, shown: true });
    expect(await live.previews(['001310-2.png'])).toEqual([]);
    set(undefined);
    expect(await live.previews(['001310-2.png'])).toEqual([]);
  });

  test('a file put there by hand that says it is huge is never decoded', async () => {
    const { live, asked } = images();
    mkdirSync(join(meetings, 'images', 's1'), { recursive: true });
    writeFileSync(
      join(meetings, 'images', 's1', '000001-1.png'),
      png(1, 1, { width: 50_000, height: 50_000 }),
    );
    expect(await live.previews(['000001-1.png'])).toEqual([]);
    expect(asked).toEqual([]);
  });

  // Windows lets only an administrator (or Developer Mode) make a link to a file.
  test.skipIf(process.platform === 'win32')(
    'a link swapped in for the image after it was looked for is not opened',
    async () => {
      const outside = join(root, 'outside.png');
      writeFileSync(outside, png(1, 1));
      const file = join(meetings, 'images', 's1', '001310-1.png');
      const { live, opened } = images({
        // The look right before the open is the last: the file was a link by then.
        looking: (n) => {
          if (n === 2) {
            rmSync(file);
            symlinkSync(outside, file);
          }
        },
      });
      await live.paste();
      expect(await live.open('001310-1.png')).toBe(false);
      expect(opened).toEqual([]);
    },
  );

  test("a click opens only a file in this meeting's folder of images", async () => {
    const { live, opened } = images();
    await live.paste();
    expect(await live.open('001310-1.png')).toBe(true);
    expect(opened).toEqual([join(meetings, 'images', 's1', '001310-1.png')]);
    for (const name of ['../../secret.png', '001310-9.png', '/etc/hosts'])
      expect(await live.open(name), name).toBe(false);
    expect(opened).toHaveLength(1);
  });
});

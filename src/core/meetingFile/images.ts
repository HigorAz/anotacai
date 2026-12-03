import { lineTime } from './lineTime.ts';

// Images pasted into the live window's notes. Each is a PNG of its own in `images/<meeting id>/` inside the
// meetings folder, named by the time since the recording started and a count (`001310-1.png`), and the notes get a
// line of standard Markdown that points at it: `[00:13:10] ![screenshot](images/<id>/001310-1.png)`. The folder is
// named by the meeting's id, not by its file's name, since a manual recording's file is renamed when it gets a title
// (retitle.ts) and the id stays. Only the app's own form is read back: a line that points anywhere else (another
// meeting, `../`, an absolute path, a URL) is never followed. Nothing here touches the disk, so the live page
// loads it too; imageFiles.ts reads and writes.

/** The folder, inside the meetings folder, that holds one folder of images for each meeting. */
export const IMAGES_FOLDER = 'images';
/** The most bytes of one image, as the PNG it is saved as. */
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
/** The most images of one meeting. */
export const MAX_IMAGES = 200;
/**
 * The most pixels of one image, and the longest side: checked before it is encoded, so a huge bitmap is refused
 * before it takes memory. A full screenshot of a 6K display is about 20 million pixels.
 */
export const MAX_IMAGE_PIXELS = 50_000_000;
export const MAX_IMAGE_SIDE = 16_384;
/** The pictures under the notes are made at most this size, in pixels, and of at most this many bytes. */
export const PREVIEW_HEIGHT = 96;
export const PREVIEW_MAX_WIDTH = 240;
export const MAX_PREVIEW_BYTES = 256 * 1024;

/** The most bytes taken from the clipboard, before the image is encoded again (which may make it smaller). */
export const MAX_CLIPBOARD_BYTES = 2 * MAX_IMAGE_BYTES;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * The width and height a PNG says it has, read from its header without decoding it; undefined for bytes that do
 * not start as a PNG does.
 */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 24 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) return undefined;
  if (String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** A size of image that is taken: neither side nor the count of pixels past the limits. */
export const fitsLimits = ({ width, height }: { width: number; height: number }): boolean =>
  width > 0 &&
  height > 0 &&
  width <= MAX_IMAGE_SIDE &&
  height <= MAX_IMAGE_SIDE &&
  width * height <= MAX_IMAGE_PIXELS;

/** Why an image was not added to the notes. */
export type ImageRefusal =
  | 'no-recording' // no recording whose notes can be typed now
  | 'not-an-image' // the clipboard holds no image that can be read
  | 'has-text' // the page saw an image only, the main process found text on the clipboard too
  | 'busy' // another paste is being read and saved: one at a time
  | 'too-many-pixels'
  | 'too-many-bytes'
  | 'too-many' // the meeting has MAX_IMAGES already
  | 'folder-missing'
  | 'folder-not-writable'
  | 'linked-folder' // a folder on the way is a link, or not a folder
  | 'io';

/**
 * A meeting id that can name a folder: as a session id is made (recording/sessionDir.ts isSafeName, which this
 * repeats since that module reads the disk).
 */
export const isMeetingId = (id: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(id) && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(id);

// Up to 8 digits of time (999 hours and more) and a count up to 999: at most MAX_IMAGE_NAME characters.
const NAME = /^(\d{6,8})-([1-9]\d{0,2})\.png$/;

/** The longest name of an image: the arguments check of the window's channels bounds a name by it. */
export const MAX_IMAGE_NAME = 16;

/** The name of an image as the app makes it, and nothing else: one rule for the page and the main process. */
export const isImageName = (name: string): boolean => NAME.test(name);

/** The time of an image by its name, as `00:13:10`; undefined for a name that is not the app's. */
export function imageTime(name: string): string | undefined {
  const digits = NAME.exec(name)?.[1];
  return digits === undefined
    ? undefined
    : `${digits.slice(0, -4)}:${digits.slice(-4, -2)}:${digits.slice(-2)}`;
}

/**
 * The name of an image taken this many seconds after the recording started, the first count not in `taken`
 * (case left out, as where names do not tell cases apart). Undefined once MAX_IMAGES counts of that second are taken.
 */
export function imageName(seconds: number, taken: ReadonlySet<string>): string | undefined {
  const time = lineTime(Math.max(0, Math.floor(seconds))).replaceAll(':', '');
  const used = new Set([...taken].map((n) => n.toLowerCase()));
  for (let n = 1; n <= MAX_IMAGES; n++) {
    const name = `${time}-${n}.png`;
    if (!isImageName(name)) return undefined; // a time past what a name holds
    if (!used.has(name)) return name;
  }
  return undefined;
}

/** The line of the notes for an image of this meeting. */
export function imageLine(id: string, name: string, seconds: number): string {
  if (!isMeetingId(id) || !isImageName(name)) throw new RangeError('not an image of a meeting');
  return `[${lineTime(Math.max(0, Math.floor(seconds)))}] ![screenshot](${IMAGES_FOLDER}/${id}/${name})`;
}

// The time in front may be gone and the words in the brackets changed by the owner; the target must be exactly
// one of this meeting's images.
const LINE = /^(?:\[\d{2,}:\d{2}:\d{2}\] )?!\[[^\]\n]{0,200}\]\(([^)\s]+)\)[ \t]*$/;

/**
 * The images of meeting `id` that lines of `notes` point at, in their order, each once, at most `max` (MAX_IMAGES):
 * what the page may ask the main process for, by the same rule its arguments check uses.
 */
export function imagesInNotes(notes: string, id: string, max = MAX_IMAGES): string[] {
  if (!isMeetingId(id)) return [];
  const prefix = `${IMAGES_FOLDER}/${id}/`;
  const found = new Set<string>();
  for (const line of notes.split('\n')) {
    const target = LINE.exec(line)?.[1];
    if (target === undefined || !target.startsWith(prefix)) continue;
    const name = target.slice(prefix.length);
    if (isImageName(name)) found.add(name);
    if (found.size >= max) break;
  }
  return [...found];
}

/** The images among `names`, in the order they were taken: by time, then by count. */
export function sortImages(names: readonly string[]): string[] {
  const key = (name: string): [number, number] => {
    const [, time = '', n = ''] = NAME.exec(name) ?? [];
    return [Number(time), Number(n)];
  };
  return names
    .filter(isImageName)
    .map((name) => ({ name, at: key(name) }))
    .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1])
    .map((x) => x.name);
}

/**
 * Whether a paste into the notes is one of an image (DataTransfer.types of the paste): an image and no plain text.
 * With text too (a copy from a spreadsheet or a document) the text is pasted as before.
 */
export const pasteTakesImage = (types: readonly string[]): boolean =>
  !types.includes('text/plain') && (types.includes('Files') || types.some((t) => t.startsWith('image/')));

/**
 * Where the line of an image goes in the notes, with the caret at `caret`: on a line of its own. An empty line
 * takes it; after a line with text it goes on a new line. Either way the caret ends on an empty line after it,
 * at `at + text.length`.
 */
export function imageLineEdit(notes: string, caret: number, line: string): { at: number; text: string } {
  const at = Math.max(0, Math.min(caret, notes.length));
  const start = notes.lastIndexOf('\n', at - 1) + 1;
  const next = notes.indexOf('\n', at);
  const end = next === -1 ? notes.length : next;
  if (start === end) return { at: start, text: `${line}\n` };
  return { at: end, text: `\n${line}\n` };
}

/** The text of the notes and the owner's selection, as the box has them. */
export type BoxState = { value: string; start: number; end: number };

/**
 * Where the line of an image goes when the main process answers, and the owner's selection after it. `pasted` is
 * the box at the paste, `now` the box at the answer. Unchanged (text and selection): as imageLineEdit, the caret on the empty line after
 * it. Changed meanwhile (the owner went on typing while the image was saved): on its own line at the place of the
 * paste, the end of the line that held it, mapped forward through the change; the owner's selection stays where it
 * is, moved by the inserted text only when it was after that place. Nothing typed is lost or split.
 */
export function placeImageLine(
  pasted: BoxState,
  now: BoxState,
  line: string,
): { at: number; text: string; start: number; end: number } {
  if (now.value === pasted.value && now.start === pasted.start && now.end === pasted.end) {
    const { at, text } = imageLineEdit(now.value, pasted.end, line);
    return { at, text, start: at + text.length, end: at + text.length };
  }
  // The change as one stretch replaced: what both share at the start and at the end.
  const before = pasted.value;
  const after = now.value;
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++;
  const place = Math.max(0, Math.min(pasted.end, before.length));
  const mapped =
    place <= head ? place : place >= before.length - tail ? place + after.length - before.length : head;
  const start = after.lastIndexOf('\n', mapped - 1) + 1;
  const next = after.indexOf('\n', mapped);
  const end = next === -1 ? after.length : next;
  // An empty line takes it, and keeps an empty line after it; else it goes after the line, which keeps its end.
  const put = start === end ? { at: start, text: `${line}\n` } : { at: end, text: `\n${line}` };
  const moved = (pos: number): number =>
    pos > put.at || (pos === put.at && !put.text.startsWith('\n')) ? pos + put.text.length : pos;
  return { ...put, start: moved(now.start), end: moved(now.end) };
}

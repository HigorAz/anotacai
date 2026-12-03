import { giveWay } from '../core/giveWay.ts';
import { readImageFile } from '../core/meetingFile/imageFiles.ts';
import {
  fitsLimits,
  imagesInNotes,
  imageTime,
  isMeetingId,
  MAX_IMAGES,
  pngSize,
} from '../core/meetingFile/images.ts';

// The images pasted into a meeting's notes, for get_meeting with include_images. Only those that a line of the
// app's own form in My notes still points at (imagesInNotes), in the order of the lines, and only from
// `images/<id>/` of the notes folder, read by the app's own checked reader (imageFiles.ts readImageFile: the
// folders on the way are real folders where they are named, the file is opened without following a link and taken
// only when it is a regular file of at most 15 MB). Nothing of the request names a path: the id is that of the
// meeting the server found. The bytes go to a model, so there are caps on how many and how much.

const MB = 1024 * 1024;

/**
 * Images of one result at most. Never above 20: with more than 20 images in one request, a stricter limit on the
 * size in pixels applies to every image of it (Claude's vision documentation, read 2026-11-28).
 */
export const MAX_SENT_IMAGES = 6;
/**
 * Characters of one image at most, as the base64 text that is sent: the strictest per-image limit the vision
 * documentation gives (5 MB base64-encoded on Amazon Bedrock; 10 MB on the Claude API itself, which would be this
 * constant alone to change), in the smaller reading of "MB" (decimal), so it holds under either. It is at most
 * 3,750,000 bytes of PNG.
 */
export const MAX_SENT_IMAGE_BASE64 = 5_000_000;
/** Characters of the base64 text of all images of one result at most: what keeps a result small enough for a client. */
export const MAX_SENT_BASE64 = 8 * MB;
/** The longest side, in pixels, of an image a model takes (the same documentation). */
export const MAX_SENT_SIDE = 8000;

/** Bytes read for one result at most, sent or not: what one call may cost however the folder is filled. */
export const MAX_READ_BYTES = 24 * MB;

/** Why an image the notes point at is not sent. */
export type LeftOut =
  | 'count' // past MAX_SENT_IMAGES
  | 'bytes' // past MAX_SENT_IMAGE_BASE64, past what is left of MAX_SENT_BASE64, or past MAX_READ_BYTES
  | 'unreadable' // missing, not a plain file (a link, a folder, a pipe), empty or larger than 15 MB
  | 'not-png' // its bytes do not start as a PNG does, or say a size past the app's limits
  | 'too-wide'; // a side above MAX_SENT_SIDE pixels

export type SentImage = { name: string; time: string; base64: string };
export type NotesImages = {
  sent: SentImage[];
  left: { name: string; why: LeftOut }[];
  /** The notes point at more than MAX_IMAGES images: those after the first MAX_IMAGES were not looked at. */
  more: boolean;
};

/** Whether the notes point at an image of meeting `id` at all, by the same rule. Reads nothing. */
export const pointsAtImages = (notes: string, id: string): boolean => imagesInNotes(notes, id, 1).length > 0;

/**
 * The images of meeting `id` that `notes` points at. `folder` is the notes folder the server was started with.
 * Files are read only while less than MAX_READ_BYTES were, so a folder full of large files costs at most that and
 * one file more (15 MB).
 */
export async function notesImages(folder: string, id: string, notes: string): Promise<NotesImages> {
  const result: NotesImages = { sent: [], left: [], more: false };
  if (!isMeetingId(id)) return result;
  // One more than is looked at, to know whether there are more.
  const found = imagesInNotes(notes, id, MAX_IMAGES + 1);
  result.more = found.length > MAX_IMAGES;
  const names = found.slice(0, MAX_IMAGES);
  let room = MAX_SENT_BASE64;
  let read = 0;
  for (const name of names) {
    const time = imageTime(name);
    if (time === undefined) continue; // not a name of the app's form: imagesInNotes gives none
    if (result.sent.length >= MAX_SENT_IMAGES) {
      result.left.push({ name, why: 'count' });
      continue;
    }
    // Files that are read and not sent (too large, not a PNG) count too: a folder full of them is not read on and on.
    if (read >= MAX_READ_BYTES || room === 0) {
      result.left.push({ name, why: 'bytes' });
      continue;
    }
    const png = await readImageFile(folder, id, name);
    await giveWay();
    if (png === undefined) {
      result.left.push({ name, why: 'unreadable' });
      continue;
    }
    read += png.length;
    // What it is first, so that a large file that is no PNG is said to be no PNG.
    const size = pngSize(png);
    if (size === undefined || !fitsLimits(size)) {
      result.left.push({ name, why: 'not-png' });
      continue;
    }
    if (size.width > MAX_SENT_SIDE || size.height > MAX_SENT_SIDE) {
      result.left.push({ name, why: 'too-wide' });
      continue;
    }
    // The caps hold on the length of the text that is sent, known before it is made (4 characters for each 3 bytes
    // or part of them), so a large file is never made into a larger string only to be refused.
    const length = 4 * Math.ceil(png.length / 3);
    if (length > MAX_SENT_IMAGE_BASE64 || length > room) {
      result.left.push({ name, why: 'bytes' });
      continue;
    }
    const base64 = png.toString('base64');
    room -= base64.length;
    result.sent.push({ name, time, base64 });
  }
  return result;
}

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

const WHY: Record<LeftOut, string> = {
  count: `past the limit of ${MAX_SENT_IMAGES} images in one result`,
  bytes:
    `past the limit of ${MAX_SENT_IMAGE_BASE64.toLocaleString('en-US')} characters of base64 for one image, ` +
    `${MAX_SENT_BASE64 / MB} MB of base64 for all, ` +
    `or ${MAX_READ_BYTES / MB} MB read for one result`,
  unreadable: 'missing, empty, not a plain file, or larger than 15 MB',
  'not-png': 'not a PNG the app could have saved',
  'too-wide': `a side above ${MAX_SENT_SIDE} pixels`,
};

/** The one line that says what is sent and what is left out, by name and why. Names are of the app's own form. */
export function imagesLine({ sent, left, more }: NotesImages): string {
  const parts: string[] = [];
  if (sent.length === 0 && left.length === 0) parts.push('The notes point at no images of this meeting.');
  else if (sent.length === 0) parts.push('No image is sent.');
  else parts.push(`${plural(sent.length, 'image is', 'images are')} sent, in the order of the notes.`);
  for (const why of Object.keys(WHY) as LeftOut[]) {
    const names = left.filter((l) => l.why === why).map((l) => l.name);
    if (names.length > 0) parts.push(`Left out, ${WHY[why]}: ${names.join(', ')}.`);
  }
  if (more)
    parts.push(
      `The notes point at more than ${MAX_IMAGES} images; those after the first ${MAX_IMAGES} were not looked at.`,
    );
  return parts.join(' ');
}

/** The line before each image: which one, and when it was taken, so that it can be told which note it is of. */
export const imageCaption = (image: SentImage, at: number, of: number): string =>
  `Image ${at} of ${of}: ${image.name}, pasted at ${image.time} of the recording; its line in My notes ends with this name.`;

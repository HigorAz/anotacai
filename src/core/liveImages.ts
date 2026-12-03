import { dropNewImage, imagePathOf, readImageFile, saveImage, stillImage } from './meetingFile/imageFiles.ts';
import {
  fitsLimits,
  type ImageRefusal,
  imageLine,
  imageTime,
  isImageName,
  MAX_CLIPBOARD_BYTES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_PREVIEW_BYTES,
  pngSize,
} from './meetingFile/images.ts';
import { elapsedSeconds } from './noteStamps.ts';

// An image pasted into the live window's notes (meetingFile/images.ts). The window only asks: it sends no bytes and
// no path. The main process reads the clipboard itself, as the direct result of that ask, decodes the image and
// encodes it again as PNG (which drops what else the file held, and refuses what is not an image), and saves it in
// the meeting's folder of images. The window then puts the line it is given into the notes. The pictures under the
// notes are small copies made here of images that are there, by names of the app's own form only.
//
// Logs hold counts and codes only: never a path (it holds the meetings folder) and never a byte of an image.

/** An image as the main process decoded it. */
export type DecodedImage = {
  width: number;
  height: number;
  /** The pixels encoded again as PNG. */
  png(): Buffer;
};

/** What the clipboard holds, read by the main process at the moment of a paste. */
export type ClipboardImage = {
  /** Plain text: a copy from a spreadsheet or a document brings an image too, and then the text is pasted. */
  hasText(): Promise<boolean>;
  /**
   * The image on it as the clipboard gives it (PNG); undefined when there is none, 'too-large' past `limit` bytes,
   * which are then not read.
   */
  imageBytes(limit: number): Promise<Buffer | undefined | 'too-large'>;
};

/** The recording whose notes the window shows, whether its notes can be typed now, and whether a window shows it. */
export type ImageSession = { id: string; startedAt: string; typing: boolean; shown: boolean };

export type LiveImagesDeps = {
  /** The meetings folder in use. */
  folder(): string;
  session(): ImageSession | undefined;
  clipboard(): ClipboardImage;
  /** Decodes the bytes of an image (Chromium's decoder in the app); undefined for what is not one. */
  decode(bytes: Buffer): DecodedImage | undefined;
  /** A small picture of an image file's bytes, as PNG, at most PREVIEW_HEIGHT high; undefined when it cannot be made. */
  preview(png: Buffer): Buffer | undefined;
  /** Opens a file in the app the system has for it. */
  open(path: string): Promise<void>;
  now(): number;
  log(line: string): void;
  /** Lets other work run between two pictures (a recording runs in the same process). */
  pause?(): Promise<void>;
};

export type PastedImage = { ok: true; name: string; line: string } | { ok: false; code: ImageRefusal };
export type ImagePreview = { name: string; time: string; png: Uint8Array };

export type LiveImages = {
  paste(): Promise<PastedImage>;
  /** The small pictures of the images of this meeting among `names` that are there, in the order of `names`. */
  previews(names: readonly string[]): Promise<ImagePreview[]>;
  /** Opens one image of this meeting by its name. False when it is not there. */
  open(name: string): Promise<boolean>;
};

/**
 * Reads the clipboard's image and encodes it again: the PNG, or why there is none. Its size is read from its header
 * and checked before it is decoded, and again after, so a huge bitmap is refused before it takes memory.
 */
export async function clipboardPng(
  clipboard: ClipboardImage,
  decode: (bytes: Buffer) => DecodedImage | undefined,
): Promise<{ png: Buffer } | { code: ImageRefusal }> {
  if (await clipboard.hasText()) return { code: 'has-text' };
  const bytes = await clipboard.imageBytes(MAX_CLIPBOARD_BYTES);
  if (bytes === 'too-large') return { code: 'too-many-bytes' };
  if (bytes === undefined || bytes.length === 0) return { code: 'not-an-image' };
  // What is not a PNG whose header can be read is never decoded.
  const said = pngSize(bytes);
  if (said === undefined) return { code: 'not-an-image' };
  if (!fitsLimits(said)) return { code: 'too-many-pixels' };
  const image = decode(bytes);
  if (image === undefined || image.width <= 0 || image.height <= 0) return { code: 'not-an-image' };
  if (!fitsLimits(image)) return { code: 'too-many-pixels' };
  const png = image.png();
  if (png.length === 0) return { code: 'not-an-image' };
  if (png.length > MAX_IMAGE_BYTES) return { code: 'too-many-bytes' };
  return { png };
}

export function createLiveImages(deps: LiveImagesDeps): LiveImages {
  // One paste at a time, from its ask to the end of its save: an ask while one runs is refused at once and reads
  // nothing, so a held Cmd+V or a page that asks in a loop cannot pile up reads, decodes and images in memory. So
  // also no paste can take what was copied after it, and no two answers can come for one paste in either order.
  let busy = false;
  const pause = deps.pause ?? (() => new Promise<void>((done) => setTimeout(done, 0)));

  async function paste(): Promise<PastedImage> {
    const session = deps.session();
    if (!session?.typing) return { ok: false, code: 'no-recording' };
    const read = await clipboardPng(deps.clipboard(), deps.decode);
    if ('code' in read) return { ok: false, code: read.code };
    const seconds = elapsedSeconds(session.startedAt, deps.now()) ?? 0;
    const saved = await saveImage(deps.folder(), session.id, seconds, read.png);
    if (!saved.ok) return saved;
    // The recording ended, or the window closed, while it was saved: its line has nowhere to go, so the new image,
    // which nothing points at, goes too, and the answer says why.
    const after = deps.session();
    if (after?.id !== session.id || !after.typing || !after.shown) {
      await dropNewImage(deps.folder(), session.id, saved);
      return { ok: false, code: 'no-recording' };
    }
    return { ok: true, name: saved.name, line: imageLine(session.id, saved.name, seconds) };
  }

  return {
    async paste() {
      if (busy) {
        deps.log('live: image refused busy');
        return { ok: false, code: 'busy' };
      }
      busy = true;
      try {
        const r = await paste();
        deps.log(r.ok ? 'live: image added' : `live: image refused ${r.code}`);
        return r;
      } catch {
        deps.log('live: image refused io');
        return { ok: false, code: 'io' };
      } finally {
        busy = false;
      }
    },
    async previews(names) {
      const session = deps.session();
      if (!session) return [];
      const shown: ImagePreview[] = [];
      for (const name of [...new Set(names)].filter(isImageName).slice(0, MAX_IMAGES)) {
        const time = imageTime(name);
        const bytes = await readImageFile(deps.folder(), session.id, name);
        if (bytes === undefined || time === undefined) continue;
        // A file put there by hand may say it is huge: never decoded then.
        const said = pngSize(bytes);
        const small = said !== undefined && fitsLimits(said) ? deps.preview(bytes) : undefined;
        if (small !== undefined && small.length <= MAX_PREVIEW_BYTES)
          shown.push({ name, time, png: new Uint8Array(small) });
        // Each picture is decoded and made small at once, on this thread: other work runs between two of them.
        await pause();
      }
      return shown;
    },
    async open(name) {
      const session = deps.session();
      if (!session) return false;
      if ((await imagePathOf(deps.folder(), session.id, name)) === undefined) return false;
      // Looked at again right before it is handed to the system, by its real path: a link or a folder swapped in
      // since is refused.
      const path = await stillImage(deps.folder(), session.id, name);
      if (path === undefined) return false;
      await deps.open(path);
      return true;
    },
  };
}

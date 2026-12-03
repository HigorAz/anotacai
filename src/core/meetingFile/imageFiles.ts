import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, unlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  IMAGES_FOLDER,
  type ImageRefusal,
  imageName,
  isImageName,
  isMeetingId,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  sortImages,
} from './images.ts';
import { codeOf, isDenied, isGone, SafeFolder, WriteError } from './safeFolder.ts';

// The images of a meeting on disk (images.ts has the names and the lines). Every path here is made from the
// meetings folder, the meeting's id and a name of the app's own form, never from text of the notes. Writing goes
// through SafeFolder as the meeting file does: a new name is made with O_EXCL, so no file is written over, and the
// bytes go into a finished temporary copy renamed into place. No link is followed out of the meetings folder: the
// two folders on the way must be real folders, and the folder of the meeting must resolve to where it is named.

/** The folder of a meeting's images. A RangeError for an id that cannot name a folder. */
export function imageFolderOf(meetings: string, id: string): string {
  if (!isMeetingId(id)) throw new RangeError('not a meeting id');
  return join(meetings, IMAGES_FOLDER, id);
}

/** A folder that is there and a folder, not a link: true; not there: false. Anything else is refused. */
async function realFolder(path: string): Promise<boolean> {
  const info = await lstat(path).catch((error: unknown) => {
    if (isGone(error)) return undefined;
    throw error;
  });
  if (info === undefined) return false;
  if (info.isSymbolicLink() || !info.isDirectory()) throw new WriteError('linked-folder', 'Not a folder.');
  return true;
}

/** The folder of the meeting's images when it is there and where its name says, else undefined. */
async function checkedFolder(meetings: string, id: string): Promise<string | undefined> {
  const folder = imageFolderOf(meetings, id);
  try {
    if (!(await realFolder(join(meetings, IMAGES_FOLDER))) || !(await realFolder(folder))) return undefined;
    const inside = join(await realpath(meetings), IMAGES_FOLDER, id);
    return (await realpath(folder)) === inside ? folder : undefined;
  } catch {
    return undefined;
  }
}

/** The images of a meeting, in the order they were taken. None when it has no folder, or one that is a link. */
export async function listImages(meetings: string, id: string): Promise<string[]> {
  if (!isMeetingId(id)) return [];
  const folder = await checkedFolder(meetings, id);
  if (folder === undefined) return [];
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  return sortImages(entries.filter((e) => e.isFile()).map((e) => e.name));
}

/** The path of one image of a meeting when it is a file there (not a link) of at most MAX_IMAGE_BYTES. */
export async function imagePathOf(meetings: string, id: string, name: string): Promise<string | undefined> {
  if (!isMeetingId(id) || !isImageName(name)) return undefined;
  const folder = await checkedFolder(meetings, id);
  if (folder === undefined) return undefined;
  const path = join(folder, name);
  const info = await lstat(path).catch(() => undefined);
  return info?.isFile() && info.size > 0 && info.size <= MAX_IMAGE_BYTES ? path : undefined;
}

/**
 * The bytes of a file read from one open handle: opened without following a link at its name (and without waiting
 * on a pipe), and taken only when that handle is a regular file of at most MAX_IMAGE_BYTES. So a file swapped for a
 * link, a folder or a pipe after it was looked at is never read.
 */
export async function readRegularFile(path: string): Promise<Buffer | undefined> {
  let file: Awaited<ReturnType<typeof open>>;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size === 0 || info.size > MAX_IMAGE_BYTES) return undefined;
    const bytes = await file.readFile();
    return bytes.length <= MAX_IMAGE_BYTES ? bytes : undefined;
  } catch {
    return undefined;
  } finally {
    await file.close().catch(() => {});
  }
}

/** The bytes of one image of a meeting, checked as imagePathOf checks it, then read as readRegularFile reads. */
export async function readImageFile(meetings: string, id: string, name: string): Promise<Buffer | undefined> {
  const path = await imagePathOf(meetings, id, name);
  return path === undefined ? undefined : readRegularFile(path);
}

/**
 * Right before an image is opened: its real path is the real meetings folder and `images/<id>/<name>`, and it is
 * still a regular file there. Undefined otherwise, so a link or a folder swapped in since it was looked for is not
 * handed to the system.
 */
export async function stillImage(meetings: string, id: string, name: string): Promise<string | undefined> {
  if (!isMeetingId(id) || !isImageName(name)) return undefined;
  const path = join(meetings, IMAGES_FOLDER, id, name);
  try {
    const [real, root, info] = await Promise.all([realpath(path), realpath(meetings), lstat(path)]);
    return real === join(root, IMAGES_FOLDER, id, name) && info.isFile() ? path : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Takes away an image the app made a moment ago and that nothing points at yet (its line could not be put into the
 * notes). Never a link: unlink takes the name away, not what a link points at. The only removal of an image.
 */
export async function dropNewImage(meetings: string, id: string, made: MadeFile): Promise<void> {
  if (!isMeetingId(id) || !isImageName(made.name)) return;
  await removeIfSame(join(meetings, IMAGES_FOLDER, id, made.name), made);
}

/** A file the app just made: its name, and the inode and device it got, so that only it is ever removed. */
export type MadeFile = { name: string; ino: bigint; dev: bigint };

/** Removes the file at `path` only while it is still the one made: a folder swapped for a link meanwhile, with a
 * file of the same name in it, keeps that file. */
async function removeIfSame(path: string, made: Pick<MadeFile, 'ino' | 'dev'>): Promise<void> {
  const now = await lstat(path, { bigint: true }).catch(() => undefined);
  if (now?.isFile() && now.ino === made.ino && now.dev === made.dev) await unlink(path).catch(() => {});
}

export type SavedImage = ({ ok: true } & MadeFile) | { ok: false; code: ImageRefusal };

/** Made one step at a time, so that no link on the way is made through. */
async function makeFolder(path: string): Promise<void> {
  if (await realFolder(path)) return;
  await mkdir(path).catch((error: unknown) => {
    if (codeOf(error) !== 'EEXIST') throw error;
  });
  if (!(await realFolder(path))) throw new WriteError('folder-missing', 'The folder went away.');
}

const refusal = (error: unknown): ImageRefusal => {
  if (error instanceof WriteError) {
    const { code } = error;
    if (code === 'folder-missing' || code === 'folder-not-writable' || code === 'linked-folder') return code;
    if (code === 'not-a-file') return 'linked-folder';
  }
  if (isDenied(error)) return 'folder-not-writable';
  if (isGone(error)) return 'folder-missing';
  return 'io';
};

class TooMany extends Error {}

/**
 * Saves `png` as a new image of meeting `id`, taken `seconds` after its recording started. The meetings folder
 * must be there: its images are never kept anywhere else.
 */
export async function saveImage(
  meetings: string,
  id: string,
  seconds: number,
  png: Buffer,
  /** For tests: `checked` once the folders are checked, before the file is made; `made` right after it is. */
  hooks: { checked?: () => Promise<void>; made?: () => Promise<void> } = {},
): Promise<SavedImage> {
  if (!isMeetingId(id)) return { ok: false, code: 'io' };
  if (png.length === 0) return { ok: false, code: 'not-an-image' };
  if (png.length > MAX_IMAGE_BYTES) return { ok: false, code: 'too-many-bytes' };
  const root = new SafeFolder(meetings, 'meetings folder');
  const folder = imageFolderOf(meetings, id);
  try {
    await root.checkFolder();
    await makeFolder(join(meetings, IMAGES_FOLDER));
    await makeFolder(folder);
    if ((await checkedFolder(meetings, id)) === undefined) return { ok: false, code: 'linked-folder' };
    const there = sortImages(await readdir(folder));
    if (there.length >= MAX_IMAGES) return { ok: false, code: 'too-many' };
    await hooks.checked?.();
    const files = new SafeFolder(folder, 'meetings folder');
    const path = await files.createFile((taken) => {
      const name = imageName(seconds, taken);
      if (name === undefined) throw new TooMany();
      return name;
    }, png);
    const info = await lstat(path, { bigint: true });
    const made: MadeFile = { name: basename(path), ino: info.ino, dev: info.dev };
    await hooks.made?.();
    // The folder may have been swapped for a link between the checks and the write: then the new file is not
    // where it is named, and it goes, if it is still the one made.
    if ((await checkedFolder(meetings, id)) === undefined) {
      await removeIfSame(path, made);
      return { ok: false, code: 'linked-folder' };
    }
    return { ok: true, ...made };
  } catch (error) {
    if (error instanceof TooMany) return { ok: false, code: 'too-many' };
    return { ok: false, code: refusal(error) };
  }
}

/**
 * The folder of a meeting's images goes, as one item, by `move` (the system's Trash), when it is a real folder where
 * its name says. none: there is no such folder. linked: a link has the name of `images` or of `images/<id>`, or its
 * real path is elsewhere. not-a-folder: a file (or anything but a folder) has one of those names. Neither is
 * followed or moved, so nothing outside the meetings folder
 * is ever moved. Any error while it is looked at, or of `move`, is thrown: the caller stops before anything that
 * cannot be undone.
 */
export async function trashImageFolder(
  meetings: string,
  id: string,
  move: (path: string) => Promise<void>,
): Promise<'moved' | 'none' | 'linked' | 'not-a-folder'> {
  if (!isMeetingId(id)) return 'none';
  const kind = async (path: string): Promise<'none' | 'folder' | 'linked' | 'not-a-folder'> => {
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink()) return 'linked';
      return info.isDirectory() ? 'folder' : 'not-a-folder';
    } catch (error) {
      if (isGone(error)) return 'none';
      throw error;
    }
  };
  const images = await kind(join(meetings, IMAGES_FOLDER));
  if (images !== 'folder') return images;
  const folder = imageFolderOf(meetings, id);
  const own = await kind(folder);
  if (own !== 'folder') return own;
  const [root, real] = await Promise.all([realpath(meetings), realpath(folder)]);
  if (real !== join(root, IMAGES_FOLDER, id)) return 'linked';
  await move(folder);
  return 'moved';
}

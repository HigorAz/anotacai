import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  access,
  type FileHandle,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MeetingFileError, type MeetingFileErrorCode } from './errors.ts';

/** The parts of the system that tests replace. */
export type WriterIo = {
  readFile: (path: string) => Promise<Buffer>;
  rename: (from: string, to: string) => Promise<void>;
  sleep: (ms: number) => Promise<void>;
  platform: NodeJS.Platform;
  listNames: (folder: string) => Promise<string[]>;
  sync: (file: FileHandle) => Promise<void>;
  newId: () => string;
};

export type WriteFailure =
  | MeetingFileErrorCode
  | 'folder-missing'
  | 'folder-not-writable'
  | 'not-found' // no file in the folder has this id
  | 'duplicate-id' // more than one file has it
  | 'already-exists' // create: a file has it already
  | 'not-utf8'
  | 'linked-folder' // the folder is a link
  | 'not-a-file' // a link or a folder has the name of the file
  | 'file-read-only'
  | 'changed-on-disk' // the file kept changing while it was being written
  | 'not-manual' // retitle: only a manual recording is renamed
  | 'locked' // Windows: another program kept the file open
  | 'io';

/** On a failure nothing in the folder was changed. The caller keeps the transcript in app data. */
export type WriteResult =
  | { ok: true; path: string; changed: boolean }
  | { ok: false; code: WriteFailure; path?: string; warning: string };

export class WriteError extends Error {
  readonly code: WriteFailure;
  readonly path: string | undefined;
  constructor(code: WriteFailure, warning: string, path?: string) {
    super(warning);
    this.code = code;
    this.path = path;
  }
}

// One compare and replace at a time for each file, across every SafeFolder of this process that renames through the
// same system call: the meeting files, the summaries and the speaker names each have a writer of the same folder,
// and a compare that another writer's rename follows across an await would let one of them put back over what the
// other just wrote. A writer given its own rename (a test of a process that dies mid-rename) has locks of its own.
const replacing = new WeakMap<object, Map<string, Promise<void>>>();

async function oneAtATime<T>(system: object, path: string, work: () => Promise<T>): Promise<T> {
  let locks = replacing.get(system);
  if (!locks) {
    locks = new Map();
    replacing.set(system, locks);
  }
  const key = resolve(path);
  const before = locks.get(key) ?? Promise.resolve();
  let release = () => {};
  const mine = new Promise<void>((done) => {
    release = done;
  });
  const chain = before.then(() => mine);
  locks.set(key, chain);
  await before;
  try {
    return await work();
  } finally {
    release();
    if (locks.get(key) === chain) locks.delete(key);
  }
}

/** Attempts to write over a file that changes while it is being written. */
export const MAX_ATTEMPTS = 5;
/** Waits before trying a locked file again, in milliseconds. About 3 seconds in all. */
const LOCK_WAITS = [50, 100, 200, 400, 750, 750, 750];
const LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

/** The same file under two names, as where names do not tell cases apart. */
async function sameFile(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([
    lstat(a, { bigint: true }).catch(() => undefined),
    lstat(b, { bigint: true }).catch(() => undefined),
  ]);
  return x !== undefined && y !== undefined && x.ino === y.ino && x.dev === y.dev;
}

export const isDenied = (error: unknown): boolean => ['EACCES', 'EPERM', 'EROFS'].includes(codeOf(error));
export const isGone = (error: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes(codeOf(error));
export const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException | null)?.code ?? '';

export function failureOf(error: unknown, folder: string, path?: string): WriteResult {
  const result = (code: WriteFailure, warning: string, at = path): WriteResult => ({
    ok: false,
    code,
    warning,
    ...(at === undefined ? {} : { path: at }),
  });
  if (error instanceof WriteError) return result(error.code, error.message, error.path ?? path);
  if (error instanceof MeetingFileError) return result(error.code, error.message);
  return result('io', `Could not write in ${folder}: ${codeOf(error) || 'unknown error'}.`);
}

/**
 * Replaces files in one folder without losing what another program wrote. Calls given to `run` are applied one at
 * a time.
 *
 * A file is replaced by renaming a finished copy over it. It is read again right before the rename and, if it
 * is not what the change was based on, the caller makes the change again from the new content. No system offers a
 * rename that compares first, so an edit saved in the instant between those two steps would be lost.
 */
export class SafeFolder {
  readonly folder: string;
  readonly io: WriterIo;
  readonly #label: string;
  #queue: Promise<unknown> = Promise.resolve();

  /** `label` names the folder in warnings. */
  constructor(folder: string, label: string, io: Partial<WriterIo> = {}) {
    this.folder = folder;
    this.#label = label;
    this.io = {
      readFile: (path) => readFile(path),
      rename,
      sleep: (ms) => delay(ms),
      platform: process.platform,
      listNames: (path) => readdir(path),
      sync: (file) => file.sync(),
      newId: randomUUID,
      ...io,
    };
  }

  /** `pathFor` is the file to name in a warning about an error that names none. */
  run(work: () => Promise<WriteResult>, pathFor: () => string | undefined): Promise<WriteResult> {
    const result = this.#queue.then(work).catch((e: unknown) => failureOf(e, this.folder, pathFor()));
    this.#queue = result;
    return result;
  }

  async makeFolder(): Promise<void> {
    try {
      await mkdir(this.folder, { recursive: true });
    } catch (error) {
      if (isDenied(error)) throw this.notWritable();
      throw this.#missing();
    }
  }

  async checkFolder(): Promise<void> {
    const found = await stat(this.folder).catch((error: unknown) => {
      if (['EACCES', 'EPERM'].includes(codeOf(error))) throw this.notWritable();
      return undefined;
    });
    if (!found?.isDirectory()) throw this.#missing();
  }

  #missing(): WriteError {
    return new WriteError('folder-missing', `The ${this.#label} is missing: ${this.folder}`);
  }

  notWritable(path?: string): WriteError {
    const folder = path === undefined ? this.folder : dirname(path);
    return new WriteError('folder-not-writable', `The ${this.#label} cannot be written: ${folder}`, path);
  }

  /** On Windows, repeats `work` while another program holds the file. */
  async #withRetry<T>(path: string, work: () => Promise<T>): Promise<T> {
    for (let i = 0; ; i++) {
      try {
        return await work();
      } catch (error) {
        if (this.io.platform !== 'win32' || !LOCK_CODES.has(codeOf(error))) throw error;
        const wait = LOCK_WAITS[i];
        if (wait === undefined) {
          throw new WriteError('locked', 'Another program is keeping the file open.', path);
        }
        await this.io.sleep(wait);
      }
    }
  }

  read(path: string): Promise<Buffer> {
    return this.#withRetry(path, () => this.io.readFile(path));
  }

  async readIfThere(path: string): Promise<Buffer | undefined> {
    try {
      return await this.read(path);
    } catch (error) {
      if (isGone(error)) return undefined;
      throw error;
    }
  }

  /** Makes an empty file under a free name, so no other program can take the name meanwhile. */
  async #reserve(
    nameFor: (taken: Set<string>) => string,
    mode: number | undefined,
    reserving: ((name: string) => void) | undefined,
  ): Promise<string> {
    const taken = new Set(await this.io.listNames(this.folder));
    for (;;) {
      const name = nameFor(taken);
      const path = join(this.folder, name);
      reserving?.(name);
      try {
        const file = await open(path, 'wx', mode);
        // The umask may have narrowed it. Windows has no such modes.
        const narrow = mode !== undefined && this.io.platform !== 'win32';
        await (narrow ? file.chmod(mode) : Promise.resolve()).finally(() => file.close());
        return path;
      } catch (error) {
        if (codeOf(error) === 'EEXIST') taken.add(name);
        else throw isDenied(error) ? this.notWritable(path) : error;
      }
    }
  }

  /**
   * A new file under a free name. Nothing of it is left behind when it cannot be filled. `mode`: who may read it
   * on POSIX, else as the umask leaves it. `reserving` hears each name right before an empty file is made under it,
   * so that what a crash leaves can be found again.
   */
  async createFile(
    nameFor: (taken: Set<string>) => string,
    content: Buffer,
    mode?: number,
    reserving?: (name: string) => void,
  ): Promise<string> {
    const path = await this.#reserve(nameFor, mode, reserving);
    let done = false;
    try {
      done = await this.replace(path, Buffer.alloc(0), content);
    } finally {
      if (!done) await this.#removeIfEmpty(path);
    }
    if (!done) {
      await this.checkFolder();
      throw new WriteError('changed-on-disk', 'Another program wrote the new file first.', path);
    }
    return path;
  }

  async #removeIfEmpty(path: string): Promise<void> {
    const found = await stat(path).catch(() => undefined);
    if (found?.size === 0) await rm(path, { force: true }).catch(() => {});
  }

  /**
   * Gives a file another name in its own folder, as `nameFor` picks it from the names taken there (its own left
   * out), never over another file: the new name is first made as an empty file, as `createFile` does, and the move
   * holds the lock of both names, so a `replace` of the file waits and then finds it gone and looks again. Where
   * names do not tell cases apart, a new case of its own name is the file itself. False, with nothing changed, when
   * the file no longer holds `expected`: a writer changed it, and the caller looks again.
   */
  async move(
    from: string,
    nameFor: (taken: Set<string>) => string,
    expected: Buffer,
  ): Promise<string | false> {
    const folder = dirname(from);
    const own = basename(from);
    const taken = new Set((await this.io.listNames(folder)).filter((name) => name !== own));
    for (;;) {
      const name = nameFor(taken);
      if (name === own) return from;
      const to = join(folder, name);
      let reserved = false;
      try {
        await (await open(to, 'wx')).close();
        reserved = true;
      } catch (error) {
        if (codeOf(error) !== 'EEXIST') throw isDenied(error) ? this.notWritable(to) : error;
        if (!(await sameFile(from, to))) {
          taken.add(name);
          continue;
        }
      }
      let moved = false;
      try {
        await oneAtATime(this.io.rename, from, () =>
          oneAtATime(this.io.rename, to, () =>
            this.#withRetry(from, async () => {
              const current = await this.readIfThere(from);
              if (!current?.equals(expected) || !(await this.#fileInfo(from))) return;
              // Another program wrote into the empty file in the meantime: it is theirs now.
              if (reserved && (await lstat(to).catch(() => undefined))?.size !== 0) return;
              await this.io.rename(from, to);
              moved = true;
            }),
          ),
        );
      } finally {
        if (!moved && reserved) await this.#removeIfEmpty(to);
      }
      return moved ? to : false;
    }
  }

  /** Puts `next` in place of `expected`. False, with the file untouched, when the file holds something else. */
  async replace(path: string, expected: Buffer, next: Buffer): Promise<boolean> {
    const info = await this.#fileInfo(path);
    if (!info) return false;
    await access(path, constants.W_OK).catch((error: unknown) => {
      if (codeOf(error) === 'ENOENT') return;
      throw new WriteError('file-read-only', 'The file is read-only.', path);
    });
    const temp = join(dirname(path), `.anotacai-${this.io.newId()}.tmp`);
    let file: FileHandle;
    try {
      file = await open(temp, 'wx', info.mode & 0o777);
    } catch (error) {
      if (isGone(error)) return false;
      throw isDenied(error) ? this.notWritable(path) : error;
    }
    let moved = false;
    try {
      await this.#fill(file, next, info.mode & 0o777);
      await oneAtATime(this.io.rename, path, () =>
        this.#withRetry(path, async () => {
          const current = await this.readIfThere(path);
          if (!current?.equals(expected) || !(await this.#fileInfo(path))) return;
          await this.io.rename(temp, path);
          moved = true;
        }),
      );
      return moved;
    } catch (error) {
      if (isGone(error)) return false; // the folder went away: the caller looks again
      if (isDenied(error)) throw this.notWritable(path);
      throw error;
    } finally {
      if (!moved) await rm(temp, { force: true }).catch(() => {});
    }
  }

  /** Undefined when there is no file, or a link or folder has its name. */
  async #fileInfo(path: string): Promise<{ mode: number } | undefined> {
    const info = await lstat(path).catch(() => undefined);
    return info?.isFile() ? info : undefined;
  }

  async #fill(file: FileHandle, content: Buffer, mode: number): Promise<void> {
    try {
      await file.writeFile(content);
      await file.chmod(mode); // the umask may have narrowed it
      await this.io.sync(file);
    } finally {
      await file.close();
    }
  }
}

/** Bytes that are not UTF-8 would be altered by writing them back, so such a file is refused. */
export function decode(bytes: Buffer, path: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new WriteError('not-utf8', 'The file is not UTF-8 text.', path);
  }
}

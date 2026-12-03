import {
  closeSync,
  constants,
  fsyncSync,
  ftruncateSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';

// The disk calls that can fail while recording, so a test can make one fail and run everything else for real.
export type DiskIo = {
  write(fd: number, bytes: Uint8Array, offset: number, length: number, position: number): number;
  fsync(fd: number): void;
  truncate(fd: number, length: number): void;
  open(path: string): number; // a new or emptied file, for writing
  openEnd(path: string): number; // a new file or one that is there, for reading and writing
  read(path: string): string;
  rename(from: string, to: string): void;
  link(from: string, to: string): void;
  unlink(path: string): void;
  now(): number; // milliseconds of a clock that never goes back, for limiting retries
};

export const realDisk: DiskIo = {
  write: (fd, bytes, offset, length, position) => writeSync(fd, bytes, offset, length, position),
  fsync: (fd) => fsyncSync(fd),
  truncate: (fd, length) => ftruncateSync(fd, length),
  open: (path) => openSync(path, 'w', 0o600),
  openEnd: (path) => openSync(path, constants.O_RDWR | constants.O_CREAT, 0o600),
  read: (path) => readFileSync(path, 'utf8'),
  rename: (from, to) => renameSync(from, to),
  link: (from, to) => linkSync(from, to),
  unlink: (path) => unlinkSync(path),
  now: () => performance.now(),
};

// No space left, or the user's quota is used up.
export class DiskFullError extends Error {
  readonly code: string;
  constructor(doing: string, code: string, cause: unknown) {
    super(`Disk full while ${doing} (${code}).`, { cause });
    this.name = 'DiskFullError';
    this.code = code;
  }
}

// Any other failure to write or keep the recording.
export class DiskWriteError extends Error {
  readonly code: string;
  constructor(doing: string, code: string, cause?: unknown) {
    super(`Failed while ${doing} (${code}).`, { cause });
    this.name = 'DiskWriteError';
    this.code = code;
  }
}

const FULL = new Set(['ENOSPC', 'EDQUOT']);

export function errorCode(e: unknown): string {
  const code = e instanceof Error && 'code' in e ? e.code : undefined;
  return typeof code === 'string' ? code : 'UNKNOWN';
}

export function isFull(code: string): boolean {
  return FULL.has(code);
}

// Runs a disk action and turns any failure into one of the two errors above.
export function onDisk<T>(doing: string, action: () => T): T {
  try {
    return action();
  } catch (e) {
    if (e instanceof DiskFullError || e instanceof DiskWriteError) throw e;
    const code = errorCode(e);
    throw isFull(code) ? new DiskFullError(doing, code, e) : new DiskWriteError(doing, code, e);
  }
}

// Writes every byte at a fixed position and flushes it.
export function writeAll(io: DiskIo, fd: number, bytes: Uint8Array, position: number): void {
  for (let done = 0; done < bytes.length; ) {
    const n = io.write(fd, bytes, done, bytes.length - done, position + done);
    if (n <= 0) throw new DiskWriteError('writing', 'ERR_NO_PROGRESS');
    done += n;
  }
  io.fsync(fd);
}

// The new content is complete on disk before it takes the old one's place.
export function replaceFile(io: DiskIo, path: string, text: string | Uint8Array): void {
  const temp = `${path}.tmp`;
  const fd = io.open(temp);
  try {
    writeAll(io, fd, Buffer.from(text), 0);
  } finally {
    closeSync(fd);
  }
  io.rename(temp, path);
}

// On Windows a virus scanner or an indexer can hold a file open for a moment. This runs in the app's main
// process, so nothing sleeps: the action is run again at once, and no new try starts after the limit.
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const TRIES = 5;
const LIMIT_MS = 100;

export function isBusy(e: unknown): boolean {
  return BUSY.has(errorCode(e));
}

export function retryBusy<T>(io: DiskIo, action: () => T): T {
  const started = io.now();
  for (let attempt = 1; ; attempt++) {
    try {
      return action();
    } catch (e) {
      if (attempt === TRIES || !isBusy(e) || io.now() - started >= LIMIT_MS) throw e;
    }
  }
}

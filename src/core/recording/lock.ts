import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync, statSync } from 'node:fs';
import { type DiskIo, DiskWriteError, errorCode, isBusy, isFull, retryBusy, writeAll } from './disk.ts';

export class SinkBusyError extends DiskWriteError {
  constructor() {
    super('opening a recording that is open already', 'ERR_SINK_BUSY');
    this.name = 'SinkBusyError';
  }
}

// Files open in this process, by device and file number, so another name for one file is caught too.
const openHere = new Set<string>();
// Markers this process is done with. One may stay on disk when it could not be removed.
const released = new Set<string>();

// One writer per file. `${path}.lock`, the marker, says which process writes; it is removed on release, and
// one whose process is gone is taken over. A process id used again by another program looks alive, and the
// file stays refused until that program ends. Returns the release.
//
// - A marker is written in full under a private name and then linked to its own, which only works when
//   nothing has that name. Every text written here is unique.
// - A dead text is removed only by the process that holds the claim on it: a file named after that text, made
//   like a marker. The holder reads the text again before removing it. Nobody else may remove it, and the
//   process that wrote it is gone, so it cannot have become another one in between.
// - A claim whose process is gone is a dead text itself and is removed the same way.
// So a live marker is never removed or moved by anyone but its owner. One exception, only where the file
// system has no hard links: a writer stopped for 2 seconds between creating its marker and filling it.
export function lockFile(path: string, identity: string, io: DiskIo): () => void {
  if (openHere.has(identity)) throw new SinkBusyError();
  const marker = `${path}.lock`;
  const own = `${marker}.${randomUUID()}`;
  const text = `${process.pid} ${randomUUID()}`;
  try {
    writePrivate(io, own, text);
    const me = { io, marker, own, text };
    if (!place(me, marker)) {
      removeDead(me, marker, 0);
      if (!place(me, marker)) throw new SinkBusyError();
    }
  } catch (e) {
    released.add(text); // a marker or claim of this attempt that stayed on disk must not stop the next one here
    throw e;
  } finally {
    removeQuietly(io, own);
  }
  openHere.add(identity);
  return () => {
    openHere.delete(identity);
    released.add(text);
    try {
      if (retryBusy(io, () => io.read(marker)) === text) removeQuietly(io, marker);
    } catch {
      // Left behind. This process may take it over, and so may others once it is gone.
    }
  };
}

// Where a claim on a dead text is kept, next to the marker.
export function claimPath(marker: string, deadText: string): string {
  return `${marker}.${createHash('sha256').update(deadText).digest('hex').slice(0, 32)}`;
}

type Me = { io: DiskIo; marker: string; own: string; text: string };

const MAX_DEPTH = 16; // claims left by processes that died one after the other
const YOUNG_MS = 2000;

// Gives the private file a second name, unless something has that name already.
function place({ io, own, text }: Me, name: string): boolean {
  try {
    retryBusy(io, () => io.link(own, name));
    return true;
  } catch (e) {
    const code = errorCode(e);
    if (code === 'EEXIST') return false;
    if (isFull(code)) throw e;
    if (canLink(io, own)) throw new SinkBusyError(); // only that name is in use
  }
  return createExclusive(io, name, text);
}

// Asked with a name nobody else uses.
function canLink(io: DiskIo, own: string): boolean {
  try {
    io.link(own, `${own}.probe`);
  } catch {
    return false;
  }
  removeQuietly(io, `${own}.probe`);
  return true;
}

// For file systems without hard links. Here a file can be seen before its text is in it, and for that
// reason a young one without a usable text is never taken for dead.
function createExclusive(io: DiskIo, name: string, text: string): boolean {
  let fd: number;
  try {
    fd = retryBusy(io, () => openSync(name, 'wx', 0o600));
  } catch (e) {
    if (errorCode(e) === 'EEXIST') return false;
    if (isBusy(e)) throw new SinkBusyError();
    throw e;
  }
  try {
    writeAll(io, fd, Buffer.from(text), 0);
  } catch (e) {
    removeQuietly(io, name);
    throw e;
  } finally {
    closeSync(fd);
  }
  return true;
}

// Removes what is at `path` when its process is gone. Returns when nothing is there any more; throws
// SinkBusyError when it is someone's, or someone else is removing it.
function removeDead(me: Me, path: string, depth: number): void {
  const { io } = me;
  const text = readText(io, path);
  if (text === undefined) return;
  if (depth === MAX_DEPTH || !isDead(me, path, text)) throw new SinkBusyError();
  const claim = claimPath(me.marker, text);
  if (!place(me, claim)) {
    removeDead(me, claim, depth + 1);
    if (!place(me, claim)) throw new SinkBusyError();
  }
  try {
    if (readText(io, path) !== text) throw new SinkBusyError();
    remove(io, path);
  } finally {
    removeQuietly(io, claim);
  }
}

// Undefined when there is nothing at that name.
function readText(io: DiskIo, path: string): string | undefined {
  try {
    return retryBusy(io, () => io.read(path));
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return undefined;
    if (isBusy(e)) throw new SinkBusyError();
    throw e;
  }
}

function remove(io: DiskIo, path: string): void {
  try {
    retryBusy(io, () => io.unlink(path));
  } catch (e) {
    if (isBusy(e)) throw new SinkBusyError();
    throw e;
  }
}

function removeQuietly(io: DiskIo, path: string): void {
  try {
    retryBusy(io, () => io.unlink(path));
  } catch {
    // not there, or left behind
  }
}

function isDead({ own }: Me, path: string, text: string): boolean {
  if (released.has(text)) return true;
  const pid = /^(\d+) \S+$/.exec(text)?.[1];
  if (pid !== undefined) return !isAlive(Number(pid));
  // The private file was written just now, so its date is the file system's own idea of now.
  const seen = statSync(path, { throwIfNoEntry: false });
  return seen !== undefined && Math.abs(statSync(own).mtimeMs - seen.mtimeMs) >= YOUNG_MS;
}

function isAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0); // asks, sends nothing
    return true;
  } catch (e) {
    return errorCode(e) === 'EPERM'; // it exists, but belongs to someone else
  }
}

function writePrivate(io: DiskIo, path: string, text: string): void {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeAll(io, fd, Buffer.from(text), 0);
  } finally {
    closeSync(fd);
  }
}

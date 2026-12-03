import {
  closeSync,
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import type { SessionMeta } from '../../shared/types.ts';
import {
  type DiskIo,
  DiskWriteError,
  errorCode,
  onDisk,
  realDisk,
  replaceFile,
  retryBusy,
  writeAll,
} from './disk.ts';
import {
  acquireManifest,
  CHANNEL_FILES,
  type Change,
  type FoundSession,
  factsFromFolder,
  MANIFEST,
  readManifest,
  writeManifest,
} from './manifest.ts';

export type { FoundSession } from './manifest.ts';

// One folder per recording: me.pcm and others.pcm (raw 16-bit little-endian samples), session.json,
// gaps.jsonl (gaps.ts) and, while the session is held, held.

// There while a session is held: a rule came to forbid it while it ran, so nothing is made of it or deleted
// until the owner says so. A file of its own, since a manifest can be lost. That it is there is what counts.
export const HELD = 'held';

export class SessionExistsError extends DiskWriteError {
  constructor(cause: unknown) {
    super('creating a session that already exists', 'EEXIST', cause);
    this.name = 'SessionExistsError';
  }
}

// Makes `${root}/${meta.sessionId}`. meta.dir is ignored; the new path is returned. When the manifest cannot
// be written, the new folder is removed again if possible.
export function createSessionDir(root: string, meta: SessionMeta, io: DiskIo = realDisk): string {
  if (!isSafeName(meta.sessionId)) throw new RangeError('The session id is not a safe folder name.');
  const dir = join(root, meta.sessionId);
  return onDisk('creating the session', () => {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    try {
      mkdirSync(dir, { mode: 0o700 });
    } catch (e) {
      if (errorCode(e) === 'EEXIST') throw new SessionExistsError(e);
      throw e;
    }
    const { dir: _ignored, ...facts } = meta;
    try {
      retryBusy(io, () => writeManifest(dir, { ...facts, samples: { me: 0, others: 0 } }, io));
    } catch (e) {
      removeEmptySession(dir);
      throw e;
    }
    return dir;
  });
}

// The sessions to recover. Sessions whose manifest is missing or damaged are returned too, with
// manifestUnreadable set and a start time in timeZone (the machine's when not given). Held ones are not.
export function findUnfinishedSessions(root: string, timeZone?: string): FoundSession[] {
  return scanSessions(root, realDisk, timeZone).sessions.filter((s) => !s.finished && !s.held);
}

// The sessions that wait for the owner, finished or not.
export function findHeldSessions(root: string, timeZone?: string): FoundSession[] {
  return scanSessions(root, realDisk, timeZone).sessions.filter((s) => s.held);
}

export function holdSession(dir: string, io: DiskIo = realDisk): void {
  onDisk('holding the session', () => {
    const fd = retryBusy(io, () => io.open(join(dir, HELD)));
    try {
      writeAll(io, fd, Buffer.from('The owner decides whether to keep this recording.\n'), 0);
    } finally {
      closeSync(fd);
    }
  });
}

// The owner keeps it: from here on it is a session like any other.
export function releaseSession(dir: string, io: DiskIo = realDisk): void {
  onDisk('releasing the session', () => {
    if (isHeld(dir)) retryBusy(io, () => io.unlink(join(dir, HELD)));
  });
}

// What a recording leaves that holds what was said: the audio, the WAV copies, the journals and the voices.
// Removed when the owner deletes a held session (and first when a recording is deleted, eraseSession); the manifest, the front, the gaps, the live window's notes and a
// meeting kept in app data (meeting.md, which can hold the owner's only copy of their notes) stay.
const SPOKEN =
  /^(?:me\.pcm|others\.pcm|.*\.wav|.*\.tmp|transcript\.jsonl|previous\.jsonl|speakers\.json|live-voices\.jsonl|call-window\.jsonl)$/;
const SPOKEN_DIRS = ['redo'];

/** What was said goes from a session's folder (SPOKEN): the one rule of the held delete and of a deleted recording. */
export function removeSpoken(dir: string): void {
  for (const name of readdirSync(dir)) {
    if (SPOKEN.test(name)) rmSync(join(dir, name), { force: true });
    else if (SPOKEN_DIRS.includes(name)) rmSync(join(dir, name), { recursive: true, force: true });
  }
}

// The owner deletes a held session: marked done first, so that nothing is made of it whatever happens next, then
// what was said goes, and the hold last. A crash in the middle leaves it held, to be decided again.
export function discardHeldSession(dir: string, io: DiskIo = realDisk): void {
  markSession(dir, { finished: true, transcribed: true }, io);
  onDisk('deleting the held session', () => removeSpoken(dir));
  releaseSession(dir, io);
}

// There once the owner deleted a recording (deleteRecording.ts): the folder keeps this file and nothing else, so
// that no writer, catch-up, recovery or list of this or a later run takes it for a session again, and a second
// delete of it is refused. A file of its own, written before anything is removed.
export const DELETED = 'deleted';

/**
 * The marker is there. Only a marker that is really there counts: a passing error of the disk while it is looked at
 * never stops a writer, a catch-up or a recovery of a recording that is not deleted (deletedOrUnsure is the
 * question a delete asks before it starts).
 */
export function isDeleted(dir: string): boolean {
  try {
    lstatSync(join(dir, DELETED));
    return true;
  } catch {
    return false;
  }
}

/** For the decision whether a delete may start, which refuses on doubt: anything but a clear no is a yes. */
export function deletedOrUnsure(dir: string): boolean {
  try {
    lstatSync(join(dir, DELETED));
    return true;
  } catch (e) {
    return errorCode(e) !== 'ENOENT';
  }
}

// There from the moment the owner confirmed a delete until it is done (deleteRecording.ts), written before the first
// move to the Trash and taken away if that move fails: while it is there the session is no session for any scan,
// and a retry in this run or the next launch finishes the delete. What it holds: the meetings folder at the
// confirmation, and what became of the meeting file (pending: not moved yet; trashed: in the Trash; absent: there
// was none).
export const DELETING = 'deleting.json';
// unknown: an intent that is there and cannot be read; it is never written.
export type DeleteIntent = { meetings: string; file: 'pending' | 'trashed' | 'absent' | 'unknown' };

/** The intent of a delete, if one is there. One that is there and cannot be read or parsed is unknown, of no folder. */
export function readIntent(dir: string): DeleteIntent | undefined {
  let text: string;
  try {
    text = readFileSync(join(dir, DELETING), 'utf8');
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return undefined;
    return { meetings: '', file: 'unknown' };
  }
  try {
    const { meetings, file } = JSON.parse(text) as Record<string, unknown>;
    if (typeof meetings !== 'string' || !['pending', 'trashed', 'absent'].includes(file as string))
      return { meetings: '', file: 'unknown' };
    return { meetings, file: file as DeleteIntent['file'] };
  } catch {
    return { meetings: '', file: 'unknown' };
  }
}

export function writeIntent(dir: string, intent: DeleteIntent, io: DiskIo = realDisk): void {
  onDisk('noting the delete', () => replaceFile(io, join(dir, DELETING), JSON.stringify(intent)));
}

export function removeIntent(dir: string): void {
  onDisk('forgetting the delete', () => rmSync(join(dir, DELETING), { force: true }));
}

/** The session folders under root whose delete was confirmed and is not done (an intent, no marker). */
export function pendingDeletes(root: string): string[] {
  return entriesOf(root)
    .filter((e) => e.isDirectory())
    .map((e) => join(root, e.name))
    .filter((dir) => existsSync(join(dir, DELETING)) && !existsSync(join(dir, DELETED)));
}

/**
 * The part of a delete that cannot be undone: the marker first, then what was said by the rule of the held delete
 * (removeSpoken), then everything else the folder holds (its manifest, the front, the gaps, a meeting and notes kept
 * in app data, the voices' note). A link in the folder is removed as a name; what it points at is never touched.
 * A crash in the middle leaves the marker: finishErasing ends it at the next launch.
 */
export function eraseSession(dir: string, io: DiskIo = realDisk): void {
  onDisk('deleting the recording', () => {
    const info = lstatSync(dir);
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('not a session folder');
  });
  if (!isDeleted(dir)) {
    onDisk('marking the recording deleted', () => {
      const fd = retryBusy(io, () => io.open(join(dir, DELETED)));
      try {
        writeAll(io, fd, Buffer.from('The owner deleted this recording.\n'), 0);
      } finally {
        closeSync(fd);
      }
    });
  }
  onDisk('deleting the recording', () => {
    removeSpoken(dir);
    for (const name of readdirSync(dir))
      if (name !== DELETED) rmSync(join(dir, name), { recursive: true, force: true });
  });
}

/** At launch: the folders a crash left in the middle of a delete are emptied. Their count. */
export function finishErasing(root: string): number {
  let done = 0;
  for (const entry of entriesOf(root)) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    try {
      if (!existsSync(join(dir, DELETED)) || readdirSync(dir).length === 1) continue;
      eraseSession(dir);
      done++;
    } catch {
      // tried again at the next launch; nothing reads the folder meanwhile (scanSessions)
    }
  }
  return done;
}

// There once the owner kept a held session (heldService.ts Keep): its meeting is then summarized only on a click
// and is in the digest and briefs, even while the never-record rule that held it still matches.
export const OWNER_KEPT = 'kept';

export function markOwnerKept(dir: string, io: DiskIo = realDisk): void {
  onDisk('keeping the session', () => {
    const fd = retryBusy(io, () => io.open(join(dir, OWNER_KEPT)));
    try {
      writeAll(io, fd, Buffer.from('The owner kept this recording after a never-record rule held it.\n'), 0);
    } finally {
      closeSync(fd);
    }
  });
}

// Only a clear yes: a session that cannot be read was not kept.
export function isOwnerKept(dir: string): boolean {
  try {
    lstatSync(join(dir, OWNER_KEPT));
    return true;
  } catch {
    return false;
  }
}

// Anything but a clear no is a yes.
export function isHeld(dir: string): boolean {
  try {
    lstatSync(join(dir, HELD));
    return true;
  } catch (e) {
    return errorCode(e) !== 'ENOENT';
  }
}

// Every session under root, and the folders that are none. Those are left alone.
export function scanSessions(
  root: string,
  io: DiskIo = realDisk,
  timeZone?: string,
): { sessions: FoundSession[]; skipped: { path: string; reason: string }[] } {
  const sessions: FoundSession[] = [];
  const skipped: { path: string; reason: string }[] = [];
  for (const entry of entriesOf(root)) {
    if (!entry.isDirectory()) continue;
    const dir = join(root, entry.name);
    if (isDeleted(dir) || existsSync(join(dir, DELETING))) {
      skipped.push({ path: dir, reason: 'The owner deleted this recording.' });
      continue;
    }
    const known = factsFromManifest(dir, io);
    const held = isHeld(dir) ? ({ held: true } as const) : {};
    if (known) sessions.push({ ...known, dir, ...held });
    else if ([MANIFEST, ...Object.values(CHANNEL_FILES)].some((f) => existsSync(join(dir, f))))
      sessions.push({ ...factsFromFolder(dir, timeZone), dir, ...held });
    else skipped.push({ path: dir, reason: 'The folder holds no manifest and no audio.' });
  }
  return { sessions, skipped };
}

// Throws when the change could not be written. While a sink of that session is open in this process, the
// change is kept all the same and goes out with its next chunk.
export function markSession(dir: string, change: Change, io: DiskIo = realDisk): void {
  // A deleted recording's folder keeps its marker alone: a mark would make a manifest of it again.
  if (existsSync(join(dir, DELETED))) return;
  const { store, release } = acquireManifest(dir);
  try {
    store.change(change);
    const failed = store.flush(io);
    if (failed)
      onDisk('updating the session', () => {
        throw failed.error;
      });
  } finally {
    release();
  }
}

function factsFromManifest(dir: string, io: DiskIo): Omit<FoundSession, 'dir' | 'held'> | undefined {
  try {
    const m = retryBusy(io, () => readManifest(dir, io));
    if (!m) return undefined;
    const { samples: _counts, ...facts } = m;
    return facts;
  } catch {
    return undefined;
  }
}

function removeEmptySession(dir: string): void {
  try {
    rmSync(join(dir, `${MANIFEST}.tmp`), { force: true });
    rmdirSync(dir); // refuses a folder that holds anything
  } catch {
    // the folder stays; it holds no audio
  }
}

function entriesOf(root: string): Dirent[] {
  try {
    return readdirSync(root, { withFileTypes: true });
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return [];
    throw e;
  }
}

// Safe on both systems: no separators, no dots, none of Windows' device names.
/** Whether a session id can be the name of its folder. */
export function isSafeName(name: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(name) && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(name)
  );
}

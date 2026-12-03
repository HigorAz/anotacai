import { closeSync, fstatSync, openSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Channel, Phrase } from '../../shared/types.ts';
import { JOURNAL } from '../stt/journal.ts';
import { parsePhrase, toSamples } from '../stt/protocol.ts';
import { FRAME, TUNING } from '../stt/segmenter.ts';
import { type DiskIo, errorCode, onDisk, realDisk, replaceFile, retryBusy } from './disk.ts';
import { lockFile, SinkBusyError } from './lock.ts';
import { CHANNEL_FILES, MANIFEST } from './manifest.ts';
import { planRecovery } from './recovery.ts';
import { type FoundSession, markSession, scanSessions } from './sessionDir.ts';

// Ends what a crash or a force quit left recording, at the next launch, so that it is a finished session like
// one that was stopped: the audio as planRecovery says (ruling B), the journal without phrases of audio that is
// gone, the gaps as they were, and the manifest marked finished. The transcription and the meeting file come
// after, by the catch-up of finished sessions, so they take the same way as a session that was stopped.
//
// Each step can be done again: a crash in the middle of a recovery is recovered the same way at the launch after.
// While it works on a session it holds the lock of both channel files, so a session that is written now (by this
// process or another one) is left alone. Leftover files of those locks, and of replaced files, are removed then.
// Nothing of the audio that is kept is ever changed.

export type Recovered = {
  sessionId: string;
  dir: string;
  /** Held sessions are finalized and kept; nothing is made of them. */
  held: boolean;
  /** busy: it is being written now. failed: the disk refused; code says why, and it is tried at the next launch. */
  outcome: 'finalized' | 'busy' | 'failed';
  code?: string;
};

const CHANNELS: readonly Channel[] = ['me', 'others'];

/** Finalizes one unfinished session. Throws SinkBusyError when it is written now, or a disk error. */
export function finalizeSession(
  dir: string,
  io: DiskIo = realDisk,
): { usableSamples: Record<Channel, number> } {
  const releases: (() => void)[] = [];
  try {
    for (const channel of CHANNELS) releases.push(lock(join(dir, CHANNEL_FILES[channel]), io));
    // A file replaced while the process died: the old one is still in its place.
    for (const name of [`${MANIFEST}.tmp`, `${JOURNAL}.tmp`]) rmSync(join(dir, name), { force: true });
    const { usableSamples } = planRecovery({ dir } as FoundSession);
    const trimmed = CHANNELS.filter((c) => samplesIn(join(dir, CHANNEL_FILES[c])) > usableSamples[c]);
    // The journal first: once a file is trimmed, nothing shows any more that it was.
    dropLostPhrases(dir, usableSamples, trimmed, io);
    for (const channel of CHANNELS) trim(join(dir, CHANNEL_FILES[channel]), usableSamples[channel], io);
    markSession(dir, { finished: true }, io);
    removeLockLeftovers(dir);
    return { usableSamples };
  } finally {
    for (const release of releases.reverse()) release();
  }
}

/** Every unfinished session under root that is not open now, held ones too, in the order they are found. */
export function recoverSessions(
  root: string,
  { open, timeZone }: { open: ReadonlySet<string>; timeZone?: string },
  io: DiskIo = realDisk,
): Recovered[] {
  const found = scanSessions(root, io, timeZone).sessions.filter(
    (s) => !s.finished && !open.has(s.sessionId),
  );
  return found.map((s) => {
    const facts = { sessionId: s.sessionId, dir: s.dir, held: s.held === true };
    try {
      finalizeSession(s.dir, io);
      return { ...facts, outcome: 'finalized' as const };
    } catch (e) {
      if (e instanceof SinkBusyError) return { ...facts, outcome: 'busy' as const };
      return { ...facts, outcome: 'failed' as const, code: errorCode(e) };
    }
  });
}

/**
 * The lock leftovers of a process that died, from every session folder under root that nobody writes now, finished
 * ones too. Returns how many folders had some.
 */
export function cleanLocks(
  root: string,
  { open }: { open: ReadonlySet<string> },
  io: DiskIo = realDisk,
): number {
  let cleaned = 0;
  for (const s of scanSessions(root, io).sessions) {
    if (open.has(s.sessionId)) continue;
    const before = readdirSync(s.dir).filter((n) => n.includes('.pcm.lock')).length;
    if (before === 0) continue;
    const releases: (() => void)[] = [];
    try {
      for (const channel of CHANNELS) releases.push(lock(join(s.dir, CHANNEL_FILES[channel]), io));
      removeLockLeftovers(s.dir);
    } catch {
      continue; // someone writes it, or the disk refused: left for the next launch
    } finally {
      for (const release of releases.reverse()) release();
    }
    if (readdirSync(s.dir).filter((n) => n.includes('.pcm.lock')).length < before) cleaned++;
  }
  return cleaned;
}

function lock(path: string, io: DiskIo): () => void {
  // By device and file number, as the sink does, so another name for the file is caught in this process too.
  const seen = statSync(path, { bigint: true, throwIfNoEntry: false });
  return lockFile(path, seen ? `${seen.dev}:${seen.ino}` : `none:${path}`, io);
}

// Whole samples, and no more than recovery keeps. A file that is not there stays so.
function trim(path: string, samples: number, io: DiskIo): void {
  onDisk('recovering the recording', () => {
    let fd: number;
    try {
      fd = retryBusy(io, () => openSync(path, 'r+'));
    } catch (e) {
      if (errorCode(e) === 'ENOENT') return;
      throw e;
    }
    try {
      if (fstatSync(fd).size > samples * 2) {
        retryBusy(io, () => io.truncate(fd, samples * 2));
        io.fsync(fd);
      }
    } finally {
      closeSync(fd);
    }
  });
}

// Where a phrase of a channel that was trimmed ends was decided with audio that may be gone now: its silence after
// it, or for a long one the stretch before its cap. Such a phrase would end otherwise in what is left, so it leaves
// the journal and is made again from the audio. One that ends this far before the end of what is kept was decided
// with kept audio only. Phrases of a channel that was not trimmed stay; so does anything that does not need
// changing: when no phrase goes, the journal is not touched.
const DECIDED_WITHIN = TUNING.lookBack + TUNING.silence + FRAME;

function dropLostPhrases(dir: string, usable: Record<Channel, number>, trimmed: Channel[], io: DiskIo): void {
  if (trimmed.length === 0) return;
  const path = join(dir, JOURNAL);
  let text: string;
  try {
    text = retryBusy(io, () => io.read(path));
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return;
    throw e;
  }
  const phrases = text.split('\n').flatMap((line) => {
    const p = phraseIn(line);
    return p ? [p] : [];
  });
  const lost = (p: Phrase) =>
    trimmed.includes(p.channel) && toSamples(p.end) > usable[p.channel] - DECIDED_WITHIN;
  const kept = phrases.filter((p) => !lost(p));
  if (kept.length === phrases.length) return;
  onDisk('recovering the transcript', () =>
    replaceFile(io, path, kept.map((p) => `${JSON.stringify(p)}\n`).join('')),
  );
}

function samplesIn(path: string): number {
  const seen = statSync(path, { throwIfNoEntry: false });
  return seen?.isFile() ? Math.floor(seen.size / 2) : 0;
}

function phraseIn(line: string): Phrase | undefined {
  try {
    return parsePhrase(JSON.parse(line));
  } catch {
    return undefined;
  }
}

// What the locks of a process that died leave beside a channel file: private files and claims (lock.ts). Only
// while this process holds both locks, so nobody else is using them.
function removeLockLeftovers(dir: string): void {
  const leftover = new RegExp(
    `^(${Object.values(CHANNEL_FILES).join('|').replaceAll('.', '\\.')})\\.lock\\.`,
  );
  for (const name of readdirSync(dir)) {
    if (leftover.test(name)) rmSync(join(dir, name), { force: true });
  }
}

import { readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { removeCreateLeftovers, reservedNames } from '../../core/meetingFile/leftovers.ts';
import { type DiskIo, realDisk, replaceFile } from '../../core/recording/disk.ts';
import { cleanLocks, type Recovered, recoverSessions } from '../../core/recording/recover.ts';
import { type ClockSeen, expiredAudio, type KeepDays, seeClock } from '../../core/recording/retention.ts';
import { scanSessions } from '../../core/recording/sessionDir.ts';

// Crash recovery at launch (core/recording/recover.ts), with what the owner sees of it: one line in the tray while a
// recovered session waits for its transcript, and one notice in a run when a session could not be recovered. The
// transcript and the meeting file come from the catch-up of finished sessions, which reports back through ended().
// Nothing here imports Electron. Logs and notices hold codes and counts only, never a title or a path.

export const RECOVERING_LINE = 'Recovering a recording that was cut off...';
export const NOT_RECOVERED =
  'A recording that was cut off could not be recovered yet. Its audio is kept in Anotaçaí, which tries again at the next launch.';

export type RecoveryDeps = {
  root: string; // the sessions folder in app data
  /** Sessions this process records or finishes now: never recovered. */
  openSessions(): readonly string[];
  /** The meetings folder, for what a crash left there while a file was being made. */
  meetingsFolder?(): string;
  /** The daily and briefs folders, where a crash may leave a hidden copy of a write too. */
  otherFolders?(): string[];
  notify(text: string): void;
  /** The tray line came or went. */
  changed(): void;
  log(line: string): void;
  timeZone?: string;
  io?: DiskIo;
};

export function createRecovery(deps: RecoveryDeps) {
  const pending = new Set<string>(); // finalized, waiting for the transcript and the meeting file
  let told = false;

  const tell = () => {
    if (told) return;
    told = true;
    deps.notify(NOT_RECOVERED);
  };

  return {
    /** At launch, before the catch-up. Held sessions are finalized only; busy ones are someone's now. */
    run(): Recovered[] {
      // First: nothing writes in the meetings folder yet.
      if (deps.meetingsFolder) {
        try {
          const dirs = scanSessions(deps.root).sessions.map((s) => s.dir);
          const removed = removeCreateLeftovers(deps.meetingsFolder(), reservedNames(dirs));
          if (removed > 0) deps.log(`recovery: ${removed} leftovers of a meeting file removed`);
        } catch {
          deps.log('recovery: the meetings folder could not be cleaned');
        }
      }
      for (const folder of deps.otherFolders?.() ?? []) {
        try {
          const removed = removeCreateLeftovers(folder, []);
          if (removed > 0) deps.log(`recovery: ${removed} leftovers of a write removed`);
        } catch {
          deps.log('recovery: a folder could not be cleaned');
        }
      }
      let found: Recovered[];
      try {
        found = recoverSessions(
          deps.root,
          {
            open: new Set(deps.openSessions()),
            ...(deps.timeZone !== undefined && { timeZone: deps.timeZone }),
          },
          deps.io,
        );
      } catch {
        deps.log('recovery: the sessions could not be read');
        tell();
        return [];
      }
      for (const r of found) {
        if (r.outcome === 'finalized' && !r.held) pending.add(r.sessionId);
        if (r.outcome === 'failed') deps.log(`recovery: failed ${r.code ?? ''}`);
      }
      try {
        const cleaned = cleanLocks(deps.root, { open: new Set(deps.openSessions()) }, deps.io);
        if (cleaned > 0) deps.log(`recovery: lock leftovers removed in ${cleaned}`);
      } catch {
        deps.log('recovery: lock leftovers could not be removed');
      }
      const count = (o: Recovered['outcome']) => found.filter((r) => r.outcome === o).length;
      if (found.length > 0)
        deps.log(
          `recovery: ${count('finalized')} finalized, ${count('busy')} busy, ${count('failed')} failed`,
        );
      if (count('failed') > 0) tell();
      if (pending.size > 0) deps.changed();
      return found;
    },
    /** The catch-up of a session is over. */
    ended(sessionId: string, ok: boolean): void {
      if (!pending.delete(sessionId)) return;
      if (!ok) tell();
      deps.changed();
    },
    line: (): string | undefined => (pending.size > 0 ? RECOVERING_LINE : undefined),
  };
}

/**
 * Deletes the audio that retention lets go (core/recording/retention.ts): only of sessions whose transcript is on
 * disk, never of held, unfinished, untranscribed or open ones. The clock it saw is kept in clockFile between runs.
 * Returns the folders whose audio went; the manifest, the journal and the meeting file stay.
 */
export function sweepAudio(options: {
  root: string;
  clockFile: string;
  now: Date;
  keepDays: KeepDays;
  open: readonly string[];
}): string[] {
  const { root, clockFile, now, keepDays, open } = options;
  let before: ClockSeen | undefined;
  try {
    const seen = JSON.parse(readFileSync(clockFile, 'utf8')) as ClockSeen;
    if (Number.isFinite(seen.seenAt) && Number.isFinite(seen.trustedFrom)) before = seen;
  } catch {
    // never seen, or unreadable: seen now for the first time
  }
  const clock = seeClock(before, now);
  try {
    replaceFile(realDisk, clockFile, JSON.stringify(clock));
  } catch {
    return []; // a clock that is not kept would be trusted again too soon
  }
  const sessions = scanSessions(root).sessions;
  const expired = expiredAudio(sessions, now, keepDays, {
    open: new Set(open),
    fileTime: newestAudio,
    clock,
  });
  const gone: string[] = [];
  for (const dir of expired) {
    try {
      for (const name of readdirSync(dir)) if (AUDIO.test(name)) rmSync(join(dir, name), { force: true });
      gone.push(dir);
    } catch {
      // tried again at the next sweep
    }
  }
  return gone;
}

// With what a cut copy leaves (a WAV being written, as for the diarization).
const AUDIO = /^(me|others)\.pcm$|\.wav$|\.tmp$/;

function newestAudio(dir: string): number | undefined {
  const times = readdirSync(dir)
    .filter((n) => AUDIO.test(n))
    .map((n) => statSync(join(dir, n)).mtimeMs);
  return times.length === 0 ? undefined : Math.max(...times);
}

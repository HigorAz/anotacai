import type { SessionMeta } from '../../shared/types.ts';

// Which recordings' audio may go. Nothing is deleted here: the result is the folders (SessionMeta.dir) whose
// audio the caller may delete, in the order given.
//
// Never listed, whatever the setting: a session that is unfinished, untranscribed, held or open now, and every
// session when the setting is 'forever' or not a usable one. A held session waits for the owner at any age.
//
// A number of days counts from the later of the session's start and its audio's own file time, so audio is
// only listed when both say it is old. A time that cannot be read counts as new.
//
// A wrong clock: file times do not help against a clock set forwards by years, since then everything is old
// by both. So the caller also keeps, across runs of the app, when it last looked at the clock (seeClock). A
// clock that jumped more than 2 days forwards or went back, and one never seen before, is believed only
// when it still says so 24 hours later; until then no session is listed by age. After a long time with the
// app closed that means one day more of keeping. A clock that stays wrong for a day is believed.
// 'delete-after-transcript' looks at no time.

export type KeepDays = number | 'forever' | 'delete-after-transcript';
// Milliseconds. Kept by the caller between calls and between runs.
export type ClockSeen = { seenAt: number; trustedFrom: number };
export type RetentionFacts = {
  open: ReadonlySet<string>; // ids of the sessions that record or are being finished now
  fileTime: (dir: string) => number | undefined; // the newest modification time of the audio in a folder
  clock: ClockSeen; // what seeClock gave for this now, or shortly before
};

const DAY = 86_400_000;
const MAX_JUMP = 2 * DAY; // below any number of days audio is kept by default

export function expiredAudio(
  sessions: readonly (SessionMeta & { held?: boolean })[],
  now: Date,
  keepDays: KeepDays,
  { open, fileTime, clock }: RetentionFacts,
): string[] {
  const done = sessions.filter(
    (s) => s.finished && s.transcribed && !s.held && !open.has(s.sessionId) && s.dir !== '',
  );
  if (keepDays === 'delete-after-transcript') return done.map((s) => s.dir);
  if (typeof keepDays !== 'number' || !(keepDays >= 0)) return [];
  const at = now.getTime();
  if (!runsOn(clock, at) || !(at >= clock.trustedFrom)) return [];
  return done
    .filter(
      (s) => at - Date.parse(s.startedAt) > keepDays * DAY && at - timeOf(s.dir, fileTime) > keepDays * DAY,
    )
    .map((s) => s.dir);
}

// Call before each expiredAudio and keep the result.
export function seeClock(before: ClockSeen | undefined, now: Date): ClockSeen {
  const at = now.getTime();
  const trusted = before !== undefined && runsOn(before, at) && Number.isFinite(before.trustedFrom);
  return { seenAt: at, trustedFrom: trusted ? before.trustedFrom : at + DAY };
}

function runsOn(clock: ClockSeen, at: number): boolean {
  const passed = at - clock.seenAt;
  return passed >= 0 && passed <= MAX_JUMP;
}

function timeOf(dir: string, fileTime: RetentionFacts['fileTime']): number {
  try {
    return fileTime(dir) ?? Number.NaN;
  } catch {
    return Number.NaN;
  }
}

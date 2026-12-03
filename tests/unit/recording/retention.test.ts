import { describe, expect, test } from 'vitest';
import {
  type ClockSeen,
  expiredAudio,
  type KeepDays,
  type RetentionFacts,
  seeClock,
} from '../../../src/core/recording/retention.ts';
import type { SessionMeta } from '../../../src/shared/types.ts';
import { meta } from './helpers.ts';

const DAY = 86_400_000;
const NOW = new Date('2026-11-24T18:00:00Z');
const YEARS = new Date('2031-11-24T18:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY).toISOString();
const STEADY: ClockSeen = { seenAt: NOW.getTime() - DAY, trustedFrom: 0 };

const session = (id: string, days: number, over: Partial<SessionMeta> = {}): SessionMeta =>
  meta({
    sessionId: id,
    dir: `/audio/${id}`,
    startedAt: daysAgo(days),
    finished: true,
    transcribed: true,
    ...over,
  });

// Files are as old as their sessions unless said otherwise.
function facts(sessions: SessionMeta[], over: Partial<RetentionFacts> = {}): RetentionFacts {
  const times = new Map(sessions.map((s) => [s.dir, Date.parse(s.startedAt)]));
  return { open: new Set(), fileTime: (dir) => times.get(dir), clock: STEADY, ...over };
}

const run = (
  sessions: SessionMeta[],
  keep: KeepDays,
  over: Partial<RetentionFacts> = {},
  now = NOW,
): string[] => expiredAudio(sessions, now, keep, facts(sessions, over));

describe('which sessions', () => {
  test('7 day retention lists only older finished sessions', () => {
    const sessions = [
      session('old', 8),
      session('just-over', 7.001),
      session('exact', 7),
      session('young', 6.9),
      session('old-unfinished', 30, { finished: false }),
      session('future', -3),
    ];
    expect(run(sessions, 7)).toEqual(['/audio/old', '/audio/just-over']);
  });

  test('never deletes audio of an untranscribed session', () => {
    const sessions = [session('a', 400, { transcribed: false }), session('b', 400, { finished: false })];
    for (const keep of [0, 1, 7, 'delete-after-transcript'] as const) expect(run(sessions, keep)).toEqual([]);
  });

  test('never the session that is open', () => {
    const sessions = [session('a', 30), session('b', 30)];
    for (const keep of [7, 'delete-after-transcript'] as const)
      expect(run(sessions, keep, { open: new Set(['a']) })).toEqual(['/audio/b']);
  });

  test('forever keeps everything', () => {
    expect(run([session('a', 4000)], 'forever')).toEqual([]);
  });

  test('delete-after-transcript lists every transcribed session, however new', () => {
    const sessions = [session('a', 0.01), session('b', 0.01, { transcribed: false })];
    expect(run(sessions, 'delete-after-transcript')).toEqual(['/audio/a']);
  });

  test('0 days is at once, but never before its own time', () => {
    expect(run([session('a', 0.01), session('b', -1)], 0)).toEqual(['/audio/a']);
  });

  test.each([Number.NaN, -1, Number.NEGATIVE_INFINITY, 'weekly', undefined, null, '7'])(
    'a setting of %s deletes nothing',
    (keep) => {
      expect(run([session('a', 400)], keep as KeepDays)).toEqual([]);
    },
  );

  test('a start time that cannot be read deletes nothing', () => {
    expect(run([session('a', 400, { startedAt: 'yesterday' })], 7, { fileTime: () => 0 })).toEqual([]);
  });

  test('a session without a folder is left out', () => {
    expect(run([session('a', 400, { dir: '' })], 7, { fileTime: () => 0 })).toEqual([]);
  });

  test('the zone of the start time does not matter', () => {
    const at = (startedAt: string) => run([session('a', 0, { startedAt })], 7);
    expect(at('2026-11-17T15:00:01-03:00')).toEqual([]);
    expect(at('2026-11-17T14:59:59-03:00')).toEqual(['/audio/a']);
  });

  test('the sessions are not changed', () => {
    const sessions = [session('a', 30), session('b', 1)];
    const before = structuredClone(sessions);
    run(sessions, 7);
    expect(sessions).toEqual(before);
  });
});

describe('times that disagree', () => {
  test('an old manifest with new audio is kept, as is new manifest with old audio', () => {
    const old = session('a', 400);
    expect(run([old], 7, { fileTime: () => NOW.getTime() - DAY })).toEqual([]);
    expect(run([session('b', 1)], 7, { fileTime: () => 0 })).toEqual([]);
    expect(run([old], 7, { fileTime: () => NOW.getTime() - 8 * DAY })).toEqual(['/audio/a']);
  });

  test('exactly the number of days is not older, by either time', () => {
    const edge = NOW.getTime() - 7 * DAY;
    expect(run([session('a', 7)], 7, { fileTime: () => 0 })).toEqual([]);
    expect(run([session('a', 400)], 7, { fileTime: () => edge })).toEqual([]);
    expect(run([session('a', 400)], 7, { fileTime: () => edge - 1 })).toEqual(['/audio/a']);
  });

  test.each([undefined, Number.NaN, Number.POSITIVE_INFINITY])('audio with the time %s is kept', (time) => {
    expect(run([session('a', 400)], 7, { fileTime: () => time })).toEqual([]);
  });

  test('a file time that cannot be read for one session does not stop the others', () => {
    const fileTime = (dir: string) => {
      if (dir === '/audio/a') throw new Error('EACCES');
      return 0;
    };
    expect(run([session('a', 400), session('b', 400)], 7, { fileTime })).toEqual(['/audio/b']);
  });
});

describe('a clock set forwards by years', () => {
  const sessions = [session('a', 0.1), session('b', 2), session('c', 30)];

  test('deletes nothing at once', () => {
    const before = seeClock({ seenAt: NOW.getTime(), trustedFrom: 0 }, YEARS);
    expect(run(sessions, 7, { clock: before }, YEARS)).toEqual([]);
  });

  test('by less than the days that are kept deletes nothing at once either', () => {
    for (const days of [2.001, 5, 8, 13]) {
      const now = new Date(NOW.getTime() + days * DAY);
      const clock = seeClock({ seenAt: NOW.getTime(), trustedFrom: 0 }, now);
      expect(run([session('a', 0.1), session('b', 6)], 7, { clock }, now)).toEqual([]);
      const stale = { seenAt: NOW.getTime(), trustedFrom: 0 };
      expect(run([session('b', 6)], 7, { clock: stale }, now)).toEqual([]);
    }
  });

  test('is believed when it still says so a day later', () => {
    let clock = seeClock({ seenAt: NOW.getTime(), trustedFrom: 0 }, YEARS);
    for (let hour = 1; hour < 24; hour++) {
      const now = new Date(YEARS.getTime() + hour * 3_600_000);
      clock = seeClock(clock, now);
      expect(run(sessions, 7, { clock }, now)).toEqual([]);
    }
    const next = new Date(YEARS.getTime() + DAY);
    clock = seeClock(clock, next);
    expect(run(sessions, 7, { clock }, next)).toEqual(['/audio/a', '/audio/b', '/audio/c']);
  });

  test('set right again, it deletes only what is old', () => {
    const wrong = seeClock({ seenAt: NOW.getTime(), trustedFrom: 0 }, YEARS);
    const later = new Date(NOW.getTime() + 3_600_000);
    const right = seeClock(wrong, later);
    expect(run(sessions, 7, { clock: right }, later)).toEqual([]);
    const next = new Date(later.getTime() + DAY);
    expect(run(sessions, 7, { clock: seeClock(right, next) }, next)).toEqual(['/audio/c']);
  });

  test('the clock must be the one that was seen for this call', () => {
    const clock = { seenAt: NOW.getTime(), trustedFrom: 0 };
    expect(run(sessions, 7, { clock }, YEARS)).toEqual([]);
  });
});

test('a trusted time that cannot be read is not trusted', () => {
  const clock = { seenAt: NOW.getTime(), trustedFrom: Number.NaN };
  expect(run([session('a', 400)], 7, { clock })).toEqual([]);
});

describe('seeClock', () => {
  const at = (ms: number) => new Date(NOW.getTime() + ms);
  const steady = { seenAt: NOW.getTime(), trustedFrom: 5 };

  test('a clock that runs on stays trusted, also after two days off', () => {
    for (const ms of [0, 1, DAY, 2 * DAY])
      expect(seeClock(steady, at(ms))).toEqual({ seenAt: at(ms).getTime(), trustedFrom: 5 });
  });

  test('the first time, a longer jump and a step back are trusted a day later', () => {
    for (const [before, ms] of [
      [undefined, 0],
      [steady, 2 * DAY + 1],
      [steady, 13 * DAY],
      [steady, -1],
      [{ seenAt: Number.NaN, trustedFrom: 5 }, 0],
      [{ seenAt: NOW.getTime(), trustedFrom: Number.NaN }, 0],
    ] as const)
      expect(seeClock(before, at(ms))).toEqual({
        seenAt: at(ms).getTime(),
        trustedFrom: at(ms + DAY).getTime(),
      });
  });

  test('delete-after-transcript does not depend on the clock', () => {
    const clock = seeClock(undefined, NOW);
    expect(run([session('a', 1)], 'delete-after-transcript', { clock })).toEqual(['/audio/a']);
  });
});

import { expect, test } from 'vitest';
import { buildAgenda } from '../../../../src/core/calendar/agenda.ts';
import { trayText } from '../../../../src/core/display/countdown.ts';
import { createTicker, nextTickDelay } from '../../../../src/core/display/ticker.ts';
import type { Agenda, CalendarEvent, RecordingStatus } from '../../../../src/shared/types.ts';

const event = (title: string, start: string, end: string): CalendarEvent => ({
  id: title,
  providerId: 'ics',
  calendarId: 'c',
  title,
  start,
  end,
  isAllDay: false,
  status: 'confirmed',
  myResponse: 'accepted',
  attendees: [],
  attendeesKnown: true,
});
const EVENTS = [
  event('Standup', '2026-11-24T15:00:00-03:00', '2026-11-24T15:30:00-03:00'),
  event('Retro', '2026-11-24T17:30:00-03:00', '2026-11-24T18:00:00-03:00'),
];
const at = (time: string) => new Date(`2026-11-24T${time}-03:00`);
const agendaFor = (now: Date): Agenda => buildAgenda(EVENTS, now, 'America/Sao_Paulo', false);
const idle: RecordingStatus = { state: 'idle' };

test('tick delay is 1000 ms inside the last minute', () => {
  expect(nextTickDelay(at('14:59:30'), agendaFor(at('14:59:30')))).toBe(1000);
  expect(nextTickDelay(at('14:59:00.500'), agendaFor(at('14:59:00.500')))).toBe(500);
});

test('otherwise it ends at the next minute boundary', () => {
  expect(nextTickDelay(at('14:30:20'), agendaFor(at('14:30:20')))).toBe(40_000);
  expect(nextTickDelay(at('15:10:59.900'), agendaFor(at('15:10:59.900')))).toBe(100);
  expect(nextTickDelay(at('20:00:00'), agendaFor(at('20:00:00')))).toBe(60_000);
});

test('it never sleeps past a start, an end or the last minute, even off the minute', () => {
  const odd = [event('Odd', '2026-11-24T15:00:25-03:00', '2026-11-24T15:10:40-03:00')];
  const agenda = (now: Date) => buildAgenda(odd, now, 'America/Sao_Paulo', false);
  expect(nextTickDelay(at('14:59:10'), agenda(at('14:59:10')))).toBe(15_000); // last minute begins 14:59:25
  expect(nextTickDelay(at('15:09:30'), agenda(at('15:09:30')))).toBe(10_000); // ends 15:10:40
  expect(nextTickDelay(at('15:10:39.600'), agenda(at('15:10:39.600')))).toBe(400);
});

test('exactly 60 s before a start it already ticks each second', () => {
  expect(nextTickDelay(at('14:59:00'), agendaFor(at('14:59:00')))).toBe(1000);
});

test('it ticks each second in the last minute of a running meeting, and not before', () => {
  const seconds = (time: string) => nextTickDelay(at(time), agendaFor(at(time)));
  expect(seconds('15:28:59')).toBe(1000); // the minute boundary
  expect(seconds('15:28:30')).toBe(30_000);
  expect(seconds('15:29:00')).toBe(1000);
  expect(seconds('15:29:20')).toBe(1000);
  expect(seconds('15:29:59.250')).toBe(750);
});

test('it wakes 5 minutes before a start, when the next meeting takes over the text', () => {
  const odd = [
    event('Long', '2026-11-24T14:00:00-03:00', '2026-11-24T16:00:00-03:00'),
    event('Odd', '2026-11-24T15:00:25-03:00', '2026-11-24T15:30:00-03:00'),
  ];
  const now = at('14:55:10');
  expect(nextTickDelay(now, buildAgenda(odd, now, 'America/Sao_Paulo', false))).toBe(15_000);
});

test('every start of the group counts, not only the first one', () => {
  const next = [
    event('A', '2026-11-24T15:00:00-03:00', '2026-11-24T15:30:00-03:00'),
    event('B', '2026-11-24T15:01:10-03:00', '2026-11-24T15:30:00-03:00'),
  ];
  const agenda: Agenda = { current: [], next, today: next, tomorrow: [], stale: false };
  // The agenda is a little old: the first one has started.
  expect(nextTickDelay(at('15:00:20'), agenda)).toBe(1000);
  // One that has started asks for nothing more.
  const later = {
    ...agenda,
    next: [next[0], event('C', '2026-11-24T15:10:00-03:00', '2026-11-24T15:30:00-03:00')],
  };
  expect(nextTickDelay(at('15:00:20'), later as Agenda)).toBe(40_000);
});

test.each(['paused', 'stopping'] as const)(
  '%s text does not change, so it does not tick each second',
  (state) => {
    const clock = fakeClock(at('14:59:20'));
    const { ticker, texts } = ticking(clock, () => ({ state, title: 'Standup' }));
    ticker.start();
    expect(texts).toHaveLength(1);
    expect(clock.waits()).toEqual([40_000]);
  },
);

test('a refresh asked for while rendering runs once after it and leaves one timer', () => {
  const clock = fakeClock(at('14:30:20'));
  const seen: string[] = [];
  let depth = 0;
  const ticker = createTicker({
    now: clock.now,
    setTimer: clock.setTimer,
    agenda: agendaFor,
    recording: () => idle,
    render: () => {
      depth++;
      seen.push(`in ${depth}`);
      if (seen.length === 1) {
        ticker.refresh();
        ticker.refresh();
      }
      seen.push(`out ${depth}`);
      depth--;
    },
  });
  ticker.start();
  expect(seen).toEqual(['in 1', 'out 1', 'in 1', 'out 1']);
  expect(clock.waits()).toEqual([40_000]);
});

test('a render that always asks for a refresh neither hangs nor gathers timers', () => {
  const clock = fakeClock(at('14:30:20'));
  let calls = 0;
  const ticker = createTicker({
    now: clock.now,
    setTimer: clock.setTimer,
    agenda: agendaFor,
    recording: () => idle,
    render: () => {
      if (++calls > 50) throw new Error('hangs');
      ticker.refresh();
    },
  });
  ticker.start();
  expect(calls).toBe(2);
  // The one it could not serve now is not lost.
  expect(clock.waits()).toEqual([1000]);
});

test('stop while rendering leaves no timer', () => {
  const clock = fakeClock(at('14:30:20'));
  const ticker = createTicker({
    now: clock.now,
    setTimer: clock.setTimer,
    agenda: agendaFor,
    recording: () => idle,
    render: () => {
      ticker.refresh();
      ticker.stop();
    },
  });
  ticker.start();
  expect(clock.waits()).toEqual([]);
});

test('starting twice leaves one timer', () => {
  const clock = fakeClock(at('14:30:20'));
  const { ticker } = ticking(clock);
  ticker.start();
  ticker.start();
  expect(clock.waits()).toEqual([40_000]);
});

test('an error handler that throws does not stop the clock', () => {
  const clock = fakeClock(at('14:30:20'));
  const ticker = createTicker({
    now: clock.now,
    setTimer: clock.setTimer,
    agenda: agendaFor,
    recording: () => idle,
    render: () => {
      throw new Error('tray gone');
    },
    onError: () => {
      throw new Error('log gone');
    },
  });
  expect(() => ticker.start()).not.toThrow();
  expect(clock.pending()).toBe(true);
  expect(() => clock.run()).not.toThrow();
  expect(clock.waits()).toHaveLength(1);
});

test('it ends where a start or a running end is a whole number of minutes away', () => {
  const odd = [
    event('Now', '2026-11-24T14:00:00-03:00', '2026-11-24T16:00:40-03:00'),
    event('Odd', '2026-11-24T15:30:25-03:00', '2026-11-24T15:50:00-03:00'),
  ];
  const delay = (time: string, events = odd) =>
    nextTickDelay(at(time), buildAgenda(events, at(time), 'America/Sao_Paulo', false));
  expect(delay('14:30:00')).toBe(25_000); // an hour to the start
  expect(delay('14:30:25')).toBe(15_000); // 90 minutes and 15 s to the end
  expect(delay('14:30:40')).toBe(20_000); // the minute boundary
  expect(delay('14:30:25', odd.slice(1))).toBe(35_000);
});

test('the text is never late', () => {
  const events = [
    event('A', '2026-11-24T13:20:25-03:00', '2026-11-24T13:50:40-03:00'),
    event('B', '2026-11-24T13:40:07-03:00', '2026-11-24T14:10:52-03:00'),
    event('C', '2026-11-24T14:12:33-03:00', '2026-11-24T14:30:00-03:00'),
  ];
  const agenda = (now: Date) => buildAgenda(events, now, 'America/Sao_Paulo', false);
  const clock = fakeClock(at('12:58:03'));
  let shown = '';
  const ticker = createTicker({
    now: clock.now,
    setTimer: clock.setTimer,
    agenda,
    recording: () => idle,
    render: (a, rec, now) => {
      shown = trayText(a, rec, now, { maxTitle: 30 });
    },
  });
  ticker.start();
  for (let s = 0; s < 2 * 3600; s++) {
    for (let i = 0; (clock.waits()[0] ?? 1) <= 0; i++) {
      if (i > 5) throw new Error('timers of no length');
      clock.run();
    }
    expect(`${clock.now().toISOString()} ${shown}`).toBe(
      `${clock.now().toISOString()} ${trayText(agenda(clock.now()), idle, clock.now(), { maxTitle: 30 })}`,
    );
    clock.jump(1000);
  }
});

test('an idle day needs fewer than 2,000 timers', () => {
  const clock = fakeClock(at('00:00:03'));
  let ticks = 0;
  const ticker = createTicker({
    now: clock.now,
    setTimer: clock.setTimer,
    agenda: (now) => buildAgenda([], now, 'America/Sao_Paulo', false),
    recording: () => idle,
    render: () => ticks++,
  });
  ticker.start();
  const end = at('00:00:03').getTime() + 24 * 3600_000;
  while (clock.now().getTime() < end && ticks < 5000) clock.run();
  expect(ticks).toBeGreaterThan(1400);
  expect(ticks).toBeLessThan(2000);
});

test('the delay is always between 1 ms and 60 s', () => {
  for (let s = 0; s < 6 * 3600; s += 7) {
    const now = new Date(at('13:00:00').getTime() + s * 1000 + (s % 1000));
    const d = nextTickDelay(now, agendaFor(now));
    expect(d).toBeGreaterThanOrEqual(1);
    expect(d).toBeLessThanOrEqual(60_000);
  }
});

function fakeClock(start: Date) {
  let now = start.getTime();
  // Every timer that was set and not cancelled, so a second one left behind shows.
  let timers: { at: number; fn: () => void }[] = [];
  return {
    now: () => new Date(now),
    setTimer: (fn: () => void, ms: number) => {
      const mine = { at: now + ms, fn };
      timers.push(mine);
      return () => {
        timers = timers.filter((t) => t !== mine);
      };
    },
    /** Moves the clock without running timers, as a sleeping computer does. */
    jump: (ms: number) => {
      now += ms;
    },
    run: () => {
      const first = timers.toSorted((a, b) => a.at - b.at)[0];
      if (!first) throw new Error('no timer');
      timers = timers.filter((t) => t !== first);
      now = Math.max(now, first.at);
      first.fn();
    },
    pending: () => timers.length > 0,
    waits: () => timers.map((t) => t.at - now),
  };
}

function ticking(clock: ReturnType<typeof fakeClock>, recording: () => RecordingStatus = () => idle) {
  const texts: string[] = [];
  const ticker = createTicker({
    now: clock.now,
    setTimer: clock.setTimer,
    agenda: agendaFor,
    recording,
    render: (agenda, rec, now) => texts.push(trayText(agenda, rec, now, { maxTitle: 30 })),
  });
  return { ticker, texts };
}

test('Review Focus 1: after a 2 hour clock jump the next tray text is computed from the clock', () => {
  const clock = fakeClock(at('14:30:00'));
  const { ticker, texts } = ticking(clock);
  ticker.start();
  expect(texts.at(-1)).toBe('Standup in 30m');
  clock.jump(2 * 3600_000);
  clock.run();
  expect(texts.at(-1)).toBe('Retro in 60m');
});

test('waking up renders at once and leaves one timer', () => {
  const clock = fakeClock(at('14:30:00'));
  const { ticker, texts } = ticking(clock);
  ticker.start();
  clock.jump(29 * 60_000 + 15_000);
  ticker.refresh();
  expect(texts.at(-1)).toBe('Standup in 45s');
  expect(clock.waits()).toEqual([1000]);
  clock.run();
  expect(texts.at(-1)).toBe('Standup in 44s');
});

test('a clock set backwards still renders from the clock', () => {
  const clock = fakeClock(at('15:10:00'));
  const { ticker, texts } = ticking(clock);
  ticker.start();
  clock.jump(-20 * 60_000);
  ticker.refresh();
  expect(texts.at(-1)).toBe('Standup in 10m');
});

test('it ticks every second while recording', () => {
  const clock = fakeClock(at('13:00:00'));
  const rec: RecordingStatus = {
    state: 'recording',
    startedAt: '2026-11-24T12:59:00-03:00',
    title: 'Standup',
  };
  const { ticker, texts } = ticking(clock, () => rec);
  ticker.start();
  clock.run();
  expect(clock.now()).toEqual(at('13:00:01'));
  expect(texts.at(-1)).toContain('REC 01:01');
});

test('stop leaves no timer, and a failing render does not stop the clock', () => {
  const clock = fakeClock(at('13:00:00'));
  let calls = 0;
  const errors: unknown[] = [];
  const ticker = createTicker({
    now: clock.now,
    setTimer: clock.setTimer,
    agenda: agendaFor,
    recording: () => idle,
    render: () => {
      calls++;
      throw new Error('tray gone');
    },
    onError: (e) => errors.push(e),
  });
  ticker.start();
  clock.run();
  expect(calls).toBe(2);
  expect(errors).toHaveLength(2);
  ticker.stop();
  expect(clock.pending()).toBe(false);
  ticker.refresh();
  expect(clock.pending()).toBe(false);
});

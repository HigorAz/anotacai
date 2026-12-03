import { describe, expect, test } from 'vitest';
import { agendaAt, buildAgenda } from '../../../../src/core/calendar/agenda.ts';
import { pickJoinTarget } from '../../../../src/core/calendar/join.ts';
import { mergeEvents } from '../../../../src/core/calendar/merge.ts';
import { trayIconNumber, trayText } from '../../../../src/core/display/countdown.ts';
import type { CalendarEvent } from '../../../../src/shared/types.ts';
import { event } from './make.ts';

// A meeting moved from 15:00 to 15:30, with a calendar that still says 15:00.

const SP = 'America/Sao_Paulo';
const iso = (time: string) => `2026-11-24T${time}:00-03:00`;
const clock = (time: string) => new Date(iso(time));
const call = (n: number) => ({
  joinUrl: `https://example.zoom.us/j/12345678${n}`,
  platform: 'zoom' as const,
});
const own = event('Standup', iso('15:30'), iso('16:30'), { id: 'a', providerId: 'eventkit', ...call(1) });
const old = event('Standup', iso('15:00'), iso('16:00'), { id: 'a', calendarId: 'feed', ...call(1) });
const agenda = (time: string, ...more: CalendarEvent[]) =>
  buildAgenda(mergeEvents([[own, ...more], [old]]), clock(time), SP, false);
const starts = (events: CalendarEvent[]) => events.map((e) => [e.title, e.start]);

describe('the agenda', () => {
  test('before the first start it is next, at that start', () => {
    expect(starts(agenda('14:50').next)).toEqual([['Standup', iso('15:00')]]);
    expect(agenda('14:50').freeUntil).toBe(iso('15:00'));
  });

  test('between the starts it is running and next, at its own start', () => {
    for (const built of ['14:00', '15:10']) {
      const { current, next } = agendaAt(agenda(built), clock('15:10'));
      expect(starts(current)).toEqual([['Standup', iso('15:00')]]);
      expect(starts(next)).toEqual([['Standup', iso('15:30')]]);
    }
    expect(starts(agenda('15:10').next)).toEqual([['Standup', iso('15:30')]]);
  });

  test('after its own start it is running only', () => {
    expect(starts(agenda('15:40').current)).toEqual([['Standup', iso('15:00')]]);
    expect(agenda('15:40').next).toEqual([]);
  });

  test('it groups with meetings that overlap its own start', () => {
    const other = event('Other', iso('15:33'), iso('16:00'));
    expect(starts(agenda('15:10', other).next)).toEqual([
      ['Standup', iso('15:30')],
      ['Other', iso('15:33')],
    ]);
  });

  test('each list still holds it once, at the times shown', () => {
    const a = agenda('15:10');
    expect(starts(a.today)).toEqual([['Standup', iso('15:00')]]);
    expect(a.today[0]?.end).toBe(iso('16:30'));
    expect(a.tomorrow).toEqual([]);
  });

  test('the tray counts down to its own start, in the 5 minutes before it', () => {
    const tray = (time: string) =>
      trayText(agenda('14:00'), { state: 'idle' }, clock(time), { maxTitle: 30 });
    expect(tray('14:50')).toBe('Standup in 10m');
    expect(tray('15:10')).toBe('Standup \u00b7 1h 20m left');
    expect(tray('15:26')).toBe('Standup in 4m');
    expect(tray('15:31')).toBe('Standup \u00b7 59m left');
    expect(trayIconNumber(agenda('14:00'), clock('15:26'))).toBe(4);
  });

  test('a copy at a time out of reach does not make it run then, nor end it', () => {
    const late = { ...own, start: iso('18:00'), end: iso('18:30') };
    const a = buildAgenda(mergeEvents([[late], [old]]), clock('15:10'), SP, false);
    expect(a.current).toEqual([]);
    expect(starts(a.next)).toEqual([['Standup', iso('18:00')]]);
  });

  test('it is in the list of each day a copy names', () => {
    const on = (date: string, over: Partial<CalendarEvent>) =>
      event('Standup', `${date}T15:00:00-03:00`, `${date}T15:30:00-03:00`, { id: 'a', ...over });
    const lists = (kept: string, lags: string, zone = SP) => {
      const merged = mergeEvents([
        [on(kept, { providerId: 'eventkit' })],
        [on(lags, { calendarId: 'feed', start: `${lags}T18:00:00Z`, end: `${lags}T18:30:00Z` })],
      ]);
      const { today, tomorrow } = buildAgenda(merged, clock('10:00'), zone, false);
      return [today.length, tomorrow.length];
    };
    expect(lists('2026-11-24', '2026-11-25')).toEqual([1, 1]);
    expect(lists('2026-11-25', '2026-11-24')).toEqual([1, 1]);
    expect(lists('2026-11-27', '2026-11-24')).toEqual([1, 0]);
    expect(lists('2026-11-27', '2026-11-25')).toEqual([0, 1]);
    expect(lists('2026-11-27', '2026-11-28')).toEqual([0, 0]);
    // In Auckland it is the 25th by now, and that copy is on the 26th.
    expect(lists('2026-11-28', '2026-11-25', 'Pacific/Auckland')).toEqual([0, 1]);
  });
});

describe('joining', () => {
  const target = (time: string, ...more: CalendarEvent[]) =>
    pickJoinTarget(agenda('14:00', ...more), clock(time))?.title;

  test('the running meeting that started last counts by its own start, once that is past', () => {
    const other = event('Other', iso('15:15'), iso('16:00'), call(2));
    expect(target('15:20', other)).toBe('Other');
    expect(target('15:29', other)).toBe('Other');
    expect(target('15:30', other)).toBe('Standup');
    const last = event('Last', iso('15:31'), iso('16:00'), call(3));
    expect(target('15:35', other, last)).toBe('Last');
  });

  test('it is next within 15 minutes of the first start', () => {
    expect(target('14:44')).toBe(undefined);
    expect(target('14:45')).toBe('Standup');
  });

  test('moved out of reach, it is next before its own start and not at the other', () => {
    const late = { ...own, start: iso('18:00'), end: iso('18:30') };
    const pick = (time: string) =>
      pickJoinTarget(buildAgenda(mergeEvents([[late], [old]]), clock('14:00'), SP, false), clock(time))
        ?.title;
    expect(pick('15:10')).toBe(undefined);
    expect(pick('17:50')).toBe('Standup');
    expect(pick('18:10')).toBe('Standup');
  });
});

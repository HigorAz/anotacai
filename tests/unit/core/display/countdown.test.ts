import { expect, test } from 'vitest';
import { buildAgenda } from '../../../../src/core/calendar/agenda.ts';
import { applyFilters, DEFAULT_FILTERS } from '../../../../src/core/calendar/filters.ts';
import { trayIconNumber, trayText } from '../../../../src/core/display/countdown.ts';
import type { CalendarEvent, RecordingStatus } from '../../../../src/shared/types.ts';
import { allDay, event } from '../calendar/make.ts';

const SP = 'America/Sao_Paulo';
const idle: RecordingStatus = { state: 'idle' };
const at = (title: string, start: string, end: string) =>
  event(title, `2026-11-${start}:00-03:00`, `2026-11-${end}:00-03:00`);
const clock = (time: string) => new Date(`2026-11-${time}-03:00`);
const recording: RecordingStatus = {
  state: 'recording',
  startedAt: '2026-11-24T15:00:00-03:00',
  title: 'Standup',
};
const standup = at('Standup', '24T15:00', '24T15:30');

function show(events: CalendarEvent[], time: string, rec = idle, maxTitle = 30): string {
  return trayText(buildAgenda(events, clock(time), SP, false), rec, clock(time), { maxTitle });
}
const icon = (events: CalendarEvent[], time: string) =>
  trayIconNumber(buildAgenda(events, clock(time), SP, false), clock(time));

test.each([
  ['24T14:48:00', 'Standup in 12m'],
  ['24T14:48:59', 'Standup in 12m'], // rounds up
  ['24T14:47:59', 'Standup in 13m'],
  ['24T14:59:00', 'Standup in 1m'],
  ['24T14:00:00', 'Standup in 60m'],
  ['24T13:59:59', 'Standup in 1h 1m'],
  ['24T13:40:00', 'Standup in 1h 20m'],
  ['24T13:00:00', 'Standup in 2h'],
  ['24T03:00:00', 'Standup in 12h'],
  ['24T02:59:59', 'Standup at 15:00'],
])('counts down to the next meeting: %s gives %s', (time, text) => {
  expect(show([standup], time)).toBe(text);
});

test('Standup in 12m', () => {
  expect(show([standup], '24T14:48:00')).toBe('Standup in 12m');
});

test.each([
  ['24T14:59:15', 'Standup in 45s'],
  ['24T14:59:01', 'Standup in 59s'],
  ['24T14:59:59.500', 'Standup in 1s'],
  ['24T14:59:00.500', 'Standup in 1m'],
])('Standup in 45s under one minute: %s gives %s', (time, text) => {
  expect(show([standup], time)).toBe(text);
});

test.each([
  ['24T15:12:00', 'Standup · 18m left'],
  ['24T15:12:30', 'Standup · 18m left'],
  ['24T15:00:00', 'Standup · 30m left'],
  ['24T15:29:15', 'Standup · 45s left'],
])('Standup · 18m left: %s gives %s', (time, text) => {
  expect(show([standup], time)).toBe(text);
});

const retro = at('Retro', '24T15:20', '24T15:50'); // starts before Standup ends

test.each([
  ['24T15:15:00', 'Retro in 5m', 5], // exactly 5 minutes
  ['24T15:14:59', 'Standup · 16m left', 16], // 5 minutes and 1 second
  ['24T15:14:59.999', 'Standup · 16m left', 16],
  ['24T15:16:00', 'Retro in 4m', 4],
  ['24T15:19:15', 'Retro in 45s', 1],
  ['24T15:20:00', '2 now · 10m left', 10],
])('a next meeting 5 minutes away or less replaces the running one: %s gives %s', (time, text, minutes) => {
  expect(show([standup, retro], time)).toBe(text);
  expect(icon([standup, retro], time)).toBe(minutes);
});

test.each([
  ['24T15:24:59', 'Standup · 6m left', 6],
  ['24T15:25:00', 'Client in 5m', 5],
  ['24T15:29:59', 'Client in 1s', 1],
  ['24T15:30:00', 'Client · 30m left', 30], // the boundary instant
])('back-to-back meetings: %s gives %s', (time, text, minutes) => {
  const events = [standup, at('Client', '24T15:30', '24T16:00')];
  expect(show(events, time)).toBe(text);
  expect(icon(events, time)).toBe(minutes);
});

test('an overlap group 5 minutes away replaces the running meeting', () => {
  const block = at('Block', '24T14:00', '24T16:00');
  const events = [block, standup, at('Client', '24T15:03', '24T16:00')];
  expect(show(events, '24T14:55:00')).toBe('2 at 15:00');
  expect(icon(events, '24T14:55:00')).toBe(5);
  expect(show(events, '24T14:54:59')).toBe('Block · 1h 6m left');
  expect(icon(events, '24T14:54:59')).toBe(66);
});

test('a hidden next meeting does not replace the running one', () => {
  const events = applyFilters([standup, { ...retro, myResponse: 'declined' }], DEFAULT_FILTERS);
  expect(show(events, '24T15:16:00')).toBe('Standup · 14m left');
  expect(icon(events, '24T15:16:00')).toBe(14);
});

test('recording text wins over a next meeting 5 minutes away', () => {
  const rec: RecordingStatus = {
    state: 'recording',
    startedAt: '2026-11-24T15:00:00-03:00',
    title: 'Standup',
  };
  expect(show([standup, retro], '24T15:16:00', rec)).toBe('● REC 16:00 · Standup');
});

test('2 at 15:00 for an overlap', () => {
  const client = at('Client', '24T15:03', '24T16:00');
  expect(show([standup, client], '24T14:48:00')).toBe('2 at 15:00');
  expect(show([standup, client], '24T14:59:15')).toBe('2 at 15:00');
  expect(show([standup, client], '23T14:00:00')).toBe('2 · Tomorrow 15:00');
  expect(show([standup, client], '24T03:30:00')).toBe('2 at 15:00');
  expect(show([at('a', '24T08:00', '24T09:00'), at('b', '24T08:00', '24T09:00')], '23T23:00:00')).toBe(
    '2 at 08:00',
  );
  expect(show([standup, client], '24T15:10:00')).toBe('2 now · 20m left');
});

test.each([
  ['23T23:00:00', '24T09:15', 'Standup in 10h 15m'],
  ['23T15:00:00', '24T09:15', 'Standup · Tomorrow 09:15'],
  ['23T22:00:00', '24T15:00', 'Standup · Tomorrow 15:00'], // already the 24th in UTC
  ['23T15:00:00', '27T09:15', 'Standup · Fri 09:15'],
  ['23T15:00:00', '29T09:15', 'Standup · Sun 09:15'],
  ['23T15:00:00', '30T09:15', 'Standup · 30 Nov 09:15'],
])('names the day of a meeting over 12 hours away: at %s for %s gives %s', (time, start, text) => {
  expect(show([at('Standup', start, start)], time)).toBe(text);
});

test('● REC 24:10 · Standup while recording', () => {
  expect(show([standup], '24T15:24:10', recording)).toBe('● REC 24:10 · Standup');
  expect(show([], '24T15:00:05', recording)).toBe('● REC 00:05 · Standup');
  expect(show([], '24T16:04:05', recording)).toBe('● REC 1:04:05 · Standup');
  expect(show([], '24T14:59:30', recording)).toBe('● REC 00:00 · Standup');
  expect(show([], '24T15:24:10', { ...recording, title: undefined })).toBe('● REC 24:10');
  expect(show([], '24T15:24:10', { ...recording, startedAt: undefined })).toBe('● REC · Standup');
  expect(show([], '24T15:24:10', { ...recording, startedAt: 'x' })).toBe('● REC · Standup');
  expect(show([], '24T15:24:10', { ...recording, title: 'Client Cadence' }, 8)).toBe('● REC 24:10 · Client…');
});

test('paused and stopping keep the indicator and claim no duration', () => {
  expect(show([standup], '24T15:24:10', { ...recording, state: 'paused' })).toBe('● PAUSED · Standup');
  expect(show([standup], '24T15:24:10', { ...recording, state: 'stopping' })).toBe('● SAVING · Standup');
});

test('title cut to maxTitle with an ellipsis', () => {
  const long = at('Client Cadence', '24T15:00', '24T15:30');
  expect(show([long], '24T14:48:00', idle, 14)).toBe('Client Cadence in 12m');
  expect(show([long], '24T14:48:00', idle, 10)).toBe('Client Ca… in 12m');
  expect(show([long], '24T14:48:00', idle, 8)).toBe('Client… in 12m');
  expect(show([long], '24T14:48:00', idle, 1)).toBe('… in 12m');
  expect(show([long], '24T14:48:00', idle, 0)).toBe('… in 12m');
});

test.each([
  ['\u{1F469}\u200D\u{1F4BB}', 'joined emoji'],
  ['\u{1F1E7}\u{1F1F7}', 'flag'],
  ['e\u0301', 'letter with a combining accent'],
  ['\u{1F600}', 'surrogate pair'],
])('a cut never splits %s (%s)', (ch) => {
  const e = at(`ab${ch}cd`, '24T15:00', '24T15:30');
  expect(show([e], '24T14:48:00', idle, 4)).toBe(`ab${ch}… in 12m`);
  expect(show([e], '24T14:48:00', idle, 3)).toBe('ab… in 12m');
  expect(show([e], '24T14:48:00', idle, 5)).toBe(`ab${ch}cd in 12m`);
});

test('an event without length counts down its 5 minutes', () => {
  const zero = at('Zero', '24T15:00', '24T15:00');
  expect(show([zero], '24T14:50:00')).toBe('Zero in 10m');
  expect(show([zero], '24T15:01:00')).toBe('Zero · 4m left');
  expect(icon([zero], '24T15:01:00')).toBe(4);
});

test('the same meeting in two calendars is one meeting', () => {
  const events = [
    { ...standup, calendarId: 'a' },
    { ...standup, calendarId: 'b' },
  ];
  expect(show(events, '24T14:48:00')).toBe('Standup in 12m');
});

test.each([
  ['\u202Eabc\u2066d\u2069', 'abcd'],
  ['\u200Bab\u200D\u2060c\uFEFF\u00AD', 'abc'],
  ['\u{1F469}\u200D\u{1F4BB} ab', '\u{1F469}\u200D\u{1F4BB} ab'],
  ['\u{1F469}\u{1F3FD}\u200D\u{1F4BB}', '\u{1F469}\u{1F3FD}\u200D\u{1F4BB}'],
  ['\u2764\uFE0F\u200D\u{1F525}', '\u2764\uFE0F\u200D\u{1F525}'],
  ['\u{1F469}\u200D', '\u{1F469}'],
  ['ab\u200D\u{1F525}', 'ab\u{1F525}'],
  [' a \u0007\u2028 b\t\r\nc ', 'a b c'],
  ['\u200B\u202E', '(No title)'],
  ['', '(No title)'],
])('a title is made safe to show: %j', (title, shown) => {
  expect(show([at(title, '24T15:00', '24T15:30')], '24T14:48:00')).toBe(`${shown} in 12m`);
  expect(show([], '24T15:24:10', { ...recording, title })).toBe(
    shown === '(No title)' ? '● REC 24:10' : `● REC 24:10 · ${shown}`,
  );
});

test('a title is bounded before it is cut', () => {
  const marks = show([at(`e${'\u0301'.repeat(400)}f`, '24T15:00', '24T15:30')], '24T14:48:00');
  expect(marks).toBe(`e${'\u0301'.repeat(8)}f in 12m`);
  expect(show([at('x'.repeat(1 << 20), '24T15:00', '24T15:30')], '24T14:48:00', idle, 1000)).toBe(
    `${'x'.repeat(500)} in 12m`,
  );
  expect(show([at(`${'x'.repeat(499)}\u{1F600}`, '24T15:00', '24T15:30')], '24T14:48:00', idle, 1000)).toBe(
    `${'x'.repeat(499)} in 12m`,
  );
});

test('line breaks in a title become spaces', () => {
  expect(show([at('Client\r\n  Cadence', '24T15:00', '24T15:30')], '24T14:48:00')).toBe(
    'Client Cadence in 12m',
  );
});

test('empty agenda gives No more meetings', () => {
  expect(show([], '24T14:48:00')).toBe('No more meetings');
  expect(show([allDay('Holiday', '2026-11-24', '2026-11-25')], '24T14:48:00')).toBe('No more meetings');
  expect(show([standup], '24T16:00:00')).toBe('No more meetings');
});

test('an agenda built before the machine slept is read by the present clock', () => {
  const a = buildAgenda([standup, at('Client', '24T17:00', '24T18:00')], clock('24T14:48:00'), SP, true);
  expect(trayText(a, idle, clock('24T15:12:00'), { maxTitle: 30 })).toBe('Standup · 18m left');
  expect(trayText(a, idle, clock('24T16:50:00'), { maxTitle: 30 })).toBe('Client in 10m');
  expect(trayText(a, idle, clock('24T19:00:00'), { maxTitle: 30 })).toBe('No more meetings');
});

test('the icon shows whole minutes to the next start', () => {
  expect(icon([standup], '24T14:48:00')).toBe(12);
  expect(icon([standup], '24T14:59:30')).toBe(1);
  expect(icon([standup], '24T13:21:00')).toBe(99);
  expect(icon([standup], '24T13:20:00')).toBeUndefined();
  expect(icon([], '24T13:20:00')).toBeUndefined();
});

test('during a meeting the icon shows the minutes left', () => {
  expect(icon([standup], '24T15:12:00')).toBe(18);
  expect(icon([standup], '24T15:29:30')).toBe(1);
});

test('before any calendar has answered the tray says only the name, unless it records', () => {
  const nothing = { current: [], next: [], today: [], tomorrow: [], stale: false };
  const now = new Date('2026-11-25T12:00:00Z');
  expect(trayText(nothing, { state: 'idle' }, now, { maxTitle: 30, known: false })).toBe('Anotaçaí');
  expect(trayText(nothing, { state: 'idle' }, now, { maxTitle: 30, known: true })).toBe('No more meetings');
  expect(trayText(nothing, { state: 'idle' }, now, { maxTitle: 30 })).toBe('No more meetings');
  expect(trayText(nothing, { state: 'paused' }, now, { maxTitle: 30, known: false })).toBe('● PAUSED');
});

import { expect, test } from 'vitest';
import { pollWindow, sameWindow } from '../../../../src/core/calendar/pollWindow.ts';

test.each([
  // now, zone, from, to
  ['2026-11-25T12:00:00Z', 'UTC', '2026-11-24T00:00:00.000Z', '2026-11-28T00:00:00.000Z'],
  ['2026-11-25T02:59:59Z', 'America/Sao_Paulo', '2026-11-23T03:00:00.000Z', '2026-11-27T03:00:00.000Z'],
  ['2026-11-25T03:00:00Z', 'America/Sao_Paulo', '2026-11-24T03:00:00.000Z', '2026-11-28T03:00:00.000Z'],
  ['2026-11-24T15:00:00Z', 'Asia/Tokyo', '2026-11-23T15:00:00.000Z', '2026-11-27T15:00:00.000Z'],
  // Clocks go back on 25 October: the day before has 25 hours.
  ['2026-10-26T12:00:00Z', 'Europe/Lisbon', '2026-10-24T23:00:00.000Z', '2026-10-29T00:00:00.000Z'],
  // A year and a leap day.
  ['2027-12-31T23:30:00Z', 'Asia/Kolkata', '2027-12-30T18:30:00.000Z', '2028-01-03T18:30:00.000Z'],
  ['2028-02-28T12:00:00Z', 'UTC', '2028-02-27T00:00:00.000Z', '2028-03-02T00:00:00.000Z'],
])('at %s in %s: from the start of yesterday to the end of the day after tomorrow', (now, zone, from, to) => {
  const window = pollWindow(new Date(now), zone);
  expect([window.from.toISOString(), window.to.toISOString()]).toEqual([from, to]);
  expect(sameWindow(window, pollWindow(new Date(now), zone))).toBe(true);
});

test('either end makes it another window', () => {
  const [a, b, c] = [1, 2, 3].map((ms) => new Date(ms)) as [Date, Date, Date];
  expect(sameWindow({ from: a, to: b }, { from: a, to: c })).toBe(false);
  expect(sameWindow({ from: a, to: c }, { from: b, to: c })).toBe(false);
});

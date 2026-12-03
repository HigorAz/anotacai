import { expect, test } from 'vitest';
import { findOverlaps } from '../../../../src/core/calendar/overlap.ts';
import { allDay, event } from './make.ts';

const at = (title: string, time: string, offset = '-03:00') =>
  event(title, `2026-11-24T${time}:00${offset}`, `2026-11-24T23:00:00${offset}`);
const groups = (...args: Parameters<typeof findOverlaps>) =>
  findOverlaps(...args).map((g) => g.map((e) => e.title));

test('two events starting within 5 minutes form one overlap group', () => {
  expect(groups([at('a', '15:00'), at('b', '15:05')])).toEqual([['a', 'b']]);
  expect(groups([at('a', '15:00'), at('b', '15:06')])).toEqual([]);
});

test('sorts by start then title and compares instants, not text', () => {
  expect(groups([at('late', '12:02', '-06:00'), at('b', '15:00'), at('a', '15:00')])).toEqual([
    ['a', 'b', 'late'],
  ]);
});

test('neighbours chain into one group, separate groups stay apart', () => {
  expect(
    groups([
      at('a', '15:00'),
      at('b', '15:04'),
      at('c', '15:08'),
      at('x', '16:00'),
      at('y', '16:00'),
      at('z', '17:00'),
    ]),
  ).toEqual([
    ['a', 'b', 'c'],
    ['x', 'y'],
  ]);
});

test('the window is a parameter and all-day events never overlap', () => {
  expect(groups([at('a', '15:00'), at('b', '15:05')], 60_000)).toEqual([]);
  expect(groups([allDay('p', '2026-11-24', '2026-11-25'), allDay('q', '2026-11-24', '2026-11-25')])).toEqual(
    [],
  );
});

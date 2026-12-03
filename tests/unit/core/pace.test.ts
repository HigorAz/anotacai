import { expect, test } from 'vitest';
import {
  measurePace,
  PACE_MOST,
  PACE_REFERENCE_MS,
  paced,
  paceFrom,
  paceOf,
} from '../../../src/core/pace.ts';

test('a computer as fast as the reference or faster has a pace of 1: no limit gets shorter', () => {
  expect([PACE_REFERENCE_MS, PACE_REFERENCE_MS / 2, 0.01].map(paceOf)).toEqual([1, 1, 1]);
});

test('a slower one has the pace of how much slower it is, and never more than the most', () => {
  expect(paceOf(PACE_REFERENCE_MS * 1.5)).toBeCloseTo(1.5);
  expect(paceOf(PACE_REFERENCE_MS * 2)).toBe(PACE_MOST);
  expect(paceOf(PACE_REFERENCE_MS * 50)).toBe(PACE_MOST);
});

test('what is no time counts as 1', () => {
  expect([0, -1, Number.NaN, Number.POSITIVE_INFINITY].map(paceOf)).toEqual([1, 1, 1, 1]);
});

test('a pace told by someone else is taken only from 1 to the most', () => {
  expect([1, 1.5, PACE_MOST].map(paceFrom)).toEqual([1, 1.5, PACE_MOST]);
  expect([0.5, PACE_MOST + 0.01, Number.NaN, '2', null, undefined, {}].map(paceFrom)).toEqual([
    1, 1, 1, 1, 1, 1, 1,
  ]);
});

test('the measure takes the least of its runs, after two that only warm up', () => {
  // The clock is read twice a run: 9 ms, 3 ms and 6 ms runs, then 3 ms ones.
  const runs = [9, 3, 6];
  let at = 0;
  let reads = 0;
  const now = () => {
    if (reads++ % 2 === 1) at += runs[(reads >> 1) - 1] ?? 3;
    return at;
  };
  expect(measurePace(now)).toBe(paceOf(3));
  expect(reads).toBe(14);
});

test('on this computer it is a pace from 1 to the most', () => {
  const pace = measurePace();
  expect(pace).toBeGreaterThanOrEqual(1);
  expect(pace).toBeLessThanOrEqual(PACE_MOST);
});

test('a paced clock runs slower by the pace, so a limit on it is that much longer', () => {
  let ms = 0;
  const clock = paced(() => ms, 2);
  ms = 3000;
  expect(clock()).toBe(1500);
  expect(paced(() => ms, 1)()).toBe(3000);
});

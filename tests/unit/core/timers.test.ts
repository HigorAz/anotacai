import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Late, Timers } from '../../../src/core/timers.ts';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const create = () =>
  new Timers((fn, ms) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  });

test('work in its time gives its value or its error, and leaves no timer', async () => {
  const timers = create();
  expect(await timers.within(100, Promise.resolve(1))).toBe(1);
  await expect(timers.within(100, Promise.reject(new Error('no')))).rejects.toThrow('no');
  expect(vi.getTimerCount()).toBe(0);
});

test('work that takes too long is Late, at the very time and not before', async () => {
  const timers = create();
  const seen: unknown[] = [];
  timers.within(100, new Promise(() => {})).catch((e) => seen.push(e));
  await vi.advanceTimersByTimeAsync(99);
  expect(seen).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(seen).toEqual([expect.any(Late)]);
});

test('closed, none is left and none starts', () => {
  const timers = create();
  const ran: number[] = [];
  timers.after(100, () => ran.push(1));
  const cancel = timers.after(100, () => ran.push(2));
  cancel();
  expect(vi.getTimerCount()).toBe(1);
  timers.close();
  expect(vi.getTimerCount()).toBe(0);
  timers.after(100, () => ran.push(3));
  vi.advanceTimersByTime(1000);
  expect(ran).toEqual([]);
});

import { expect, test } from 'vitest';
import { reportStartFailure } from '../../../../src/core/shell/startup.ts';

function setUp() {
  const calls: unknown[] = [];
  let settle: () => void = () => {};
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const timers: { fn: () => void; ms: number }[] = [];
  const deps = {
    showError: (title: string, message: string) => {
      calls.push([title, message]);
    },
    settled: (): Promise<unknown> => settled,
    later: (fn: () => void, ms: number) => timers.push({ fn, ms }),
    exit: (code: number) => {
      calls.push(code);
    },
  };
  /** Runs the timers that are due by then, in order. */
  const at = (ms: number) => {
    for (const t of timers.toSorted((a, b) => a.ms - b.ms)) if (t.ms <= ms) t.fn();
  };
  return { calls, deps, settle, timers, at, turn: () => new Promise((r) => setImmediate(r)) };
}

const BOX = ['Anotaçaí could not start', 'no tray'];

test('a start that fails shows an error box and quits with code 1', async () => {
  const { calls, deps, settle, timers, at, turn } = setUp();
  reportStartFailure(new Error('no tray'), deps);
  // The box comes at once. Quitting waits until Electron is ready, and then for a turn of its own.
  expect(calls).toEqual([BOX]);
  await turn();
  at(1000);
  expect(calls).toEqual([BOX]);
  settle();
  await turn();
  expect(calls).toEqual([BOX]);
  expect(timers.map((t) => t.ms)).toEqual([10_000, 100]);
  at(100);
  expect(calls).toEqual([BOX, 1]);
  // Once.
  at(10_000);
  expect(calls).toEqual([BOX, 1]);
});

test('it quits even when the box cannot be shown', async () => {
  const { calls, deps, settle, at, turn } = setUp();
  reportStartFailure('a thrown string', {
    ...deps,
    showError: () => {
      throw new Error('no display');
    },
  });
  settle();
  await turn();
  at(100);
  expect(calls).toEqual([1]);
});

test.each([
  ['fails', () => Promise.reject(new Error('never'))],
  [
    'throws',
    () => {
      throw new Error('at once');
    },
  ],
])('it quits even when waiting for Electron %s', async (_, settled) => {
  const { calls, deps, at, turn } = setUp();
  expect(() => reportStartFailure(new Error('no tray'), { ...deps, settled })).not.toThrow();
  await turn();
  at(100);
  expect(calls).toEqual([BOX, 1]);
});

test('it quits after 10 s when Electron never becomes ready', async () => {
  const { calls, deps, at, turn } = setUp();
  reportStartFailure(new Error('no tray'), { ...deps, settled: () => new Promise(() => {}) });
  await turn();
  at(9999);
  expect(calls).toEqual([BOX]);
  at(10_000);
  expect(calls).toEqual([BOX, 1]);
});

test('a first try to quit that throws leaves the second one', async () => {
  const { calls, deps, settle, at, turn } = setUp();
  let tries = 0;
  reportStartFailure(new Error('no tray'), {
    ...deps,
    exit: (code) => {
      if (++tries === 1) throw new Error('not yet');
      calls.push(code);
    },
  });
  settle();
  await turn();
  expect(() => at(100)).toThrow('not yet');
  at(10_000);
  expect(calls).toEqual([BOX, 1]);
});

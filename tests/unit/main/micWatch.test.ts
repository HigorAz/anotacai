import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, test } from 'vitest';
import { startMicWatch, type WatchChild } from '../../../src/main/micWatch/mac.ts';

class Child extends EventEmitter {
  stdout = new PassThrough();
  stdin = new PassThrough();
  killed = false;
  kill() {
    this.killed = true;
    return true;
  }
}

function setup(spawnThrows = false) {
  const children: Child[] = [];
  const live: boolean[] = [];
  const said: string[] = [];
  const logs: string[] = [];
  const timers: { action: () => void; ms: number }[] = [];
  const watch = startMicWatch({
    spawn: () => {
      if (spawnThrows) throw new Error('ENOENT /some/path');
      const c = new Child();
      children.push(c);
      return c as unknown as WatchChild;
    },
    timers: {
      set: (action, ms) => timers.push({ action, ms }),
      clear: () => {},
    },
    live: (on) => {
      live.push(on);
      said.push(on ? 'live' : 'idle');
    },
    unknown: () => said.push('unknown'),
    log: (code) => logs.push(code),
  });
  return { children, live, said, logs, timers, watch };
}

const flush = () => new Promise((r) => setImmediate(r));

test('each line of the helper is a change, also when lines come in pieces', async () => {
  const { children, live, logs } = setup();
  const c = children[0] as Child;
  c.stdout.write('{"live":true}\n{"li');
  c.stdout.write('ve":false}\nnoise\n{"error":"no-device"}\n');
  await flush();
  expect(live).toEqual([true, false]);
  expect(logs).toEqual(['mic-watch-no-device']);
});

test('a helper that ends counts as idle and is started again, later each time', async () => {
  const { children, live, timers } = setup();
  (children[0] as Child).emit('exit');
  expect(live).toEqual([false]);
  expect(timers.map((t) => t.ms)).toEqual([1000]);
  timers[0]?.action();
  (children[1] as Child).emit('exit');
  expect(timers.map((t) => t.ms)).toEqual([1000, 5000]);
});

test('stop closes its stdin, kills it and starts nothing more', async () => {
  const { children, timers, watch } = setup();
  const c = children[0] as Child;
  let closed = false;
  c.stdin.on('finish', () => {
    closed = true;
  });
  watch.stop();
  c.emit('exit');
  await flush();
  expect(closed).toBe(true);
  expect(c.killed).toBe(true);
  expect(timers).toEqual([]);
});

test('a helper that cannot start is tried again and logged by code only', () => {
  const { logs, timers } = setup(true);
  expect(logs).toEqual(['mic-watch-spawn']);
  expect(timers).toHaveLength(1);
});

test('a helper that worked starts again after the shortest wait', async () => {
  const { children, timers } = setup();
  (children[0] as Child).emit('exit');
  timers[0]?.action();
  (children[1] as Child).emit('exit');
  timers[1]?.action();
  const third = children[2] as Child;
  third.stdout.write('{"live":true}\n');
  await flush();
  third.emit('exit');
  expect(timers.map((t) => t.ms)).toEqual([1000, 5000, 1000]);
});

// For the offer a helper that ended is as good as an idle microphone. For stopping a recording because its call
// is over it is not: nobody knows, and it is told so, last.
test('a helper that ends says that it is not known whether the microphone is used', async () => {
  const { children, said } = setup();
  const c = children[0] as Child;
  c.stdout.write('{"live":true}\n');
  await flush();
  c.emit('exit');
  expect(said).toEqual(['live', 'idle', 'unknown']);
});

test('one that could not be started says so too', () => {
  const { said } = setup(true);
  expect(said).toEqual([]);
});

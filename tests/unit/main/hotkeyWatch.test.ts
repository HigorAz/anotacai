import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, test } from 'vitest';
import { startHotkeyWatch } from '../../../src/main/hotkeyWatch/mac.ts';
import type { WatchChild } from '../../../src/main/micWatch/mac.ts';

class Child extends EventEmitter {
  stdout = new PassThrough();
  stdin = new PassThrough();
  killed = false;
  kill() {
    this.killed = true;
    return true;
  }
}

function setup(spawnThrows = false, windows = false) {
  const children: Child[] = [];
  const args: string[][] = [];
  const downs: boolean[] = [];
  const failed: string[] = [];
  const unavailable: number[] = [];
  const logs: string[] = [];
  const timers: { action: () => void; ms: number }[] = [];
  const watch = startHotkeyWatch({
    spawn: (a) => {
      args.push(a);
      if (spawnThrows) throw new Error('ENOENT /some/path');
      const c = new Child();
      children.push(c);
      return c as unknown as WatchChild;
    },
    timers: { set: (action, ms) => timers.push({ action, ms }), clear: () => {} },
    keys: { keyCode: 2, modifiers: 6144 },
    down: (d) => downs.push(d),
    failed: (code) => failed.push(code),
    ...(windows && { unavailable: () => unavailable.push(1) }),
    log: (code) => logs.push(code),
  });
  return { children, args, downs, failed, unavailable, logs, timers, watch };
}

const flush = () => new Promise((r) => setImmediate(r));

test('the helper is asked to watch the keys by their code and modifier bits', () => {
  const { args } = setup();
  expect(args).toEqual([['hotkey', 'watch', '2', '6144']]);
});

test('each line is a press or a release, also when lines come in pieces; a repeat says nothing', async () => {
  const { children, downs, logs } = setup();
  const c = children[0] as Child;
  c.stdout.write('{"down":true}\n{"do');
  c.stdout.write('wn":true}\n{"down":false}\nnoise\n{"error":"handler"}\n');
  await flush();
  expect(downs).toEqual([true, false]);
  expect(logs).toEqual(['hotkey-watch-handler']);
});

test('keys another app holds are told once and never tried again', async () => {
  const { children, failed, timers } = setup();
  const c = children[0] as Child;
  c.stdout.write('{"error":"register"}\n');
  await flush();
  c.emit('exit');
  expect(failed).toEqual(['register']);
  expect(timers).toEqual([]);
  expect(children).toHaveLength(1);
});

test('a helper that ends while the key is down tells it up, and is started again, later each time', async () => {
  const { children, downs, timers } = setup();
  (children[0] as Child).stdout.write('{"down":true}\n');
  await flush();
  (children[0] as Child).emit('exit');
  expect(downs).toEqual([true, false]);
  expect(timers.map((t) => t.ms)).toEqual([1000]);
  timers[0]?.action();
  (children[1] as Child).emit('exit');
  expect(timers.map((t) => t.ms)).toEqual([1000, 5000]);
  expect(downs).toEqual([true, false]);
});

test('stop closes its stdin, kills it, tells a held key up and starts nothing more', async () => {
  const { children, downs, timers, watch } = setup();
  const c = children[0] as Child;
  c.stdout.write('{"down":true}\n');
  await flush();
  let closed = false;
  c.stdin.on('finish', () => {
    closed = true;
  });
  watch.stop();
  c.emit('exit');
  await flush();
  expect(closed).toBe(true);
  expect(c.killed).toBe(true);
  expect(downs).toEqual([true, false]);
  expect(timers).toEqual([]);
});

test('a helper that cannot start is tried again and logged by code only', () => {
  const { logs, timers } = setup(true);
  expect(logs).toEqual(['hotkey-watch-spawn']);
  expect(timers).toHaveLength(1);
});

test('a watch that says it is restricted cannot run here: that is told once, and it is not started again', async () => {
  const { children, unavailable, failed, timers } = setup(false, true);
  const c = children[0] as Child;
  c.stdout.write('{"error":"restricted"}\r\n');
  await flush();
  c.emit('exit', 3);
  expect(unavailable).toEqual([1]);
  expect(failed).toEqual([]);
  expect(timers).toEqual([]);
  expect(children).toHaveLength(1);
});

test('on Windows a watch that ends three times with no press between is one that cannot run here', async () => {
  const { children, unavailable, timers } = setup(false, true);
  for (let i = 0; i < 3; i++) {
    (children.at(-1) as Child).emit('exit', 1);
    timers.at(-1)?.action();
  }
  expect(unavailable).toEqual([]);
  (children.at(-1) as Child).emit('exit', 1);
  expect(unavailable).toEqual([1]);
  expect(children).toHaveLength(4);
});

test('on macOS a helper that keeps ending is started again, longer apart, for as long as it is wanted', async () => {
  const { children, timers } = setup();
  for (let i = 0; i < 6; i++) {
    (children.at(-1) as Child).emit('exit', 1);
    timers.at(-1)?.action();
  }
  expect(children).toHaveLength(7);
  expect(timers.map((t) => t.ms)).toEqual([1000, 5000, 15_000, 60_000, 60_000, 60_000]);
});

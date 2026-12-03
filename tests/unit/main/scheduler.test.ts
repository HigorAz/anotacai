import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const electron = vi.hoisted(() => ({
  powerMonitor: undefined as unknown,
  local: new Map<string, () => void>(),
  fail: false,
}));
vi.mock('electron', () => ({
  systemPreferences: {
    subscribeLocalNotification: (name: string, fn: () => void) => {
      if (electron.fail) throw new Error('no notifications');
      electron.local.set(name, fn);
    },
  },
  get powerMonitor() {
    return electron.powerMonitor;
  },
}));
const { startScheduler } = await import('../../../src/main/scheduler.ts');

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-11-24T17:30:20Z') });
  electron.powerMonitor = new EventEmitter();
  electron.local.clear();
  electron.fail = false;
});
afterEach(() => {
  vi.useRealTimers();
});

const NOTHING = { current: [], next: [], today: [], tomorrow: [], stale: false };

test.each(['resume', 'unlock-screen'])('%s renders at once', (event) => {
  const times: string[] = [];
  const ticker = startScheduler({
    agenda: () => NOTHING,
    recording: () => ({ state: 'idle' }),
    render: (_agenda, _recording, now) => times.push(now.toISOString()),
  });
  // The clock moves while timers do not run, as when the computer sleeps.
  vi.setSystemTime(new Date('2026-11-24T19:30:20Z'));
  (electron.powerMonitor as EventEmitter).emit(event);
  expect(times).toEqual(['2026-11-24T17:30:20.000Z', '2026-11-24T19:30:20.000Z']);
  expect(vi.getTimerCount()).toBe(1);
  ticker.stop();
  expect(vi.getTimerCount()).toBe(0);
});

function watch(platform: string) {
  const times: string[] = [];
  const ticker = startScheduler(
    {
      agenda: () => NOTHING,
      recording: () => ({ state: 'idle' }),
      render: (_agenda, _recording, now) => times.push(now.toISOString()),
    },
    platform,
  );
  return { times, ticker };
}

test('on macOS a changed clock renders at once', () => {
  const { times, ticker } = watch('darwin');
  vi.setSystemTime(new Date('2026-11-24T16:00:20Z'));
  electron.local.get('NSSystemClockDidChangeNotification')?.();
  expect(times).toEqual(['2026-11-24T17:30:20.000Z', '2026-11-24T16:00:20.000Z']);
  expect(vi.getTimerCount()).toBe(1);
  ticker.stop();
});

test('on Windows nothing listens for a changed clock, and the next tick shows it within 60 s', () => {
  const { times, ticker } = watch('win32');
  expect(electron.local.size).toBe(0);
  vi.setSystemTime(new Date('2026-11-24T16:00:20Z'));
  vi.advanceTimersByTime(60_000);
  expect(times.length).toBeGreaterThan(1);
  expect(times[1]).toMatch(/^2026-11-24T16:0[01]:/);
  expect(vi.getTimerCount()).toBe(1);
  ticker.stop();
});

test('a system that cannot be listened to does not end the start', () => {
  electron.fail = true;
  const { times, ticker } = watch('darwin');
  expect(times).toHaveLength(1);
  ticker.stop();
});

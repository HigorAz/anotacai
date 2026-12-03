import { beforeEach, expect, test, vi } from 'vitest';
import type { HotkeyAction } from '../../../src/core/hotkeys.ts';

const electron = vi.hoisted(() => ({
  held: new Map<string, () => void>(),
  taken: new Set<string>(),
  calls: [] as string[],
}));
vi.mock('electron', () => ({
  globalShortcut: {
    register(accelerator: string, fn: () => void) {
      electron.calls.push(`register ${accelerator}`);
      if (electron.taken.has(accelerator)) return false;
      electron.held.set(accelerator, fn);
      return true;
    },
    unregister(accelerator: string) {
      electron.calls.push(`unregister ${accelerator}`);
      electron.held.delete(accelerator);
    },
  },
}));
const { createHotkeys } = await import('../../../src/main/hotkeys.ts');

beforeEach(() => {
  electron.held.clear();
  electron.taken.clear();
  electron.calls.length = 0;
});

function setUp(first: { action: HotkeyAction; accelerator: string }[]) {
  const world = { plan: first, ran: [] as HotkeyAction[], said: [] as string[] };
  const hotkeys = createHotkeys({
    plan: () => world.plan,
    run: (action) => world.ran.push(action),
    log: (line) => world.said.push(line),
  });
  return { world, hotkeys };
}

test('each hotkey runs its action', () => {
  const { world } = setUp([
    { action: 'join-next', accelerator: 'Control+Alt+J' },
    { action: 'record', accelerator: 'Control+Alt+R' },
  ]);
  electron.held.get('Control+Alt+J')?.();
  electron.held.get('Control+Alt+R')?.();
  expect(world.ran).toEqual(['join-next', 'record']);
});

test('a changed setting moves the hotkey; an unchanged one is left alone', () => {
  const { world, hotkeys } = setUp([{ action: 'join-next', accelerator: 'Control+Alt+J' }]);
  hotkeys.apply();
  expect(electron.calls).toEqual(['register Control+Alt+J']);
  world.plan = [{ action: 'join-next', accelerator: 'Control+Alt+K' }];
  hotkeys.apply();
  expect(electron.calls).toEqual([
    'register Control+Alt+J',
    'unregister Control+Alt+J',
    'register Control+Alt+K',
  ]);
  expect([...electron.held.keys()]).toEqual(['Control+Alt+K']);
});

test('one that another app holds is said once, without what it does, and the others still work', () => {
  electron.taken.add('Control+Alt+J');
  const { world, hotkeys } = setUp([
    { action: 'join-next', accelerator: 'Control+Alt+J' },
    { action: 'pause', accelerator: 'Control+Alt+P' },
  ]);
  expect(world.said).toEqual(['hotkeys: join-next could not be registered']);
  expect([...electron.held.keys()]).toEqual(['Control+Alt+P']);
  expect(hotkeys.failed()).toEqual(['join-next']);
});

test('while a field listens every hotkey is let go, and taken back after it, or after 30 s at most', () => {
  vi.useFakeTimers();
  try {
    const { world, hotkeys } = setUp([
      { action: 'join-next', accelerator: 'Control+Alt+J' },
      { action: 'record', accelerator: 'Control+Alt+R' },
    ]);
    const held = () => [...electron.held.keys()];
    expect(held()).toEqual(['Control+Alt+J', 'Control+Alt+R']);
    hotkeys.suspend();
    expect(held()).toEqual([]);
    // A setting saved while it listens registers nothing until it is over.
    world.plan = [{ action: 'join-next', accelerator: 'Control+Alt+K' }];
    hotkeys.apply();
    expect(held()).toEqual([]);
    hotkeys.resume();
    expect(held()).toEqual(['Control+Alt+K']);
    hotkeys.resume();
    expect(electron.calls.filter((c) => c.startsWith('register'))).toHaveLength(3);
    // Listening again starts the 30 s again; then the keys come back by themselves.
    hotkeys.suspend();
    vi.advanceTimersByTime(20_000);
    hotkeys.suspend();
    vi.advanceTimersByTime(29_999);
    expect(held()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(held()).toEqual(['Control+Alt+K']);
  } finally {
    vi.useRealTimers();
  }
});

test('closing while a field listens takes nothing back later', () => {
  vi.useFakeTimers();
  try {
    const { hotkeys } = setUp([{ action: 'join-next', accelerator: 'Control+Alt+J' }]);
    hotkeys.suspend();
    hotkeys.close();
    vi.advanceTimersByTime(60_000);
    expect([...electron.held.keys()]).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test('closing lets every hotkey go', () => {
  const { hotkeys } = setUp([{ action: 'join-next', accelerator: 'Control+Alt+J' }]);
  hotkeys.close();
  expect(electron.held.size).toBe(0);
});

test('an action that fails is said, and the hotkey keeps working', () => {
  const said: string[] = [];
  createHotkeys({
    plan: () => [{ action: 'join-next', accelerator: 'Control+Alt+J' }],
    run: () => {
      throw new Error('a private title');
    },
    log: (line) => said.push(line),
  });
  electron.held.get('Control+Alt+J')?.();
  expect(said).toEqual(['hotkeys: join-next failed']);
});

test('a key the helper holds is never an Electron shortcut; its presses and releases are told, and a suspend stops it', () => {
  const watches: {
    accelerator: string;
    stopped: boolean;
    tell: { down(d: boolean): void; failed(): void };
  }[] = [];
  const told: string[] = [];
  const plan = [
    { action: 'record' as const, accelerator: 'Control+Alt+R' },
    { action: 'dictate' as const, accelerator: 'Control+Alt+D' },
  ];
  const hotkeys = createHotkeys({
    plan: () => plan,
    run: (action) => told.push(`run ${action}`),
    log: () => {},
    hold(action, accelerator, tell) {
      if (action !== 'dictate') return undefined;
      const w = { accelerator, stopped: false, tell };
      watches.push(w);
      return {
        stop: () => {
          w.stopped = true;
        },
      };
    },
    held: (action, isDown) => told.push(`${action} ${isDown ? 'down' : 'up'}`),
  });
  expect(electron.calls).toEqual(['register Control+Alt+R']);
  expect(watches.map((w) => w.accelerator)).toEqual(['Control+Alt+D']);
  watches[0]?.tell.down(true);
  watches[0]?.tell.down(false);
  expect(told).toEqual(['dictate down', 'dictate up']);
  hotkeys.suspend();
  expect(watches[0]?.stopped).toBe(true);
  hotkeys.resume();
  expect(watches).toHaveLength(2);
  expect(watches[1]?.stopped).toBe(false);
  watches[1]?.tell.failed();
  expect(hotkeys.failed()).toEqual(['dictate']);
  hotkeys.close();
  expect(watches[1]?.stopped).toBe(true);
});

// ---- A key held with its release, where there is a watch for it ----

function held(first: { action: HotkeyAction; accelerator: string }[]) {
  const world = { plan: first, ran: [] as HotkeyAction[], said: [] as string[], presses: [] as string[] };
  const watches: {
    action: HotkeyAction;
    stopped: boolean;
    tell: { unavailable(): void; down(d: boolean): void };
  }[] = [];
  const hotkeys = createHotkeys({
    plan: () => world.plan,
    run: (action) => world.ran.push(action),
    log: (line) => world.said.push(line),
    hold(action, _accelerator, tell) {
      if (action !== 'dictate') return undefined;
      const watch = { action, stopped: false, tell };
      watches.push(watch);
      return {
        stop() {
          watch.stopped = true;
        },
      };
    },
    held: (action, isDown) => world.presses.push(`${action} ${isDown}`),
  });
  return { world, hotkeys, watches };
}

const DICTATE = { action: 'dictate' as const, accelerator: 'Control+Alt+D' };

test('a key with a watch is held by it, with its release, and not by Electron', () => {
  const { world, hotkeys, watches } = held([DICTATE, { action: 'record', accelerator: 'Control+Alt+R' }]);
  expect(electron.held.has('Control+Alt+D')).toBe(false);
  expect(electron.held.has('Control+Alt+R')).toBe(true);
  expect(hotkeys.held()).toEqual(['dictate']);
  watches[0]?.tell.down(true);
  watches[0]?.tell.down(false);
  expect(world.presses).toEqual(['dictate true', 'dictate false']);
});

test('a watch that cannot run on this computer gives the key to Electron, where a press is a tap', () => {
  const { world, hotkeys, watches } = held([DICTATE]);
  watches[0]?.tell.unavailable();
  expect(watches[0]?.stopped).toBe(true);
  expect(hotkeys.held()).toEqual([]);
  expect(hotkeys.failed()).toEqual([]);
  electron.held.get('Control+Alt+D')?.();
  expect(world.ran).toEqual(['dictate']);
  expect(world.said).toEqual(['hotkeys: dictate is held without its release']);
  // Said a second time, or after the keys were changed, it does nothing.
  watches[0]?.tell.unavailable();
  expect(electron.calls.filter((c) => c === 'register Control+Alt+D')).toHaveLength(1);
  hotkeys.close();
  expect(electron.held.size).toBe(0);
});

test('a watch that says so after the plan changed is not listened to', () => {
  const { world, hotkeys, watches } = held([DICTATE]);
  world.plan = [{ action: 'dictate', accelerator: 'Control+Alt+T' }];
  hotkeys.apply();
  watches[0]?.tell.unavailable();
  expect(electron.held.size).toBe(0);
  expect(hotkeys.held()).toEqual(['dictate']);
});

test('when Electron cannot take the key either, it is one another app holds', () => {
  const { hotkeys, watches } = held([DICTATE]);
  electron.taken.add('Control+Alt+D');
  watches[0]?.tell.unavailable();
  expect(hotkeys.failed()).toEqual(['dictate']);
});

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { WINDOW_KINDS } from '../../../src/core/windows.ts';
import type { Bridge } from '../../../src/shared/ipc.ts';
import { INVOKE_CHANNELS, PUSH_CHANNELS, SURFACES } from '../../../src/shared/ipc.ts';

const electron = vi.hoisted(() => ({
  exposed: {} as Record<string, unknown>,
  invoked: [] as unknown[],
  listening: new Map<string, (event: unknown, value: unknown) => void>(),
}));
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (name: string, value: unknown) => (electron.exposed[name] = value) },
  webUtils: { getPathForFile: (file: { name: string }) => `/Users/ana/Music/${file.name}` },
  ipcRenderer: {
    invoke: (...args: unknown[]) => Promise.resolve(electron.invoked.push(args)),
    on: (channel: string, fn: (event: unknown, value: unknown) => void) =>
      electron.listening.set(channel, fn),
    off: (channel: string) => electron.listening.delete(channel),
  },
}));

const argv = [...process.argv];
afterEach(() => {
  process.argv = [...argv];
  electron.exposed = {};
  electron.invoked.length = 0;
  electron.listening.clear();
});

/** The preload as a window of this kind runs it. */
async function load(...args: string[]): Promise<Bridge<'settings'>> {
  process.argv = [...argv, ...args];
  vi.resetModules();
  await import('../../../src/preload/index.ts');
  return electron.exposed.anotacai as Bridge<'settings'>;
}

test('a window sees one name with two functions', async () => {
  const bridge = await load('--anotacai-window=settings');
  expect(Object.keys(electron.exposed)).toEqual(['anotacai']);
  expect(Object.keys(bridge).toSorted()).toEqual(['invoke', 'on']);
});

test.each(WINDOW_KINDS)('the %s window may ask on its own channels and on no other', async (kind) => {
  const bridge = (await load(`--anotacai-window=${kind}`)) as unknown as Bridge<typeof kind>;
  const ask = bridge.invoke as (channel: string, ...args: unknown[]) => Promise<unknown>;
  const mine = SURFACES[kind].invoke as readonly string[];
  for (const channel of INVOKE_CHANNELS) {
    const before = electron.invoked.length;
    if (mine.includes(channel)) {
      await ask(channel, 'a');
      expect(electron.invoked.at(-1)).toEqual([channel, 'a']);
    } else {
      await expect(ask(channel)).rejects.toThrow('unknown channel');
      expect(electron.invoked).toHaveLength(before);
    }
  }
});

test.each(WINDOW_KINDS)(
  'the %s window may listen to its own channels only, without seeing the event',
  async (kind) => {
    const bridge = (await load(`--anotacai-window=${kind}`)) as unknown as Bridge<typeof kind>;
    const listen = bridge.on as (channel: string, fn: (value: unknown) => void) => () => void;
    const mine = SURFACES[kind].push as readonly string[];
    for (const channel of PUSH_CHANNELS) {
      if (!mine.includes(channel)) {
        expect(() => listen(channel, () => {})).toThrow('unknown channel');
        continue;
      }
      const heard: unknown[] = [];
      const stop = listen(channel, (value) => heard.push(value));
      electron.listening.get(channel)?.({ sender: 'secret' }, 'value');
      expect(heard).toEqual(['value']);
      stop();
    }
    expect(electron.listening.size).toBe(0);
  },
);

test.each([
  ['no window named', []],
  ['an unknown window', ['--anotacai-window=shell']],
  ['two windows named', ['--anotacai-window=card', '--anotacai-window=settings']],
])('with %s the bridge has no channel', async (_, args) => {
  const bridge = await load(...args);
  for (const channel of INVOKE_CHANNELS)
    await expect(bridge.invoke(channel as 'app:info')).rejects.toThrow('unknown channel');
  expect(() => bridge.on('settings:changed', () => {})).toThrow('unknown channel');
  expect(electron.invoked).toHaveLength(0);
});

test.each(['shell:open', '__proto__', 'constructor', ''])('a window may not ask for %j', async (channel) => {
  const bridge = await load('--anotacai-window=settings');
  await expect(bridge.invoke(channel as 'app:info')).rejects.toThrow('unknown channel');
  expect(electron.invoked).toHaveLength(0);
});

test('a drop on the popover sends the path of one file to be imported, and nothing for several or elsewhere', async () => {
  const heard = new Map<string, (event: unknown) => void>();
  const fake = { addEventListener: (type: string, fn: (event: unknown) => void) => heard.set(type, fn) };
  Object.assign(globalThis, { window: fake });
  try {
    const drop = (names: string[]) =>
      heard.get('drop')?.({ dataTransfer: { files: names.map((name) => ({ name })) } });
    await load('--anotacai-window=popover');
    drop(['call.m4a']);
    drop(['a.wav', 'b.wav']);
    expect(electron.invoked).toEqual([['popover:import', '/Users/ana/Music/call.m4a']]);
    heard.clear();
    await load('--anotacai-window=settings');
    expect(heard.has('drop')).toBe(false);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

// A sandboxed preload can load `electron` and nothing else: a package it asks for is not there, the script
// stops, the page gets no bridge and stays blank. The build leaves packages outside the script, so a package
// imported anywhere in what a preload imports is such a request. It happened: the options of the windows came
// to import a file that used zod, and every page of the test build was blank.
function packagesOf(entry: string): Map<string, string> {
  const found = new Map<string, string>();
  const seen = new Set<string>();
  const walk = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = readFileSync(file, 'utf8');
    // Imports and re-exports that are there when the script runs: all but `import type` and `export type`.
    for (const m of source.matchAll(
      /^(?:import|export)\s+(?!type\b)(?:([\w$*{},\s]*?)\s*from\s+)?['"]([^'"]+)['"]/gm,
    )) {
      const [, , from = ''] = m;
      // A list of types only (`import { type A } from`) is still walked: the compiler keeps it as an import
      // of nothing, which loads the file all the same. Only `import type` is gone when the script runs.
      if (from.startsWith('.')) {
        const next = join(dirname(file), from);
        expect(existsSync(next), `${file} imports ${from}`).toBe(true);
        walk(next);
      } else found.set(from, file);
    }
  };
  walk(entry);
  return found;
}

test.each(['index', 'capture', 'decode'])('the %s preload imports no package but electron', (name) => {
  const packages = packagesOf(`src/preload/${name}.ts`);
  packages.delete('electron');
  expect([...packages].map(([from, file]) => `${from} in ${file}`)).toEqual([]);
});

test('the walk above does see a package behind a file, and leaves types alone', () => {
  // The main process may have zod: its state file reader is where the walk must find it.
  expect([...packagesOf('src/core/display/liveState.ts').keys()]).toEqual(['zod']);
  // The bridge of the pages imports the windows' kinds as a type only.
  expect([...packagesOf('src/renderer/shared/bridge.tsx').keys()]).not.toContain('zod');
});

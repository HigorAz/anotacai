import { beforeEach, expect, test, vi } from 'vitest';
import type { UrlEffect } from '../../../src/core/urlScheme.ts';

const electron = vi.hoisted(() => ({
  listeners: new Map<string, ((...args: unknown[]) => void)[]>(),
  defaults: [] as unknown[][],
}));
vi.mock('electron', () => ({
  app: {
    on(name: string, fn: (...args: unknown[]) => void) {
      electron.listeners.set(name, [...(electron.listeners.get(name) ?? []), fn]);
    },
    setAsDefaultProtocolClient(...args: unknown[]) {
      electron.defaults.push(args);
      return true;
    },
  },
}));
const { listenForUrls, runUrlEffect } = await import('../../../src/main/urlScheme.ts');

beforeEach(() => {
  electron.listeners.clear();
  electron.defaults.length = 0;
});
const emit = (name: string, ...args: unknown[]) => {
  for (const fn of electron.listeners.get(name) ?? []) fn(...args);
};

function setUp(over: Partial<Parameters<typeof listenForUrls>[0]> = {}) {
  const got: unknown[] = [];
  const said: string[] = [];
  listenForUrls({
    platform: 'darwin',
    argv: ['/Applications/Anotacai.app/Contents/MacOS/Anotacai'],
    register: false,
    receive: (url) => got.push(url),
    log: (l) => said.push(l),
    ...over,
  });
  return { got, said };
}

test('macOS: open-url is taken, with the default prevented, even before the app is ready', () => {
  const { got } = setUp();
  let prevented = 0;
  emit('open-url', { preventDefault: () => prevented++ }, 'anotacai://open-today');
  expect(got).toEqual(['anotacai://open-today']);
  expect(prevented).toBe(1);
});

test('Windows: the URL comes in the arguments, at the first start and from a second one', () => {
  const { got, said } = setUp({
    platform: 'win32',
    argv: ['C:\\Anotacai\\Anotacai.exe', '--flag', 'anotacai://record-start/'],
  });
  expect(got).toEqual(['anotacai://record-start/']);
  emit('second-instance', {}, ['C:\\Anotacai\\Anotacai.exe', 'ANOTACAI://join-next', 'C:\\notes\\x.md']);
  expect(got).toEqual(['anotacai://record-start/', 'ANOTACAI://join-next']);
  emit('second-instance', {}, ['C:\\Anotacai\\Anotacai.exe']);
  expect(said).toEqual(['a second start was ignored: Anotaçaí is already running']);
});

test('only arguments that start with the scheme are taken, and never the program or its flags', () => {
  const { got } = setUp({
    platform: 'win32',
    argv: ['anotacai.exe', 'https://example.com', '--anotacai://x', 'xanotacai://open-today'],
  });
  expect(got).toEqual([]);
  emit('second-instance', {}, ['anotacai://open-today']);
  expect(got).toEqual([]);
});

test('macOS ignores URLs in its arguments, which only a program that started it could put there', () => {
  const { got } = setUp({ argv: ['/x/Anotacai', 'anotacai://record-stop'] });
  expect(got).toEqual([]);
});

test('the scheme is registered on Windows only when asked: the zip has no installer that would', () => {
  setUp({ platform: 'win32', register: true });
  // "Anotacai.exe" "--" "%1": after --, a link can never be read as a switch of the app.
  const once = [['anotacai', process.execPath, ['--']]];
  expect(electron.defaults).toEqual(once);
  setUp({ platform: 'win32', register: false });
  setUp({ platform: 'darwin', register: true });
  expect(electron.defaults).toEqual(once);
});

test('runUrlEffect does what the effect says and has no way to record', () => {
  const done: string[] = [];
  const deps = {
    join: (id: string) => done.push(`join ${id}`),
    showPopover: () => done.push('popover'),
    stop: () => done.push('stop'),
    pause: () => done.push('pause'),
    notice: (text: string) => done.push(`notice ${text}`),
  };
  const effects: UrlEffect[] = [
    { type: 'join', eventId: 'e1' },
    { type: 'show-popover' },
    { type: 'stop' },
    { type: 'pause' },
    { type: 'notice', text: 't' },
    { type: 'none' },
  ];
  for (const e of effects) runUrlEffect(e, deps);
  expect(done).toEqual(['join e1', 'popover', 'stop', 'pause', 'notice t']);
  expect(Object.keys(deps)).not.toContain('record');
});

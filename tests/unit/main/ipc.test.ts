import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, expect, test, vi } from 'vitest';
import { NO_ACCOUNTS } from '../../../src/core/calendar/accounts.ts';
import type { CalendarView } from '../../../src/core/calendar/view.ts';
import type { FirstRunView } from '../../../src/core/firstRun/view.ts';
import type { LiveView } from '../../../src/core/liveLines.ts';
import { defaultSettings } from '../../../src/core/settings/schema.ts';
import { WINDOW_KINDS } from '../../../src/core/windows.ts';

type Listener = (event: unknown, ...args: unknown[]) => unknown;
const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  windows: [] as unknown[],
}));
vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, fn: Listener) => electron.handlers.set(channel, fn) },
  BrowserWindow: { getAllWindows: () => electron.windows },
}));
const { hasWindows, pushToWindows, registerIpc } = await import('../../../src/main/ipc.ts');
const { INVOKE_CHANNELS, PRELOAD_ONLY, PUSH_CHANNELS, SURFACES } = await import('../../../src/shared/ipc.ts');

const DIR = join(process.cwd(), 'out', 'renderer');
const CALENDAR: CalendarView = {
  agenda: { current: [], next: [], today: [], tomorrow: [], stale: false },
  providers: [],
  actions: { allow: false, accounts: NO_ACCOUNTS },
};
const FIRST_RUN: FirstRunView = {
  platform: 'darwin',
  folder: '/Users/ana/notes/meetings',
  calendar: 'allow',
  microphone: 'ask',
  model: { state: 'missing', phase: 'download', done: 0, total: 1 },
  size: '487 MB download, 671 MB on disk',
};
const page = (kind: string) => `${pathToFileURL(DIR).href}/${kind}/index.html`;
const called: unknown[][] = [];
const refused: string[] = [];

beforeEach(() => {
  electron.handlers.clear();
  electron.windows = [];
  called.length = 0;
  refused.length = 0;
  const handler =
    <T>(channel: string, result: T) =>
    (...args: unknown[]): T => {
      called.push([channel, ...args]);
      return result;
    };
  registerIpc({
    rendererDir: DIR,
    isOurs: (sender) => (sender as { ours?: boolean }).ours === true,
    onRefused: (channel) => refused.push(channel),
    handlers: {
      'app:info': () => ({ version: '1', commit: 'c', platform: 'p' }),
      'popover:import': async () => ({ ok: true }),
      'settings:get': () => ({ settings: defaultSettings(), problems: [], revision: 'r' }),
      'settings:set': handler('settings:set', { settings: defaultSettings(), problems: [], revision: 'r' }),
      'calendar:get': () => CALENDAR,
      'calendar:refresh': async () => CALENDAR,
      'calendar:save-feed': async ({ name }) => ({ problems: [], id: name ?? '' }),
      'calendar:remove-feed': async (id) => ({ problems: [], id }),
      'calendar:allow': async () => CALENDAR,
      'calendar:connect': async () => CALENDAR,
      'calendar:sign-in-again': async () => CALENDAR,
      'calendar:disconnect': async () => CALENDAR,
      'calendar:rename-account': async () => CALENDAR,
      'calendar:google-client': async () => ({ calendar: CALENDAR }),
      'calendar:copy-admin-link': () => true,
      'settings:hotkeys': () => ({ taken: [] }),
      'settings:hotkeys-listen': () => undefined,
      'settings:folders': () => ({ meetings: '/Users/ana/notes/meetings' }),
      'settings:claude': async () => ({ keySet: false, cliFound: false }),
      'settings:claude-key': async () => ({ keySet: true, cliFound: false }),
      'settings:claude-key-remove': async () => ({ keySet: false, cliFound: false }),
      'settings:claude-find': async () => ({ keySet: false, cliFound: false }),
      'settings:claude-choose': async () => ({ keySet: false, cliFound: false }),
      'settings:connect': async () => ({ ok: false, reason: 'r', looked: [] }),
      'settings:connect-copy': async () => false,
      'settings:connect-test': async () => ({ ok: false, message: 'm' }),
      'settings:rule-preview': handler('settings:rule-preview', { matches: [], unsure: [] }),
      'settings:list': () => ({ settings: defaultSettings(), problems: [], revision: 'r' }),
      'settings:held': () => [],
      'settings:microphones': async () => ({ names: [], asked: false }),
      'settings:turbo': () => ({ state: 'missing', phase: 'download', done: 0, total: 1 }),
      'settings:turbo-download': () => ({ state: 'downloading', phase: 'download', done: 0, total: 1 }),
      'settings:turbo-pause': () => ({ state: 'paused', phase: 'download', done: 0, total: 1 }),
      'settings:held-decide': async () => [],
      'dictation:strip': () => ({ state: 'listening', done: '', open: '' }),
      'dictation:status': async () => ({ supported: true, accessibility: 'not-allowed' }),
      'dictation:allow': async () => ({ supported: true, accessibility: 'allowed' }),
      'dictation:test-paste': async () => 'pasted' as const,
      'speakers:get': () => ({ meetings: [], voiceMemory: false, remembered: 0 }),
      'speakers:name': async () => ({ meetings: [], voiceMemory: false, remembered: 0, ok: false }),
      'speakers:forget-voices': () => ({ meetings: [], voiceMemory: false, remembered: 0 }),
      'speakers:download': () => ({ meetings: [], voiceMemory: false, remembered: 0 }),
      'speakers:pause': () => ({ meetings: [], voiceMemory: false, remembered: 0 }),
      'popover:get': () => ({
        calendar: CALENDAR,
        now: '',
        recording: false,
        noRecord: [],
        recordHotkey: '',
        platform: 'p',
        summaries: [],
        recent: [],
      }),
      'popover:join': handler('popover:join', true),
      'popover:record': handler('popover:record', { ok: false } as { ok: boolean }),
      'popover:stop': () => false,
      'popover:pause': () => undefined,
      'popover:announce': handler('popover:announce', true),
      'popover:settings': handler('popover:settings', undefined),
      'popover:summary': handler('popover:summary', true),
      'reminder:get': () => null,
      'reminder:press': handler('reminder:press', null as null),
      'reminder:brief': handler('reminder:brief', true),
      'reminder:never-record': handler('reminder:never-record', null as null),
      'popover:never-record': handler('popover:never-record', true),
      'firstrun:get': () => FIRST_RUN,
      'firstrun:download': handler('firstrun:download', FIRST_RUN),
      'firstrun:pause': handler('firstrun:pause', FIRST_RUN),
      'firstrun:calendar': handler('firstrun:calendar', FIRST_RUN),
      'firstrun:connect': handler('firstrun:connect', FIRST_RUN),
      'firstrun:microphone': handler('firstrun:microphone', FIRST_RUN),
      'firstrun:folder': handler('firstrun:folder', FIRST_RUN),
      'firstrun:close': handler('firstrun:close', undefined),
      'popover:live': handler('popover:live', true),
      'live:get': () => ({ phase: 'none' as const }),
      'live:notices': () => [],
      'live:language': handler('live:language', { phase: 'none' } as LiveView),
      'live:notice-press': handler('live:notice-press', []),
      'live:notes': handler('live:notes', { phase: 'none' } as LiveView),
      'live:paste-image': handler('live:paste-image', { ok: false, code: 'no-recording' }),
      'live:images': handler('live:images', []),
      'live:open-image': handler('live:open-image', false),
      'live:correct': handler('live:correct', { ok: true }),
      'live:terms': handler('live:terms', ['Kickoff']),
      'pill:get': () => ({ text: 'Standup in 12m' }),
      'pill:menu': () => undefined,
      'popover:rename': () => undefined,
      'popover:delete': handler('popover:delete', { outcome: 'cancelled' as const }),
      'live:delete': handler('live:delete', { outcome: 'cancelled' as const }),
      'live:recording': () => ({ state: 'idle' as const }),
      'live:record': handler('live:record', { ok: true } as { ok: boolean }),
      'live:pause': handler('live:pause', undefined),
      'live:stop': handler('live:stop', true),
      'live:announce': handler('live:announce', true),
      'name:delete': handler('name:delete', { outcome: 'cancelled' as const }),
      'name:get': () => ({ stamp: '', title: '', placeholder: 'Ad hoc meeting' }),
      'name:save': async () => ({ ok: true }),
      'name:keep': () => undefined,
      'ask:get': () => null,
      'ask:press': () => undefined,
    },
  });
});

/** A message as Electron hands it over: the frame that sent it, and the contents it belongs to. */
function send(channel: string, kind: string | { url: string; parent?: unknown }, ...args: unknown[]) {
  const frame = typeof kind === 'string' ? { url: page(kind), parent: null } : { parent: null, ...kind };
  const sender = { ours: true, mainFrame: frame };
  return electron.handlers.get(channel)?.({ senderFrame: frame, sender }, ...args);
}

test('every channel is answered', () => {
  expect([...electron.handlers.keys()].toSorted()).toEqual([...INVOKE_CHANNELS].toSorted());
});

test('each window is answered on its own channels', () => {
  expect(send('app:info', 'settings')).toEqual({ version: '1', commit: 'c', platform: 'p' });
  expect(send('settings:rule-preview', 'settings', { id: 'r1' })).toEqual({ matches: [], unsure: [] });
  expect(send('popover:join', 'popover', 'e1')).toBe(true);
  expect(send('reminder:press', 'card', 'k', 'join')).toBeNull();
  expect(send('reminder:press', 'alert', 'k', 'dismiss')).toBeNull();
  expect(send('reminder:brief', 'card', 'e1')).toBe(true);
  expect(send('firstrun:get', 'firstrun')).toEqual(FIRST_RUN);
  expect(send('firstrun:download', 'firstrun')).toEqual(FIRST_RUN);
  expect(send('popover:live', 'popover')).toBe(true);
  expect(send('live:get', 'live')).toEqual({ phase: 'none' });
  expect(send('live:notice-press', 'live', 'keep')).toEqual([]);
  expect(send('live:notes', 'live', 2, 'my notes')).toEqual({ phase: 'none' });
  expect(() => send('live:notes', 'live', 2, 'x'.repeat(200_001))).toThrow('refused');
  // A word corrected comes from the live window only, with the heard text and the term of the vocabulary's form.
  expect(send('live:correct', 'live', 'meeting', 'Kickoff')).toEqual({ ok: true });
  expect(send('live:terms', 'live')).toEqual(['Kickoff']);
  for (const kind of ['popover', 'settings', 'pill', 'name', 'ask'])
    expect(() => send('live:correct', kind, 'meeting', 'Kickoff')).toThrow('refused');
  expect(() => send('live:correct', 'live', 'meeting', 'Kick\noff')).toThrow('refused');
  expect(() => send('live:correct', 'live', 'meeting', { term: 'Kickoff' })).toThrow('refused');
  expect(called).toEqual([
    ['settings:rule-preview', { id: 'r1' }],
    ['popover:join', 'e1'],
    ['reminder:press', 'k', 'join'],
    ['reminder:press', 'k', 'dismiss'],
    ['reminder:brief', 'e1'],
    ['firstrun:download'],
    ['popover:live'],
    ['live:notice-press', 'keep'],
    ['live:notes', 2, 'my notes'],
    ['live:correct', 'meeting', 'Kickoff'],
    ['live:terms'],
  ]);
});

test('a window may not use the channels of another', () => {
  for (const kind of WINDOW_KINDS)
    for (const channel of INVOKE_CHANNELS) {
      const mine = [...SURFACES[kind].invoke, ...PRELOAD_ONLY[kind]].includes(channel as never);
      if (!mine) expect(() => send(channel, kind), `${kind} ${channel}`).toThrow('refused');
    }
  expect(called).toEqual([]);
  expect(refused.length).toBeGreaterThan(0);
});

test('the live window has its own channels, and only it hears its lines, notes and notices', () => {
  expect(SURFACES.live).toEqual({
    invoke: [
      'live:get',
      'live:notes',
      'live:language',
      'live:notices',
      'live:notice-press',
      'live:paste-image',
      'live:images',
      'live:open-image',
      'live:correct',
      'live:terms',
      'live:delete',
      'live:recording',
      'live:record',
      'live:pause',
      'live:stop',
      'live:announce',
    ],
    push: ['live:changed', 'live:lines', 'live:notices-changed', 'live:recording-changed'],
  });
  // The buttons of the recording: a press carries nothing, the notice only its language, and no other window's
  // page can press them.
  expect(send('live:recording', 'live')).toEqual({ state: 'idle' });
  expect(send('live:record', 'live')).toEqual({ ok: true });
  expect(send('live:stop', 'live')).toBe(true);
  expect(send('live:announce', 'live', 'pt')).toBe(true);
  expect(() => send('live:announce', 'live', 'I am recording')).toThrow('refused');
  expect(() => send('live:record', 'live', 'e1')).toThrow('refused');
  expect(() => send('live:stop', 'popover')).toThrow('refused');
  expect(() => send('live:pause', 'settings', 'pause')).toThrow('refused');
  expect(send('live:pause', 'live', 'pause')).toBeUndefined();
  expect(() => send('live:pause', 'live')).toThrow('refused');
  // The main language from the live window is one of the three; anything else never reaches the handler.
  expect(send('live:language', 'live', 'en')).toEqual({ phase: 'none' });
  expect(() => send('live:language', 'live', 'fr')).toThrow('refused');
  expect(() => send('live:language', 'popover', 'en')).toThrow('refused');
  for (const kind of WINDOW_KINDS.filter((k) => k !== 'live')) {
    const surface = SURFACES[kind] as { invoke: readonly string[]; push: readonly string[] };
    expect([...surface.invoke, ...surface.push].filter((c) => c.startsWith('live:'))).toEqual([]);
  }
});

test("an image paste carries nothing, and the images are asked by names of the app's own form only", () => {
  // A paste is a request: no bytes, no path, no argument of any kind.
  expect(send('live:paste-image', 'live')).toEqual({ ok: false, code: 'no-recording' });
  for (const sent of [[new Uint8Array([137, 80, 78, 71])], ['/tmp/x.png'], ['001310-1.png'], [{}]])
    expect(() => send('live:paste-image', 'live', ...sent), JSON.stringify(sent)).toThrow('refused');
  expect(send('live:images', 'live', ['001310-1.png', '001311-2.png'])).toEqual([]);
  expect(send('live:open-image', 'live', '001310-1.png')).toBe(false);
  for (const name of [
    '../001310-1.png',
    'images/s1/001310-1.png',
    '/Users/x/001310-1.png',
    'https://example.com/a.png',
    '001310-1.PNG',
    '001310-0.png',
    '001310-1.png/..',
    '001310.png',
    'a.md',
    '',
  ]) {
    expect(() => send('live:open-image', 'live', name), name).toThrow('refused');
    expect(() => send('live:images', 'live', [name]), name).toThrow('refused');
  }
  expect(() => send('live:images', 'live', Array(201).fill('001310-1.png'))).toThrow('refused');
  expect(() => send('live:open-image', 'popover', '001310-1.png')).toThrow('refused');
  expect(() => send('live:paste-image', 'settings')).toThrow('refused');
  expect(called).toEqual([
    ['live:paste-image'],
    ['live:images', ['001310-1.png', '001311-2.png']],
    ['live:open-image', '001310-1.png'],
  ]);
});

test('Copy notice: only the popover may ask, and only with one of the two languages', () => {
  expect(send('popover:announce', 'popover', 'pt')).toBe(true);
  expect(send('popover:announce', 'popover', 'en')).toBe(true);
  for (const bad of [[], ['auto'], ['fr'], ['pt', 'A text of the page'], ['I am recording this meeting.']])
    expect(() => send('popover:announce', 'popover', ...bad), JSON.stringify(bad)).toThrow('refused');
  for (const kind of WINDOW_KINDS.filter((k) => k !== 'popover'))
    expect(() => send('popover:announce', kind, 'pt'), kind).toThrow('refused');
  expect(called).toEqual([
    ['popover:announce', 'pt'],
    ['popover:announce', 'en'],
  ]);
});

test('the pill asks for its text on its own channel and hears only its own change', () => {
  expect(SURFACES.pill).toEqual({ invoke: ['pill:get', 'pill:menu'], push: ['pill:changed'] });
  expect(PRELOAD_ONLY.pill).toEqual([]);
  expect(send('pill:get', 'pill')).toEqual({ text: 'Standup in 12m' });
  expect(() => send('pill:get', 'pill', 'x')).toThrow('refused');
  for (const kind of WINDOW_KINDS.filter((k) => k !== 'pill')) {
    expect(() => send('pill:get', kind), kind).toThrow('refused');
    const surface = SURFACES[kind] as { invoke: readonly string[]; push: readonly string[] };
    expect([...surface.invoke, ...surface.push].filter((c) => c.startsWith('pill:'))).toEqual([]);
  }
});

test('only the settings hear that the app info changed, such as the microphone watch on Windows', () => {
  expect(SURFACES.settings.push as readonly string[]).toContain('app:info-changed');
  for (const kind of WINDOW_KINDS.filter((k) => k !== 'settings'))
    expect(SURFACES[kind].push as readonly string[], kind).not.toContain('app:info-changed');
});

test('a drop goes to popover:import from the popover only, and its page has no such channel of its own', async () => {
  expect(await send('popover:import', 'popover', '/Users/ana/Music/call.m4a')).toEqual({ ok: true });
  expect(() => send('popover:import', 'settings', '/Users/ana/Music/call.m4a')).toThrow('refused');
  // The page reaches main only through the bridge, which offers the channels of SURFACES.
  expect(SURFACES.popover.invoke as readonly string[]).not.toContain('popover:import');
  expect(PRELOAD_ONLY.popover).toEqual(['popover:import']);
});

test('every window has a channel, and every channel a window', () => {
  const used = new Set(WINDOW_KINDS.flatMap((kind) => [...SURFACES[kind].invoke, ...PRELOAD_ONLY[kind]]));
  expect([...used].toSorted()).toEqual([...INVOKE_CHANNELS].toSorted());
  const heard = new Set(WINDOW_KINDS.flatMap((kind) => [...SURFACES[kind].push]));
  expect([...heard].toSorted()).toEqual([...PUSH_CHANNELS].toSorted());
});

test.each([
  ['a wrong type', 'popover:join', 'popover', [42]],
  ['an argument too many', 'popover:join', 'popover', ['e1', 'e2']],
  ['none where one is needed', 'popover:join', 'popover', []],
  ['an unknown button', 'reminder:press', 'card', ['k', 'shell']],
  ['a patch that is no object', 'settings:set', 'settings', ['maxTitle']],
  ['a feed with a key too many', 'calendar:save-feed', 'settings', [{ name: 'a', url: 'x' }]],
])('a message with %s is refused before its handler', (_, channel, kind, args) => {
  expect(() => send(channel, kind, ...args)).toThrow('refused');
  expect(called).toEqual([]);
  expect(refused).toEqual([channel]);
});

test.each([
  ['another page', { url: 'https://evil.example/popover/index.html' }],
  ['a file outside the app', { url: 'file:///etc/popover/index.html' }],
  ['a page of the app that is no window', { url: `${pathToFileURL(DIR).href}/popover/other.html` }],
  ['a frame inside a page', { url: page('popover'), parent: {} }],
])('%s is refused on every channel', (_, frame) => {
  for (const channel of electron.handlers.keys()) expect(() => send(channel, frame)).toThrow('refused');
  expect(called).toEqual([]);
});

test('a frame that is gone, or one that is not the main frame of its contents, is refused', () => {
  const handle = electron.handlers.get('popover:settings');
  const frame = { url: page('popover'), parent: null };
  expect(() => handle?.({ senderFrame: null, sender: { ours: true, mainFrame: frame } })).toThrow('refused');
  expect(() => handle?.({ senderFrame: frame, sender: { ours: true, mainFrame: { ...frame } } })).toThrow(
    'refused',
  );
  expect(called).toEqual([]);
});

test('the page of a window in contents the app did not make is refused', () => {
  const frame = { url: page('popover'), parent: null };
  const handle = electron.handlers.get('popover:settings');
  expect(() => handle?.({ senderFrame: frame, sender: { ours: false, mainFrame: frame } })).toThrow(
    'refused',
  );
  expect(called).toEqual([]);
});

const window = (url: string, destroyed = false) => ({
  isDestroyed: () => destroyed,
  webContents: {
    getURL: () => url,
    send: (...args: unknown[]) => {
      if (destroyed) throw new Error('destroyed');
      sent.push([url, ...args]);
    },
  },
});
const sent: unknown[] = [];

test('a change goes only to the windows that listen to it', () => {
  sent.length = 0;
  electron.windows = [
    window(page('settings')),
    window(page('popover')),
    window('https://evil.example/settings/index.html'),
    window(page('settings'), true),
  ];
  pushToWindows(DIR, 'settings:changed', defaultSettings());
  pushToWindows(DIR, 'reminder:changed', null);
  expect(sent).toEqual([[page('settings'), 'settings:changed', defaultSettings()]]);
  electron.windows.push(window(page('card')), window(page('alert')));
  pushToWindows(DIR, 'reminder:changed', null);
  expect(sent.slice(1)).toEqual([
    [page('card'), 'reminder:changed', null],
    [page('alert'), 'reminder:changed', null],
  ]);
});

test('a window that listens counts as open, another page or one that is gone does not', () => {
  expect(hasWindows(DIR, 'calendar:changed')).toBe(false);
  electron.windows = [window('https://evil.example/settings/index.html'), window(page('settings'), true)];
  expect(hasWindows(DIR, 'calendar:changed')).toBe(false);
  electron.windows.push(window(page('popover')));
  expect(hasWindows(DIR, 'calendar:changed')).toBe(false);
  expect(hasWindows(DIR, 'popover:changed')).toBe(true);
  electron.windows.push(window(page('settings')));
  expect(hasWindows(DIR, 'calendar:changed')).toBe(true);
});

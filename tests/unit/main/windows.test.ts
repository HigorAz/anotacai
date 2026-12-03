import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { WINDOW_KINDS, windowOptions } from '../../../src/core/windows.ts';

type Handler = (...args: unknown[]) => unknown;
const electron = vi.hoisted(() => {
  class FakeContents {
    heard = new Map<string, Handler>();
    openHandler?: Handler;
    on(event: string, fn: Handler) {
      this.heard.set(event, fn);
      return this;
    }
    setWindowOpenHandler(fn: Handler) {
      this.openHandler = fn;
    }
  }
  class FakeWindow {
    static made: FakeWindow[] = [];
    webContents = new FakeContents();
    loaded?: string;
    heard = new Map<string, Handler>();
    destroyed = false;
    shown = 0;
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      this.options = options;
      FakeWindow.made.push(this);
    }
    loadFile(file: string) {
      this.loaded = file;
      return Promise.resolve();
    }
    on(event: string, fn: Handler) {
      this.heard.set(event, fn);
      return this;
    }
    once(event: string, fn: Handler) {
      return this.on(event, fn);
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
      this.heard.get('closed')?.();
    }
    show() {
      this.shown++;
    }
    showInactive() {
      this.shown++;
    }
    menuRemoved = false;
    removeMenu() {
      this.menuRemoved = true;
    }
    hide() {}
    focus() {}
    setBounds() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
  }
  const permissions: { request?: Handler; check?: Handler } = {};
  const session = {
    setPermissionRequestHandler: (fn: Handler) => (permissions.request = fn),
    setPermissionCheckHandler: (fn: Handler) => (permissions.check = fn),
  };
  return { FakeWindow, permissions, session };
});
vi.mock('electron', () => ({
  BrowserWindow: electron.FakeWindow,
  session: { defaultSession: electron.session },
}));
const { createWindows } = await import('../../../src/main/windows.ts');

const DIR = join('/app', 'out', 'renderer');
const closedByOwner: string[] = [];
const clock = { ms: 1000 };
const PRELOAD = join('/app', 'out', 'preload', 'index.cjs');

beforeEach(() => {
  electron.FakeWindow.made.length = 0;
  closedByOwner.length = 0;
});

const setUp = () =>
  createWindows({
    rendererDir: DIR,
    preload: PRELOAD,
    platform: 'darwin',
    devTools: false,
    onOwnerClose: (kind) => closedByOwner.push(kind),
    now: () => clock.ms,
  });

test.each(WINDOW_KINDS)('the %s window is made with the safe options and its own page only', (kind) => {
  const windows = setUp();
  windows.open(kind);
  const [made] = electron.FakeWindow.made;
  expect(made?.options).toEqual(
    windowOptions(kind, { preload: PRELOAD, platform: 'darwin', devTools: false }),
  );
  expect(made?.options.webPreferences).toMatchObject({
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webviewTag: false,
    devTools: false,
  });
  expect(made?.loaded).toBe(join(DIR, kind, 'index.html'));
  // Without its menu a window on Windows has no way to its developer tools either.
  expect(made?.menuRemoved).toBe(true);
});

test('every window the app makes refuses new windows, navigation and webviews', () => {
  const windows = setUp();
  for (const kind of WINDOW_KINDS) windows.open(kind);
  expect(electron.FakeWindow.made).toHaveLength(WINDOW_KINDS.length);
  for (const made of electron.FakeWindow.made) {
    const contents = made.webContents;
    expect(contents.openHandler?.({ url: 'https://example.com' })).toEqual({ action: 'deny' });
    for (const event of ['will-navigate', 'will-redirect', 'will-attach-webview']) {
      let prevented = false;
      contents.heard.get(event)?.({ preventDefault: () => (prevented = true) }, 'https://example.com');
      expect(prevented, event).toBe(true);
    }
  }
});

test('every permission a page asks for is refused', () => {
  setUp();
  let granted: boolean | undefined;
  electron.permissions.request?.({}, 'media', (answer: boolean) => (granted = answer));
  expect(granted).toBe(false);
  expect(electron.permissions.check?.({}, 'notifications')).toBe(false);
});

test('a window is made once, and again only after it was closed', () => {
  const windows = setUp();
  const first = windows.open('card');
  expect(windows.open('card')).toBe(first);
  expect(electron.FakeWindow.made).toHaveLength(1);
  expect(windows.get('card')).toBe(first);
  windows.close('card');
  expect(windows.get('card')).toBeUndefined();
  windows.open('card');
  expect(electron.FakeWindow.made).toHaveLength(2);
});

test('only the contents of windows it made count as the app', () => {
  const windows = setUp();
  const popover = windows.open('popover');
  expect(windows.isOurs(popover.webContents as never)).toBe(true);
  expect(windows.isOurs({} as never)).toBe(false);
  windows.close('popover');
  expect(windows.isOurs(popover.webContents as never)).toBe(false);
});

test('the popover hides when it loses the focus', () => {
  const windows = setUp();
  const popover = windows.open('popover') as unknown as InstanceType<typeof electron.FakeWindow>;
  let hidden = false;
  popover.hide = () => {
    hidden = true;
  };
  popover.heard.get('blur')?.();
  expect(hidden).toBe(true);
});

test('a window the owner closes is told, one the app closes is not', () => {
  const windows = setUp();
  const card = windows.open('card') as unknown as InstanceType<typeof electron.FakeWindow>;
  card.heard.get('close')?.();
  expect(closedByOwner).toEqual(['card']);
  windows.close('card');
  expect(closedByOwner).toEqual(['card']);
});

test('the popover tells how long ago it hid on losing the focus, so a click on the icon then does not reopen it', () => {
  const windows = setUp();
  expect(windows.justHidden('popover')).toBe(false);
  const popover = windows.open('popover') as unknown as InstanceType<typeof electron.FakeWindow>;
  clock.ms = 5000;
  popover.heard.get('blur')?.();
  clock.ms = 5299;
  expect(windows.justHidden('popover')).toBe(true);
  clock.ms = 5301;
  expect(windows.justHidden('popover')).toBe(false);
});

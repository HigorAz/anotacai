import { join } from 'node:path';
import { BrowserWindow, session, type WebContents } from 'electron';
import { type WindowKind, windowOptions } from '../core/windows.ts';

export type Windows = {
  /** The window of this kind, made and loaded when there is none. It is not shown. */
  open(kind: WindowKind): BrowserWindow;
  get(kind: WindowKind): BrowserWindow | undefined;
  close(kind: WindowKind): void;
  /** Whether these contents are those of a window made here and still open. */
  isOurs(contents: WebContents): boolean;
  /** Whether it hid on losing the focus a moment ago: a click on the tray icon is what took the focus. */
  justHidden(kind: WindowKind): boolean;
  /** While on, the popover does not hide on losing the focus: a sheet of its own (a confirmation) has it. */
  holdOpen(kind: WindowKind, on: boolean): void;
};

const JUST = 300;

/** A page may open nothing, go nowhere and embed nothing. Links go through the main process. */
function harden(contents: WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const refuse = (event: { preventDefault(): void }) => event.preventDefault();
  contents.on('will-navigate', refuse);
  contents.on('will-redirect', refuse);
  contents.on('will-attach-webview', refuse);
}

/** The windows of the app, one of each kind, each loading its own local page. */
export function createWindows(deps: {
  rendererDir: string;
  preload: string;
  platform: string;
  devTools: boolean;
  /** The test build (__E2E__). */
  test?: boolean;
  /** The owner closed it, with its button or a key. Not told when the app closes it. */
  onOwnerClose?: (kind: WindowKind) => void;
  now?: () => number;
}): Windows {
  const now = deps.now ?? Date.now;
  const hiddenAt = new Map<WindowKind, number>();
  const held = new Set<WindowKind>(); // not hidden on a blur meanwhile (holdOpen)
  // No page needs the camera, the microphone, notifications or anything else a page can ask for.
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  const open = new Map<WindowKind, BrowserWindow>();
  const contents = new Set<WebContents>();

  function make(kind: WindowKind): BrowserWindow {
    const window = new BrowserWindow(
      windowOptions(kind, {
        preload: deps.preload,
        platform: deps.platform,
        devTools: deps.devTools,
        test: deps.test,
      }),
    );
    const own = window.webContents;
    window.removeMenu();
    harden(own);
    contents.add(own);
    open.set(kind, window);
    window.on('closed', () => {
      contents.delete(own);
      if (open.get(kind) === window) open.delete(kind);
    });
    if (kind === 'popover')
      window.on('blur', () => {
        if (held.has(kind)) return;
        hiddenAt.set(kind, now());
        window.hide();
      });
    // `destroy`, as the app closes, does not send it.
    window.on('close', () => deps.onOwnerClose?.(kind));
    window.loadFile(join(deps.rendererDir, kind, 'index.html')).catch(() => {
      console.error(`windows: the ${kind} page did not load`);
    });
    return window;
  }

  const get = (kind: WindowKind) => {
    const window = open.get(kind);
    return window && !window.isDestroyed() ? window : undefined;
  };

  return {
    open: (kind) => get(kind) ?? make(kind),
    get,
    close(kind) {
      const window = get(kind);
      if (window) window.destroy();
      open.delete(kind);
    },
    isOurs: (c) => contents.has(c),
    justHidden: (kind) => now() - (hiddenAt.get(kind) ?? Number.NEGATIVE_INFINITY) < JUST,
    holdOpen(kind, on) {
      if (on) held.add(kind);
      else held.delete(kind);
    },
  };
}

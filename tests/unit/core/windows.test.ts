import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, test } from 'vitest';
import {
  APP_MENU,
  CSP,
  cspOf,
  LIVE_CSP,
  WINDOW_KINDS,
  type WindowKind,
  windowKindOf,
  windowOptions,
} from '../../../src/core/windows.ts';

const ROOT = pathToFileURL(join(process.cwd(), 'out', 'renderer')).href;

describe('windowOptions', () => {
  test.each(WINDOW_KINDS)('the %s window is isolated, sandboxed and without node', (kind) => {
    const options = windowOptions(kind, {
      preload: '/app/preload/index.cjs',
      platform: 'darwin',
      devTools: false,
    });
    expect(options.webPreferences).toEqual({
      preload: '/app/preload/index.cjs',
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: false,
      additionalArguments: [`--anotacai-window=${kind}`],
    });
    // Only a build that is not packaged may open them.
    expect(
      windowOptions(kind, { preload: 'p', platform: 'darwin', devTools: true }).webPreferences.devTools,
    ).toBe(true);
    expect(options.show).toBe(false);
  });

  test("only the test build's live window keeps making frames while covered; the app that ships throttles all", () => {
    const of = (kind: WindowKind, test?: boolean) =>
      windowOptions(kind, { preload: 'p', platform: 'darwin', devTools: false, test }).webPreferences
        .backgroundThrottling;
    expect(of('live', true)).toBe(false);
    expect(of('live')).toBeUndefined();
    expect(of('live', false)).toBeUndefined();
    for (const kind of WINDOW_KINDS.filter((k) => k !== 'live')) expect(of(kind, true), kind).toBeUndefined();
  });

  test('the windows are the popover, the card, the alert, the settings, the first run, the live window, the pill, the name prompt, the dictation strip and the ask window', () => {
    expect(WINDOW_KINDS).toEqual([
      'popover',
      'card',
      'alert',
      'settings',
      'firstrun',
      'live',
      'pill',
      'name',
      'dictation',
      'ask',
    ]);
  });

  test('the pill is small, on top, out of the task bar, and never takes the focus', () => {
    for (const platform of ['darwin', 'win32']) {
      const options = windowOptions('pill', { preload: 'p', platform, devTools: false });
      expect(options).toMatchObject({
        width: 320,
        height: 32,
        frame: false,
        resizable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        focusable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
      });
      expect(options.title).toBeUndefined();
    }
    // No other window gives up the focus, but the strip of a dictation.
    for (const kind of WINDOW_KINDS.filter((k) => k !== 'pill' && k !== 'dictation'))
      expect(
        windowOptions(kind, { preload: 'p', platform: 'win32', devTools: false }).focusable,
      ).toBeUndefined();
  });

  test('the ask window is on top with no frame, takes clicks, and is not sized by hand', () => {
    for (const platform of ['darwin', 'win32']) {
      const options = windowOptions('ask', { preload: 'p', platform, devTools: false });
      expect(options).toMatchObject({
        width: 380,
        show: false,
        frame: false,
        resizable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
      });
      // It has buttons: unlike the pill and the strip it may take the focus once it is clicked.
      expect(options.focusable).toBeUndefined();
      expect(options.title).toBeUndefined();
      // It comes while the call's app is in front: one click answers.
      expect(options.acceptFirstMouse).toBe(true);
    }
    for (const kind of WINDOW_KINDS.filter((k) => k !== 'ask'))
      expect(
        windowOptions(kind, { preload: 'p', platform: 'darwin', devTools: false }).acceptFirstMouse,
      ).toBeUndefined();
  });

  test('the dictation strip is on top with no frame and never takes the focus from where the text will be typed', () => {
    for (const platform of ['darwin', 'win32']) {
      const options = windowOptions('dictation', { preload: 'p', platform, devTools: false });
      expect(options).toMatchObject({
        width: 560,
        height: 72,
        show: false,
        frame: false,
        resizable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        focusable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
      });
      expect(options.title).toBeUndefined();
    }
  });

  test('the live window is a normal window with a title that can be resized, never on top', () => {
    for (const platform of ['darwin', 'win32']) {
      const options = windowOptions('live', { preload: 'p', platform, devTools: false });
      expect(options).toMatchObject({
        frame: true,
        title: 'Anotaçaí Live',
        resizable: true,
        minimizable: true,
        width: 760,
        height: 560,
        // No smaller than where its two panes still work, and it can be zoomed to the screen.
        minWidth: 560,
        minHeight: 400,
        maximizable: true,
      });
      expect(options.alwaysOnTop).toBeUndefined();
      expect(options.skipTaskbar).toBeUndefined();
    }
    // The others keep the size they open at, or their own way of being resized: none is zoomed.
    for (const kind of WINDOW_KINDS.filter((k) => k !== 'live')) {
      const options = windowOptions(kind, { preload: 'p', platform: 'darwin', devTools: false });
      expect(options.maximizable).toBe(false);
      expect(options.minWidth).toBeUndefined();
      expect(options.minHeight).toBeUndefined();
    }
  });

  test('the card and the alert stay on top and out of the task bar; the settings window does not', () => {
    const of = (kind: (typeof WINDOW_KINDS)[number]) =>
      windowOptions(kind, { preload: 'p', platform: 'win32', devTools: false });
    expect(of('card')).toMatchObject({ alwaysOnTop: true, skipTaskbar: true, frame: false });
    expect(of('alert')).toMatchObject({ alwaysOnTop: true, skipTaskbar: true, frame: false });
    expect(of('popover')).toMatchObject({ skipTaskbar: true, frame: false });
    expect(of('settings')).toMatchObject({ frame: true, title: 'Anotaçaí Settings' });
    expect(of('settings').alwaysOnTop).toBeUndefined();
  });

  test('the first-run window is a normal window with a title, in the task bar, never on top', () => {
    const options = windowOptions('firstrun', { preload: 'p', platform: 'win32', devTools: false });
    expect(options).toMatchObject({ frame: true, title: 'Welcome to Anotaçaí', minimizable: true });
    expect(options.alwaysOnTop).toBeUndefined();
    expect(options.skipTaskbar).toBeUndefined();
  });
});

describe('windowKindOf', () => {
  test.each(WINDOW_KINDS)('the page of the %s window is that window', (kind) => {
    expect(windowKindOf(`${ROOT}/${kind}/index.html`, ROOT)).toBe(kind);
  });

  test.each([
    ['another page', 'https://evil.example/popover/index.html'],
    ['a file outside the app', 'file:///etc/popover/index.html'],
    ['a page of no window', `${ROOT}/other/index.html`],
    ['a deeper page', `${ROOT}/popover/x/index.html`],
    ['another file of the folder', `${ROOT}/popover/assets/x.html`],
    ['a climb out', `${ROOT}/popover/..%2f..%2fsettings/index.html`],
    ['nothing', ''],
  ])('%s is no window', (_, url) => {
    expect(windowKindOf(url, ROOT)).toBeUndefined();
  });

  test('a query or a fragment does not change the window', () => {
    expect(windowKindOf(`${ROOT}/card/index.html#x`, ROOT)).toBe('card');
    expect(windowKindOf(`${ROOT}/card/index.html?a=1`, ROOT)).toBe('card');
  });
});

describe('the pages', () => {
  test.each(WINDOW_KINDS)('the page of the %s window has the strict policy and loads one module', (kind) => {
    const html = readFileSync(join(process.cwd(), 'src', 'renderer', kind, 'index.html'), 'utf8');
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${cspOf(kind)}" />`);
    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.[0]).toMatch(/^<script type="module" src="\.\/main\.tsx"><\/script>$/);
    expect(html).not.toMatch(/\son[a-z]+=|https?:|<style|style=/i);
  });

  test('the policy allows only the app itself, and no inline script', () => {
    expect(CSP).toMatch(/^default-src 'self';/);
    expect(CSP).not.toMatch(/unsafe|https?:|\*|data:|blob:/);
    expect(CSP).toContain("object-src 'none'");
    expect(CSP).toContain("frame-src 'none'");
  });

  test('only the live page also takes blob: images, which it makes of its own pictures; never file:', () => {
    expect(LIVE_CSP).toBe(CSP.replace("img-src 'self';", "img-src 'self' blob:;"));
    expect(WINDOW_KINDS.filter((k) => cspOf(k) !== CSP)).toEqual(['live']);
    expect(LIVE_CSP).not.toMatch(/unsafe|https?:|\*|data:|file:/);
  });
});

describe('APP_MENU', () => {
  test('quit, and the edit keys the settings fields need; nothing that reaches the developer tools', () => {
    expect(APP_MENU).toEqual([
      { label: 'Anotaçaí', submenu: [{ role: 'quit' }] },
      {
        label: 'Edit',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ],
      },
    ]);
    expect(JSON.stringify(APP_MENU)).not.toMatch(/dev|reload|view/i);
  });
});

import { describe, expect, test } from 'vitest';
import { type DictationStrip, STRIP_SIZE, stripBounds } from '../../../src/core/dictation/strip.ts';
import { createStrip, type StripWindow } from '../../../src/main/strip.ts';

const LISTENING: DictationStrip = { state: 'listening', done: '', open: '' };

function setUp(platform = 'darwin') {
  const calls: string[] = [];
  const pushed: DictationStrip[] = [];
  const state = { opened: 0, closed: 0, visible: false, bounds: undefined as unknown };
  let window: StripWindow | undefined;
  let whenReady: (() => void) | undefined;
  let boundsFail = false;
  let protectFail = false;
  const make = (): StripWindow => ({
    once(_event, listener) {
      calls.push('once ready-to-show');
      whenReady = listener;
    },
    isVisible: () => state.visible,
    setBounds(b) {
      state.bounds = b;
    },
    showInactive() {
      calls.push('showInactive');
      state.visible = true;
    },
    setAlwaysOnTop: (flag, level) => void calls.push(`onTop ${flag} ${level}`),
    setVisibleOnAllWorkspaces: (flag, o) => void calls.push(`allSpaces ${flag} ${o?.visibleOnFullScreen}`),
    setIgnoreMouseEvents: (flag) => void calls.push(`ignoreMouse ${flag}`),
    setContentProtection(flag) {
      if (protectFail) throw new Error('refused');
      calls.push(`protected ${flag}`);
    },
  });
  const strip = createStrip({
    windows: {
      open() {
        if (!window) {
          state.opened++;
          window = make();
        }
        return window;
      },
      get: () => window,
      close() {
        if (window) state.closed++;
        window = undefined;
        state.visible = false;
      },
    },
    bounds() {
      if (boundsFail) throw new Error('no screen');
      return { x: 1, y: 2, width: 3, height: 4 };
    },
    push: (view) => pushed.push(view),
    platform,
  });
  /** The page of the window has drawn for the first time. */
  const ready = () => whenReady?.();
  const failBounds = () => {
    boundsFail = true;
  };
  const failProtection = () => {
    protectFail = true;
  };
  return { strip, calls, pushed, state, ready, failBounds, failProtection };
}

describe('the strip of a dictation', () => {
  test('shown without taking the focus, where it is told, letting clicks through, and asked to stay out of screen sharing', () => {
    const { strip, calls, pushed, state, ready } = setUp();
    strip.show(LISTENING);
    expect(state.opened).toBe(1);
    expect(state.bounds).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    // Made ready, and shown only once its page has drawn: never an empty rectangle on the screen.
    expect(calls).toEqual([
      'ignoreMouse true',
      'protected true',
      'once ready-to-show',
      'onTop true floating',
      'allSpaces true true',
    ]);
    expect(state.visible).toBe(false);
    ready();
    expect(calls.at(-1)).toBe('showInactive');
    expect(state.visible).toBe(true);
    expect(pushed).toEqual([LISTENING]);
    expect(strip.get()).toEqual(LISTENING);
  });

  test('each change goes to the page; the window is placed and shown once', () => {
    const { strip, calls, pushed, ready } = setUp();
    strip.show(LISTENING);
    const next: DictationStrip = { state: 'listening', done: 'Bom dia.', open: 'vamos' };
    // Words that come while the page still loads wait for nothing twice.
    strip.show(next);
    expect(calls.filter((c) => c === 'once ready-to-show')).toHaveLength(1);
    ready();
    strip.show({ ...next, open: 'vamos com' });
    expect(pushed).toEqual([LISTENING, next, { ...next, open: 'vamos com' }]);
    expect(calls.filter((c) => c === 'showInactive')).toHaveLength(1);
    expect(calls.filter((c) => c === 'once ready-to-show')).toHaveLength(1);
    expect(strip.get()).toEqual({ ...next, open: 'vamos com' });
  });

  test('taken away, its window is destroyed with the words on it, and nothing of them is kept', () => {
    const { strip, state } = setUp();
    strip.show({ state: 'typing', done: 'um segredo', open: '' });
    strip.show(undefined);
    expect(state.closed).toBe(1);
    expect(strip.get()).toEqual(LISTENING);
    // The next dictation gets a window of its own, which never held another one's words.
    strip.show(LISTENING);
    expect(state.opened).toBe(2);
  });

  test('taking away what is not there, and closing at the quit, forget the words too', () => {
    const { strip, state } = setUp();
    strip.show(undefined);
    expect(state).toMatchObject({ opened: 0, closed: 0 });
    strip.show({ state: 'listening', done: 'palavras', open: '' });
    strip.close();
    expect(state.closed).toBe(1);
    expect(strip.get()).toEqual(LISTENING);
  });

  test('taken away before its page has drawn, it is never shown', () => {
    const { strip, calls, state, ready } = setUp();
    strip.show(LISTENING);
    strip.show(undefined);
    ready();
    expect(calls).not.toContain('showInactive');
    expect(state.closed).toBe(1);
    // The next one waits for its own page.
    strip.show(LISTENING);
    expect(calls.filter((c) => c === 'once ready-to-show')).toHaveLength(2);
  });

  test('Windows needs no call for the spaces of macOS', () => {
    const { strip, calls, ready } = setUp('win32');
    strip.show(LISTENING);
    ready();
    expect(calls).toEqual(['ignoreMouse true', 'protected true', 'once ready-to-show', 'showInactive']);
  });
});

describe('a strip that something goes wrong with', () => {
  test('hidden by the system while its dictation runs, it is shown again at the next words', () => {
    const { strip, calls, state, ready } = setUp();
    strip.show(LISTENING);
    ready();
    state.visible = false; // as when the owner hides every other app
    strip.show({ state: 'listening', done: '', open: 'ainda aqui' });
    expect(state.visible).toBe(true);
    expect(calls.filter((c) => c === 'showInactive')).toHaveLength(2);
    expect(calls.filter((c) => c === 'once ready-to-show')).toHaveLength(1);
  });

  test('a strip that cannot be kept out of captures is never shown, at this try or the next', () => {
    const { strip, calls, state, ready, failProtection } = setUp();
    failProtection();
    expect(() => strip.show(LISTENING)).toThrow();
    ready();
    expect(() => strip.show({ state: 'listening', done: '', open: 'palavras' })).toThrow();
    ready();
    expect(state.visible).toBe(false);
    expect(calls).not.toContain('once ready-to-show');
  });

  test('a place that cannot be read does not keep it from showing when its page has drawn', () => {
    const { strip, state, ready, failBounds } = setUp();
    failBounds();
    expect(() => strip.show(LISTENING)).toThrow();
    ready();
    expect(state.visible).toBe(true);
  });
});

describe('where the strip is', () => {
  test('in the middle of the width, a little above the lower edge of the screen it is on', () => {
    expect(stripBounds({ x: 0, y: 25, width: 1512, height: 920 })).toEqual({
      x: (1512 - STRIP_SIZE.width) / 2,
      y: 25 + 920 - STRIP_SIZE.height - 96,
      ...STRIP_SIZE,
    });
    // A second screen to the left of the first one.
    expect(stripBounds({ x: -1920, y: 0, width: 1920, height: 1080 }).x).toBe(-1920 + (1920 - 560) / 2);
  });

  test('never larger than the screen, never above it', () => {
    expect(stripBounds({ x: 0, y: 0, width: 400, height: 100 })).toEqual({
      x: 0,
      y: 0,
      width: 400,
      height: 72,
    });
  });
});

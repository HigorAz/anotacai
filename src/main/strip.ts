import type { DictationStrip } from '../core/dictation/strip.ts';
import type { Rect } from '../core/display/placement.ts';

// The strip of a dictation in the app (core/dictation/strip.ts): a small window near the lower edge of the
// screen that shows the words while they are spoken. It never takes the focus (the text is typed where the
// focus is) and lets every click through to what is under it. The system is asked to leave it out of screen
// sharing and screenshots (setContentProtection): what the owner dictates is not for a call that shares the
// screen. Whether this macOS still honours that for every way of capturing is not measured.
//
// Each dictation has a window of its own, destroyed when the dictation ends: a window that was only hidden
// would keep its last picture, the words of the dictation before, and could show it for a moment at the next
// one. It is shown once its page has drawn. The text is in memory only, here and in the window's page.

const EMPTY: DictationStrip = { state: 'listening', done: '', open: '' };

/** What the strip needs of its BrowserWindow. */
export type StripWindow = {
  isVisible(): boolean;
  /** The page has drawn for the first time. */
  once(event: 'ready-to-show', listener: () => void): void;
  setBounds(bounds: Rect): void;
  showInactive(): void;
  setAlwaysOnTop(flag: boolean, level?: 'floating'): void;
  setVisibleOnAllWorkspaces(
    flag: boolean,
    options?: { visibleOnFullScreen?: boolean; skipTransformProcessType?: boolean },
  ): void;
  setIgnoreMouseEvents(ignore: boolean): void;
  setContentProtection(enable: boolean): void;
};

export function createStrip(deps: {
  windows: {
    open(kind: 'dictation'): StripWindow;
    get(kind: 'dictation'): StripWindow | undefined;
    close(kind: 'dictation'): void;
  };
  /** Where it goes, read each time it is shown: the screen the pointer is on. */
  bounds(): Rect;
  push(view: DictationStrip): void;
  platform: string;
}) {
  let view = EMPTY;
  // The window that is made and waits for its page to draw: it is shown then, never as an empty rectangle.
  let loading: StripWindow | undefined;
  // The window whose page has drawn. Hidden by the system since (the owner hid every other app), it is shown
  // again at the next words.
  let drawn: StripWindow | undefined;

  const away = () => {
    view = EMPTY;
    loading = undefined;
    drawn = undefined;
    deps.windows.close('dictation');
  };

  return {
    /** For the page when it loads: what to show now. */
    get: (): DictationStrip => view,
    /** What it shows now; undefined takes it away, with its window. */
    show(next: DictationStrip | undefined): void {
      if (!next) {
        away();
        return;
      }
      view = next;
      const window = deps.windows.open('dictation');
      if (window !== loading && window !== drawn) {
        // Before anything can show it: a strip that takes clicks, or that a capture could see, is never
        // shown. If one of these fails the dictation goes on without a strip.
        window.setIgnoreMouseEvents(true);
        window.setContentProtection(true);
        // Then what shows it: whatever fails after this, the strip still comes when its page has drawn.
        loading = window;
        window.once('ready-to-show', () => {
          // Taken away meanwhile: its window is gone, and another dictation has one of its own.
          if (loading !== window) return;
          loading = undefined;
          drawn = window;
          window.showInactive();
        });
        if (deps.platform === 'darwin') {
          window.setAlwaysOnTop(true, 'floating');
          // Not a dock app because of it: Anotaçaí stays a menu bar app.
          window.setVisibleOnAllWorkspaces(true, {
            visibleOnFullScreen: true,
            skipTransformProcessType: true,
          });
        }
        window.setBounds(deps.bounds());
      } else if (window === drawn && !window.isVisible()) window.showInactive();
      deps.push(view);
    },
    /** The app quits. */
    close: away,
  };
}

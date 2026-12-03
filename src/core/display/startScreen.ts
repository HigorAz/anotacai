import { type Screen, same } from './liveBounds.ts';

// Which screen the live window (liveBounds.ts) opens on: that of the click that started the recording (the ask
// window, the popover, the reminder card, the notification, the tray), read at the click. The window is made only
// once the recording has started, a moment later, by when the pointer may be on another screen.
//
// A click counts for the one recording that starts after it, and only within CLICK_HOLDS_MS: a click whose start
// was refused leaves nothing for a later recording that a rule or a hotkey starts. A recording that no click
// started, and a window opened later from the popover's line, open on the screen the pointer is on. So does one
// whose click was on a display that is gone by the time the window is made: it would open out of sight. A start
// that is known to be refused (the menu bar window's Rec) forgets its click at once.

/** How long after a click a recording that starts is taken to be the one it started. */
export const CLICK_HOLDS_MS = 30_000;

export function createStartScreen(now: () => number) {
  let click: { screen: Screen; at: number } | undefined;
  let starting: Screen | undefined;
  return {
    /** A click that may start a recording, on this screen. */
    clicked(screen: Screen): void {
      click = { screen, at: now() };
    },
    /** The start of that click was refused: it starts nothing later. */
    refused(): void {
      click = undefined;
    },
    /** A recording started: what `then` does (open the live window) sees the screen of the click that started it. */
    started<T>(then: () => T): T {
      const last = click;
      click = undefined;
      starting = last && now() - last.at <= CLICK_HOLDS_MS ? last.screen : undefined;
      try {
        return then();
      } finally {
        starting = undefined;
      }
    },
    /**
     * The screen the live window opens on now, as it is among `screens` (the ones there now): that of the click
     * while its recording starts, when that display is still there; else the pointer's.
     */
    screen(pointer: () => Screen, screens: readonly Screen[]): Screen {
      const clicked = starting;
      return (clicked && screens.find((s) => same(s.bounds, clicked.bounds))) ?? pointer();
    },
  };
}

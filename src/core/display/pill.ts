import type { Rect } from './placement.ts';

// The pill: a small window that stays on top and shows the tray's line (trayText), for Windows, where no text
// can stand beside a tray icon. macOS has the text in the menu bar, so there it is off unless the owner turns it on.

export const PILL_SIZE = { width: 320, height: 32 } as const;
/** The line that hides it, in its own menu (a right click on it) and in the tray's. It turns `pill` off. */
export const PILL_HIDE = 'Hide the floating window';
const MARGIN = 12;

/** `pill` unset is the default of the system: on for Windows, off for macOS. */
export function pillOn(settings: { pill?: boolean | undefined }, platform: string): boolean {
  return settings.pill ?? platform === 'win32';
}

/** Next to the tray: the bottom right corner on Windows, the top right one under the menu bar on macOS. */
export function pillBounds(work: Rect, platform: string): Rect {
  const width = Math.min(PILL_SIZE.width, work.width);
  const height = Math.min(PILL_SIZE.height, work.height);
  const x = Math.max(work.x, work.x + work.width - width - MARGIN);
  const top = platform === 'darwin' ? work.y + MARGIN : work.y + work.height - height - MARGIN;
  return { x, y: Math.max(work.y, top), width, height };
}

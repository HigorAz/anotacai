import type { Rect } from './placement.ts';

// Where the live window (transcript and notes) opens, and how large. It opened at a fixed 760 by 560 on any
// screen, in the middle of whichever screen the system chose, and forgot what the owner made of it: too small
// for a transcript on a large screen, and resized by hand at every recording.
//
// - Always on the screen of the click that started the recording (startScreen.ts says which screen that is).
// - The first time: 800 wide and the work area's height less 125, in the middle of that screen. The height has
//   no cap: the owner's picture of a 3440 by 1440 display shows about 805 by 1,290 (2026-11-27), which a cap of
//   1,200 cut.
// - After the owner moved or resized it: where and how they left it, when they left it on that same screen;
//   left on another screen (or one that is not there any more), the size they left it at, in the middle of the
//   screen of the click.
// - Never smaller than 560 by 400, where the two panes still work, and never larger than the work area.
//
// This file uses no package: the options of the windows (core/windows.ts) take the least size from it, and the
// preload of every page loads those, where no package can be loaded. What is remembered is read and written in
// liveState.ts.

export const LIVE_MIN = { width: 560, height: 400 } as const;

/**
 * A screen: its whole bounds, which tell one display from another, and its work area (less the menu bar and the
 * Dock), which changes as the Dock is shown or hidden, where the window goes.
 */
export type Screen = { bounds: Rect; work: Rect };
const WIDTH = 800;
/** What the height leaves of the work area: about 85 above and 40 below in the owner's picture. */
const LESS_HEIGHT = 125;
/** Left and right of a screen too narrow for the width. */
const MARGIN = 24;
/** How much of a remembered window must still be on a screen for it to be put there again. */
const SHOWS = { width: 200, height: 120 };

const within = (wanted: number, least: number, room: number) => Math.min(Math.max(wanted, least), room);

/** A size, made to lie in the work area and no smaller than the least size, in the middle of it. */
function centered(size: { width: number; height: number }, work: Rect): Rect {
  const width = within(size.width, LIVE_MIN.width, work.width);
  const height = within(size.height, LIVE_MIN.height, work.height);
  return {
    x: Math.round(work.x + (work.width - width) / 2),
    y: Math.round(work.y + (work.height - height) / 2),
    width,
    height,
  };
}

/** In the middle of the work area, as large as described above and never larger than the work area. */
export function liveDefault(work: Rect): Rect {
  return centered(
    { width: Math.min(WIDTH, work.width - 2 * MARGIN), height: work.height - LESS_HEIGHT },
    work,
  );
}

/**
 * The fewest points that are a whole number of the screen's pixels at `scale`: 1 at 100 and 200 percent, 4 at
 * 125 and 175, 2 at 150. Windows scales by hundredths; anything else counts as 1.
 */
export function pixelStep(scale: number): number {
  const hundredths = Math.round(scale * 100);
  if (!(hundredths > 0)) return 1;
  let a = hundredths;
  let b = 100;
  while (b !== 0) [a, b] = [b, a % b];
  return 100 / a;
}

/**
 * Bounds on the screen's own pixels. On Windows at a scale that is no whole number, a window set to bounds
 * between two pixels comes back 1 or 2 points higher than asked (measured 2026-11-29 at 125 percent: 691 high
 * set, 693 read; 693 set, 694 read; on multiples of 4, as set), so a size that is remembered and set again grew
 * each time. The place goes to the nearest pixel, the size down to one, never under the least size.
 */
export function onPixels(rect: Rect, scale: number): Rect {
  const step = pixelStep(scale);
  if (step === 1) return rect;
  const near = (v: number) => Math.round(v / step) * step || 0;
  const down = (v: number, least: number) => Math.max(Math.floor(v / step), Math.ceil(least / step)) * step;
  return {
    x: near(rect.x),
    y: near(rect.y),
    width: down(rect.width, LIVE_MIN.width),
    height: down(rect.height, LIVE_MIN.height),
  };
}

export const same = (a: Rect, b: Rect) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

const overlap = (a: Rect, b: Rect) => ({
  width: Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
  height: Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
});

/**
 * The bounds to open at, on `click` (the screen of the click that started the recording): what was remembered,
 * when the screen whose work area shows most of it (at least 200 by 120) is that display, made to lie inside its
 * work area as it is now and no smaller than the least size; the remembered size in the middle of it when it was
 * left elsewhere; the default when nothing is remembered. `screens`: the screens that are there. A display is
 * told by its bounds, so a Dock shown or hidden since does not make it another one.
 */
export function liveBounds(saved: Rect | undefined, screens: readonly Screen[], click: Screen): Rect {
  const target = screens.find((s) => same(s.bounds, click.bounds))?.work ?? click.work;
  if (!saved) return liveDefault(target);
  let home: Screen | undefined;
  let most = 0;
  for (const screen of screens) {
    const o = overlap(saved, screen.work);
    if (o.width < Math.min(SHOWS.width, saved.width) || o.height < Math.min(SHOWS.height, saved.height))
      continue;
    if (o.width * o.height > most) {
      most = o.width * o.height;
      home = screen;
    }
  }
  if (!home || !same(home.bounds, click.bounds)) return centered(saved, target);
  return inside(saved, home.work);
}

/** Where it was left, pulled inside the work area, the size kept as far as the area and the least size allow. */
function inside(saved: Rect, home: Rect): Rect {
  const width = within(saved.width, LIVE_MIN.width, home.width);
  const height = within(saved.height, LIVE_MIN.height, home.height);
  return {
    x: Math.min(Math.max(saved.x, home.x), home.x + home.width - width),
    y: Math.min(Math.max(saved.y, home.y), home.y + home.height - height),
    width,
    height,
  };
}

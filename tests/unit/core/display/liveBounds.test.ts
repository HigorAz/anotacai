import { describe, expect, test } from 'vitest';
import {
  LIVE_MIN,
  liveBounds,
  liveDefault,
  onPixels,
  pixelStep,
  type Screen,
} from '../../../../src/core/display/liveBounds.ts';
import { liveStateText, parseLiveState } from '../../../../src/core/display/liveState.ts';
import type { Rect } from '../../../../src/core/display/placement.ts';

// The work areas of three screens side by side, as macOS gives them (each with its menu bar, the Dock hidden):
// a laptop of 1512 by 982 with a notch, a wide one of 3440 by 1440 to its left, one of 1920 by 1080 to its right.
const LAPTOP = { x: 0, y: 37, width: 1512, height: 945 };
const WIDE = { x: -3440, y: 25, width: 3440, height: 1415 };
const SIDE = { x: 1512, y: 25, width: 1920, height: 1055 };
const ALL = [LAPTOP, WIDE, SIDE];
// Their whole bounds, which tell one display from another.
const DISPLAYS: Screen[] = [
  { bounds: { x: 0, y: 0, width: 1512, height: 982 }, work: LAPTOP },
  { bounds: { x: -3440, y: 0, width: 3440, height: 1440 }, work: WIDE },
  { bounds: { x: 1512, y: 0, width: 1920, height: 1080 }, work: SIDE },
];
const screenOf = (work: Rect): Screen => DISPLAYS.find((d) => d.work === work) as Screen;
/** liveBounds with the screens named by their work areas. */
const open = (saved: Rect | undefined, works: readonly Rect[], click: Rect) =>
  liveBounds(saved, works.map(screenOf), screenOf(click));

describe('the first time: a size from the screen', () => {
  test('on the wide screen: 800 wide by 1,290 high (the work area less 125), in the middle', () => {
    expect(liveDefault(WIDE)).toEqual({ x: -2120, y: 88, width: 800, height: 1290 });
  });

  test('on a screen of 1920 by 1080: 800 by 930, in the middle', () => {
    expect(liveDefault(SIDE)).toEqual({ x: 2072, y: 88, width: 800, height: 930 });
  });

  test('on the laptop: 800 by 820, in the middle', () => {
    expect(liveDefault(LAPTOP)).toEqual({ x: 356, y: 100, width: 800, height: 820 });
  });

  test('a tall screen is not cut: the height follows the work area however tall', () => {
    expect(liveDefault({ x: 0, y: 0, width: 1440, height: 2535 }).height).toBe(2410);
  });

  test('on a narrow screen: less wide, with a margin at the sides', () => {
    expect(liveDefault({ x: 0, y: 0, width: 700, height: 900 })).toEqual({
      x: 24,
      y: 63,
      width: 652,
      height: 775,
    });
  });

  test('on a small screen: the least size, or the whole screen when even that does not fit', () => {
    expect(liveDefault({ x: 0, y: 0, width: 600, height: 440 })).toEqual({ x: 20, y: 20, ...LIVE_MIN });
    expect(liveDefault({ x: 0, y: 0, width: 500, height: 300 })).toEqual({
      x: 0,
      y: 0,
      width: 500,
      height: 300,
    });
  });

  test('it is always inside the work area', () => {
    for (const work of [
      ...ALL,
      { x: 7, y: 9, width: 640, height: 480 },
      { x: 0, y: 0, width: 320, height: 200 },
    ]) {
      const b = liveDefault(work);
      expect(b.x).toBeGreaterThanOrEqual(work.x);
      expect(b.y).toBeGreaterThanOrEqual(work.y);
      expect(b.x + b.width).toBeLessThanOrEqual(work.x + work.width);
      expect(b.y + b.height).toBeLessThanOrEqual(work.y + work.height);
    }
  });
});

describe('where it opens: on the screen of the click', () => {
  test('never moved by the owner: the default, on the screen of the click', () => {
    expect(open(undefined, ALL, WIDE)).toEqual(liveDefault(WIDE));
    expect(open(undefined, ALL, LAPTOP)).toEqual(liveDefault(LAPTOP));
  });

  test('left on the screen of the click: where and as the owner left it', () => {
    const left = { x: -3000, y: 100, width: 1400, height: 1100 };
    expect(open(left, ALL, WIDE)).toEqual(left);
  });

  test('left on another screen: the size it was left at, in the middle of the screen of the click', () => {
    const left = { x: -3000, y: 100, width: 700, height: 600 };
    expect(open(left, ALL, SIDE)).toEqual({ x: 2122, y: 253, width: 700, height: 600 });
    expect(open(left, ALL, LAPTOP)).toEqual({ x: 406, y: 210, width: 700, height: 600 });
  });

  test('left larger than the screen of the click allows: made to fit it', () => {
    const tall = { x: -2120, y: 88, width: 800, height: 1290 };
    expect(open(tall, ALL, LAPTOP)).toEqual({ x: 356, y: 37, width: 800, height: 945 });
  });

  test('left on a screen that is not there any more: the size it was left at, on the screen of the click', () => {
    const onWide = { x: -3000, y: 100, width: 700, height: 600 };
    expect(open(onWide, [LAPTOP, SIDE], LAPTOP)).toEqual({ x: 406, y: 210, width: 700, height: 600 });
  });

  test('hanging off the screen of the click: pulled inside it, the size kept', () => {
    const low = { x: 900, y: 600, width: 700, height: 500 };
    expect(open(low, [LAPTOP], LAPTOP)).toEqual({ x: 812, y: 482, width: 700, height: 500 });
  });

  test('only a sliver of it shows: it counts as not on that screen', () => {
    const sliver = { x: 1502, y: 100, width: 900, height: 700 };
    expect(open(sliver, [LAPTOP], LAPTOP)).toEqual({ x: 306, y: 160, width: 900, height: 700 });
  });

  test('across two screens: on the one that shows more of it', () => {
    const across = { x: 1200, y: 100, width: 900, height: 600 };
    expect(open(across, ALL, SIDE)).toEqual({ x: 1512, y: 100, width: 900, height: 600 });
    expect(open(across, ALL, LAPTOP)).toEqual({ x: 306, y: 210, width: 900, height: 600 });
  });

  test('larger than the screen is now, or smaller than the least size: made to fit', () => {
    expect(open({ x: 0, y: 37, width: 3000, height: 2000 }, [LAPTOP], LAPTOP)).toEqual(LAPTOP);
    expect(open({ x: 100, y: 100, width: 300, height: 200 }, [LAPTOP], LAPTOP)).toEqual({
      x: 100,
      y: 100,
      ...LIVE_MIN,
    });
  });

  test('the Dock shown since the click: the same display, so the place it was left is kept', () => {
    // The click was read with the Dock hidden; the work area is 30 shorter now, on the same display.
    const shorter = { ...screenOf(LAPTOP), work: { ...LAPTOP, height: LAPTOP.height - 30 } };
    const left = { x: 100, y: 100, width: 700, height: 600 };
    expect(liveBounds(left, [shorter], screenOf(LAPTOP))).toEqual(left);
    // And the default fits the work area as it is now.
    expect(liveBounds(undefined, [shorter], screenOf(LAPTOP))).toEqual(liveDefault(shorter.work));
  });
});

describe('what is remembered', () => {
  test('is written as whole numbers and read back the same', () => {
    const text = liveStateText({ x: -3000.4, y: 100.6, width: 1400, height: 1100 });
    expect(text).toBe('{"live":{"x":-3000,"y":101,"width":1400,"height":1100}}\n');
    expect(parseLiveState(text)).toEqual({ x: -3000, y: 101, width: 1400, height: 1100 });
  });

  test.each([
    '',
    'not json',
    '{}',
    '{"live":{"x":0,"y":0,"width":0,"height":400}}',
    '{"live":{"x":0,"y":0,"width":900}}',
    '{"live":{"x":"0","y":0,"width":900,"height":700}}',
    '{"live":{"x":0.5,"y":0,"width":900,"height":700}}',
    '{"live":{"x":0,"y":0,"width":900,"height":700,"more":1}}',
    '{"live":{"x":1e9,"y":0,"width":900,"height":700}}',
    '[1,2,3]',
  ])('%j is nothing', (text) => {
    expect(parseLiveState(text)).toBeUndefined();
  });
});

describe('on the pixels of the screen', () => {
  test('the fewest points that are whole pixels, by scale', () => {
    expect([1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3].map(pixelStep)).toEqual([1, 4, 2, 4, 1, 4, 2, 1]);
    expect([0, Number.NaN, -1].map(pixelStep)).toEqual([1, 1, 1]);
  });

  test('at 100 and 200 percent nothing changes', () => {
    const rect = { x: 357, y: 63, width: 801, height: 691 };
    expect(onPixels(rect, 1)).toBe(rect);
    expect(onPixels(rect, 2)).toBe(rect);
  });

  test('at 125 percent: the default of a 1536 by 816 work area, which Windows gave back 2 higher', () => {
    const first = liveDefault({ x: 0, y: 0, width: 1536, height: 816 });
    expect(first).toEqual({ x: 368, y: 63, width: 800, height: 691 });
    expect(onPixels(first, 1.25)).toEqual({ x: 368, y: 64, width: 800, height: 688 });
  });

  test('what it gives stays as it is when given again, also left of the first screen', () => {
    const once = onPixels({ x: -1001, y: 0, width: 703, height: 501 }, 1.25);
    expect(once).toEqual({ x: -1000, y: 0, width: 700, height: 500 });
    expect(onPixels(once, 1.25)).toEqual(once);
    expect(Object.is(onPixels({ x: -1, y: 1, width: 700, height: 500 }, 1.25).x, 0)).toBe(true);
  });

  test('never under the least size', () => {
    expect(onPixels({ x: 0, y: 0, width: 561, height: 401 }, 1.5)).toMatchObject(LIVE_MIN);
    expect(onPixels({ x: 0, y: 0, width: 100, height: 100 }, 1.25)).toMatchObject(LIVE_MIN);
  });
});

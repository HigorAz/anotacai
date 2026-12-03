import { describe, expect, test } from 'vitest';
import { cardBounds, popoverBounds } from '../../../../src/core/display/placement.ts';

const SIZE = { width: 380, height: 460 };

describe('popoverBounds', () => {
  test('under an icon in the menu bar, centred on it', () => {
    const work = { x: 0, y: 25, width: 1512, height: 920 };
    const tray = { x: 1200, y: 0, width: 40, height: 24 };
    expect(popoverBounds(tray, work, SIZE)).toEqual({ x: 1030, y: 28, width: 380, height: 460 });
  });

  test('above an icon in a task bar at the bottom', () => {
    const work = { x: 0, y: 0, width: 1920, height: 1040 };
    const tray = { x: 1700, y: 1044, width: 24, height: 32 };
    expect(popoverBounds(tray, work, SIZE)).toEqual({ x: 1522, y: 580, width: 380, height: 460 });
  });

  test('kept inside the screen near its edge', () => {
    const work = { x: 0, y: 25, width: 1512, height: 920 };
    const tray = { x: 1490, y: 0, width: 22, height: 24 };
    expect(popoverBounds(tray, work, SIZE).x).toBe(1512 - 380);
  });

  test('on a second screen to the left', () => {
    const work = { x: -1440, y: 25, width: 1440, height: 875 };
    const tray = { x: -1450, y: 0, width: 30, height: 24 };
    expect(popoverBounds(tray, work, SIZE).x).toBe(-1440);
  });

  test('an icon whose place is not known gets the corner of the screen', () => {
    const work = { x: 0, y: 25, width: 1512, height: 920 };
    expect(popoverBounds({ x: 0, y: 0, width: 0, height: 0 }, work, SIZE)).toEqual({
      x: 1512 - 380,
      y: 25 + 4,
      width: 380,
      height: 460,
    });
  });

  test('a screen smaller than the window: the window is cut to it', () => {
    const work = { x: 0, y: 0, width: 300, height: 400 };
    expect(popoverBounds({ x: 10, y: 0, width: 20, height: 20 }, work, SIZE)).toEqual({
      x: 0,
      y: 0,
      width: 300,
      height: 400,
    });
  });
});

describe('cardBounds', () => {
  const work = { x: 0, y: 25, width: 1512, height: 920 };

  test('in the top right corner on macOS, in the bottom right one on Windows', () => {
    expect(cardBounds(work, 1, 'darwin')).toEqual({
      x: 1512 - 380 - 12,
      y: 25 + 12,
      width: 380,
      height: 150,
    });
    expect(cardBounds(work, 1, 'win32')).toEqual({
      x: 1512 - 380 - 12,
      y: 25 + 920 - 150 - 12,
      width: 380,
      height: 150,
    });
  });

  test('taller by a row for each meeting, never taller than the screen', () => {
    expect(cardBounds(work, 2, 'darwin').height).toBe(150 + 96);
    expect(cardBounds(work, 50, 'darwin').height).toBe(920 - 24);
  });
});

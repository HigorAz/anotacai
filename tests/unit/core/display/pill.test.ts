import { describe, expect, test } from 'vitest';
import { PILL_SIZE, pillBounds, pillOn } from '../../../../src/core/display/pill.ts';
import { defaultSettings, SettingsSchema } from '../../../../src/core/settings/schema.ts';

describe('the pill setting', () => {
  test('off by default on macOS, on by default on Windows', () => {
    const settings = defaultSettings();
    expect(settings.pill).toBeUndefined();
    expect(pillOn(settings, 'darwin')).toBe(false);
    expect(pillOn(settings, 'win32')).toBe(true);
  });

  test('what the owner chose wins on both systems', () => {
    for (const platform of ['darwin', 'win32']) {
      expect(pillOn({ pill: true }, platform)).toBe(true);
      expect(pillOn({ pill: false }, platform)).toBe(false);
    }
  });

  test('the setting takes a switch and nothing else', () => {
    expect(SettingsSchema.parse({ pill: true }).pill).toBe(true);
    expect(SettingsSchema.safeParse({ pill: 'yes' }).success).toBe(false);
  });
});

describe('where the pill stands', () => {
  const work = { x: 0, y: 25, width: 1440, height: 875 };

  test('on Windows over the task bar at the bottom right, next to the tray', () => {
    expect(pillBounds(work, 'win32')).toEqual({
      x: 1440 - PILL_SIZE.width - 12,
      y: 25 + 875 - PILL_SIZE.height - 12,
      ...PILL_SIZE,
    });
  });

  test('on macOS under the menu bar at the top right', () => {
    expect(pillBounds(work, 'darwin')).toEqual({ x: 1440 - PILL_SIZE.width - 12, y: 25 + 12, ...PILL_SIZE });
  });

  test('a second screen to the left keeps it on that screen', () => {
    const left = { x: -1280, y: 0, width: 1280, height: 984 };
    const b = pillBounds(left, 'win32');
    expect(b.x).toBeGreaterThanOrEqual(left.x);
    expect(b.x + b.width).toBeLessThanOrEqual(left.x + left.width);
    expect(b.y + b.height).toBeLessThanOrEqual(left.y + left.height);
  });

  test('a screen narrower than the pill gets it inside, as wide as the screen', () => {
    const tiny = { x: 0, y: 0, width: 200, height: 100 };
    expect(pillBounds(tiny, 'win32')).toEqual({
      x: 0,
      y: 100 - PILL_SIZE.height - 12,
      width: 200,
      height: 32,
    });
  });

  test('a work area lower than the pill and its margin keeps it inside, at the top', () => {
    const low = { x: 0, y: 40, width: 1000, height: 40 };
    expect(pillBounds(low, 'win32')).toEqual({ x: 1000 - PILL_SIZE.width - 12, y: 40, ...PILL_SIZE });
  });
});

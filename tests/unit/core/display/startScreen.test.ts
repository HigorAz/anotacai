import { describe, expect, test } from 'vitest';
import { CLICK_HOLDS_MS, createStartScreen } from '../../../../src/core/display/startScreen.ts';

const LAPTOP = {
  bounds: { x: 0, y: 0, width: 1512, height: 982 },
  work: { x: 0, y: 37, width: 1512, height: 945 },
};
const WIDE = {
  bounds: { x: -3440, y: 0, width: 3440, height: 1440 },
  work: { x: -3440, y: 25, width: 3440, height: 1415 },
};
const BOTH = [LAPTOP, WIDE];

function setUp() {
  let at = 1000;
  const screens = createStartScreen(() => at);
  return { screens, later: (ms: number) => (at += ms) };
}

describe('the screen the live window opens on', () => {
  test('a recording that a click started: the screen of that click, wherever the pointer is now', () => {
    const { screens, later } = setUp();
    screens.clicked(WIDE);
    later(3000);
    expect(screens.started(() => screens.screen(() => LAPTOP, BOTH))).toEqual(WIDE);
  });

  test('outside the start of a recording (the popover line, later): the screen the pointer is on', () => {
    const { screens } = setUp();
    screens.clicked(WIDE);
    expect(screens.screen(() => LAPTOP, BOTH)).toEqual(LAPTOP);
  });

  test('a click counts for the one recording that starts after it', () => {
    const { screens } = setUp();
    screens.clicked(WIDE);
    screens.started(() => undefined);
    expect(screens.started(() => screens.screen(() => LAPTOP, BOTH))).toEqual(LAPTOP);
  });

  test('a recording that no click started (a hotkey, a rule): the screen the pointer is on', () => {
    const { screens } = setUp();
    expect(screens.started(() => screens.screen(() => LAPTOP, BOTH))).toEqual(LAPTOP);
  });

  test('a click too long before the start (one that started nothing): the screen the pointer is on', () => {
    const { screens, later } = setUp();
    screens.clicked(WIDE);
    later(CLICK_HOLDS_MS + 1);
    expect(screens.started(() => screens.screen(() => LAPTOP, BOTH))).toEqual(LAPTOP);
  });

  test('the last click counts', () => {
    const { screens } = setUp();
    screens.clicked(LAPTOP);
    screens.clicked(WIDE);
    expect(screens.started(() => screens.screen(() => LAPTOP, BOTH))).toEqual(WIDE);
  });

  test('a start that throws still ends: what comes after it is not taken for the start', () => {
    const { screens } = setUp();
    screens.clicked(WIDE);
    expect(() =>
      screens.started(() => {
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(screens.screen(() => LAPTOP, BOTH)).toEqual(LAPTOP);
  });

  test('the display of the click is gone when the window is made: the screen the pointer is on', () => {
    const { screens } = setUp();
    screens.clicked(WIDE);
    expect(screens.started(() => screens.screen(() => LAPTOP, [LAPTOP]))).toEqual(LAPTOP);
  });

  test('the display of the click as it is now: with the work area it has when the window is made', () => {
    const { screens } = setUp();
    screens.clicked(WIDE);
    const docked = { ...WIDE, work: { ...WIDE.work, height: WIDE.work.height - 30 } };
    expect(screens.started(() => screens.screen(() => LAPTOP, [LAPTOP, docked]))).toEqual(docked);
  });

  test('a start that was refused forgets its click: a later start opens on the screen the pointer is on', () => {
    const { screens } = setUp();
    screens.clicked(WIDE);
    screens.refused();
    expect(screens.started(() => screens.screen(() => LAPTOP, BOTH))).toEqual(LAPTOP);
  });
});

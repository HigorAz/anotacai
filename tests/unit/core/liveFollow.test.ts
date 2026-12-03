import { describe, expect, test } from 'vitest';
import {
  atEnd,
  FOLLOW_START,
  type FollowEvent,
  type FollowState,
  followStep,
  type PaneSize,
} from '../../../src/core/liveFollow.ts';

// The transcript pane of the live window: a pane 500 px high, its lines 2000 px, so its end is at 1500. The
// places are written out in px: "at its end" is within 40 px, as the plan says, and the rows pin that.
const pane = (top: number, height = 2000, client = 500): PaneSize => ({ top, client, height });
const following: FollowState = { following: true };
const away: FollowState = { following: false };

describe('atEnd', () => {
  test.each([
    [1500, true],
    [1461, true],
    [1460, true],
    [1459, false],
    [1000, false],
    [0, false],
  ])('a pane scrolled to %i of an end at 1500 is at its end: %s', (top, expected) => {
    expect(atEnd(pane(top))).toBe(expected);
  });

  test('a pane whose lines fit in it is at its end', () => {
    expect(atEnd(pane(0, 300))).toBe(true);
  });
});

describe('followStep', () => {
  // state, event, pane before the step: following after, where the code moves it, whether the button shows.
  const table: [string, FollowState, FollowEvent, PaneSize, boolean, number | undefined, boolean][] = [
    ['the window opens: to the end', FOLLOW_START, 'opened', pane(0), true, 1500, false],
    [
      'opened with lines that fit: nothing to move',
      FOLLOW_START,
      'opened',
      pane(0, 300),
      true,
      undefined,
      false,
    ],
    ['a line comes while following: to the new end', following, 'grew', pane(1500, 2100), true, 1600, false],
    ['the last paragraph grows while following', following, 'grew', pane(1500, 2040), true, 1540, false],
    ['a line comes while the owner reads above', away, 'grew', pane(300, 2100), false, undefined, true],
    [
      'the window gets smaller while following',
      following,
      'resized',
      pane(1500, 2000, 300),
      true,
      1700,
      false,
    ],
    ['the window gets smaller while away', away, 'resized', pane(300, 2000, 300), false, undefined, true],
    // Lines replaced with fewer (a new recording in the window), with no scroll told: the pane is at its end.
    [
      'the lines become fewer while away, so it is at its end',
      away,
      'grew',
      pane(0, 300),
      true,
      undefined,
      false,
    ],
    ['the window gets taller while away, up to the end', away, 'resized', pane(1470), true, 1500, false],
    ['the owner scrolls up', following, 'scrolled', pane(900), false, undefined, true],
    ['the owner scrolls up 20 px, within the 40', following, 'scrolled', pane(1480), true, undefined, false],
    ['the owner scrolls up 41 px, past the 40', following, 'scrolled', pane(1459), false, undefined, true],
    ['the owner scrolls back down to the end', away, 'scrolled', pane(1500), true, undefined, false],
    ['the owner scrolls to 40 px from the end', away, 'scrolled', pane(1460), true, undefined, false],
    ['the owner scrolls to 41 px from the end', away, 'scrolled', pane(1459), false, undefined, true],
    ['the owner scrolls but stays away', away, 'scrolled', pane(1000), false, undefined, true],
    ['the button is clicked', away, 'newest', pane(300), true, 1500, false],
    ['the button is clicked at the end already', away, 'newest', pane(1500), true, undefined, false],
  ];
  test.each(table)('%s', (_name, state, event, size, follows, moveTo, button) => {
    const step = followStep(state, event, size);
    expect(step.state.following).toBe(follows);
    expect(step.moveTo).toBe(moveTo);
    expect(step.button).toBe(button);
  });

  test('only Newest gives the pane the focus: the button it was on is gone', () => {
    expect(followStep(away, 'newest', pane(300)).focusPane).toBe(true);
    expect(followStep(away, 'newest', pane(1500)).focusPane).toBe(true);
    for (const event of ['opened', 'grew', 'resized', 'scrolled'] as const)
      expect(followStep(away, event, pane(300)).focusPane, event).toBeUndefined();
  });

  test('the scroll that a move of the code causes is not the owner scrolling away', () => {
    // Moved to the end of 2100 px (1600); a line comes before the scroll is told, so the end is now further.
    const moved = followStep(following, 'grew', pane(1500, 2100));
    expect(moved.moveTo).toBe(1600);
    const told = followStep(moved.state, 'scrolled', pane(1600, 2400));
    expect(told).toEqual({ state: { following: true }, button: false });
    // Once told, the same place again is the owner's.
    expect(followStep(told.state, 'scrolled', pane(1600, 2400)).state.following).toBe(false);
  });

  test('a scroll the owner makes after a move of the code is still the owner scrolling', () => {
    const moved = followStep(following, 'grew', pane(1500, 2100));
    const step = followStep(moved.state, 'scrolled', pane(400, 2100));
    expect(step).toMatchObject({ state: { following: false }, button: true });
  });

  test('away from the end, nothing but the button or the end moves the pane', () => {
    let state = away;
    for (const event of ['grew', 'resized', 'grew', 'scrolled'] as const) {
      const step = followStep(state, event, pane(700, 3000));
      expect(step.moveTo).toBeUndefined();
      state = step.state;
    }
    expect(state.following).toBe(false);
  });

  test('a move is to whole pixels and never below zero', () => {
    expect(followStep(following, 'grew', { top: 0, client: 500.5, height: 900 }).moveTo).toBe(400);
    expect(followStep(following, 'grew', { top: 0, client: 500, height: 100 }).moveTo).toBeUndefined();
  });
});

describe('while the owner corrects a word', () => {
  /** The steps in turn, each from the state the one before left. */
  function run(start: FollowState, steps: [FollowEvent, PaneSize][]) {
    let state = start;
    let last: ReturnType<typeof followStep> | undefined;
    for (const [event, at] of steps) {
      last = followStep(state, event, at);
      state = last.state;
    }
    return last as ReturnType<typeof followStep>;
  }
  const held = (s: FollowState) => followStep(s, 'hold', pane(1500)).state;

  test('lines that come and a pane that changes size move nothing under the hold', () => {
    for (const event of ['grew', 'resized'] as FollowEvent[]) {
      const step = followStep(held(following), event, pane(1000, 2400));
      expect(step).toMatchObject({ state: { following: true }, button: false });
      expect(step).not.toHaveProperty('moveTo');
      expect(followStep(held(away), event, pane(1000, 2400))).toMatchObject({ button: true });
    }
  });

  test.each([
    // [what happens while the panel is open, following when it closes, where it goes, Newest shows]
    [
      'the panel brings its line into view, lines arrive, it closes',
      following,
      [
        ['placed', pane(1200)],
        ['scrolled', pane(1200)],
        ['grew', pane(1200, 2600)],
      ],
      true,
      2100,
      false,
    ],
    ['nothing happens, it closes', following, [], true, undefined, false],
    ['lines arrive, it closes', following, [['grew', pane(1500, 2600)]], true, 2100, false],
    ['the owner scrolls up to read, it closes', following, [['scrolled', pane(900)]], false, undefined, true],
    [
      'it was away, the panel moves its line into view, it closes',
      away,
      [
        ['placed', pane(700)],
        ['scrolled', pane(700)],
      ],
      false,
      undefined,
      true,
    ],
    [
      'it was away, the owner presses Newest, it closes',
      away,
      [
        ['newest', pane(700)],
        ['scrolled', pane(1500)],
      ],
      true,
      undefined,
      false,
    ],
  ] as [string, FollowState, [FollowEvent, PaneSize][], boolean, number | undefined, boolean][])(
    '%s',
    (_what, start, during, follows, moveTo, button) => {
      const last = during.length > 0 ? (during.at(-1) as [FollowEvent, PaneSize])[1] : pane(1500);
      const step = run(start, [['hold', pane(1500)], ...during, ['release', last]]);
      expect(step.state.following).toBe(follows);
      expect(step.state).not.toHaveProperty('hold');
      expect(step.moveTo).toBe(moveTo);
      expect(step.button).toBe(button);
    },
  );
});

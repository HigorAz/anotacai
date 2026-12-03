import { expect, test } from 'vitest';
import { liveControlsOf, pauseTo } from '../../../../src/core/display/liveControls.ts';
import { announceEntries } from '../../../../src/core/recording/announce.ts';

const notice = announceEntries('en', undefined, true);
const keys = { pause: '⌃⌥P', record: '⌃⌥R' };
const T = '2026-11-30T17:05:00.000Z';

test('while no recording runs: Start with its hotkey, where a recording can be made here, and nothing else', () => {
  expect(liveControlsOf({ state: 'idle' }, true, notice, keys)).toEqual({
    state: 'idle',
    start: true,
    hotkey: '⌃⌥R',
  });
  expect(liveControlsOf({ state: 'idle' }, false, notice, keys)).toEqual({ state: 'idle' });
  // A start left over on a status that says idle is not since when anything records.
  expect(liveControlsOf({ state: 'idle', startedAt: T }, false, notice, keys)).toEqual({ state: 'idle' });
});

test.each(['recording', 'paused'] as const)(
  '%s: since when, the notice to copy and the hotkey of Pause, never Start',
  (state) => {
    expect(liveControlsOf({ state, startedAt: T }, true, notice, keys)).toEqual({
      state,
      since: T,
      announce: notice,
      hotkey: '⌃⌥P',
    });
    expect(liveControlsOf({ state }, true, [], keys)).toEqual({ state, hotkey: '⌃⌥P' });
  },
);

test('a hotkey that is off or cannot be used is not shown', () => {
  expect(liveControlsOf({ state: 'recording' }, true, [], { pause: '', record: '⌃⌥R' })).toEqual({
    state: 'recording',
  });
  expect(liveControlsOf({ state: 'idle' }, true, [], { pause: '⌃⌥P', record: '' })).toEqual({
    state: 'idle',
    start: true,
  });
});

test('being finished: since when, and nothing to press, the notice neither', () => {
  expect(liveControlsOf({ state: 'stopping', startedAt: T }, true, notice, keys)).toEqual({
    state: 'stopping',
    since: T,
  });
});

test('a press of Pause pauses only a recording that records, and one of Resume resumes only a paused one', () => {
  expect(pauseTo('recording', 'pause')).toBe('pause');
  expect(pauseTo('paused', 'resume')).toBe('resume');
  // A second press of Pause that comes before the button is drawn again must not resume what the first paused.
  expect(pauseTo('paused', 'pause')).toBeUndefined();
  expect(pauseTo('recording', 'resume')).toBeUndefined();
  expect(pauseTo('stopping', 'pause')).toBeUndefined();
  expect(pauseTo('idle', 'resume')).toBeUndefined();
});

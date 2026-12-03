import { expect, test } from 'vitest';
import { recordingNowOf } from '../../../../src/core/display/recordingNow.ts';

test('nothing while no recording runs', () => {
  expect(recordingNowOf({ state: 'idle' })).toBeUndefined();
  expect(
    recordingNowOf({ state: 'idle', title: 'Left over', startedAt: '2026-11-24T13:00:00Z' }),
  ).toBeUndefined();
});

test.each(['recording', 'paused', 'stopping'] as const)('%s: its state, title and start', (state) => {
  expect(recordingNowOf({ state, title: 'Weekly sync', startedAt: '2026-11-24T13:00:00.000Z' })).toEqual({
    state,
    title: 'Weekly sync',
    startedAt: '2026-11-24T13:00:00.000Z',
  });
});

test('a title from a stranger is cleaned and cut; one that is missing is empty', () => {
  const now = recordingNowOf({ state: 'recording', title: `\u202eSecret\n${'x'.repeat(100)}` });
  expect(now?.title).toMatch(/^Secret x+…$/);
  expect(Array.from(now?.title ?? '')).toHaveLength(60);
  expect(recordingNowOf({ state: 'recording' })).toEqual({ state: 'recording', title: '' });
});

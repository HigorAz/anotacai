import { expect, test } from 'vitest';
import { nameVoices } from '../../../src/core/stt/voices.ts';

test('voices are named in the order they first speak, and turns come by time', () => {
  const turns = [
    { start: 5, end: 6, speaker: 0 },
    { start: 0, end: 2, speaker: 3 },
    { start: 2, end: 4, speaker: 0 },
    { start: 7, end: 8, speaker: 3 },
    { start: 9, end: 9.5, speaker: 7 },
  ];
  expect(nameVoices(turns)).toEqual([
    { start: 0, end: 2, speaker: 'S1' },
    { start: 2, end: 4, speaker: 'S2' },
    { start: 5, end: 6, speaker: 'S2' },
    { start: 7, end: 8, speaker: 'S1' },
    { start: 9, end: 9.5, speaker: 'S3' },
  ]);
  expect(turns[0]).toEqual({ start: 5, end: 6, speaker: 0 });
});

test('turns that end before they start, or start before the audio, are left out', () => {
  expect(
    nameVoices([
      { start: 2, end: 1, speaker: 0 },
      { start: -1, end: 1, speaker: 1 },
      { start: Number.NaN, end: 1, speaker: 2 },
      { start: 3, end: 4, speaker: 5 },
    ]),
  ).toEqual([{ start: 3, end: 4, speaker: 'S1' }]);
});

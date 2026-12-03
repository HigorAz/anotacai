import { describe, expect, test } from 'vitest';
import { bandOf, LevelCounter, levelsLine } from '../../../src/core/recording/levelCounts.ts';
import { DEFAULT_SILENCE } from '../../../src/core/recording/silence.ts';
import { levelOf } from '../../../src/core/recording/timeline.ts';

// Levels as the recording makes them (levelOf in timeline.ts) from samples of known kinds.
const second = (sample: (i: number) => number) => Int16Array.from({ length: 16_000 }, (_, i) => sample(i));

describe('the bands of a level', () => {
  test('digital zero, faint noise, room noise and a voice fall in their own bands', () => {
    expect(bandOf(levelOf(second(() => 0)))).toBe('zero');
    // The least step of 16 bits, in one sample of ten, then in every other one.
    expect(bandOf(levelOf(second((i) => (i % 10 === 0 ? 1 : 0))))).toBe('under1e5');
    expect(bandOf(levelOf(second((i) => (i % 2 === 0 ? 0 : 1))))).toBe('under1e4');
    expect(bandOf(levelOf(second((i) => (i % 2 === 0 ? -2 : 2))))).toBe('under1e4');
    expect(bandOf(levelOf(second((i) => (i % 2 === 0 ? -10 : 10))))).toBe('quiet');
    expect(bandOf(levelOf(second((i) => Math.round(3000 * Math.sin(i / 5)))))).toBe('audible');
  });

  test('the threshold is the silence one, unchanged', () => {
    expect(bandOf(DEFAULT_SILENCE.threshold)).toBe('audible');
    expect(bandOf(DEFAULT_SILENCE.threshold * 0.99)).toBe('quiet');
    expect(bandOf(0.001, 0.002)).toBe('quiet');
  });
});

describe('the counts of a recording', () => {
  test('seconds per band and side, and a line of numbers only', () => {
    const c = new LevelCounter();
    c.add('others', 0, 1);
    c.add('others', 0, 1.5);
    c.add('me', 0.01, 1);
    c.add('me', 0.0002, 2);
    c.add('me', Number.NaN, 1);
    c.add('me', 0.01, 0);
    expect(c.counts()).toEqual({
      me: { zero: 0, under1e5: 0, under1e4: 0, quiet: 2, audible: 1 },
      others: { zero: 2.5, under1e5: 0, under1e4: 0, quiet: 0, audible: 0 },
    });
    expect(levelsLine(c.counts())).toBe(
      'levels me zero 0 under1e5 0 under1e4 0 quiet 2 audible 1 others zero 3 under1e5 0 under1e4 0 quiet 0 audible 0',
    );
  });
});

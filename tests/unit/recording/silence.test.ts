import { describe, expect, test } from 'vitest';
import { SilenceTracker } from '../../../src/core/recording/silence.ts';

const LOUD = 0.05;
const QUIET = 0.0001;

function feed(t: SilenceTracker, from: number, to: number, me: number, others: number, step = 1) {
  for (let at = from; at <= to; at += step) {
    t.push('me', me, at);
    t.push('others', others, at);
  }
}

describe('both silent', () => {
  test('counts from the first silent level on both channels', () => {
    const t = new SilenceTracker();
    feed(t, 0, 10, LOUD, LOUD);
    feed(t, 11, 190, QUIET, QUIET);
    expect(t.bothSilentFor(180)).toBe(false);
    feed(t, 191, 191, QUIET, QUIET);
    expect(t.bothSilentFor(180)).toBe(true);
  });

  test('one audible channel is enough to break it', () => {
    const t = new SilenceTracker();
    feed(t, 0, 200, QUIET, QUIET);
    t.push('others', LOUD, 201);
    expect(t.bothSilentFor(1)).toBe(false);
    feed(t, 202, 381, QUIET, QUIET);
    expect(t.bothSilentFor(180)).toBe(false);
    feed(t, 382, 382, QUIET, QUIET);
    expect(t.bothSilentFor(180)).toBe(true);
  });

  test('only the time both were silent together counts', () => {
    const t = new SilenceTracker();
    feed(t, 0, 100, QUIET, LOUD);
    feed(t, 101, 200, QUIET, QUIET);
    expect(t.bothSilentFor(100)).toBe(false);
    expect(t.bothSilentFor(99)).toBe(true);
  });

  test('nothing pushed, or one channel only, is not silence', () => {
    const t = new SilenceTracker();
    expect(t.bothSilentFor(0)).toBe(false);
    for (let at = 0; at <= 300; at++) t.push('me', QUIET, at);
    expect(t.bothSilentFor(180)).toBe(false);
    expect(t.othersSilentWhileMicActive(0)).toBe(false);
  });

  test('a channel that stopped reporting is unknown, not silent', () => {
    const t = new SilenceTracker();
    feed(t, 0, 200, QUIET, QUIET);
    for (let at = 201; at <= 400; at++) t.push('me', QUIET, at);
    expect(t.bothSilentFor(10)).toBe(false);
  });
});

describe('gaps', () => {
  test('a gap must not count as silence', () => {
    const t = new SilenceTracker();
    feed(t, 0, 100, QUIET, QUIET);
    feed(t, 4000, 4100, QUIET, QUIET); // slept for an hour
    expect(t.bothSilentFor(101)).toBe(false);
    expect(t.bothSilentFor(100)).toBe(true);
  });

  test('a gap on one channel restarts that channel only', () => {
    const t = new SilenceTracker();
    for (let at = 0; at <= 200; at++) {
      t.push('me', QUIET, at);
      if (at < 50 || at > 100) t.push('others', QUIET, at);
    }
    expect(t.bothSilentFor(100)).toBe(false);
    expect(t.bothSilentFor(99)).toBe(true);
  });

  test('irregular levels within the allowed gap still count', () => {
    const t = new SilenceTracker();
    feed(t, 0, 200, QUIET, QUIET, 4.5);
    expect(t.bothSilentFor(180)).toBe(true);
  });

  test('the allowed gap is an option', () => {
    const t = new SilenceTracker({ maxGapSec: 2 });
    feed(t, 0, 200, QUIET, QUIET, 4.5);
    expect(t.bothSilentFor(10)).toBe(false);
  });

  test('speech before a gap does not count after it', () => {
    const t = new SilenceTracker();
    feed(t, 0, 15, LOUD, QUIET);
    feed(t, 3000, 3015, LOUD, QUIET);
    expect(t.othersSilentWhileMicActive(20)).toBe(false);
  });

  test('a loud level clears silence even at a repeated or slightly late time', () => {
    for (const at of [100, 99, 95]) {
      const t = new SilenceTracker();
      feed(t, 0, 100, QUIET, QUIET);
      t.push('others', LOUD, at);
      expect(t.bothSilentFor(0)).toBe(false);
      expect(t.audible('others')).toBe(true);
      feed(t, 101, 201, QUIET, QUIET);
      expect(t.bothSilentFor(101)).toBe(false);
      expect(t.bothSilentFor(100)).toBe(true);
    }
  });

  test('a quiet level at a repeated or late time changes nothing', () => {
    const t = new SilenceTracker();
    feed(t, 0, 100, LOUD, QUIET);
    t.push('me', QUIET, 100);
    t.push('me', QUIET, 98);
    expect(t.audible('me')).toBe(true);
  });

  test('unusable levels are ignored', () => {
    const t = new SilenceTracker();
    feed(t, 0, 100, QUIET, QUIET);
    t.push('me', Number.NaN, 101);
    t.push('me', -1, 101);
    t.push('me', LOUD, Number.NaN);
    t.push('me', LOUD, Number.POSITIVE_INFINITY);
    expect(t.bothSilentFor(100)).toBe(true);
  });

  test('a late loud level does not shorten the speech already known', () => {
    const t = new SilenceTracker();
    feed(t, 0, 30, LOUD, QUIET);
    t.push('me', LOUD, 27);
    expect(t.othersSilentWhileMicActive(30)).toBe(true);
  });

  test('levels that are not numbers do not keep a run alive', () => {
    const t = new SilenceTracker();
    feed(t, 0, 100, QUIET, QUIET);
    feed(t, 101, 200, Number.NaN, Number.NaN);
    feed(t, 201, 201, QUIET, QUIET);
    expect(t.bothSilentFor(1)).toBe(false);
  });

  test('a clock that starts again is a gap', () => {
    const t = new SilenceTracker();
    feed(t, 500, 600, QUIET, QUIET);
    feed(t, 0, 50, QUIET, QUIET);
    expect(t.bothSilentFor(51)).toBe(false);
    expect(t.bothSilentFor(50)).toBe(true);
  });
});

describe('sparse levels', () => {
  test('levels 6 s apart are normal', () => {
    const silent = new SilenceTracker();
    feed(silent, 0, 240, QUIET, QUIET, 6);
    expect(silent.bothSilentFor(180)).toBe(true);
    expect(silent.health()).toBe('ok');
    const talking = new SilenceTracker();
    feed(talking, 0, 60, LOUD, QUIET, 6);
    expect(talking.othersSilentWhileMicActive(20)).toBe(true);
  });

  test('levels further apart say so instead of passing for no silence', () => {
    const t = new SilenceTracker();
    feed(t, 0, 240, QUIET, QUIET, 7);
    expect(t.bothSilentFor(180)).toBe(false);
    expect(t.health()).toBe('gaps');
    feed(t, 246, 250, QUIET, QUIET);
    expect(t.health()).toBe('ok');
  });

  test('a channel that never reported, or stopped, is named', () => {
    const t = new SilenceTracker();
    expect(t.health()).toBe('no-levels');
    for (let at = 0; at <= 10; at++) t.push('me', QUIET, at);
    expect(t.health()).toBe('no-levels');
    feed(t, 11, 20, QUIET, QUIET);
    expect(t.health()).toBe('ok');
    for (let at = 21; at <= 40; at++) t.push('me', QUIET, at);
    expect(t.health()).toBe('no-levels');
  });

  test('the first level is not a gap', () => {
    const t = new SilenceTracker();
    feed(t, 0, 0, QUIET, QUIET);
    expect(t.health()).toBe('ok');
  });
});

describe('the other side', () => {
  test('a pause of 10 s is still talking, 11 s is not', () => {
    const spoken = (gap: number) => {
      const t = new SilenceTracker();
      for (let at = 0; at <= 40; at++) feed(t, at, at, at < 10 || at >= 9 + gap ? LOUD : QUIET, QUIET);
      return t.othersSilentWhileMicActive(35);
    };
    expect(spoken(10)).toBe(true);
    expect(spoken(11)).toBe(false);
  });

  test('10 s after the last word someone is still talking, 11 s after not', () => {
    const t = new SilenceTracker();
    feed(t, 0, 30, LOUD, QUIET);
    feed(t, 31, 40, QUIET, QUIET);
    expect(t.othersSilentWhileMicActive(30)).toBe(true);
    feed(t, 41, 41, QUIET, QUIET);
    expect(t.othersSilentWhileMicActive(30)).toBe(false);
  });

  test('Others silent 20 s while Me is active', () => {
    const t = new SilenceTracker();
    feed(t, 0, 19, LOUD, QUIET);
    expect(t.othersSilentWhileMicActive(20)).toBe(false);
    feed(t, 20, 20, LOUD, QUIET);
    expect(t.othersSilentWhileMicActive(20)).toBe(true);
  });

  test('both silent is not a lost other side', () => {
    const t = new SilenceTracker();
    feed(t, 0, 60, QUIET, QUIET);
    expect(t.othersSilentWhileMicActive(20)).toBe(false);
  });

  test('one word and then quiet is not active', () => {
    const t = new SilenceTracker();
    feed(t, 0, 1, LOUD, QUIET);
    feed(t, 2, 60, QUIET, QUIET);
    expect(t.othersSilentWhileMicActive(20)).toBe(false);
  });

  test('talking with normal pauses is active', () => {
    const t = new SilenceTracker();
    for (let at = 0; at <= 24; at++) feed(t, at, at, at % 8 === 0 ? LOUD : QUIET, QUIET);
    expect(t.othersSilentWhileMicActive(20)).toBe(true);
    feed(t, 25, 40, QUIET, QUIET);
    expect(t.othersSilentWhileMicActive(20)).toBe(false); // stopped talking
  });

  test('hearing the other side starts the count again', () => {
    const t = new SilenceTracker();
    feed(t, 0, 19, LOUD, QUIET);
    feed(t, 20, 20, LOUD, LOUD);
    feed(t, 21, 40, LOUD, QUIET);
    expect(t.othersSilentWhileMicActive(20)).toBe(false);
    feed(t, 41, 41, LOUD, QUIET);
    expect(t.othersSilentWhileMicActive(20)).toBe(true);
  });

  test('a lost Others channel that reports nothing is not called silent', () => {
    const t = new SilenceTracker();
    feed(t, 0, 10, LOUD, QUIET);
    for (let at = 11; at <= 60; at++) t.push('me', LOUD, at);
    expect(t.othersSilentWhileMicActive(5)).toBe(false);
  });
});

describe('threshold', () => {
  test('0.0005 is audible, anything under it is silence', () => {
    const t = new SilenceTracker();
    feed(t, 0, 20, 0.0005, 0.00049);
    expect(t.othersSilentWhileMicActive(20)).toBe(true);
    expect(t.audible('me')).toBe(true);
    expect(t.audible('others')).toBe(false);
  });

  test('the threshold is an option', () => {
    const t = new SilenceTracker({ threshold: 0.01 });
    feed(t, 0, 180, 0.009, 0.009);
    expect(t.bothSilentFor(180)).toBe(true);
  });
});

describe('whether a channel was ever heard', () => {
  test('not before its first audible level, and for good after it', () => {
    const t = new SilenceTracker();
    feed(t, 0, 30, LOUD, QUIET);
    expect(t.everAudible('others')).toBe(false);
    expect(t.everAudible('me')).toBe(true);
    t.push('others', LOUD, 31);
    feed(t, 32, 600, QUIET, QUIET);
    expect(t.everAudible('others')).toBe(true);
  });

  test('a channel that only gave zeros, or none at all, was never heard', () => {
    const t = new SilenceTracker();
    feed(t, 0, 600, LOUD, 0);
    expect(t.everAudible('others')).toBe(false);
    const alone = new SilenceTracker();
    alone.push('me', LOUD, 0);
    expect(alone.everAudible('others')).toBe(false);
  });

  test('a gap does not make it unheard', () => {
    const t = new SilenceTracker();
    feed(t, 0, 5, LOUD, LOUD);
    feed(t, 100, 110, QUIET, QUIET);
    expect(t.everAudible('others')).toBe(true);
  });
});

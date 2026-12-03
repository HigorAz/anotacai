import { describe, expect, test } from 'vitest';
import { SpeechQuietTracker } from '../../../src/core/recording/speechQuiet.ts';

describe('for how long nobody has spoken', () => {
  test('nothing is known before a side was heard', () => {
    const t = new SpeechQuietTracker();
    expect(t.quiet('s')).toBeUndefined();
    t.phrase('s', 'me', 3);
    expect(t.quiet('s')).toBeUndefined();
  });

  test('from the start of the recording while nobody has spoken yet', () => {
    const t = new SpeechQuietTracker();
    t.heard('s', 'me', 40, false);
    t.heard('s', 'others', 38, false);
    expect(t.quiet('s')).toEqual({ quietSec: 38, placeSec: 38, spokeAtSec: 0 });
  });

  test('from the end of the last phrase of the side that spoke last', () => {
    const t = new SpeechQuietTracker();
    t.phrase('s', 'me', 10);
    t.phrase('s', 'others', 25);
    t.heard('s', 'me', 100, false);
    t.heard('s', 'others', 100, false);
    expect(t.quiet('s')).toEqual({ quietSec: 75, placeSec: 100, spokeAtSec: 25 });
  });

  // A phrase that is still being spoken has not come out: what came since the last one is not silence.
  test('not at all while a phrase is open on either side', () => {
    const t = new SpeechQuietTracker();
    t.phrase('s', 'me', 10);
    t.heard('s', 'me', 100, false);
    t.heard('s', 'others', 100, true);
    expect(t.quiet('s')?.quietSec).toBe(0);
    // Someone is speaking right now: that is when someone last spoke.
    expect(t.quiet('s')?.spokeAtSec).toBe(100);
    // It came out, and the side went quiet after it.
    t.phrase('s', 'others', 118);
    t.heard('s', 'others', 120, false);
    t.heard('s', 'me', 120, false);
    expect(t.quiet('s')).toEqual({ quietSec: 2, placeSec: 120, spokeAtSec: 118 });
  });

  test('one side alone (a video, whose sound is the only one recorded) is judged by itself', () => {
    const t = new SpeechQuietTracker();
    t.phrase('s', 'others', 30);
    t.heard('s', 'others', 95, false);
    expect(t.quiet('s')).toEqual({ quietSec: 65, placeSec: 95, spokeAtSec: 30 });
  });

  test('a phrase told late does not shorten what was spoken, and a place told again does not go back', () => {
    const t = new SpeechQuietTracker();
    t.phrase('s', 'me', 50);
    t.phrase('s', 'me', 20);
    t.heard('s', 'me', 60, false);
    t.heard('s', 'me', 55, true);
    expect(t.quiet('s')).toEqual({ quietSec: 10, placeSec: 60, spokeAtSec: 50 });
  });

  test('each recording by itself; one that is forgotten knows nothing', () => {
    const t = new SpeechQuietTracker();
    t.heard('a', 'me', 70, false);
    t.heard('b', 'me', 5, true);
    expect(t.quiet('a')?.quietSec).toBe(70);
    expect(t.quiet('b')?.quietSec).toBe(0);
    t.forget('a');
    expect(t.quiet('a')).toBeUndefined();
    expect(t.quiet('b')?.quietSec).toBe(0);
  });

  test('times that cannot be used change nothing', () => {
    const t = new SpeechQuietTracker();
    t.heard('s', 'me', 30, false);
    t.heard('s', 'me', Number.NaN, true);
    t.heard('s', 'me', -1, true);
    t.phrase('s', 'me', Number.NaN);
    t.phrase('s', 'me', -5);
    expect(t.quiet('s')).toEqual({ quietSec: 30, placeSec: 30, spokeAtSec: 0 });
  });
});

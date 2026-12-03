import { describe, expect, test } from 'vitest';
import {
  ALLOWANCE,
  Aligner,
  levelOf,
  SessionClock,
  TUNING,
  type Tuning,
} from '../../../src/core/recording/timeline.ts';

const MIN = 60_000;

describe('the session clock', () => {
  test('counts 16 samples a millisecond from the start', () => {
    const clock = new SessionClock(1000, 10 * MIN);
    expect(clock.samples(1000)).toBe(0);
    expect(clock.samples(1001)).toBe(16);
    expect(clock.samples(3000)).toBe(32_000);
    expect(clock.leftOutMs(3000)).toBe(0);
  });

  test('stops for a pause', () => {
    const clock = new SessionClock(0, 10 * MIN);
    clock.hold(1000);
    clock.hold(1500);
    expect(clock.samples(9000)).toBe(16_000);
    clock.release(11_000);
    clock.release(11_500);
    expect(clock.samples(12_000)).toBe(32_000);
    expect(clock.leftOutMs(12_000)).toBe(10_000);
  });

  test('what was left out is known up to the time asked for', () => {
    const clock = new SessionClock(0, 10 * MIN);
    clock.hold(1000);
    expect(clock.leftOutMs(5000)).toBe(4000);
    expect(new SessionClock(0, 1000).leftOutMs(5000)).toBe(4000);
  });

  test('a pause longer than the longest gap counts nothing either', () => {
    const clock = new SessionClock(0, 1000);
    clock.hold(1000);
    clock.release(500_000);
    expect(clock.samples(500_000)).toBe(16_000);
  });

  test('a sleep counts, up to the longest gap in total', () => {
    const clock = new SessionClock(0, 10_000);
    clock.sleep(1000);
    expect(clock.samples(4000)).toBe(64_000); // a timer that runs while asleep
    expect(clock.samples(8000)).toBe(128_000);
    expect(clock.samples(16_000)).toBe(176_000);
    expect(clock.samples(3_600_000)).toBe(176_000);
    clock.wake(3_700_000);
    expect(clock.samples(3_701_000)).toBe(192_000);
    expect(clock.leftOutMs(3_701_000)).toBe(3_689_000);
    clock.sleep(3_701_000);
    clock.wake(3_704_000);
    expect(clock.samples(3_704_000)).toBe(240_000); // each sleep has its own allowance
  });

  test('two SUSPENDs in a row are one sleep', () => {
    const clock = new SessionClock(0, 10_000);
    clock.sleep(0);
    clock.sleep(8000);
    clock.wake(30_000);
    expect(clock.samples(30_000)).toBe(160_000);
  });

  test('a pause that begins in a sleep ends what counts', () => {
    const clock = new SessionClock(0, 10_000);
    clock.sleep(0);
    clock.hold(5000);
    clock.wake(60_000);
    clock.release(61_000);
    expect(clock.samples(61_000)).toBe(80_000);
  });

  test('a stop of everything nobody announced counts up to the longest gap', () => {
    const clock = new SessionClock(0, 10_000);
    clock.samples(1000);
    expect(clock.samples(900_000)).toBe(176_000);
  });

  test('never goes back, and a time that cannot be read changes nothing', () => {
    const clock = new SessionClock(5000, 10_000);
    expect(clock.samples(6000)).toBe(16_000);
    for (const at of [0, 5500, Number.NaN, Number.POSITIVE_INFINITY]) expect(clock.samples(at)).toBe(16_000);
    expect(clock.samples(6001)).toBe(16_016);
  });

  test('can be moved on to what was recorded, never back', () => {
    const clock = new SessionClock(0, 10_000);
    clock.atLeast(8000);
    expect(clock.samples(0)).toBe(8000);
    clock.atLeast(100);
    expect(clock.samples(100)).toBe(9600);
  });

  test('odd milliseconds do not add up to a drift', () => {
    const clock = new SessionClock(0, 10_000);
    let at = 0;
    for (let i = 0; i < 100_000; i++) {
      at += 0.7;
      clock.samples(at);
    }
    expect(Math.abs(clock.samples(at) - 1_120_000)).toBeLessThanOrEqual(1);
  });
});

const tuning: Tuning = { block: 10, append: 100, late: 50, longest: 500, mark: 5, maxGapMs: 1000 };
const ones = (n: number, value = 1) => new Int16Array(n).fill(value);
const FAR = 1_000_000;

function all(a: Aligner, to = a.frontier(0)) {
  const me: number[] = [];
  const others: number[] = [];
  for (let b = a.next(to); b; b = a.next(to)) {
    expect(b.start).toBe(me.length);
    expect(b.pcm.me.length).toBe(b.length);
    expect(b.pcm.others.length).toBe(b.length);
    me.push(...b.pcm.me);
    others.push(...b.pcm.others);
  }
  expect(a.written()).toBe(me.length);
  return { me, others };
}

describe('the aligner', () => {
  test('gives both channels the same stretch', () => {
    const a = new Aligner(tuning);
    expect(a.add('me', ones(40), 0, FAR)).toBe(40);
    expect(a.frontier(0)).toBe(0);
    expect(a.next(a.frontier(0))).toBeUndefined();
    a.add('others', ones(30, 2), 0, FAR);
    expect(a.frontier(0)).toBe(30);
    expect(all(a)).toEqual({ me: [...ones(30)], others: [...ones(30, 2)] });
    a.add('others', ones(10, 2), 30, FAR);
    expect(a.frontier(0)).toBe(40);
  });

  test('a block is at most one append long', () => {
    const a = new Aligner({ ...tuning, late: 1000 });
    a.add('me', ones(250), 0, FAR);
    a.add('others', ones(250), 0, FAR);
    const lengths = [a.next(250)?.length, a.next(250)?.length, a.next(250)?.length, a.next(250)?.length];
    expect(lengths).toEqual([100, 100, 50, undefined]);
  });

  test('puts silence where a chunk skips ahead', () => {
    const a = new Aligner(tuning);
    a.add('me', ones(5), 10, FAR);
    a.add('me', ones(5, 3), 20, FAR);
    a.add('others', ones(25, 2), 0, FAR);
    expect(all(a).me).toEqual([...ones(10, 0), ...ones(5), ...ones(5, 0), ...ones(5, 3)]);
  });

  test('a channel is waited for, however far the other is, until it is known to be quiet', () => {
    const a = new Aligner(tuning);
    a.add('me', ones(400), 0, FAR);
    expect(a.frontier(0)).toBe(0);
    expect(a.waiting()).toBe(400);
    expect(a.add('others', ones(400, 2), 0, FAR)).toBe(400);
    expect(a.frontier(0)).toBe(400);
    a.next(100);
    expect(a.waiting()).toBe(300);
  });

  test('for the longest at most', () => {
    const a = new Aligner(tuning);
    a.add('me', ones(500), 0, FAR);
    expect(a.frontier(0)).toBe(0);
    a.add('me', ones(1), 500, FAR);
    expect(a.frontier(0)).toBe(451);
  });

  test('counted from its own newest sample', () => {
    const a = new Aligner(tuning);
    a.add('others', ones(100, 2), 0, FAR);
    a.add('me', ones(550), 0, FAR);
    expect(a.frontier(0)).toBe(100);
  });

  test('a chunk ends that it is quiet', () => {
    const a = new Aligner(tuning);
    a.setQuiet('others', true);
    a.add('me', ones(60), 0, FAR);
    expect(a.frontier(0)).toBe(10);
    a.add('others', ones(5, 2), 0, FAR);
    a.add('me', ones(100), 60, FAR);
    expect(a.frontier(0)).toBe(5);
  });

  test('a quiet channel gets silence after the limit, and what comes in time keeps its place', () => {
    const a = new Aligner(tuning);
    a.setQuiet('others', true);
    a.add('me', ones(50), 0, FAR);
    expect(a.frontier(0)).toBe(0);
    a.add('me', ones(10), 50, FAR);
    expect(a.frontier(0)).toBe(10);
    all(a);
    expect(a.add('others', ones(60, 2), 0, FAR)).toBe(50); // its first ten are gone
    expect(a.frontier(0)).toBe(60);
    const block = a.next(60);
    expect([...(block?.pcm.others ?? [])]).toEqual([...ones(50, 2)]);
  });

  test('a channel that is down does not hold up the other', () => {
    const a = new Aligner(tuning);
    a.setDown('others', true);
    a.add('me', ones(20), 0, FAR);
    expect(a.frontier(0)).toBe(20);
    expect(all(a).others).toEqual([...ones(20, 0)]);
    a.setDown('others', false);
    a.add('me', ones(20), 20, FAR);
    expect(a.frontier(0)).toBe(20);
    a.add('others', ones(10, 2), 30, FAR);
    expect(a.frontier(0)).toBe(40);
    expect([...(a.next(40)?.pcm.others ?? [])]).toEqual([...ones(10, 0), ...ones(10, 2)]);
  });

  test('the clock moves on only while both are down', () => {
    const a = new Aligner(tuning);
    expect(a.frontier(500)).toBe(0);
    a.setDown('me', true);
    expect(a.frontier(500)).toBe(0);
    a.setDown('others', true);
    expect(a.frontier(500)).toBe(500);
    expect(a.frontier(400)).toBe(400);
  });

  test('what is sealed is silence where nothing came, for both, and nothing comes before it any more', () => {
    const a = new Aligner(tuning);
    a.add('me', ones(10), 0, FAR);
    a.seal(30);
    a.seal(20);
    expect(a.sealed()).toBe(30);
    expect(a.end()).toBe(30);
    expect(a.free('me')).toBe(30);
    expect(a.frontier(0)).toBe(30);
    expect(a.add('others', ones(40, 2), 0, FAR)).toBe(10);
    expect(a.add('me', ones(10, 3), 15, FAR)).toBe(0);
    expect(all(a, 30)).toEqual({ me: [...ones(10), ...ones(20, 0)], others: [...ones(30, 0)] });
    a.add('me', ones(10, 4), 30, FAR);
    expect([...(a.next(a.frontier(0))?.pcm.others ?? [])]).toEqual([...ones(10, 2)]);
  });

  test('a repeated chunk is taken once', () => {
    const a = new Aligner(tuning);
    expect(a.add('me', ones(20), 0, FAR)).toBe(20);
    expect(a.add('me', ones(20, 9), 0, FAR)).toBe(0);
    expect(a.add('me', ones(20, 9), 10, FAR)).toBe(10);
    a.setDown('others', true);
    expect(all(a).me).toEqual([...ones(20), ...ones(10, 9)]);
  });

  test('the samples are copied', () => {
    const a = new Aligner(tuning);
    const pcm = ones(10);
    a.add('me', pcm, 0, FAR);
    a.setDown('others', true);
    pcm.fill(7);
    expect(all(a).me).toEqual([...ones(10)]);
  });

  test('a place far ahead of the clock is brought back to it, and what follows stays with it', () => {
    const a = new Aligner(tuning);
    a.setDown('others', true);
    a.add('me', ones(10), 0, 10);
    expect(a.add('me', ones(10, 2), 9000, 40)).toBe(10);
    expect(a.add('me', ones(10, 3), 9010, 70)).toBe(10);
    expect(all(a).me).toEqual([...ones(10), ...ones(20, 0), ...ones(10, 2), ...ones(10, 3)]);
  });

  test('up to the limit ahead of the clock is taken as it is', () => {
    const a = new Aligner(tuning);
    a.add('me', ones(10), 90, 50);
    a.setDown('others', true);
    expect(a.frontier(0)).toBe(100);
    const b = new Aligner(tuning);
    b.add('me', ones(10), 91, 50);
    b.setDown('others', true);
    expect(b.frontier(0)).toBe(50);
  });

  test('a chunk may be one sample long', () => {
    const a = new Aligner(tuning);
    expect(a.add('me', ones(1), 0, FAR)).toBe(1);
    expect(a.next(1)?.length).toBe(1);
  });

  test.each([Number.NaN, -5, 1.5, Number.POSITIVE_INFINITY])('a place of %s goes to the clock', (offset) => {
    const a = new Aligner(tuning);
    a.setDown('others', true);
    expect(a.add('me', ones(10), offset, 30)).toBe(10);
    expect(all(a).me).toEqual([...ones(20, 0), ...ones(10)]);
  });

  test('audio runs on without a break when the clock is behind it, up to the allowance ahead of it', () => {
    const a = new Aligner(tuning);
    a.setDown('others', true);
    // late (50) plus the drift allowance of 0.5 % of the clock (5 at 1000): up to 1055.
    for (let i = 0; i < 105; i++) expect(a.add('me', ones(10), i * 10, 1000)).toBe(10);
    expect(a.add('me', ones(5), 1050, 1000)).toBe(5); // only the drift allowance lets these in
    expect(a.add('me', ones(1), 1055, 1000)).toBe(0);
    expect(all(a).me).toEqual([...ones(1055)]);
  });

  test('a source that sends 1,200 s in 43 ms in one stretch is refused beyond the allowance', () => {
    const a = new Aligner(TUNING);
    a.setDown('others', true);
    const clock = 43 * 16;
    let taken = 0;
    for (let i = 0; i < 1200; i++) taken += a.add('me', ones(16_000), i * 16_000, clock);
    expect(taken).toBe(5 * 16_000);
    expect(ALLOWANCE).toEqual({ drift: 0.005 });
  });

  test('once the clock has caught up, what follows is taken again', () => {
    const a = new Aligner(tuning);
    a.setDown('others', true);
    expect(a.add('me', ones(40), 0, 0)).toBe(40);
    expect(a.add('me', ones(40), 40, 0)).toBe(0);
    expect(a.add('me', ones(40), 80, 100)).toBe(40);
  });

  test('an empty chunk changes nothing', () => {
    const a = new Aligner(tuning);
    expect(a.add('me', ones(0), 500, FAR)).toBe(0);
    a.setDown('others', true);
    expect(a.frontier(0)).toBe(0);
  });

  test('levels come from real samples only', () => {
    const a = new Aligner(tuning);
    a.setDown('others', true);
    a.add('me', ones(20, 16_384), 80, FAR);
    const block = a.next(100);
    expect(block?.level).toEqual({ me: 0.5 });
    expect(a.next(200)?.level).toEqual({});
  });
});

test('levelOf is the RMS on a scale to 1', () => {
  expect(levelOf(new Int16Array())).toBe(0);
  expect(levelOf(ones(10, 0))).toBe(0);
  expect(levelOf(Int16Array.from([16_384, -16_384]))).toBe(0.5);
  expect(levelOf(ones(10, -32_768))).toBe(1);
});

test('the values in use', () => {
  expect(TUNING).toEqual({
    block: 16_000,
    append: 80_000,
    late: 80_000,
    longest: 4_800_000,
    mark: 8000,
    maxGapMs: 600_000,
  });
});

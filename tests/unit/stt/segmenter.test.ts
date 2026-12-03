import { describe, expect, test } from 'vitest';
import { FRAME, type Segment, Segmenter, TUNING } from '../../../src/core/stt/segmenter.ts';
import { audio, FakeDetector, seeded } from './speech.ts';

const R = 16_000;
const speech = (sec: number) => ({ speech: true, samples: Math.round(sec * R) });
const silence = (sec: number) => ({ speech: false, samples: Math.round(sec * R) });

/** Pushes pieces of the given sizes, in turn. */
function run(
  pcm: Int16Array,
  sizes: number[],
  base = 0,
  from = 0,
): { segmenter: Segmenter; segments: Segment[] } {
  const segmenter = new Segmenter(new FakeDetector(), base);
  const segments: Segment[] = [];
  for (let at = from, i = 0; at < pcm.length; i++) {
    const n = sizes[i % sizes.length] ?? R;
    segments.push(...segmenter.push(pcm.subarray(at, at + n)));
    at += n;
  }
  return { segmenter, segments };
}
const spans = (s: Segment[]) => s.map(({ start, end }) => [start, end]);

/** Silent but for where it is told to speak, in frames since the last reset. */
class Script extends FakeDetector {
  #n = 0;
  readonly #says: (frame: number) => boolean;
  constructor(says: (frame: number) => boolean) {
    super();
    this.#says = says;
  }
  override accept(): boolean {
    return this.#says(this.#n++);
  }
  override reset(): void {
    super.reset();
    this.#n = 0;
  }
}

test('a phrase begins a little before the sound was noticed and ends a little after the last of it', () => {
  const pcm = audio(seeded(1), [silence(2), speech(3), silence(2)]);
  const { segments } = run(pcm, [R]);
  expect(segments).toHaveLength(1);
  const [s] = segments as [Segment];
  expect(s.start).toBeGreaterThan(2 * R - TUNING.lead);
  expect(s.start).toBeLessThanOrEqual(2 * R);
  expect(s.end).toBeGreaterThanOrEqual(5 * R);
  expect(s.end).toBeLessThan(5 * R + TUNING.tail + 2 * FRAME);
});

test('a phrase has exactly the samples of its place', () => {
  const random = seeded(2);
  const pcm = audio(random, [
    speech(1),
    silence(0.7),
    speech(0.9),
    silence(3),
    speech(40),
    silence(1),
    speech(2),
  ]);
  for (const base of [0, 12_345]) {
    const { segmenter, segments } = run(pcm, [R, 333, 5 * R], base);
    for (const s of [...segments, ...segmenter.close()]) {
      expect(s.pcm.length).toBe(s.end - s.start);
      expect(s.pcm).toEqual(pcm.slice(s.start - base, s.end - base));
    }
  }
});

test('phrases come in order and never overlap', () => {
  const random = seeded(3);
  const pcm = audio(
    random,
    Array.from({ length: 30 }, (_, i) => (i % 2 ? silence(random()) : speech(random() * 4))),
  );
  const { segments } = run(pcm, [777]);
  expect(segments.length).toBeGreaterThan(5);
  for (let i = 1; i < segments.length; i++)
    expect(segments[i]?.start).toBeGreaterThanOrEqual(segments[i - 1]?.end ?? 0);
});

test('the size of the pieces makes no difference', () => {
  const pcm = audio(seeded(4), [
    silence(1),
    speech(2),
    silence(0.6),
    speech(60),
    silence(2),
    speech(1),
    silence(1),
  ]);
  const whole = spans(run(pcm, [10 * R]).segments);
  expect(whole.length).toBeGreaterThan(4);
  for (const sizes of [[1 * R], [512], [511, 513], [5 * R, 1, 2, 3]])
    expect(spans(run(pcm, sizes).segments)).toEqual(whole);
});

describe('a phrase that goes on', () => {
  test('is cut at the quietest place near the cap, and the rest goes on from there', () => {
    const pcm = audio(seeded(5), [speech(21), silence(0.2), speech(9), silence(1)]);
    const { segments } = run(pcm, [R]);
    expect(segments).toHaveLength(2);
    const [a, b] = segments as [Segment, Segment];
    expect(a.end).toBeGreaterThan(21 * R);
    expect(a.end).toBeLessThan(21.2 * R);
    expect(b.start).toBe(a.end);
  });

  test('is not cut at a quiet place long before the cap', () => {
    const pcm = audio(seeded(6), [speech(10), silence(0.3), speech(30), silence(1)]);
    const { segments } = run(pcm, [R]);
    expect(segments[0]?.end).toBeGreaterThan(TUNING.cap - TUNING.lookBack);
  });

  test('without a quiet place is cut at the end of the search', () => {
    const pcm = new Int16Array(40 * R).fill(9000);
    const { segments } = run(pcm, [R]);
    const first = segments[0] as Segment;
    expect(first.end).toBeGreaterThan(TUNING.cap - FRAME - TUNING.quietWindow - TUNING.quietStep);
  });

  test('is never over the cap, also when it is closed', () => {
    for (let extra = 0; extra < 2 * FRAME; extra += 37) {
      const pcm = audio(seeded(extra), [
        speech(0.5),
        { speech: true, samples: TUNING.cap - 0.5 * R - FRAME + extra },
      ]);
      const { segmenter, segments } = run(pcm, [R]);
      const all = [...segments, ...segmenter.close()];
      for (const s of all) expect(s.end - s.start).toBeLessThanOrEqual(TUNING.cap);
      expect(all.at(-1)?.end).toBe(pcm.length);
      expect(all[0]?.start).toBe(0);
    }
  });

  test('leaves no sample out between its parts', () => {
    const { segments, segmenter } = run(audio(seeded(8), [speech(120)]), [R]);
    const all = [...segments, ...segmenter.close()];
    expect(all.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < all.length; i++) expect(all[i]?.start).toBe(all[i - 1]?.end);
  });
});

describe('a new beginning at the end of a phrase', () => {
  const pcm = audio(seeded(9), [
    silence(1),
    speech(3),
    silence(0.8),
    speech(1),
    silence(0.55),
    speech(30),
    silence(0.9),
    speech(2),
    silence(30),
    speech(4),
    silence(1),
  ]);
  const { segments } = run(pcm, [R]);

  test('makes the same phrases from there on, wherever it is', () => {
    expect(segments.length).toBeGreaterThanOrEqual(6);
    segments.forEach((s, i) => {
      const again = run(pcm, [R, 4321], s.end, s.end).segments;
      expect(spans(again)).toEqual(spans(segments.slice(i + 1)));
      expect(again.map((a) => a.pcm)).toEqual(segments.slice(i + 1).map((a) => a.pcm));
    });
  });

  test('is where the detector starts anew', () => {
    const detector = new FakeDetector();
    const segmenter = new Segmenter(detector, 0);
    expect(detector.resets).toBe(1);
    segmenter.push(pcm.subarray(0, 6 * R));
    const ended = segments.filter((s) => s.end + TUNING.silence < 6 * R).length;
    expect(ended).toBeGreaterThan(0);
    expect(detector.resets).toBe(1 + ended);
    segmenter.close();
    expect(detector.resets).toBe(2 + ended);
  });
});

test('a phrase that would begin close to the end of the one before begins there', () => {
  const at = (frames: number) => {
    const s = new Segmenter(new Script((n) => n >= frames), 100);
    s.push(new Int16Array(2 * R));
    return (s.close()[0] as Segment).start - 100;
  };
  const edge = Math.floor((TUNING.lead + TUNING.snap) / FRAME); // the last frame that is close enough
  expect(at(0)).toBe(0);
  expect(at(edge - 1)).toBe(0);
  expect(at(edge)).toBe((edge + 1) * FRAME - TUNING.lead);
});

test('the open phrase comes out on close, and then nothing is left', () => {
  const { segmenter, segments } = run(audio(seeded(10), [silence(1), speech(2)]), [R]);
  expect(segments).toEqual([]);
  expect(spans(segmenter.close())).toEqual([[expect.any(Number), 3 * R]]);
  expect(segmenter.close()).toEqual([]);
  expect(segmenter.place).toBe(3 * R);
  expect(segmenter.held).toBe(0);
});

test('speech that began too shortly before a close for the detector to say so is kept', () => {
  const pcm = audio(seeded(13), [silence(3), speech(0.2)]);
  const s = new Segmenter(new FakeDetector(), 0);
  expect(s.push(pcm)).toEqual([]);
  const [tail] = s.close();
  expect([tail?.start, tail?.end]).toEqual([pcm.length - TUNING.lead, pcm.length]);
  expect(tail?.pcm).toEqual(pcm.slice(pcm.length - TUNING.lead));
});

test('clicks in a quiet room are no speech at a close', () => {
  const s = new Segmenter(new FakeDetector(), 0);
  const clicks = audio(seeded(14), [silence(3)]);
  for (let i = 0; i < clicks.length; i += 997) clicks[i] = 30_000;
  expect(s.push(clicks)).toEqual([]);
  expect(s.close()).toEqual([]);
});

test('a close keeps no tail that is quiet, shorter than a frame, or before the end of the last phrase', () => {
  const quiet = new Segmenter(new FakeDetector(), 0);
  quiet.push(new Int16Array(R).fill(TUNING.loud - 1));
  expect(quiet.close()).toEqual([]);
  const loud = new Segmenter(new FakeDetector(), 0);
  const level = new Int16Array(R);
  for (let i = R - TUNING.levelWindow; i < R; i += 4) level[i] = i % 8 === 0 ? TUNING.loud : -TUNING.loud;
  loud.push(level);
  expect(loud.close()).toHaveLength(1);
  const short = new Segmenter(new FakeDetector(), 0);
  short.push(new Int16Array(FRAME - 1).fill(9000));
  expect(short.close()).toEqual([]);
  const after = new Segmenter(new FakeDetector(), 5 * R);
  after.push(new Int16Array(2 * FRAME).fill(9000));
  expect(after.close().map((t) => [t.start, t.end])).toEqual([[5 * R, 5 * R + 2 * FRAME]]);
});

test('a close without a phrase is a new beginning too', () => {
  const s = new Segmenter(new Script((n) => n >= 10), 0);
  s.push(new Int16Array(5 * FRAME));
  expect(s.close()).toEqual([]);
  expect(s.push(new Int16Array(10 * FRAME))).toEqual([]);
  expect(s.close()).toEqual([]); // ten frames since the close, so not yet
});

test('silence gives nothing', () => {
  const { segmenter, segments } = run(new Int16Array(120 * R), [R]);
  expect([...segments, ...segmenter.close()]).toEqual([]);
});

test('a detector that flickers on every frame comes to an end', () => {
  let n = 0;
  const accept = () => {
    if (n > 10_000) throw new Error('no end');
    return n++ % 2 === 0;
  };
  const s = new Segmenter({ accept, reset: () => {} }, 0);
  let segments: Segment[] = [];
  expect(() => {
    segments = s.push(new Int16Array(10 * R).fill(100));
  }).not.toThrow();
  expect(segments.length).toBeGreaterThan(5);
  for (const { start, end } of segments) expect(end - start).toBeGreaterThanOrEqual(FRAME);
  expect(s.place).toBe(10 * R);
});

test('two hours of noise do not grow what is kept', () => {
  const s = new Segmenter(new Script(() => false), 0);
  const noise = audio(seeded(11), [speech(10)]);
  let most = 0;
  for (let i = 0; i < 720; i++) {
    expect(s.push(noise)).toEqual([]);
    most = Math.max(most, s.held);
  }
  expect(s.place).toBe(7200 * R);
  expect(most).toBeLessThanOrEqual(10 * R + TUNING.lead + TUNING.snap + R + FRAME);
  expect(s.held).toBeLessThan(2 * R);
});

test('two hours of speech do not either', () => {
  const s = new Segmenter(new Script((n) => n >= 8), 0);
  const noise = audio(seeded(12), [speech(10)]);
  let most = 0;
  let phrases = 0;
  for (let i = 0; i < 720; i++) {
    phrases += s.push(noise).length;
    most = Math.max(most, s.held);
  }
  expect(phrases).toBeGreaterThan(280);
  expect(most).toBeLessThanOrEqual(TUNING.cap + 10 * R);
});

describe('the phrase that is open', () => {
  test('its audio so far, from where it began, while someone speaks; nothing before and after', () => {
    const pcm = audio(seeded(11), [silence(1), speech(2), silence(1.5)]);
    const segmenter = new Segmenter(new FakeDetector(), 0);
    expect(segmenter.open()).toBeUndefined();
    expect(segmenter.push(pcm.subarray(0, R))).toEqual([]);
    expect(segmenter.open()).toBeUndefined();
    expect(segmenter.push(pcm.subarray(R, 2 * R))).toEqual([]);
    const first = segmenter.open();
    expect(first).toBeDefined();
    // It begins a little before the speech does (the lead the segmenter keeps), never after it.
    expect(first?.start).toBeGreaterThanOrEqual(0);
    expect(first?.start).toBeLessThanOrEqual(R);
    expect(first?.pcm.length).toBeGreaterThan(0.8 * R);
    expect(first?.pcm).toEqual(pcm.slice(first?.start, (first?.start ?? 0) + (first?.pcm.length ?? 0)));
    expect(segmenter.push(pcm.subarray(2 * R, 3 * R))).toEqual([]);
    const second = segmenter.open();
    expect(second?.start).toBe(first?.start);
    expect(second?.pcm.length).toBeGreaterThan((first?.pcm.length ?? 0) + 0.9 * R);
    const closed = segmenter.push(pcm.subarray(3 * R));
    expect(closed).toHaveLength(1);
    expect(closed[0]?.start).toBe(first?.start);
    expect(segmenter.open()).toBeUndefined();
  });

  test('what it gives is a copy, and looking changes nothing of what comes out', () => {
    const pcm = audio(seeded(12), [speech(1.5), silence(1), speech(1), silence(1)]);
    const plain = run(pcm, [1600]).segments;
    const segmenter = new Segmenter(new FakeDetector(), 0);
    const looked: Segment[] = [];
    for (let at = 0; at < pcm.length; at += 1600) {
      looked.push(...segmenter.push(pcm.subarray(at, at + 1600)));
      const open = segmenter.open();
      if (open) open.pcm.fill(0);
    }
    expect(looked).toEqual(plain);
  });
});

describe('whether someone is speaking', () => {
  test('while a phrase is open, and not before it or after it ended', () => {
    const pcm = audio(seeded(11), [silence(2), speech(3), silence(2)]);
    const segmenter = new Segmenter(new FakeDetector(), 0);
    const said: boolean[] = [];
    for (let at = 0; at < pcm.length; at += R) {
      segmenter.push(pcm.subarray(at, at + R));
      said.push(segmenter.speaking);
    }
    // One second at a time: silent, silent, speaking for the three of the phrase, then silent again.
    expect(said.slice(0, 2)).toEqual([false, false]);
    expect(said.slice(2, 5)).toEqual([true, true, true]);
    expect(said.at(-1)).toBe(false);
  });

  test('a phrase that was closed where the audio ends is not open', () => {
    const pcm = audio(seeded(12), [silence(1), speech(2)]);
    const segmenter = new Segmenter(new FakeDetector(), 0);
    segmenter.push(pcm);
    expect(segmenter.speaking).toBe(true);
    segmenter.close();
    expect(segmenter.speaking).toBe(false);
  });
});

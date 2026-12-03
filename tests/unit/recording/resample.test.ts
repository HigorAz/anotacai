import { describe, expect, test } from 'vitest';
import { Resampler } from '../../../src/core/recording/resample.ts';

const OUT = 16_000;

// Everything the resampler gives for one signal, pushed in pieces of the given sizes (the last one repeats).
function resample(channels: Float32Array[], rate: number, sizes: readonly number[] = [128]): Int16Array {
  const r = new Resampler(rate);
  const parts: number[] = [];
  const frames = channels[0]?.length ?? 0;
  for (let at = 0, i = 0; at < frames; i++) {
    const size = sizes[Math.min(i, sizes.length - 1)] as number;
    for (const x of r.push(channels.map((c) => c.subarray(at, at + size)))) parts.push(x);
    at += size;
  }
  for (const x of r.flush()) parts.push(x);
  return Int16Array.from(parts);
}

function tone(hz: number, rate: number, seconds: number, gain = 0.5): Float32Array {
  return Float32Array.from(
    { length: Math.round(rate * seconds) },
    (_, i) => gain * Math.sin((2 * Math.PI * hz * i) / rate),
  );
}

// A steady tone in the middle of the output, away from both ends, against full scale.
function levelDb(pcm: Int16Array, gain = 0.5): number {
  const middle = pcm.subarray(2000, pcm.length - 2000);
  let sum = 0;
  for (const x of middle) sum += (x / 32767) ** 2;
  return 10 * Math.log10(sum / middle.length / (gain * gain * 0.5) + 1e-20);
}

// How much of the output is not the expected tone.
function errorDb(pcm: Int16Array, hz: number, gain = 0.5): number {
  let error = 0;
  let signal = 0;
  for (let k = 2000; k < pcm.length - 2000; k++) {
    const wanted = gain * Math.sin((2 * Math.PI * hz * k) / OUT);
    error += ((pcm[k] as number) / 32767 - wanted) ** 2;
    signal += wanted ** 2;
  }
  return 10 * Math.log10(error / signal + 1e-20);
}

function noise(length: number, seed = 1): Float32Array {
  let s = seed;
  return Float32Array.from({ length }, () => {
    s = (Math.imul(s, 1664525) + 1013904223) | 0;
    return (s / 2 ** 31) * 0.8;
  });
}

const RATES = [8000, 11_025, 16_000, 22_050, 24_000, 32_000, 44_100, 47_999, 48_000, 88_200, 96_000, 192_000];

describe('length', () => {
  test('resampler turns 48 kHz stereo into 16 kHz mono of the right length', () => {
    const out = resample([tone(440, 48_000, 1), tone(440, 48_000, 1)], 48_000);
    expect(out).toBeInstanceOf(Int16Array);
    expect(out.length).toBe(16_000);
    expect(errorDb(out, 440)).toBeLessThan(-70);
  });

  test.each(RATES)('%d Hz gives the right length for any number of frames', (rate) => {
    for (const frames of [0, 1, 2, 127, 128, 1000, rate, rate + 1]) {
      const out = resample([new Float32Array(frames)], rate);
      expect(Math.abs(out.length - (frames * OUT) / rate)).toBeLessThan(1);
    }
  });

  test('two minutes do not drift', () => {
    const r = new Resampler(44_100);
    const block = new Float32Array(44_100 * 10);
    let total = 0;
    for (let i = 0; i < 12; i++) total += r.push([block]).length;
    expect(total + r.flush().length).toBe(120 * OUT);
  });

  test('samples come out during the stream, not only at the end', () => {
    const r = new Resampler(48_000);
    const out = r.push([new Float32Array(4800)]);
    expect(out.length).toBeGreaterThan(1500);
    expect(out.length).toBeLessThanOrEqual(1600);
  });
});

describe('chunks', () => {
  test.each(RATES)('%d Hz gives the same samples however the input is cut', (rate) => {
    const input = [noise(6000, 3), noise(6000, 4)];
    const whole = resample(input, rate, [6000]);
    for (const sizes of [[128], [1], [7, 1, 300, 13], [5000, 1, 2, 64], [1021]])
      expect(resample(input, rate, sizes)).toEqual(whole);
  });

  test('a tone has no click at any chunk edge', () => {
    const out = resample([tone(300, 44_100, 1)], 44_100, [128]);
    expect(errorDb(out, 300)).toBeLessThan(-70);
  });

  test('empty chunks change nothing', () => {
    const r = new Resampler(48_000);
    const plain = new Resampler(48_000);
    const input = noise(960);
    expect(r.push([])).toHaveLength(0);
    expect(r.push([new Float32Array(0)])).toHaveLength(0);
    expect([...r.push([input])]).toEqual([...plain.push([input])]);
  });

  test('the input is not changed', () => {
    const input = noise(500);
    const before = input.slice();
    new Resampler(48_000).push([input]);
    expect(input).toEqual(before);
  });

  test('flush ends the stream and the resampler starts again from nothing', () => {
    const r = new Resampler(44_100);
    const input = noise(3000);
    const once = [...r.push([input]), ...r.flush()];
    const twice = [...r.push([input]), ...r.flush()];
    expect(twice).toEqual(once);
    expect(r.flush()).toHaveLength(0);
  });
});

describe('channels', () => {
  test('channels are averaged', () => {
    const left = tone(440, 48_000, 0.5, 0.5);
    const silent = new Float32Array(left.length);
    const loud = resample([left], 48_000);
    const half = resample([left, silent], 48_000);
    const same = resample([left, left, left], 48_000);
    expect(levelDb(half, 0.25)).toBeCloseTo(levelDb(loud, 0.5), 1);
    for (let i = 0; i < loud.length; i += 37)
      expect(Math.abs((same[i] as number) - (loud[i] as number))).toBeLessThanOrEqual(1);
  });

  test('opposite channels cancel', () => {
    const left = tone(440, 48_000, 0.5);
    expect(resample([left, left.map((x) => -x)], 48_000).every((x) => x === 0)).toBe(true);
  });

  test('a channel that is shorter than the first is silent for the rest', () => {
    const first = noise(6000, 5);
    const short = noise(5000, 6);
    const filled = new Float32Array(6000);
    filled.set(short);
    const r = new Resampler(48_000);
    const out = [...r.push([first, short]), ...r.flush()];
    expect(out).toEqual([...resample([first, filled], 48_000)]);
  });

  test('the channel count may change during the stream', () => {
    const input = noise(2000);
    const r = new Resampler(48_000);
    const parts = [...r.push([input.subarray(0, 1000)])];
    parts.push(...r.push([input.subarray(1000), input.subarray(1000)]), ...r.flush());
    expect(parts).toEqual([...resample([input], 48_000)]);
  });

  test('no channels at all with a frame count is silence of that length', () => {
    const r = new Resampler(48_000);
    let total = 0;
    for (let i = 0; i < 10; i++) total += r.push([], 4800).length;
    total += r.flush().length;
    expect(total).toBe(16_000);
  });
});

describe('values', () => {
  test('clipping stays at the limits and never wraps around', () => {
    const loud = tone(200, 48_000, 0.5, 5);
    const out = resample([loud], 48_000);
    expect(Math.max(...out)).toBe(32_767);
    expect(Math.min(...out)).toBe(-32_768);
    for (let k = 200; k < out.length - 200; k++) {
      const wanted = 5 * Math.sin((2 * Math.PI * 200 * k) / OUT);
      if (Math.abs(wanted) > 1.2) expect(Math.sign(out[k] as number)).toBe(Math.sign(wanted));
    }
  });

  test('full scale that does not clip is kept', () => {
    const out = resample([new Float32Array(4800).fill(1)], 48_000);
    expect(out[800]).toBe(32_767);
    expect(resample([new Float32Array(4800).fill(-1)], 48_000)[800]).toBe(-32_767);
    expect(resample([new Float32Array(4800).fill(0.25)], 48_000)[800]).toBe(8192);
  });

  test('NaN is silence and does not spread', () => {
    const clean = noise(4800);
    const broken = clean.map((x, i) => (i === 2000 ? Number.NaN : x));
    const zeroed = clean.map((x, i) => (i === 2000 ? 0 : x));
    expect(resample([broken], 48_000)).toEqual(resample([zeroed], 48_000));
    expect(resample([new Float32Array(4800).fill(Number.NaN)], 48_000).every((x) => x === 0)).toBe(true);
  });

  test('NaN in one channel leaves the other', () => {
    const a = noise(4800);
    const nan = new Float32Array(4800).fill(Number.NaN);
    expect(resample([a, nan], 48_000)).toEqual(resample([a, new Float32Array(4800)], 48_000));
  });

  test('infinity does not spread', () => {
    const input = noise(48_000).map((x, i) => (i === 24_000 ? Number.POSITIVE_INFINITY : x));
    const out = resample([input], 48_000);
    const clean = resample([noise(48_000)], 48_000);
    expect(out.subarray(0, 7000)).toEqual(clean.subarray(0, 7000));
    expect(out.subarray(9000)).toEqual(clean.subarray(9000));
  });

  test.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 7999, 192_001])('%s Hz is refused', (rate) => {
    expect(() => new Resampler(rate)).toThrow(RangeError);
  });
});

describe('frequencies', () => {
  test.each(RATES)('speech up to 6.9 kHz (or the input allows) passes at %d Hz', (rate) => {
    const top = Math.min(6900, rate * 0.43);
    for (const hz of [60, 200, 1000, 3000, top]) {
      const out = resample([tone(hz, rate, 0.6)], rate);
      expect(Math.abs(levelDb(out))).toBeLessThan(0.1);
      expect(errorDb(out, hz)).toBeLessThan(-75);
    }
  });

  test.each(RATES.filter((r) => r > 16_000))(
    'a sine sweep above 8 kHz leaves under -80 dB at %d Hz',
    (rate) => {
      let worst = -200;
      for (let hz = 8000; hz <= rate / 2; hz += Math.max(250, rate / 100))
        worst = Math.max(worst, levelDb(resample([tone(hz, rate, 0.35)], rate)));
      expect(worst).toBeLessThan(-80);
    },
  );

  test.each([8000, 11_025])('raising %d Hz adds no image above the input', (rate) => {
    for (const hz of [500, 2000, rate * 0.42]) {
      const out = resample([tone(hz, rate, 0.6)], rate);
      expect(errorDb(out, hz)).toBeLessThan(-75);
    }
  });

  // One sweep through every frequency: quiet where the tone is above 8 kHz.
  test('a continuous sweep to 24 kHz at 48 kHz is silent once it is out of reach', () => {
    const rate = 48_000;
    const seconds = 4;
    const sweep = Float32Array.from({ length: rate * seconds }, (_, i) => {
      const t = i / rate;
      return 0.5 * Math.sin(2 * Math.PI * (24_000 / seconds / 2) * t * t);
    });
    const out = resample([sweep], rate);
    const from = Math.ceil((8200 / 24_000) * seconds * OUT);
    let peak = 0;
    for (let k = from; k < out.length - 100; k++) peak = Math.max(peak, Math.abs(out[k] as number));
    expect(20 * Math.log10(peak / 16_384 + 1e-9)).toBeLessThan(-75);
  });
});

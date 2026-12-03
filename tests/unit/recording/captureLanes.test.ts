import { describe, expect, test } from 'vitest';
import { CaptureLanes, type LaneChunk } from '../../../src/core/recording/captureLanes.ts';
import type { Channel } from '../../../src/shared/types.ts';

const QUANTUM = 128;

function tone(hz: number, rate: number, frames: number, from = 0): Float32Array {
  return Float32Array.from(
    { length: frames },
    (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * (from + i)) / rate),
  );
}

// Runs the context clock: quanta of 128 frames, with what each channel's stream gives from the frame it opened.
function run(
  lanes: CaptureLanes,
  rate: number,
  frames: number,
  opened: Partial<Record<Channel, number>>,
  start = 0,
) {
  for (let f = start; f < start + frames; f += QUANTUM) {
    const n = Math.min(QUANTUM, start + frames - f);
    for (const c of ['me', 'others'] as const) {
      const from = opened[c];
      if (from === undefined || f < from) lanes.push(c, [], f);
      else lanes.push(c, [tone(440, rate, n, f), tone(440, rate, n, f)], f);
    }
  }
}

const samples = (chunks: LaneChunk[], c: Channel) =>
  chunks.filter((k) => k.channel === c).reduce((n, k) => n + k.pcm.length, 0);

describe('capture lanes', () => {
  test('48 kHz stereo comes out as 16 kHz mono, in chunks of at most a tenth of a second', () => {
    const chunks: LaneChunk[] = [];
    const lanes = new CaptureLanes(48_000, (k) => chunks.push({ ...k, pcm: k.pcm.slice() }));
    lanes.begin('me', { run: 0, offset: 0 }, 0);
    run(lanes, 48_000, 48_000 * 2, { me: 0 });
    lanes.hold();
    expect(samples(chunks, 'me')).toBe(32_000);
    expect(Math.max(...chunks.map((k) => k.pcm.length))).toBeLessThanOrEqual(1600);
    // One after the other, no hole, no overlap.
    let at = 0;
    for (const k of chunks) {
      expect(k.at.offset).toBe(at);
      at += k.pcm.length;
    }
  });

  test('both channels count on one clock: a stream that opens later starts later', () => {
    const chunks: LaneChunk[] = [];
    const lanes = new CaptureLanes(48_000, (k) => chunks.push({ ...k, pcm: k.pcm.slice() }));
    lanes.begin('me', { run: 3, offset: 16_000 }, 0);
    lanes.begin('others', { run: 3, offset: 16_000 }, 0);
    // The microphone answers after about 0.1 s of the context, the system audio after about 0.5 s.
    run(lanes, 48_000, 48_000, { me: 38 * QUANTUM, others: 188 * QUANTUM });
    lanes.hold();
    const first = (c: Channel) => chunks.find((k) => k.channel === c)?.at;
    expect(first('me')).toEqual({ run: 3, offset: 16_000 + Math.round((38 * QUANTUM) / 3) });
    expect(first('others')).toEqual({ run: 3, offset: 16_000 + Math.round((188 * QUANTUM) / 3) });
    expect(samples(chunks, 'me')).toBe(Math.ceil((48_000 - 38 * QUANTUM) / 3));
    expect(samples(chunks, 'others')).toBe(Math.ceil((48_000 - 188 * QUANTUM) / 3));
  });

  test('a place given later counts from the frame it was given at', () => {
    const chunks: LaneChunk[] = [];
    const lanes = new CaptureLanes(44_100, (k) => chunks.push({ ...k, pcm: k.pcm.slice() }));
    lanes.begin('others', { run: 1, offset: 500 }, 44_100);
    run(lanes, 44_100, 44_100, { others: 44_100 }, 44_100);
    lanes.hold();
    expect(chunks[0]?.at).toEqual({ run: 1, offset: 500 });
    expect(samples(chunks, 'others')).toBe(16_000);
  });

  test('hold gives the rest at once and nothing after it, resume starts the new run', () => {
    const chunks: LaneChunk[] = [];
    const lanes = new CaptureLanes(48_000, (k) => chunks.push({ ...k, pcm: k.pcm.slice() }));
    lanes.begin('me', { run: 0, offset: 0 }, 0);
    run(lanes, 48_000, 4800, { me: 0 });
    const before = samples(chunks, 'me');
    lanes.hold();
    expect(samples(chunks, 'me')).toBe(1600);
    expect(before).toBeLessThan(1600);
    run(lanes, 48_000, 4800, { me: 0 }, 4800);
    expect(samples(chunks, 'me')).toBe(1600);
    lanes.resume({ run: 1, offset: 1600 }, 9600);
    run(lanes, 48_000, 4800, { me: 0 }, 9600);
    lanes.hold();
    const later = chunks.filter((k) => k.at.run === 1);
    expect(later[0]?.at.offset).toBe(1600);
    expect(later.reduce((n, k) => n + k.pcm.length, 0)).toBe(1600);
  });

  test('a new stream of one channel gives the old one rest first, with the old run', () => {
    const chunks: LaneChunk[] = [];
    const lanes = new CaptureLanes(48_000, (k) => chunks.push({ ...k, pcm: k.pcm.slice() }));
    lanes.begin('me', { run: 0, offset: 0 }, 0);
    lanes.begin('others', { run: 0, offset: 0 }, 0);
    run(lanes, 48_000, 4800, { me: 0, others: 0 });
    lanes.begin('me', { run: 2, offset: 7000 }, 4800);
    const old = chunks.filter((k) => k.channel === 'me');
    expect(old.every((k) => k.at.run === 0)).toBe(true);
    expect(samples(old, 'me')).toBe(1600);
    run(lanes, 48_000, 4800, { me: 4800, others: 0 }, 4800);
    lanes.hold();
    const fresh = chunks.filter((k) => k.channel === 'me' && k.at.run === 2);
    expect(fresh[0]?.at.offset).toBe(7000);
    expect(samples(chunks, 'others')).toBe(3200);
  });

  test('a new stream while held stays held', () => {
    const chunks: LaneChunk[] = [];
    const lanes = new CaptureLanes(48_000, (k) => chunks.push({ ...k, pcm: k.pcm.slice() }));
    lanes.hold();
    lanes.begin('me', { run: 0, offset: 0 }, 0);
    run(lanes, 48_000, 4800, { me: 0 });
    expect(chunks).toEqual([]);
  });

  test('end gives the rest and the channel is silent until it begins again', () => {
    const chunks: LaneChunk[] = [];
    const lanes = new CaptureLanes(48_000, (k) => chunks.push({ ...k, pcm: k.pcm.slice() }));
    lanes.begin('me', { run: 0, offset: 0 }, 0);
    run(lanes, 48_000, 4800, { me: 0 });
    lanes.end('me');
    expect(samples(chunks, 'me')).toBe(1600);
    run(lanes, 48_000, 4800, { me: 0 }, 4800);
    expect(samples(chunks, 'me')).toBe(1600);
  });

  test('a channel without a place gives nothing', () => {
    const chunks: LaneChunk[] = [];
    const lanes = new CaptureLanes(48_000, (k) => chunks.push(k));
    run(lanes, 48_000, 4800, { me: 0, others: 0 });
    lanes.hold();
    expect(chunks).toEqual([]);
  });

  test('a stream that drops out for a while keeps its place on the clock', () => {
    const chunks: LaneChunk[] = [];
    const lanes = new CaptureLanes(48_000, (k) => chunks.push({ ...k, pcm: k.pcm.slice() }));
    lanes.begin('me', { run: 0, offset: 0 }, 0);
    run(lanes, 48_000, 4800, { me: 0 });
    run(lanes, 48_000, 4800, {}, 4800); // nothing connected: no input
    run(lanes, 48_000, 4800, { me: 0 }, 9600);
    lanes.hold();
    const after = chunks.filter((k) => k.at.offset >= 3200);
    expect(after[0]?.at.offset).toBe(3200);
    expect(samples(chunks, 'me')).toBe(3200);
  });
});

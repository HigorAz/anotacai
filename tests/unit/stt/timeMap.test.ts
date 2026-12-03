import { expect, test } from 'vitest';
import { type ClockMark, cutPlaces, inRealTime, lateBy } from '../../../src/core/stt/timeMap.ts';

const R = 16_000;
const pause: ClockMark = { channel: 'both', offset: 10 * R, realMs: 60_000, written: 0 };
// A sleep of 100 s of which 40 s of silence are in the files.
const sleep: ClockMark = { channel: 'both', offset: 30 * R, realMs: 100_000, written: 40 * R };
const lost: ClockMark = { channel: 'me', offset: 5 * R, realMs: 9000, written: 9 * R };

test('phrases end where the clock stopped, on both sides of what was written of it', () => {
  expect(cutPlaces([sleep, pause, lost, pause])).toEqual([10 * R, 30 * R, 70 * R]);
  expect(cutPlaces([{ channel: 'both', offset: 0, realMs: 5, written: 0 }])).toEqual([]);
  expect(cutPlaces([])).toEqual([]);
});

test('what was real and is not in the files moves what comes after it, and nothing before', () => {
  expect(lateBy(10 * R - 1, [pause, sleep])).toBe(0);
  expect(lateBy(10 * R, [pause, sleep])).toBe(60);
  expect(lateBy(80 * R, [pause, sleep])).toBe(120);
});

test('a gap of one channel, one without an end and one that wrote more than it lasted move nothing', () => {
  expect(lateBy(99 * R, [lost])).toBe(0);
  expect(lateBy(99 * R, [{ channel: 'both', offset: 0 }])).toBe(0);
  expect(lateBy(99 * R, [{ channel: 'both', offset: 0, realMs: 10, written: R }])).toBe(0);
});

test('phrases are moved as a whole and the input is not changed', () => {
  const before = { channel: 'me', start: 1, end: 2, text: 'a' } as const;
  const after = { channel: 'others', start: 11, end: 12.5, text: 'b', lang: 'pt' } as const;
  const input = [before, after];
  expect(inRealTime(input, [pause])).toEqual([before, { ...after, start: 71, end: 72.5 }]);
  expect(input).toEqual([before, after]);
});

test('phrases are moved by what lateBy says of their start, in any order of the marks and of the phrases', () => {
  let seed = 7;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  const marks: ClockMark[] = Array.from({ length: 200 }, () => ({
    channel: random() < 0.8 ? 'both' : 'me',
    offset: Math.floor(random() * 600) * R,
    ...(random() < 0.9 && { realMs: Math.floor(random() * 90_000) }),
    written: random() < 0.3 ? Math.floor(random() * 20) * R : 0,
  }));
  const phrases = Array.from({ length: 300 }, () => {
    const start = Math.floor(random() * 6000) / 10;
    return { channel: 'me', start, end: start + 1, text: 'a' } as const;
  });
  expect(inRealTime(phrases, marks).map((p) => p.start)).toEqual(
    phrases.map((p) => p.start + lateBy(Math.round(p.start * R), marks)),
  );
});

test('a recording with very many marks is moved in one pass over them, not one for each phrase', () => {
  // 100,000 marks and 5,000 phrases: a pass over the marks for each phrase took 9 s (measured 2026-11-30).
  const marks: ClockMark[] = Array.from({ length: 100_000 }, (_, i) => ({
    channel: 'both',
    offset: i * R,
    realMs: 1000,
    written: 0,
  }));
  const phrases = Array.from({ length: 5000 }, (_, i) => ({
    channel: 'me' as const,
    start: i * 20,
    end: i * 20 + 1,
    text: 'a',
  }));
  const began = performance.now();
  const out = inRealTime(phrases, marks);
  expect(performance.now() - began).toBeLessThan(2000);
  // The phrase at 40 s comes after the 41 marks at 0 s to 40 s, of a second each.
  expect(out[2]?.start).toBe(40 + 41);
  expect(out.at(-1)?.start).toBe(99_980 + 99_981);
});

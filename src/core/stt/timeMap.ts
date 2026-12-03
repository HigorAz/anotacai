import type { Phrase } from '../../shared/types.ts';
import { RATE, toSamples } from './protocol.ts';

// The audio files follow the session's clock. Where that clock did not follow real time (a pause, a sleep, a
// stall), the recording leaves a mark of 'both' in gaps.jsonl. This is the part of such a mark that matters here.
export type ClockMark = {
  channel: 'me' | 'others' | 'both';
  offset: number; // where it begins, in samples
  realMs?: number; // how long it really was
  written?: number; // how many samples of it are in the files
};

const both = (marks: readonly ClockMark[]): ClockMark[] => marks.filter((m) => m.channel === 'both');

/** Where a phrase must not go on: what is said after a pause is not the end of the sentence before it. */
export function cutPlaces(marks: readonly ClockMark[]): number[] {
  const places = both(marks).flatMap((m) => [m.offset, m.offset + (m.written ?? 0)]);
  return [...new Set(places)].filter((p) => p > 0).sort((a, b) => a - b);
}

/** How much later, in seconds, the place is in real time than its sample count says. */
export function lateBy(place: number, marks: readonly ClockMark[]): number {
  let ms = 0;
  for (const { offset, realMs, written = 0 } of both(marks)) {
    if (offset <= place && realMs !== undefined) ms += Math.max(0, realMs - (written / RATE) * 1000);
  }
  return ms / 1000;
}

/**
 * The phrases with times that follow the wall clock from the recording's start, for what the owner reads. Each is
 * moved by what lateBy says of its start. The marks are put in order once and summed, and each phrase finds its
 * place among them by halves: a pass over every mark for every phrase froze a render of a file with very many.
 */
export function inRealTime(phrases: readonly Phrase[], marks: readonly ClockMark[]): Phrase[] {
  const left: { offset: number; ms: number }[] = [];
  for (const { offset, realMs, written = 0 } of both(marks)) {
    if (realMs === undefined || !Number.isFinite(offset)) continue;
    const ms = Math.max(0, realMs - (written / RATE) * 1000);
    if (ms > 0) left.push({ offset, ms });
  }
  if (left.length === 0) return [...phrases];
  left.sort((a, b) => a.offset - b.offset);
  // sums[i]: what the first i marks left out together.
  const sums = [0];
  for (const { ms } of left) sums.push((sums.at(-1) as number) + ms);
  return phrases.map((p) => {
    const place = toSamples(p.start);
    // How many marks begin at or before the place.
    let low = 0;
    let high = left.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if ((left[mid] as { offset: number }).offset <= place) low = mid + 1;
      else high = mid;
    }
    const late = (sums[low] as number) / 1000;
    return late === 0 ? p : { ...p, start: p.start + late, end: p.end + late };
  });
}

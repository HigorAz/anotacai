import type { Turn } from './engine.ts';
import { RATE } from './protocol.ts';

/** Turns by time, the voices named S1, S2, ... in the order they first speak. Turns that are no turn are left out. */
export function nameVoices(turns: readonly { start: number; end: number; speaker: number }[]): Turn[] {
  const names = new Map<number, string>();
  return turns
    .filter((t) => Number.isFinite(t.start) && t.start >= 0 && t.end > t.start)
    .toSorted((a, b) => a.start - b.start || a.end - b.end)
    .map((t) => {
      const speaker = names.get(t.speaker) ?? `S${names.size + 1}`;
      names.set(t.speaker, speaker);
      return { start: t.start, end: t.end, speaker };
    });
}

/**
 * How far apart two stretches of speech may be and still be one voice: a lower number splits a voice into more.
 * 0.8 gave the true number of speakers on four of five public meetings with known speakers (one voice too many
 * on the fifth) and 0.5 gave up to four times as many; at 0.9 two speakers became one (measured on
 * 2026-11-28).
 */
export const VOICE_THRESHOLD = 0.8;

/** The longest Others audio that is diarized: the voice splitter holds all of it in memory at once. */
export const DIARIZE_MAX_SEC = 4 * 3600;

/** Of each voice, at most this much of its longest turns makes its print. */
const PRINT_SEC = 60;
/** A voice heard for less than this has no print: it would say little about the voice. */
const LEAST_PRINT_SEC = 1;

/** The speech of one voice for its print: its longest turns, up to PRINT_SEC together. */
export function printAudio(samples: Float32Array, turns: Turn[], speaker: string): Float32Array | undefined {
  const mine = turns
    .filter((t) => t.speaker === speaker)
    .toSorted((a, b) => b.end - b.start - (a.end - a.start));
  const pieces: Float32Array[] = [];
  let length = 0;
  for (const t of mine) {
    const from = Math.max(0, Math.round(t.start * RATE));
    const to = Math.min(samples.length, Math.round(t.end * RATE), from + PRINT_SEC * RATE - length);
    if (to <= from) continue;
    pieces.push(samples.subarray(from, to));
    length += to - from;
    if (length >= PRINT_SEC * RATE) break;
  }
  if (length < LEAST_PRINT_SEC * RATE) return undefined;
  const out = new Float32Array(length);
  let at = 0;
  for (const piece of pieces) {
    out.set(piece, at);
    at += piece.length;
  }
  return out;
}

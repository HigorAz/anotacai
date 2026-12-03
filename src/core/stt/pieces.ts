import { LIMITS, RATE } from './protocol.ts';

// A phrase of the other side is cut in pieces, and a voice print is made of each (transcript/liveVoices.ts), so
// that two people who share a phrase can be told apart inside it.

export const PIECES = {
  /** About how long a piece is: long enough for a print that tells voices apart, short next to a turn. */
  sec: 3,
  /** Less speech than this makes no print worth having. */
  leastSec: 0.5,
  /** The most pieces of one phrase: a phrase is 25 s at most, so this is never reached by one the engine made. */
  most: LIMITS.pieces,
} as const;

/** Where the pieces of a phrase of this many samples begin and end, in samples of the phrase. */
export function piecesOf(samples: number): { from: number; to: number }[] {
  if (!Number.isFinite(samples) || samples < PIECES.leastSec * RATE) return [];
  const count = Math.min(PIECES.most, Math.max(1, Math.round(samples / (PIECES.sec * RATE))));
  return Array.from({ length: count }, (_, i) => ({
    from: Math.round((i * samples) / count),
    to: Math.round(((i + 1) * samples) / count),
  }));
}

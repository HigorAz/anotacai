import type { Channel } from '../../shared/types.ts';
import { DEFAULT_SILENCE } from './silence.ts';

// How loud each side was, in seconds per band, for one recording: the data that is to decide the silence
// threshold (silence.ts), which is not calibrated. A second of exactly zero is digital silence (loopback while
// nothing plays, a stream that gives zeros); the bands above it are where the noise of a quiet but live device
// lies. Only counts leave this: never a sample.
//
// Bands of the level (RMS, scale 1): zero, under 1e-5, under 1e-4, under the threshold, at or above it.

export const LEVEL_BANDS = ['zero', 'under1e5', 'under1e4', 'quiet', 'audible'] as const;
export type LevelBand = (typeof LEVEL_BANDS)[number];
export type LevelCounts = Record<Channel, Record<LevelBand, number>>;

export function bandOf(level: number, threshold = DEFAULT_SILENCE.threshold): LevelBand {
  if (level === 0) return 'zero';
  if (level >= threshold) return 'audible';
  if (level < 1e-5) return 'under1e5';
  if (level < 1e-4) return 'under1e4';
  return 'quiet';
}

const none = (): Record<LevelBand, number> => ({ zero: 0, under1e5: 0, under1e4: 0, quiet: 0, audible: 0 });

export class LevelCounter {
  readonly #threshold: number;
  readonly #sec: LevelCounts = { me: none(), others: none() };

  constructor(threshold = DEFAULT_SILENCE.threshold) {
    this.#threshold = threshold;
  }

  /** A level of the channel over sec seconds of the recording. Levels that cannot be used are left out. */
  add(channel: Channel, level: number, sec: number): void {
    if (!Number.isFinite(level) || level < 0 || !Number.isFinite(sec) || sec <= 0) return;
    this.#sec[channel][bandOf(level, this.#threshold)] += sec;
  }

  counts(): LevelCounts {
    return { me: { ...this.#sec.me }, others: { ...this.#sec.others } };
  }
}

/** One log line, whole seconds: `levels me zero 0 under1e5 0 under1e4 2 quiet 10 audible 50 others ...`. */
export function levelsLine(counts: LevelCounts): string {
  const side = (c: Channel) => LEVEL_BANDS.map((b) => `${b} ${Math.round(counts[c][b])}`).join(' ');
  return `levels me ${side('me')} others ${side('others')}`;
}

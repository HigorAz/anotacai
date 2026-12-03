import type { Channel } from '../../shared/types.ts';

// Where each sample of a session belongs. Pure: times are parameters.

export const RATE = 16_000;
export const CHANNELS: readonly Channel[] = ['me', 'others'];

// All in samples, except the last. block: how much gathers before it is written. append: the most written at
// once; not above what planRecovery trims after a crash. late: how far a channel may be behind the other, or
// claim to be ahead of the clock, before that is taken as a fault. mark: the shortest silence of one channel that
// is noted as a gap. maxGapMs: the longest stop of everything that is written as silence.
// longest: how far a channel is waited for when nobody knows why it is behind.
export type Tuning = {
  block: number;
  append: number;
  late: number;
  longest: number;
  mark: number;
  maxGapMs: number;
};
export const TUNING: Tuning = {
  block: RATE,
  append: 5 * RATE,
  late: 5 * RATE,
  longest: 300 * RATE,
  mark: RATE / 2,
  maxGapMs: 600_000,
};

// The time a recording has, in samples. It runs from the session's start, stands still between hold and
// release, and counts at most maxGapMs of one sleep, announced or not: the rest would only be hours of
// silence. It reads a clock that counts sleep and does not jump; a time before the latest one is ignored.
export class SessionClock {
  readonly #origin: number;
  readonly #maxGap: number;
  #last: number;
  #counted = 0; // milliseconds
  #held = false;
  #sleptMs: number | undefined; // of the sleep going on

  constructor(at: number, maxGapMs: number) {
    this.#origin = at;
    this.#last = at;
    this.#maxGap = maxGapMs;
  }

  samples(at: number): number {
    this.#advance(at);
    return Math.floor((this.#counted * RATE) / 1000 + 1e-6);
  }

  // Time since the start that is not in samples.
  leftOutMs(at: number): number {
    this.#advance(at);
    return Math.max(0, this.#last - this.#origin - this.#counted);
  }

  hold(at: number): void {
    this.#advance(at);
    this.#held = true;
  }

  release(at: number): void {
    this.#advance(at);
    this.#held = false;
  }

  sleep(at: number): void {
    this.#advance(at);
    this.#sleptMs ??= 0;
  }

  wake(at: number): void {
    this.#advance(at);
    this.#sleptMs = undefined;
  }

  // What was recorded is never in the future: a device may run a little faster than the clock.
  atLeast(samples: number): void {
    this.#counted = Math.max(this.#counted, (samples * 1000) / RATE);
  }

  #advance(at: number): void {
    const passed = at - this.#last;
    if (!(passed > 0 && Number.isFinite(passed))) return;
    this.#last = at;
    const slept = this.#sleptMs;
    if (slept !== undefined) this.#sleptMs = slept + passed;
    if (!this.#held) this.#counted += Math.max(0, Math.min(passed, this.#maxGap - (slept ?? 0)));
  }
}

// The same stretch of both channels, ready to be written.
export type Block = {
  start: number;
  length: number;
  pcm: Record<Channel, Int16Array>;
  level: Partial<Record<Channel, number>>; // of the captured samples in it, where there are any
};

type Track = {
  queue: { at: number; pcm: Int16Array }[];
  end: number; // after the newest captured sample
  down: boolean;
  quiet: boolean; // up, and nothing came of it while the app ran
  next?: number; // the place the source would give a chunk that follows without a break
  shift: number; // added to the source's places while they follow each other
};

// How far chunks that follow each other may run ahead of the session clock: `late`, plus this part of the clock
// for a capture device whose clock runs faster than the machine's (0.5 %, ten times what devices are specified
// to). Anything beyond is not audio that can have been captured yet: refused and counted, never written.
export const ALLOWANCE = { drift: 0.005 } as const;

// Turns chunks with places into blocks that are equally long for both channels, with silence where a channel
// has nothing.
//
// A channel that is up is waited for: that its chunks have not been delivered says nothing, since the app may
// have been blocked and the order between channels is open. Only when it is known to be quiet, or `longest`
// behind, does it get silence, `late` samples behind the other. One that is down gets silence at once. While both
// are down, silence follows the clock. A sample whose place has been written or sealed already is refused. Chunks
// that follow each other stay together, up to the allowance ahead of the clock (ALLOWANCE). Another one with a place more than `late` after
// the clock, or no usable place, is put to the clock.
export class Aligner {
  readonly #tuning: Tuning;
  readonly #tracks: Record<Channel, Track> = { me: newTrack(), others: newTrack() };
  #written = 0;
  #sealed = 0;

  constructor(tuning: Tuning) {
    this.#tuning = tuning;
  }

  // Returns how many samples were taken. They are the last ones of the chunk.
  add(c: Channel, pcm: Int16Array, offset: number, clock: number): number {
    const n = pcm.length;
    if (n === 0) return 0;
    const track = this.#tracks[c];
    track.quiet = false;
    const free = this.free(c);
    const usable = Number.isSafeInteger(offset) && offset >= 0;
    const follows = usable && offset === track.next;
    if (
      follows &&
      offset + track.shift + n > clock + this.#tuning.late + Math.ceil(clock * ALLOWANCE.drift)
    ) {
      track.next = offset + n; // what follows it is refused too, until the clock has caught up
      return 0;
    }
    const at = follows
      ? offset + track.shift
      : usable && offset + n <= clock + this.#tuning.late
        ? offset
        : Math.max(free, clock - n);
    track.shift = usable ? at - offset : 0;
    track.next = usable ? offset + n : undefined;
    const past = Math.min(n, Math.max(0, free - at));
    if (past === n) return 0;
    track.queue.push({ at: at + past, pcm: pcm.slice(past) });
    track.end = at + n;
    return n - past;
  }

  setDown(c: Channel, down: boolean): void {
    this.#tracks[c].down = down;
  }

  // Until its next chunk.
  setQuiet(c: Channel, quiet: boolean): void {
    this.#tracks[c].quiet = quiet;
  }

  // Captured samples that wait to be written, of the channel with more of them.
  waiting(): number {
    const of = (c: Channel) => this.#tracks[c].queue.reduce((n, { pcm }) => n + pcm.length, 0);
    return Math.max(of('me'), of('others'));
  }

  written(): number {
    return this.#written;
  }

  // The first place of a channel that is still free.
  free(c: Channel): number {
    return Math.max(this.#tracks[c].end, this.#written, this.#sealed);
  }

  // Nothing more comes before this place: what is missing up to it is silence, also when it is written later.
  seal(to: number): void {
    this.#sealed = Math.max(this.#sealed, to);
  }

  sealed(): number {
    return this.#sealed;
  }

  // After the newest sample there is.
  end(): number {
    return Math.max(this.free('me'), this.free('others'));
  }

  // Up to where both channels can be written now.
  frontier(clock: number): number {
    const { me, others } = this.#tracks;
    const newest = this.end();
    if (me.down && others.down) return Math.max(newest, clock);
    const { late, longest } = this.#tuning;
    const upTo = (t: Track) => {
      if (t.down) return newest;
      const given = t.quiet ? late : longest;
      return Math.max(t.end, newest - t.end > given ? newest - late : 0);
    };
    return Math.max(this.#written, this.#sealed, Math.min(upTo(me), upTo(others)));
  }

  next(to: number): Block | undefined {
    const start = this.#written;
    const length = Math.min(this.#tuning.append, to - start);
    if (!(length > 0)) return undefined;
    const level: Block['level'] = {};
    const pcm = {
      me: this.#cut('me', start, length, level),
      others: this.#cut('others', start, length, level),
    };
    this.#written = start + length;
    return { start, length, pcm, level };
  }

  #cut(c: Channel, start: number, length: number, level: Block['level']): Int16Array {
    const { queue } = this.#tracks[c];
    const out = new Int16Array(length);
    let energy = 0;
    let captured = 0;
    while (queue[0] && queue[0].at < start + length) {
      const { at, pcm } = queue[0];
      const part = pcm.subarray(0, start + length - at);
      out.set(part, at - start);
      energy += energyOf(part);
      captured += part.length;
      if (part.length === pcm.length) queue.shift();
      else queue[0] = { at: at + part.length, pcm: pcm.subarray(part.length) };
    }
    if (captured > 0) level[c] = Math.sqrt(energy / captured);
    return out;
  }
}

// RMS on a scale to 1, as SilenceTracker wants it.
export function levelOf(pcm: Int16Array): number {
  return pcm.length === 0 ? 0 : Math.sqrt(energyOf(pcm) / pcm.length);
}

function energyOf(pcm: Int16Array): number {
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) sum += ((pcm[i] as number) / 32_768) ** 2;
  return sum;
}

function newTrack(): Track {
  return { queue: [], end: 0, down: false, quiet: false, shift: 0 };
}

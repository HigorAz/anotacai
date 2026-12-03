import { LIMITS, RATE } from './protocol.ts';

// Cuts the audio of one channel into phrases. The only thing it remembers between two phrases is where the last
// one ended: there the detector starts anew and hears the audio from that place on. So the phrases after a place
// where one ended depend on nothing before it, and a process that starts there makes the same ones.

/** Says after each frame whether someone is speaking. It changes to no only after `silence` without speech. */
export interface SpeechDetector {
  accept(frame: Float32Array): boolean;
  reset(): void;
}

export const FRAME = 512;
export const TUNING = {
  cap: LIMITS.phraseSec * RATE,
  lookBack: 6 * RATE, // how far before the cap the quietest place may be
  silence: 8000, // 0.5 s: what the detector waits for before it says that nobody speaks
  speech: 4000, // 0.25 s: and how much speech it wants before it says that someone does
  lead: 12_800, // a phrase begins this much before the detector noticed; with less, first words go missing
  tail: 1600, // and ends this much after the last speech
  snap: 4800, // one that would begin this close to the end of the one before begins there
  quietWindow: 480,
  quietStep: 160,
  // At a close, 20 ms in the last lead of which a quarter of the samples are this loud (of 32768) may be speech the
  // detector did not say yet. A click is one loud sample, and is not.
  loud: 1000,
  levelWindow: 320,
} as const;

/** Places in samples from the session's start. */
export type Segment = { start: number; end: number; pcm: Int16Array };

export class Segmenter {
  readonly #detector: SpeechDetector;
  readonly #frame = new Float32Array(FRAME);
  #audio = new Int16Array(4 * RATE);
  #from: number; // the place of the first sample that is kept
  #kept = 0;
  #base: number; // where the last phrase ended
  #at: number; // what comes before was heard by the detector
  #start: number | undefined; // of the phrase that is open

  constructor(detector: SpeechDetector, base: number) {
    this.#detector = detector;
    this.#from = base;
    this.#base = base;
    this.#at = base;
    detector.reset();
  }

  /** The place of the next sample. */
  get place(): number {
    return this.#from + this.#kept;
  }

  /** Whether a phrase is open: someone is speaking, as far as the detector heard. */
  get speaking(): boolean {
    return this.#start !== undefined;
  }

  /** How many samples are kept in memory. */
  get held(): number {
    return this.#kept;
  }

  push(pcm: Int16Array): Segment[] {
    this.#append(pcm);
    const out: Segment[] = [];
    while (this.#at + FRAME <= this.place) {
      const speaks = this.#hear();
      if (this.#start === undefined) {
        if (speaks) this.#open();
        else this.#forget(this.#at - TUNING.lead - TUNING.snap, RATE);
      }
      if (this.#start === undefined) continue;
      if (!speaks) {
        const end = this.#at - TUNING.silence + TUNING.tail;
        out.push(this.#take(this.#start, Math.max(end, this.#start + FRAME)));
      } else if (this.#at + FRAME - this.#start > TUNING.cap) {
        out.push(this.#take(this.#start, this.#quietest(this.#start)));
      }
    }
    return out;
  }

  /** The phrase that is open, as far as it was heard: a copy of its audio, and nothing changes. */
  open(): { start: number; pcm: Int16Array } | undefined {
    if (this.#start === undefined) return undefined;
    return { start: this.#start, pcm: this.#audio.slice(this.#start - this.#from, this.#kept) };
  }

  /** Ends the phrase that is open where the audio ends. What comes next is a new beginning. */
  close(): Segment[] {
    if (this.#start !== undefined) return [this.#take(this.#start, this.place)];
    // Speech that began just before the end has not been long enough for the detector to say so.
    const start = Math.max(this.#base, this.place - TUNING.lead);
    if (this.place - start >= FRAME && this.#loud(start)) return [this.#take(start, this.place)];
    this.#rebase(this.place);
    return [];
  }

  #loud(start: number): boolean {
    const { loud, levelWindow } = TUNING;
    const first = start - this.#from;
    let count = 0;
    for (let i = first; i < this.#kept; i++) {
      if (Math.abs(this.#audio[i] ?? 0) >= loud) count++;
      if (i - levelWindow >= first && Math.abs(this.#audio[i - levelWindow] ?? 0) >= loud) count--;
      if (count >= levelWindow / 4) return true;
    }
    return false;
  }

  #hear(): boolean {
    const first = this.#at - this.#from;
    for (let i = 0; i < FRAME; i++) this.#frame[i] = (this.#audio[first + i] ?? 0) / 32768;
    this.#at += FRAME;
    return this.#detector.accept(this.#frame);
  }

  #open(): void {
    const start = this.#at - TUNING.lead;
    this.#start = start - this.#base <= TUNING.snap ? this.#base : start;
  }

  #take(start: number, end: number): Segment {
    const pcm = this.#audio.slice(start - this.#from, end - this.#from);
    this.#rebase(end);
    return { start, end, pcm };
  }

  #rebase(place: number): void {
    this.#start = undefined;
    this.#base = place;
    this.#at = place;
    this.#forget(place);
    this.#detector.reset();
  }

  /** The middle of the quietest stretch near the cap; of equal ones the last. */
  #quietest(start: number): number {
    const { cap, lookBack, quietWindow, quietStep } = TUNING;
    let best = start + cap;
    let least = Number.POSITIVE_INFINITY;
    const last = Math.min(start + cap, this.#at) - quietWindow;
    for (let place = start + cap - lookBack; place <= last; place += quietStep) {
      let energy = 0;
      for (let i = 0; i < quietWindow; i++) energy += (this.#audio[place - this.#from + i] ?? 0) ** 2;
      if (energy <= least) {
        least = energy;
        best = place + quietWindow / 2;
      }
    }
    return best;
  }

  #append(pcm: Int16Array): void {
    const needed = this.#kept + pcm.length;
    if (needed > this.#audio.length) {
      const larger = new Int16Array(Math.max(needed, 2 * this.#audio.length));
      larger.set(this.#audio.subarray(0, this.#kept));
      this.#audio = larger;
    }
    this.#audio.set(pcm, this.#kept);
    this.#kept = needed;
  }

  // Moving what is kept costs time, so a little at a time is not worth it.
  #forget(before: number, least = 1): void {
    const n = Math.min(before - this.#from, this.#kept);
    if (n < least) return;
    this.#audio.copyWithin(0, n, this.#kept);
    this.#from += n;
    this.#kept -= n;
  }
}

import type { Channel } from '../../shared/types.ts';
import type { Position } from './audioSource.ts';
import { Aligner, type Block, CHANNELS, RATE, SessionClock, type Tuning } from './timeline.ts';

export type Sink = { append(pcm: Int16Array): void; samplesWritten(): number; close(): void };

// The audio of one session on its way to the disk. The methods that write do at most as many appends as they are
// told, and may throw what the sinks throw. What could not be written stays, and comes first the next time.
export class SessionAudio {
  readonly #tuning: Tuning;
  readonly #now: () => number;
  readonly #heard: (levels: Block['level'], atSec: number, sec: number) => void;
  readonly #clock: SessionClock;
  readonly #aligner: Aligner;
  #sinks: Partial<Record<Channel, Sink>> = {};
  #block: Block | undefined; // not in both files yet
  #done = new Set<Channel>(); // files it is in
  #writing = false; // a pump is at work
  #heardTo: Record<Channel, number> = { me: 0, others: 0 };
  #run = 1;
  readonly #before = new Map<number, number>(); // runs that a sleep ended, and the place it began
  #asleep = false;
  #refused = 0;

  // heard gets the levels of each block and when it was, in seconds since the start, pauses included.
  // sec: how long the block is.
  constructor(
    tuning: Tuning,
    now: () => number,
    heard: (levels: Block['level'], atSec: number, sec: number) => void,
  ) {
    this.#tuning = tuning;
    this.#now = now;
    this.#heard = heard;
    this.#clock = new SessionClock(now(), tuning.maxGapMs);
    this.#aligner = new Aligner(tuning);
  }

  open(openSink: (c: Channel) => Sink): void {
    for (const c of CHANNELS) this.#sinks[c] = openSink(c);
  }

  // Samples on the session clock now.
  place(): number {
    return this.#clock.samples(this.#now());
  }

  // Where a stream that is opened now begins.
  position(c?: Channel): Position {
    const free = c === undefined ? 0 : this.#aligner.free(c);
    return { run: this.#run, offset: Math.max(this.place(), free) };
  }

  refused(): number {
    return this.#refused;
  }

  // How far a channel was heard. A pause and a sleep count as heard, since they are gaps of their own.
  heardTo(c: Channel): number {
    return this.#heardTo[c];
  }

  // Returns the place of the first sample that was taken. Of a run that a sleep ended, what was captured before
  // the sleep is taken whenever it comes, and nothing else.
  add(c: Channel, chunk: Int16Array, at: Position): number | undefined {
    const until = at.run === this.#run ? Number.POSITIVE_INFINITY : (this.#before.get(at.run) ?? 0);
    const n = Math.min(chunk.length, until - at.offset);
    if (n <= 0) return undefined;
    const pcm = chunk.subarray(0, n);
    const taken = this.#aligner.add(c, pcm, at.offset, this.place());
    this.#refused += pcm.length - taken;
    if (taken === 0) return undefined;
    this.#heardTo[c] = this.#aligner.free(c);
    return this.#heardTo[c] - taken;
  }

  setDown(c: Channel, down: boolean): void {
    this.#aligner.setDown(c, down);
  }

  // A channel nothing came of while the app ran.
  setQuiet(c: Channel, quiet: boolean): void {
    this.#aligner.setQuiet(c, quiet);
  }

  // Captured samples in memory, of the channel with more of them.
  waiting(): number {
    return this.#aligner.waiting() + (this.#block?.length ?? 0);
  }

  // Writes what is ready once there is a block of it, in as many appends at most. Returns whether more waits.
  // A pump asked for while one writes (from inside an append, or from what a block's levels cause) writes nothing
  // and says that more waits: it would write the half of a block that the append under way has not marked
  // written yet, a second time (measured 2026-11-27). The caller tries again in a later turn.
  pump(appends: number): boolean {
    if (this.#writing) return true;
    this.#writing = true;
    try {
      const to = this.#aligner.frontier(this.place());
      const ready = this.unwritten() || to - this.#aligner.written() >= this.#tuning.block;
      // What was sealed while it wrote is past the place it wrote to: that waits too.
      return (ready && this.#write(to, appends)) || this.unwritten();
    } finally {
      this.#writing = false;
    }
  }

  // What is ready is to be written although no block is full. What one channel may be behind stays.
  flush(): void {
    this.#aligner.seal(this.#aligner.frontier(this.place()));
  }

  // Stops the clock. What was captured before may still come.
  hold(): void {
    this.#clock.hold(this.#now());
  }

  // Nothing more comes. Both files will be as long as the clock says, or as the audio there is. The clock is not
  // touched: hold stopped it where the pause or stop began, and only release starts it. A seal that held it too
  // undid a resume nested at its read of the clock and left the clock held (a unit test on the old code; one stall
  // in 30 runs of an end-to-end loop that calls through the inspector, inferred to be the same gap, 2026-11-29).
  seal(): void {
    this.#aligner.seal(Math.max(this.#aligner.end(), this.place()));
    this.#clock.atLeast(this.#aligner.sealed());
  }

  // Whether audio that has to be in the files is not.
  unwritten(): boolean {
    return this.#block !== undefined || this.#aligner.written() < this.#aligner.sealed();
  }

  release(): void {
    this.#clock.release(this.#now());
    this.#run++;
    this.#restart();
  }

  sleep(): void {
    this.#clock.sleep(this.#now());
    this.#asleep = true;
  }

  // slept: the place from which nothing of the run until now is taken.
  wake(slept: number): void {
    this.#before.set(this.#run, slept);
    this.#run++;
    this.#clock.wake(this.#now());
    if (this.#asleep) this.#restart();
    this.#asleep = false;
  }

  // Closes both files. Returns the first error.
  close(): unknown {
    const errors: unknown[] = [];
    for (const c of CHANNELS)
      try {
        this.#sinks[c]?.close();
      } catch (e) {
        errors.push(e);
      }
    this.#sinks = {};
    return errors[0];
  }

  #restart(): void {
    for (const c of CHANNELS) this.#heardTo[c] = this.place();
  }

  #write(to: number, appends: number): boolean {
    for (let left = appends; ; ) {
      this.#block ??= this.#aligner.next(to);
      const block = this.#block;
      if (!block) return false;
      for (const c of CHANNELS) {
        if (this.#done.has(c)) continue;
        if (left-- <= 0) return true;
        this.#sinks[c]?.append(block.pcm[c]);
        this.#done.add(c);
      }
      this.#block = undefined;
      this.#done.clear();
      const end = (block.start + block.length) / RATE;
      this.#heard(block.level, end + this.#clock.leftOutMs(this.#now()) / 1000, block.length / RATE);
    }
  }
}

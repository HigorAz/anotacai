// Turns audio of any rate (8 to 192 kHz) and any number of channels into 16 kHz mono 16-bit samples, as a
// stream. Runs inside an AudioWorklet: no imports, nothing is made per sample, and per call only a view of the
// output, which grows when a chunk is larger than any before it.
//
// The output does not depend on how the input is cut. Output sample k stands for input time k / 16000, so
// nothing is shifted; the last 3 ms (6 ms for 8 kHz input) come out with later input or with flush. After flush,
// n input frames have given ceil(n * 16000 / rate) samples.
//
// Channels are averaged. NaN counts as silence, and values far outside -1..1 are held at four times full
// scale, so that one bad value is gone after 6 ms (12 ms for 8 kHz). What is louder than full scale is clipped.
//
// Measured in the tests for 22.05 to 192 kHz input: tones up to 6.9 kHz keep their level within 0.1 dB, and
// tones above 8 kHz come out at least 80 dB lower than they went in.

export const OUTPUT_RATE = 16_000;
export const MIN_RATE = 8000;
export const MAX_RATE = 192_000;

const LOBES = 48; // of the filter, on each side, in periods of the lower rate
const PHASES = 512; // how finely the filter is tabulated between two input frames
const BETA = 8; // Kaiser window, about 80 dB
const TRANSITION = 0.041; // half the width of the filter's slope, as a part of the lower rate
const BLOCK = 4096; // frames taken in at a time
const LOUDEST = 4;

export class Resampler {
  readonly #rate: number;
  readonly #half: number; // filter frames on each side
  readonly #table: Float32Array; // PHASES + 1 rows of 2 * half
  readonly #history: Float32Array;
  #out = new Int16Array(1024);
  #filled = 0; // frames in history
  #first = 0; // index in history of the first frame the next output needs
  #phase = 0; // of the next output, in 1/16000 of an input frame

  constructor(inputRate: number) {
    if (!(inputRate >= MIN_RATE && inputRate <= MAX_RATE)) throw new RangeError('Bad input rate.');
    this.#rate = inputRate;
    const lower = Math.min(inputRate, OUTPUT_RATE);
    this.#half = Math.ceil((LOBES * inputRate) / lower);
    this.#table = filterTable(this.#half, (lower * (0.5 - TRANSITION)) / inputRate);
    this.#history = new Float32Array(2 * this.#half + BLOCK);
    this.#restart();
  }

  // frames is only needed when there is no channel: that much silence. The result is overwritten by the next
  // call.
  push(channels: readonly Float32Array[], frames = channels[0]?.length ?? 0): Int16Array {
    let made = 0;
    for (let at = 0; at < frames; at += BLOCK) {
      const n = Math.min(BLOCK, frames - at);
      this.#take(channels, at, n);
      made = this.#make(made);
    }
    return this.#out.subarray(0, made);
  }

  // The rest of the stream. The next push starts a new one.
  flush(): Int16Array {
    // Half a filter of silence is just what the last frame's sample needs.
    this.#take([], 0, this.#half);
    const made = this.#make(0);
    this.#restart();
    return this.#out.subarray(0, made);
  }

  // Before the stream there is silence, half a filter of it.
  #restart(): void {
    this.#history.fill(0);
    this.#filled = this.#half - 1;
    this.#first = 0;
    this.#phase = 0;
  }

  // Adds n frames of the average of all channels, dropping what no later output needs.
  #take(channels: readonly Float32Array[], from: number, n: number): void {
    const history = this.#history;
    const drop = Math.min(this.#first, this.#filled);
    history.copyWithin(0, drop, this.#filled);
    this.#filled -= drop;
    this.#first -= drop;
    const to = this.#filled;
    history.fill(0, to, to + n);
    for (let c = 0; c < channels.length; c++) {
      const channel = channels[c] as Float32Array;
      const end = Math.min(n, channel.length - from);
      for (let i = 0; i < end; i++) {
        const x = channel[from + i] as number;
        if (!Number.isNaN(x)) (history[to + i] as number) += Math.max(-LOUDEST, Math.min(LOUDEST, x));
      }
    }
    if (channels.length > 1) for (let i = to; i < to + n; i++) (history[i] as number) /= channels.length;
    this.#filled = to + n;
  }

  // Appends every sample whose input is complete after the first `made` of the output.
  #make(made: number): number {
    const width = 2 * this.#half;
    this.#reserve(made + Math.ceil(((this.#filled - this.#first) * OUTPUT_RATE) / this.#rate) + 1, made);
    const out = this.#out;
    const history = this.#history;
    const table = this.#table;
    const whole = Math.floor(this.#rate / OUTPUT_RATE);
    const rest = this.#rate - whole * OUTPUT_RATE;
    let first = this.#first;
    let phase = this.#phase;
    while (first + width <= this.#filled) {
      const place = (phase / OUTPUT_RATE) * PHASES;
      const row = Math.floor(place);
      const part = place - row;
      const a = row * width;
      const b = a + width;
      let low = 0;
      let high = 0;
      for (let i = 0; i < width; i++) {
        const x = history[first + i] as number;
        low += x * (table[a + i] as number);
        high += x * (table[b + i] as number);
      }
      const sample = Math.round((low + (high - low) * part) * 32_767);
      out[made++] = Math.max(-32_768, Math.min(32_767, sample));
      first += whole;
      phase += rest;
      if (phase >= OUTPUT_RATE) {
        phase -= OUTPUT_RATE;
        first++;
      }
    }
    this.#first = first;
    this.#phase = phase;
    return made;
  }

  #reserve(size: number, keep: number): void {
    if (size <= this.#out.length) return;
    const larger = new Int16Array(size * 2);
    larger.set(this.#out.subarray(0, keep));
    this.#out = larger;
  }
}

// Row p is the filter for an output p / PHASES of a frame after the frame at index half - 1. Each row adds up
// to 1, so a constant input stays exactly that.
function filterTable(half: number, cutoff: number): Float32Array {
  const width = 2 * half;
  const table = new Float32Array((PHASES + 1) * width);
  for (let p = 0; p <= PHASES; p++) {
    const row = table.subarray(p * width, (p + 1) * width);
    let sum = 0;
    for (let i = 0; i < width; i++) {
      const x = i - (half - 1) - p / PHASES;
      const value = sinc(2 * cutoff * x) * kaiser(x / half);
      row[i] = value;
      sum += value;
    }
    for (let i = 0; i < width; i++) (row[i] as number) /= sum;
  }
  return table;
}

function sinc(x: number): number {
  return x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
}

function kaiser(x: number): number {
  return Math.abs(x) >= 1 ? 0 : bessel(BETA * Math.sqrt(1 - x * x)) / bessel(BETA);
}

function bessel(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; term > sum * 1e-12; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

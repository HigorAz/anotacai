import type { Heard, LoadedModel } from '../../../src/core/stt/engine.ts';
import { Engine, type EngineParts } from '../../../src/core/stt/engine.ts';
import type { WorkerEvent, WorkerRequest } from '../../../src/core/stt/protocol.ts';
import type { SpeechDetector } from '../../../src/core/stt/segmenter.ts';

/** Numbers that are the same each time for a seed. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Audio made of stretches: speech is loud, and no two stretches have the same samples. Lengths in samples. */
export function audio(random: () => number, stretches: { speech: boolean; samples: number }[]): Int16Array {
  const total = stretches.reduce((n, s) => n + s.samples, 0);
  const out = new Int16Array(total);
  let at = 0;
  for (const { speech, samples } of stretches) {
    const size = speech ? 8000 + Math.floor(random() * 8000) : 20;
    let x = Math.floor(random() * 2 ** 31) | 1;
    for (let i = 0; i < samples; i++) {
      x = (Math.imul(x, 1103515245) + 12345) | 0;
      out[at++] = ((x >> 16) % size) | 0;
    }
  }
  return out;
}

/**
 * Like the real one: it needs 8 frames of sound to say that someone speaks and 16 frames (8192 samples) of
 * silence to say that nobody does. Whether it was right to begin with depends on what it heard before, so a
 * difference in where it starts shows.
 */
export class FakeDetector implements SpeechDetector {
  resets = 0;
  #loud = 0;
  #quiet = 0;
  #speaks = false;
  accept(frame: Float32Array): boolean {
    if (frame.length !== 512) throw new Error('a frame has 512 samples');
    let peak = 0;
    for (let i = 0; i < frame.length; i += 8) peak = Math.max(peak, Math.abs(frame[i] ?? 0));
    if (peak > 0.05) {
      this.#loud++;
      this.#quiet = 0;
    } else {
      this.#quiet++;
      if (!this.#speaks) this.#loud = 0;
    }
    if (!this.#speaks && this.#loud >= 8) this.#speaks = true;
    else if (this.#speaks && this.#quiet >= 16) {
      this.#speaks = false;
      this.#loud = 0;
    }
    return this.#speaks;
  }
  reset(): void {
    this.resets++;
    this.#loud = 0;
    this.#quiet = 0;
    this.#speaks = false;
  }
}

/** Text that stands for exactly these samples, as a recognizer that hears the same thing every time would. */
export function heard(samples: Float32Array): string {
  let hash = 2166136261;
  for (let i = 0; i < samples.length; i += 37)
    hash = Math.imul(hash ^ Math.round((samples[i] ?? 0) * 32768), 16777619);
  return `w${(hash >>> 0).toString(36)} n${samples.length}`;
}

export type FakeModel = LoadedModel & { freed: boolean; calls: number };
export function fakeModel(
  recognize: (samples: Float32Array) => string | Heard | Promise<string | Heard> = heard,
): FakeModel {
  const model: FakeModel = {
    freed: false,
    calls: 0,
    async recognize(samples) {
      model.calls++;
      const said = await recognize(samples);
      return typeof said === 'string' ? { text: said } : said;
    },
    detector: () => new FakeDetector(),
    free: () => {
      model.freed = true;
    },
  };
  return model;
}

export function engineWith(parts: Partial<EngineParts> = {}) {
  const events: WorkerEvent[] = [];
  const engine = new Engine({
    load: async () => fakeModel(),
    readWav: async function* () {},
    diarize: async () => [],
    emit: (e) => events.push(e),
    ...parts,
  });
  const send = (...messages: WorkerRequest[]) => {
    for (const m of messages) engine.handle(m);
  };
  return { engine, events, send };
}

/** Long enough for everything that waits only for promises. */
export async function settled(times = 50): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

/** Until the engine answered everything that it was given. */
export async function drained(): Promise<void> {
  await new Promise<void>((done) => setImmediate(done));
  await new Promise<void>((done) => setImmediate(done));
}

export const audioMessage = (
  sessionId: string,
  channel: 'me' | 'others',
  pcm: Int16Array,
  from: number,
): WorkerRequest => ({
  type: 'audio',
  sessionId,
  channel,
  pcm,
  offsetSec: from / 16_000,
});

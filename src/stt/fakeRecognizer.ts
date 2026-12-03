import type { LoadedModel } from '../core/stt/engine.ts';

// The model of the test build only (fakeWorker.ts, which electron.vite.config.ts builds for
// the test build alone). The capture page of the test build plays 440 Hz as the microphone and 1000 Hz as the
// system audio; this hears any sound as speech and names the tone by its pitch. No model file is read.

export const FAKE_TEXT = {
  me: 'bom dia, vamos começar a reunião agora',
  others: 'good morning, we can start the meeting now',
};

const RATE = 16_000;
const QUIET = 0.01;

const loud = (samples: Float32Array): boolean => {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return samples.length > 0 && Math.sqrt(sum / samples.length) > QUIET;
};

/** Times per second the signal goes from below zero to zero or above. */
function pitch(samples: Float32Array): number {
  let n = 0;
  for (let i = 1; i < samples.length; i++) if ((samples[i - 1] ?? 0) < 0 && (samples[i] ?? 0) >= 0) n++;
  return n / (samples.length / RATE);
}

export async function fakeModel(): Promise<LoadedModel> {
  return {
    async recognize(samples) {
      if (!loud(samples)) return { text: '' };
      const text = pitch(samples) < 700 ? FAKE_TEXT.me : FAKE_TEXT.others;
      // A time for each word, spread evenly over the sound, as a model that tells them would give.
      const tokens = text.split(' ').map((word) => ` ${word}`);
      const each = samples.length / RATE / tokens.length;
      return { text, tokens, times: tokens.map((_, i) => Math.round(i * each * 1000) / 1000) };
    },
    detector: () => ({ accept: loud, reset() {} }),
    free() {},
  };
}

/**
 * The voice print of the test build: one made-up voice for each band of pitch (500 Hz wide, around 500, 1000,
 * 1500 Hz and so on, so that the test tones are in the middle of a band however a piece cuts them), none for
 * silence. The system audio of the test build is one tone, so a recording of it has one voice on the other side.
 */
export async function fakePrint(samples: Float32Array): Promise<number[] | undefined> {
  if (!loud(samples)) return undefined;
  const print = new Array<number>(8).fill(0);
  print[Math.min(7, Math.round(pitch(samples) / 500))] = 1;
  return print;
}

import { access } from 'node:fs/promises';
import sherpa from 'sherpa-onnx-node';
import { modelPaths } from '../core/models/catalog.ts';
import type { LoadedModel, ModelName, Turn } from '../core/stt/engine.ts';
import { LIMITS, RATE, toSeconds, type VoicePrint } from '../core/stt/protocol.ts';
import { FRAME, type SpeechDetector, TUNING } from '../core/stt/segmenter.ts';
import { DIARIZE_MAX_SEC, nameVoices, printAudio, VOICE_THRESHOLD } from '../core/stt/voices.ts';
import { readWhole } from './wavFile.ts';

// The only file that knows sherpa-onnx. Nothing here asks it for audio that lies in its own memory, which Electron
// does not allow (what its enableExternalBuffer is about): only text, numbers, and yes or no come back.

const THREADS = 4;
// A shorter phrase is made this long with silence: the model has nothing to work on otherwise.
const LEAST = Math.round(0.5 * RATE);
const MAX_DIARIZE = DIARIZE_MAX_SEC * RATE;

export async function loadModel(name: ModelName, models: string): Promise<LoadedModel> {
  let recognizer: Awaited<ReturnType<typeof sherpa.OfflineRecognizer.createAsync>> | undefined =
    await sherpa.OfflineRecognizer.createAsync({
      featConfig: { sampleRate: RATE, featureDim: 80 },
      modelConfig: { ...modelConfig(name, models), numThreads: THREADS, provider: 'cpu', debug: 0 },
    });
  const vad = modelPaths('vad', models).model;
  await access(vad); // a detector without its file says nothing until it is used
  detector(vad).accept(new Float32Array(FRAME));
  return {
    async recognize(samples) {
      if (!recognizer) throw new Error('the model was freed');
      const stream = recognizer.createStream();
      const heard = samples.length < LEAST ? padded(samples) : samples;
      stream.acceptWaveform({ samples: heard, sampleRate: RATE });
      // The times of the tokens, for a model that tells them (Parakeet does, Whisper as it is set up does not).
      const { text, tokens, timestamps: times } = await recognizer.decodeAsync(stream);
      return { text, ...(Array.isArray(tokens) && Array.isArray(times) && { tokens, times }) };
    },
    detector: () => detector(vad),
    // There is no call that frees it: the memory goes when the object is collected.
    free() {
      recognizer = undefined;
    },
  };
}

function modelConfig(name: ModelName, models: string): object {
  if (name === 'whisper-turbo') {
    const { encoder, decoder, tokens } = modelPaths(name, models);
    return { whisper: { encoder, decoder, language: '', task: 'transcribe', tailPaddings: -1 }, tokens };
  }
  const { tokens, ...transducer } = modelPaths(name, models);
  return { transducer, tokens, modelType: 'nemo_transducer' };
}

function padded(samples: Float32Array): Float32Array {
  const out = new Float32Array(LEAST);
  out.set(samples);
  return out;
}

function detector(model: string): SpeechDetector {
  const vad = new sherpa.Vad(
    {
      sileroVad: {
        model,
        threshold: 0.5,
        minSilenceDuration: toSeconds(TUNING.silence),
        minSpeechDuration: toSeconds(TUNING.speech),
        windowSize: FRAME,
        maxSpeechDuration: 3600, // the cap is the segmenter's
      },
      sampleRate: RATE,
      numThreads: 1,
      provider: 'cpu',
      debug: 0,
    },
    toSeconds(TUNING.cap) + 15, // of audio it keeps for itself; the segmenter resets it before that
  );
  return {
    accept(frame) {
      vad.acceptWaveform(frame);
      const speaks = vad.isDetected();
      while (!vad.isEmpty()) vad.pop();
      return speaks;
    },
    reset: () => vad.reset(),
  };
}

/** The embedding model works a short piece at a time while a recording runs: two threads leave the rest to the words. */
const PRINT_THREADS = 2;

/**
 * Makes voice prints of pieces of speech with the embedding model, which is loaded once. Undefined when the
 * model is not installed. A piece that gives no usable print gives undefined, and nothing here throws for one.
 */
export async function voicePrinter(
  models: string,
): Promise<((samples: Float32Array) => number[] | undefined) | undefined> {
  const { model } = modelPaths('embedding', models);
  try {
    await access(model);
  } catch {
    return undefined;
  }
  const extractor = new sherpa.SpeakerEmbeddingExtractor({ model, numThreads: PRINT_THREADS, debug: 0 });
  return (samples) => {
    try {
      const stream = extractor.createStream();
      stream.acceptWaveform({ samples, sampleRate: RATE });
      stream.inputFinished();
      if (!extractor.isReady(stream)) return undefined;
      const print = Array.from(extractor.compute(stream, false)).slice(0, LIMITS.printSize);
      return print.length > 0 && print.every(Number.isFinite) ? print : undefined;
    } catch {
      return undefined;
    }
  };
}

/** Voices by turns. Nothing else runs in the process meanwhile. */
export async function diarize(path: string, models: string): Promise<Turn[]> {
  const samples = await readWhole(path, MAX_DIARIZE);
  if (samples.length < RATE) return [];
  const splitter = new sherpa.OfflineSpeakerDiarization({
    segmentation: {
      pyannote: { model: modelPaths('segmentation', models).model },
      numThreads: THREADS,
      debug: 0,
    },
    embedding: { model: modelPaths('embedding', models).model, numThreads: THREADS, debug: 0 },
    clustering: { numClusters: -1, threshold: VOICE_THRESHOLD },
    minDurationOn: 0.2,
    minDurationOff: 0.5,
  });
  if (splitter.sampleRate !== RATE) throw new Error('unexpected sample rate');
  return nameVoices(splitter.process(samples));
}

/** A print of each voice of the turns, from the embedding model. Its numbers come back as a copy. */
export async function voices(path: string, turns: Turn[], models: string): Promise<VoicePrint[]> {
  const samples = await readWhole(path, MAX_DIARIZE);
  const extractor = new sherpa.SpeakerEmbeddingExtractor({
    model: modelPaths('embedding', models).model,
    numThreads: THREADS,
    debug: 0,
  });
  const speakers = [...new Set(turns.map((t) => t.speaker))].slice(0, LIMITS.voices);
  const out: VoicePrint[] = [];
  for (const speaker of speakers) {
    const audio = printAudio(samples, turns, speaker);
    if (!audio) continue;
    const stream = extractor.createStream();
    stream.acceptWaveform({ samples: audio, sampleRate: RATE });
    stream.inputFinished();
    if (!extractor.isReady(stream)) continue;
    const print = Array.from(extractor.compute(stream, false)).slice(0, LIMITS.printSize);
    if (print.length > 0 && print.every(Number.isFinite)) out.push({ speaker, print });
  }
  return out;
}

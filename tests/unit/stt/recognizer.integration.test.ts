import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { describe, expect, test } from 'vitest';
import { MODELS, modelPaths } from '../../../src/core/models/catalog.ts';
import type { WorkerEvent } from '../../../src/core/stt/protocol.ts';
import { readWav } from '../../../src/stt/wavFile.ts';

// Runs only where the models are installed and ANOTACAI_STT_CLIP names a 16 kHz mono WAV of Portuguese speech. The
// clip is not in the repository: it would be a recording of someone, or a large file.
const models =
  process.env.ANOTACAI_STT_MODELS ?? join(homedir(), 'Library/Application Support/Anotacai/models');
const clip = process.env.ANOTACAI_STT_CLIP ?? '';
const needed: string[] = [
  ...Object.values(modelPaths('parakeet-v3', models)),
  modelPaths('vad', models).model,
];
const there = !process.env.CI && [clip, ...needed].every((p) => existsSync(p));

describe.skipIf(!there)('with the real model', () => {
  test('transcribes the benchmark Portuguese clip faster than 20x real time', {
    timeout: 120_000,
  }, async () => {
    const worker = new Worker(join(import.meta.dirname, '../../../src/stt/worker.ts'), {
      workerData: models,
    });
    const events: WorkerEvent[] = [];
    let wake = () => {};
    worker.on('message', (e: WorkerEvent) => {
      events.push(e);
      wake();
    });
    const until = async (type: string, n = 1) => {
      while (events.filter((e) => e.type === type).length < n) {
        const bad = events.find((e) => e.type === 'error');
        if (bad) throw new Error(JSON.stringify(bad));
        await new Promise<void>((done) => {
          wake = done;
        });
      }
    };
    worker.postMessage({ type: 'load', model: 'parakeet-v3' });
    await until('ready');
    const started = performance.now();
    let at = 0;
    let pieces = 0;
    for await (const pcm of readWav(clip, 5 * 16_000)) {
      worker.postMessage({ type: 'audio', sessionId: 's', channel: 'others', pcm, offsetSec: at / 16_000 });
      at += pcm.length;
      await until('progress', ++pieces);
    }
    worker.postMessage({ type: 'flush', sessionId: 's' });
    await until('done');
    const seconds = (performance.now() - started) / 1000;
    await worker.terminate();
    const phrases = events.flatMap((e) => (e.type === 'phrase' ? [e.phrase] : []));
    expect(phrases.length).toBeGreaterThan(at / 16_000 / 30);
    expect(phrases.filter((p) => p.lang === 'pt').length).toBeGreaterThan(phrases.length * 0.8);
    expect(at / 16_000 / seconds).toBeGreaterThan(20);
  });

  test('the models that were installed are the ones of the catalogue', () => {
    expect(readFileSync(modelPaths('vad', models).model).length).toBe(MODELS.vad.bytes);
  });
});

// Runs only where the speaker models are installed, ANOTACAI_VOICES_CLIP names a 16 kHz mono WAV of a talk and
// ANOTACAI_VOICES_COUNT says how many people speak in it. The clip is not in the repository, for the same reason.
const voicesClip = process.env.ANOTACAI_VOICES_CLIP ?? '';
const voicesCount = Number(process.env.ANOTACAI_VOICES_COUNT ?? '');
const voicesThere =
  !process.env.CI &&
  Number.isInteger(voicesCount) &&
  voicesCount > 0 &&
  [voicesClip, modelPaths('segmentation', models).model, modelPaths('embedding', models).model].every((p) =>
    existsSync(p),
  );

describe.skipIf(!voicesThere)('with the real speaker models', () => {
  test('the voice split finds as many voices as there are speakers in the clip', {
    timeout: 600_000,
  }, async () => {
    // Loaded here, not at the top: the file is collected in every run, and the speech library is a native module.
    const { diarize } = await import('../../../src/stt/recognizer.ts');
    const turns = await diarize(voicesClip, models);
    expect(new Set(turns.map((t) => t.speaker)).size).toBe(voicesCount);
  });
});

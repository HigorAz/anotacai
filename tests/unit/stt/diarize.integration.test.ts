import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { describe, expect, test } from 'vitest';
import { modelPaths } from '../../../src/core/models/catalog.ts';
import type { WorkerEvent } from '../../../src/core/stt/protocol.ts';

// Runs only where the speaker models are installed and ANOTACAI_DIARIZE_CLIP names a 16 kHz mono WAV in which two
// people speak one after the other. The clip is not in the repository. The models are only read.
const models =
  process.env.ANOTACAI_STT_MODELS ?? join(homedir(), 'Library/Application Support/Anotacai/models');
const clip = process.env.ANOTACAI_DIARIZE_CLIP ?? '';
const needed = [modelPaths('segmentation', models).model, modelPaths('embedding', models).model];
const there = !process.env.CI && [clip, ...needed].every((p) => existsSync(p));

describe.skipIf(!there)('with the real speaker models', () => {
  test('splits the clip into voices, each with a print', { timeout: 10_000 }, async () => {
    const worker = new Worker(join(import.meta.dirname, '../../../src/stt/worker.ts'), {
      workerData: models,
    });
    const events: WorkerEvent[] = [];
    const done = new Promise<void>((resolve) => {
      worker.on('message', (e: WorkerEvent) => {
        events.push(e);
        if (e.type === 'diarization' || e.type === 'error') resolve();
      });
    });
    worker.postMessage({ type: 'diarize', sessionId: 's', wavPath: clip });
    await done;
    await worker.terminate();
    const turns = events.flatMap((e) => (e.type === 'diarization' ? e.turns : []));
    const voices = events.flatMap((e) => (e.type === 'voices' ? e.voices : []));
    const labels = [...new Set(turns.map((t) => t.speaker))];
    expect(labels.length).toBeGreaterThanOrEqual(2);
    expect(labels[0]).toBe('S1');
    expect(voices.map((v) => v.speaker).toSorted()).toEqual(labels.toSorted());
    for (const v of voices) expect(v.print.length).toBeGreaterThan(100);
  });
});

import { expect, test } from 'vitest';
import type { SetupProgress } from '../../../../src/core/firstRun/modelSetup.ts';
import { MODELS } from '../../../../src/core/models/catalog.ts';
import {
  createSpeakerModels,
  SPEAKER_MODELS_BYTES,
  speakerModelLine,
} from '../../../../src/core/transcript/speakerModels.ts';

function world(present = false) {
  const runs: {
    progress: (p: SetupProgress) => void;
    signal: AbortSignal;
    done(): void;
    fail(code: string): void;
  }[] = [];
  const steps: string[] = [];
  const models = createSpeakerModels({
    present,
    now: () => 0,
    changed: (s) => steps.push(s.state),
    ensure: (progress, signal) =>
      new Promise<string>((resolve, reject) => {
        runs.push({
          progress,
          signal,
          done: () => resolve('/models'),
          fail: (code) => reject(Object.assign(new Error('x'), { code })),
        });
      }),
  });
  return { models, runs, steps };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

test('the speaker models are never downloaded on their own', async () => {
  const w = world();
  await settle();
  expect(w.runs).toEqual([]);
  expect(w.models.step()).toEqual({
    state: 'missing',
    phase: 'download',
    done: 0,
    total: SPEAKER_MODELS_BYTES,
  });
  expect(SPEAKER_MODELS_BYTES).toBe(MODELS.segmentation.bytes + MODELS.embedding.bytes);
});

test('a click downloads them; a pause stops it and a resume goes on', async () => {
  const w = world();
  w.models.start();
  expect(w.runs).toHaveLength(1);
  w.runs[0]?.progress({ phase: 'download', done: 1000, total: SPEAKER_MODELS_BYTES });
  w.models.pause();
  expect(w.runs[0]?.signal.aborted).toBe(true);
  expect(w.models.step()).toMatchObject({ state: 'paused', done: 1000 });
  w.models.start();
  expect(w.runs).toHaveLength(2);
  w.runs[1]?.done();
  await settle();
  expect(w.models.step().state).toBe('ready');
});

test('a failure says what to do, in a sentence of its own for the disk', async () => {
  const w = world();
  w.models.start();
  w.runs[0]?.fail('no-space');
  await settle();
  expect(w.models.step()).toMatchObject({
    state: 'failed',
    sentence: 'There is not enough free disk space: the speaker models need about 80 MB.',
  });
  w.models.start();
  w.runs[1]?.fail('checksum');
  await settle();
  expect(w.models.step()).toMatchObject({
    state: 'failed',
    sentence: 'The download was damaged, so it was deleted. Try again to download it fresh.',
  });
});

test('the tray line, only while they are missing and speakers would run', () => {
  const start = () => {};
  const at = (state: string, done = 0) =>
    ({ state, phase: 'download', done, total: SPEAKER_MODELS_BYTES, sentence: 's' }) as never;
  expect(speakerModelLine(at('missing'), true, start)).toEqual({
    label: 'Download speaker models (37 MB)',
    click: start,
  });
  expect(speakerModelLine(at('paused'), true, start)).toEqual({
    label: 'Download speaker models (37 MB)',
    click: start,
  });
  expect(speakerModelLine(at('failed'), true, start)).toEqual({
    label: 'Download speaker models (37 MB)',
    click: start,
  });
  expect(speakerModelLine(at('downloading', SPEAKER_MODELS_BYTES / 2), true, start)).toEqual({
    label: 'Downloading speaker models... 50%',
    enabled: false,
  });
  expect(speakerModelLine(at('ready'), true, start)).toBeUndefined();
  expect(speakerModelLine(at('missing'), false, start)).toBeUndefined();
});

test('present: nothing to download', () => {
  expect(world(true).models.step().state).toBe('ready');
});

import { expect, test } from 'vitest';
import type { ModelEvent } from '../../../src/core/firstRun/protocol.ts';
import { parseModelRequest } from '../../../src/core/firstRun/protocol.ts';
import { MODELS } from '../../../src/core/models/catalog.ts';
import { createTurboModel, TURBO_BYTES } from '../../../src/core/models/turbo.ts';
import { TURBO_SIZE, turboLines } from '../../../src/renderer/settings/recordingModel.ts';
import { serveModels } from '../../../src/stt/modelServe.ts';

// Section 9: Whisper large-v3-turbo, the second model, installable from the app for Transcribe again. It comes
// through the model process with its pinned address and checksum (core/models/catalog.ts), as the first-run models.

test('a start may name the turbo set', () => {
  expect(parseModelRequest({ type: 'start', n: 4, set: 'turbo' })).toEqual({
    type: 'start',
    n: 4,
    set: 'turbo',
  });
  expect(parseModelRequest({ type: 'start', n: 5, set: 'whisper-turbo' })).toBeUndefined();
});

test('the turbo set runs its own download, and fails where the process has none', async () => {
  const events: ModelEvent[] = [];
  let handle: (m: unknown) => void = () => {};
  const ran: string[] = [];
  serveModels(
    { send: (e) => events.push(e), listen: (h) => (handle = h) },
    async () => {
      ran.push('setup');
      return '/models/parakeet-v3';
    },
    undefined,
    async () => {
      ran.push('turbo');
      return '/models/whisper-turbo';
    },
  );
  handle({ type: 'start', n: 1, set: 'turbo' });
  await expect.poll(() => events).toEqual([{ type: 'done', n: 1, dir: '/models' }]);
  expect(ran).toEqual(['turbo']);
  const none: ModelEvent[] = [];
  serveModels({ send: (e) => none.push(e), listen: (h) => (handle = h) }, async () => '/models/x');
  handle({ type: 'start', n: 2, set: 'turbo' });
  await expect.poll(() => none).toEqual([{ type: 'failed', n: 2, code: 'worker' }]);
});

test('the download is the pinned one, only on a click, with pause, and ready once there', async () => {
  expect(TURBO_BYTES).toBe(MODELS['whisper-turbo'].bytes);
  expect(TURBO_SIZE).toBe(`${Math.round(TURBO_BYTES / 1e6)} MB`);
  expect(MODELS['whisper-turbo'].sha256).toMatch(/^[0-9a-f]{64}$/);
  let finish: (dir: string) => void = () => {};
  const asked: string[] = [];
  const turbo = createTurboModel({
    present: false,
    now: () => 0,
    changed: () => {},
    ensure: (_progress, signal) => {
      asked.push('ensure');
      return new Promise((resolve, reject) => {
        finish = resolve;
        signal.addEventListener('abort', () => reject(Object.assign(new Error('x'), { code: 'cancelled' })));
      });
    },
  });
  expect(turbo.step().state).toBe('missing');
  expect(asked).toEqual([]); // never by itself
  turbo.start();
  expect(turbo.step().state).toBe('downloading');
  finish('/models');
  await expect.poll(() => turbo.step().state).toBe('ready');
  expect(
    createTurboModel({ present: true, now: () => 0, changed: () => {}, ensure: async () => '' }).step().state,
  ).toBe('ready');
});

test('what the settings say of it', () => {
  const step = (state: 'missing' | 'downloading' | 'ready') =>
    ({ state, phase: 'download', done: 282_000_000, total: TURBO_BYTES }) as const;
  expect(turboLines(step('missing'))).toEqual({
    text: 'Transcribe again uses Parakeet until Whisper large-v3-turbo is downloaded (564 MB). It is better at names and numbers, and slower.',
    button: 'Download Whisper turbo',
  });
  expect(turboLines(step('downloading')).text).toBe('Downloading Whisper turbo... 50%');
  expect(turboLines(step('ready'))).toEqual({ text: 'Transcribe again uses Whisper large-v3-turbo.' });
});

import { type ChildProcess, fork } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, test } from 'vitest';
import type { WorkerRequest } from '../../../src/core/stt/protocol.ts';

// The real file, without Electron and without models: it must say what is wrong and go on.
const ENTRY = join(import.meta.dirname, '../../../src/stt/worker.ts');
const MODELS = mkdtempSync(join(tmpdir(), 'anotacai-no-models-'));

type Running = { post(m: unknown): void; next(): Promise<unknown>; stop(): void };
const running: Running[] = [];
afterEach(() => {
  for (const r of running.splice(0)) r.stop();
});

function inbox() {
  const got: unknown[] = [];
  const waiting: ((m: unknown) => void)[] = [];
  return {
    put(m: unknown) {
      const next = waiting.shift();
      if (next) next(m);
      else got.push(m);
    },
    next: () => (got.length > 0 ? Promise.resolve(got.shift()) : new Promise((done) => waiting.push(done))),
  };
}
function thread(): Running {
  const box = inbox();
  const worker = new Worker(ENTRY, { workerData: MODELS });
  worker.on('message', box.put);
  const r = {
    post: (m: unknown) => worker.postMessage(m),
    next: box.next,
    stop: () => void worker.terminate(),
  };
  running.push(r);
  return r;
}
function child(): Running & { process: ChildProcess } {
  const box = inbox();
  const p = fork(ENTRY, [MODELS], {
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  p.on('message', box.put);
  const r = {
    post: (m: unknown) => void p.send(m as WorkerRequest),
    next: box.next,
    stop: () => void p.kill('SIGKILL'),
    process: p,
  };
  running.push(r);
  return r;
}

describe.each([
  ['a thread', thread],
  ['a process of its own', child],
])('in %s', (_name, start) => {
  test('a malformed message is rejected, not crashed on', async () => {
    const w = start();
    w.post({ type: 'audio', sessionId: 's', pcm: 'x' });
    expect(await w.next()).toEqual({ type: 'error', sessionId: 's', message: 'malformed' });
    w.post(null);
    expect(await w.next()).toEqual({ type: 'error', message: 'malformed' });
  });

  test('audio arrives as samples, and waits for a model', async () => {
    const w = start();
    w.post({ type: 'audio', sessionId: 's', channel: 'me', pcm: new Int16Array(16_000), offsetSec: 0 });
    expect(await w.next()).toEqual({ type: 'error', sessionId: 's', message: 'not-loaded' });
  });

  test('a model that is not there is an answer without a path, and it goes on', async () => {
    const w = start();
    w.post({ type: 'load', model: 'parakeet-v3' });
    expect(await w.next()).toEqual({ type: 'error', message: 'load-failed' });
    w.post({ type: 'unload' });
    w.post({ type: 'drop', sessionId: 's' });
    expect(await w.next()).toEqual({ type: 'dropped', sessionId: 's' });
  });

  test('a file that cannot be split is an answer', async () => {
    const w = start();
    w.post({ type: 'diarize', sessionId: 's', wavPath: join(MODELS, 'none.wav') });
    expect(await w.next()).toEqual({ type: 'error', sessionId: 's', message: 'diarize-failed' });
  });
});

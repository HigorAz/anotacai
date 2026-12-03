import { describe, expect, test } from 'vitest';
import {
  createModelSetup,
  type EnsurePort,
  failureSentence,
  MODEL_SIZE,
  type ModelStep,
  PROGRESS_MS,
  type SetupProgress,
} from '../../../../src/core/firstRun/modelSetup.ts';
import { MODELS } from '../../../../src/core/models/catalog.ts';
import type { ModelErrorCode } from '../../../../src/core/models/errors.ts';

type Call = {
  progress: (p: SetupProgress) => void;
  signal: AbortSignal;
  resolve: (dir?: string) => void;
  reject: (code: string) => void;
};

/** A download that answers when the test says so, on a clock the test moves. */
function world(present = false) {
  let clock = 0;
  const calls: Call[] = [];
  const told: ModelStep[] = [];
  let arrived = 0;
  const arrivedAt: string[] = [];
  const ensure: EnsurePort = (progress, signal) =>
    new Promise<string>((resolve, reject) => {
      calls.push({
        progress,
        signal,
        resolve: (dir = '/real/models') => resolve(dir),
        reject: (code) => reject(Object.assign(new Error(code), { code })),
      });
    });
  const setup = createModelSetup({
    ensure,
    now: () => clock,
    changed: (step) => told.push(step),
    arrived: (dir) => {
      arrived++;
      arrivedAt.push(dir);
    },
    present,
  });
  return {
    setup,
    calls,
    told,
    arrivals: () => arrived,
    arrivedAt,
    tick(ms: number) {
      clock += ms;
    },
    last(): Call {
      const call = calls.at(-1);
      if (!call) throw new Error('no download');
      return call;
    },
  };
}

const flush = () => new Promise((done) => setTimeout(done, 0));
const states = (told: ModelStep[]) => told.map((s) => s.state);

describe('the model setup', () => {
  test('nothing downloads until the owner clicks', () => {
    const w = world();
    expect(w.setup.step()).toEqual({ state: 'missing', phase: 'download', done: 0, total: MODEL_SIZE.bytes });
    expect(w.calls).toEqual([]);
    expect(w.told).toEqual([]);
  });

  test('a click downloads with progress and ends ready, and the arrival is told once', async () => {
    const w = world();
    w.setup.start();
    expect(w.calls).toHaveLength(1);
    expect(w.setup.step()).toMatchObject({ state: 'downloading', done: 0 });
    w.tick(1000);
    w.last().progress({ phase: 'download', done: 100, total: 487 });
    expect(w.setup.step()).toEqual({ state: 'downloading', phase: 'download', done: 100, total: 487 });
    w.last().resolve();
    await flush();
    expect(w.setup.step()).toMatchObject({ state: 'ready' });
    expect(states(w.told)).toEqual(['downloading', 'downloading', 'ready']);
    expect(w.arrivals()).toBe(1);
    // The folder ensureModel answered, as it answered it.
    expect(w.arrivedAt).toEqual(['/real/models']);
    w.setup.start();
    expect(w.calls).toHaveLength(1);
  });

  test('progress reaches the window at most 4 times a second', () => {
    const w = world();
    const at: number[] = [];
    let clock = 0;
    const setup = createModelSetup({
      ensure: (progress) => {
        for (let i = 1; i <= 300; i++) {
          clock += 10;
          progress({ phase: 'download', done: i, total: 300 });
        }
        return new Promise(() => {});
      },
      now: () => clock,
      changed: () => at.push(clock),
      arrived: () => {},
      present: false,
    });
    setup.start();
    // The start counts: in no second are there more than 4.
    for (let i = 4; i < at.length; i++) expect((at[i] ?? 0) - (at[i - 4] ?? 0)).toBeGreaterThanOrEqual(1000);
    expect(at.length).toBeGreaterThanOrEqual(12);
    w.setup.start();
    const before = w.told.length;
    for (let i = 1; i <= 300; i++) {
      w.tick(10);
      w.last().progress({ phase: i < 150 ? 'download' : 'unpack', done: i, total: 300 });
    }
    // 3 seconds of updates every 10 ms.
    const pushed = w.told.length - before;
    expect(pushed).toBeLessThanOrEqual(12);
    expect(pushed).toBeGreaterThanOrEqual(11);
    expect(PROGRESS_MS).toBe(250);
    // What the window asks for is always the latest.
    expect(w.setup.step()).toMatchObject({ phase: 'unpack', done: 300 });
  });

  test('pause stops the download and keeps how far it got; resume asks again', async () => {
    const w = world();
    w.setup.start();
    w.tick(1000);
    w.last().progress({ phase: 'download', done: 200, total: 487 });
    w.setup.pause();
    expect(w.calls[0]?.signal.aborted).toBe(true);
    expect(w.setup.step()).toEqual({ state: 'paused', phase: 'download', done: 200, total: 487 });
    w.setup.start();
    expect(w.calls).toHaveLength(2);
    expect(w.calls[1]?.signal.aborted).toBe(false);
    expect(w.setup.step()).toMatchObject({ state: 'downloading', done: 200 });
    // The first one ends late, as the files of a stopped download close.
    w.calls[0]?.reject('cancelled');
    await flush();
    expect(w.setup.step()).toMatchObject({ state: 'downloading' });
    w.tick(1000);
    w.calls[0]?.progress({ phase: 'download', done: 1, total: 487 });
    expect(w.setup.step()).toMatchObject({ done: 200 });
    w.last().resolve();
    await flush();
    expect(w.setup.step().state).toBe('ready');
    expect(w.arrivals()).toBe(1);
  });

  test('the answer of a paused download, while it stays paused, leaves it paused', async () => {
    const w = world();
    w.setup.start();
    w.setup.pause();
    const told = w.told.length;
    w.last().reject('cancelled');
    await flush();
    expect(w.setup.step().state).toBe('paused');
    expect(w.told).toHaveLength(told);
  });

  test('a paused download that ends anyway changes nothing either', async () => {
    const w = world();
    w.setup.start();
    w.setup.pause();
    w.last().resolve();
    await flush();
    expect(w.setup.step().state).toBe('paused');
    expect(w.arrivals()).toBe(0);
  });

  test('pause does nothing unless it downloads', () => {
    const w = world();
    w.setup.pause();
    expect(w.setup.step().state).toBe('missing');
    expect(w.told).toEqual([]);
  });

  test('a cancel that was not asked for is a failure', async () => {
    const w = world();
    w.setup.start();
    w.last().reject('cancelled');
    await flush();
    expect(w.setup.step()).toMatchObject({ state: 'failed', sentence: failureSentence('worker') });
  });

  test('a failure shows a plain sentence, and a click tries again', async () => {
    const w = world();
    w.setup.start();
    w.last().reject('checksum');
    await flush();
    expect(w.setup.step()).toMatchObject({
      state: 'failed',
      sentence: 'The download was damaged, so it was deleted. Try again to download it fresh.',
    });
    expect(w.arrivals()).toBe(0);
    w.setup.start();
    expect(w.calls).toHaveLength(2);
    expect(w.setup.step().state).toBe('downloading');
  });

  test('something thrown without a code is still a sentence', async () => {
    const w = world();
    const setup = createModelSetup({
      ensure: async () => {
        throw 'odd';
      },
      now: () => 0,
      changed: () => {},
      arrived: () => {},
      present: false,
    });
    setup.start();
    await flush();
    expect(setup.step()).toMatchObject({ state: 'failed', sentence: failureSentence('worker') });
    expect(w.calls).toEqual([]);
  });

  test('a second click while it downloads starts nothing more', () => {
    const w = world();
    w.setup.start();
    w.setup.start();
    expect(w.calls).toHaveLength(1);
  });

  test('a model that is already in place is ready without a download', () => {
    const w = world(true);
    expect(w.setup.step().state).toBe('ready');
    w.setup.start();
    expect(w.calls).toEqual([]);
    expect(w.arrivals()).toBe(0);
  });

  test('an arrival that throws leaves the model ready', async () => {
    const setup = createModelSetup({
      ensure: async () => '/m',
      now: () => 0,
      changed: () => {},
      arrived: () => {
        throw new Error('x');
      },
      present: false,
    });
    setup.start();
    await flush();
    expect(setup.step().state).toBe('ready');
  });
});

describe('failureSentence', () => {
  const CODES: ModelErrorCode[] = [
    'url-refused',
    'http',
    'network',
    'stalled',
    'size',
    'checksum',
    'archive',
    'no-space',
    'busy',
    'disk',
  ];

  test.each(CODES)('%s is a plain sentence that names no code', (code) => {
    const sentence = failureSentence(code);
    expect(sentence).toMatch(/^[A-Z].*\.$/s);
    expect(sentence).not.toContain(code);
    expect(sentence).not.toMatch(/[–—]/);
  });

  test('what keeps the part says it continues; what deletes it says it starts again', () => {
    expect(failureSentence('network')).toBe(
      'The connection was lost. Resume to continue from where it stopped.',
    );
    expect(failureSentence('stalled')).toBe(failureSentence('network'));
    expect(failureSentence('size')).toBe(failureSentence('checksum'));
    expect(failureSentence('archive')).toBe(failureSentence('checksum'));
    // What the check of the store needs: the download and the files it unpacks to, side by side.
    const model = MODELS['parakeet-v3'];
    const needed = model.bytes + model.files.reduce((sum, f) => sum + f.bytes, 0);
    expect((needed / 1e9).toFixed(1)).toBe('1.2');
    expect(failureSentence('no-space')).toBe(
      'There is not enough free disk space: installing the model needs about 1.2 GB.',
    );
  });

  test('a code nobody knows is the general sentence', () => {
    expect(failureSentence('something-new')).toBe(failureSentence('worker'));
    expect(failureSentence('worker')).toBe('The download stopped unexpectedly. Try again.');
  });
});

test('the size the window states is the size of the catalogue, in the same units for both numbers', async () => {
  const { MODELS } = await import('../../../../src/core/models/catalog.ts');
  const { MODEL_SIZE, SETUP_MODEL } = await import('../../../../src/core/firstRun/modelSetup.ts');
  const model = MODELS[SETUP_MODEL];
  const mb = (bytes: number) => Math.round(bytes / 1e6);
  const onDisk = model.files.reduce((sum, f) => sum + f.bytes, 0);
  expect(MODEL_SIZE.text).toBe(`${mb(model.bytes)} MB download, ${mb(onDisk)} MB on disk`);
});

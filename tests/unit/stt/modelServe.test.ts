import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import type { SetupProgress } from '../../../src/core/firstRun/modelSetup.ts';
import type { ModelEvent } from '../../../src/core/firstRun/protocol.ts';
import { parseModelEvent } from '../../../src/core/firstRun/protocol.ts';
import type { ModelId } from '../../../src/core/models/catalog.ts';
import { ensureSetup, serveModels } from '../../../src/stt/modelServe.ts';
import { BODY, eventually, expectInstalled, setup, type World } from './world.ts';

/** The model process over the real store and a local release server, with `vad` as its model. */
function serve(w: World) {
  const events: ModelEvent[] = [];
  let handle: (message: unknown) => void = () => {};
  serveModels(
    {
      send: (e) => {
        // What the main process would accept.
        expect(parseModelEvent(e)).toEqual(e);
        events.push(e);
      },
      listen: (h) => {
        handle = h;
      },
    },
    (onProgress, signal) => w.store.ensureModel('vad', w.dir, onProgress, { signal }),
  );
  const answer = (n: number) =>
    expect
      .poll(() => events.find((e) => e.n === n && e.type !== 'progress'), { timeout: 5000, interval: 5 })
      .toBeDefined()
      .then(() => events.find((e) => e.n === n && e.type !== 'progress'));
  return { events, post: (m: unknown) => handle(m), answer };
}

describe('the model process', () => {
  test('downloads and verifies', async () => {
    const w = await setup();
    const p = serve(w);
    p.post({ type: 'start', n: 1 });
    expect(await p.answer(1)).toEqual({ type: 'done', n: 1, dir: w.dir });
    expectInstalled(w);
    const progress = p.events.filter((e) => e.type === 'progress');
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.every((e) => e.n === 1 && e.total === BODY.length)).toBe(true);
  });

  test('resumes a partial file', async () => {
    const w = await setup({ vad: { pauseMs: 40 } });
    const p = serve(w);
    p.post({ type: 'start', n: 1 });
    await eventually(() => existsSync(w.part) && readFileSync(w.part).length > 0);
    p.post({ type: 'cancel', n: 1 });
    expect(await p.answer(1)).toEqual({ type: 'failed', n: 1, code: 'cancelled' });
    const kept = readFileSync(w.part).length;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(BODY.length);
    w.assets['vad.onnx'] = { body: BODY };
    p.post({ type: 'start', n: 2 });
    expect(await p.answer(2)).toEqual({ type: 'done', n: 2, dir: w.dir });
    expect(w.ranges().at(-1)).toBe(`bytes=${kept}-`);
    expectInstalled(w);
  });

  test('rejects a wrong checksum', async () => {
    const wrong = Buffer.from(BODY);
    wrong[1000] = (wrong[1000] ?? 0) ^ 1;
    const w = await setup({ vad: { body: wrong } });
    const p = serve(w);
    p.post({ type: 'start', n: 1 });
    expect(await p.answer(1)).toEqual({ type: 'failed', n: 1, code: 'checksum' });
    expect(readdirSync(w.dir)).toEqual([]);
  });

  test('a second start with the same number runs nothing more', async () => {
    const w = await setup();
    const p = serve(w);
    p.post({ type: 'start', n: 1 });
    p.post({ type: 'start', n: 1 });
    expect(await p.answer(1)).toEqual({ type: 'done', n: 1, dir: w.dir });
    await new Promise((done) => setTimeout(done, 50));
    expect(p.events.filter((e) => e.type !== 'progress')).toHaveLength(1);
  });

  test.each([
    ['nothing', undefined],
    ['a string', 'start'],
    ['no number', { type: 'start' }],
    ['a number that is no whole one', { type: 'start', n: 1.5 }],
    ['a type it does not know', { type: 'delete', n: 1 }],
    ['more than a request has', { type: 'start', n: 1, dir: '/' }],
  ])('%s is no request', async (_what, message) => {
    const w = await setup();
    const p = serve(w);
    p.post(message);
    await new Promise((done) => setTimeout(done, 50));
    expect(p.events).toEqual([]);
    expect(w.requests).toEqual([]);
  });

  test('a cancel of a number that does not run does nothing', async () => {
    const w = await setup();
    const p = serve(w);
    p.post({ type: 'cancel', n: 7 });
    p.post({ type: 'start', n: 1 });
    expect(await p.answer(1)).toEqual({ type: 'done', n: 1, dir: w.dir });
  });

  test('a failure without a code it can say goes out as worker', async () => {
    const events: ModelEvent[] = [];
    let handle: (m: unknown) => void = () => {};
    serveModels({ send: (e) => events.push(e), listen: (h) => (handle = h) }, async () => {
      throw Object.assign(new Error('/Users/someone/secret path'), { code: 'EACCES /x' });
    });
    handle({ type: 'start', n: 3 });
    await expect.poll(() => events).toEqual([{ type: 'failed', n: 3, code: 'worker' }]);
  });
});

describe('the setup', () => {
  test('installs what the transcription needs besides the model first, under one bar for both downloads', async () => {
    const w = await setup({ demo: { pauseMs: 30 } });
    const seen: SetupProgress[] = [];
    const bytesOf = (id: ModelId) => w.catalog[id].bytes;
    // What the model itself reports, to compare with the bar.
    const own: number[] = [];
    const ensureModel: typeof w.store.ensureModel = (id, dir, onProgress, options) =>
      w.store.ensureModel(
        id,
        dir,
        (p) => {
          if (id === 'vad' && p.phase === 'download') own.push(p.done);
          onProgress(p);
        },
        options,
      );
    const ensure = ensureSetup(ensureModel, w.dir, ['segmentation'], 'vad', bytesOf);
    await ensure((p) => seen.push(p), new AbortController().signal);
    expect(readdirSync(w.dir).toSorted()).toEqual(['segmentation', 'vad']);
    expect(w.requests.map((r) => r.address.split('/').at(-1))).toEqual([
      'demo-model.tar.bz2',
      'demo-model.tar.bz2',
      'vad.onnx',
      'vad.onnx',
    ]);
    const total = bytesOf('segmentation') + bytesOf('vad');
    const downloads = seen.filter((p) => p.phase === 'download');
    expect(downloads.every((p) => p.total === total)).toBe(true);
    // The detector's bytes come first, then the model's after them, never back.
    expect(downloads.some((p) => p.done < bytesOf('segmentation'))).toBe(true);
    expect(downloads.some((p) => p.done > bytesOf('segmentation'))).toBe(true);
    expect(downloads.every((p) => p.done <= total)).toBe(true);
    // The model's bytes come after the detector's.
    expect(downloads.slice(-own.length).map((p) => p.done)).toEqual(
      own.map((d) => d + bytesOf('segmentation')),
    );
    for (let i = 1; i < downloads.length; i++)
      expect(downloads[i]?.done).toBeGreaterThanOrEqual(downloads[i - 1]?.done ?? 0);
  });

  test('a cancel stops it before the model', async () => {
    const w = await setup();
    const controller = new AbortController();
    controller.abort();
    const ensure = ensureSetup(w.store.ensureModel, w.dir, ['segmentation'], 'vad', () => 1);
    await expect(ensure(() => {}, controller.signal)).rejects.toMatchObject({ code: 'cancelled' });
    expect(w.requests).toEqual([]);
  });
});

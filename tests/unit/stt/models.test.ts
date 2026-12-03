import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { lstat, rename, symlink } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { describe, expect, test } from 'vitest';
import { modelPaths } from '../../../src/core/models/catalog.ts';
import type { ModelProgress } from '../../../src/stt/models.ts';
import { archive, ENCODER, TOKENS } from './archives.ts';
import type { Asset } from './server.ts';
import {
  BODY,
  eventually,
  expectInstalled,
  failure,
  ignore,
  interrupted,
  packed,
  setup,
  sha,
  singleFile,
  type World,
} from './world.ts';

describe('download', () => {
  test('downloads and verifies', async () => {
    const w = await setup();
    expect(await w.store.ensureModel('vad', w.dir, ignore)).toBe(join(w.dir, 'vad'));
    expectInstalled(w);
    expect(w.requests.map((r) => r.address)).toEqual([
      'github.com/vad.onnx',
      'release-assets.githubusercontent.com/vad.onnx',
    ]);
  });

  test('resumes a partial file', async () => {
    const w = await setup();
    await interrupted(w, 100_000);
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(w.requests.at(-1)).toEqual({
      address: 'release-assets.githubusercontent.com/vad.onnx',
      range: 'bytes=100000-',
      ifRange: '"v1"',
    });
    expectInstalled(w);
  });

  test('resumes after the app starts again', async () => {
    const w = await setup();
    await interrupted(w, 100_000);
    await w.restart().ensureModel('vad', w.dir, ignore);
    expect(w.ranges()).toEqual(['bytes=100000-']);
    expectInstalled(w);
  });

  test('a part that is already whole is checked without asking for it again', async () => {
    const w = await setup();
    await interrupted(w, 100_000);
    writeFileSync(w.part, BODY);
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(w.requests).toEqual([]);
    expectInstalled(w);
  });

  test.each(['ignore', 'wrong-start', 'wrong-total', 'refuse'] as const)(
    'restarts cleanly when the server answers a range with: %s',
    async (range) => {
      const w = await setup();
      await interrupted(w, 100_000);
      w.assets['vad.onnx'] = { body: BODY, range };
      await w.store.ensureModel('vad', w.dir, ignore);
      // A server that ignores the range already sends the whole file; the others are asked again without one.
      expect(w.ranges()).toEqual(range === 'ignore' ? ['bytes=100000-'] : ['bytes=100000-', undefined]);
      expectInstalled(w);
    },
  );

  test.each(['honour', 'no-if-range'] as const)(
    'restarts when the file on the server changed (%s)',
    async (range) => {
      const w = await setup();
      await interrupted(w, 100_000);
      w.assets['vad.onnx'] = { body: BODY, etag: '"v2"', range };
      await w.store.ensureModel('vad', w.dir, ignore);
      expect(w.ranges()).toEqual(range === 'honour' ? ['bytes=100000-'] : ['bytes=100000-', undefined]);
      expectInstalled(w);
    },
  );

  test.each<[string, (w: World) => void]>([
    ['nothing says where it came from', (w) => rmSync(`${w.part}.json`)],
    ['its note is damaged', (w) => writeFileSync(`${w.part}.json`, '{"url":')],
    ['its note is not an object', (w) => writeFileSync(`${w.part}.json`, 'null')],
    ['it is longer than the model', (w) => writeFileSync(w.part, Buffer.alloc(BODY.length + 1))],
    ['it is empty', (w) => writeFileSync(w.part, '')],
  ])('starts from the beginning when a part is left and %s', async (_what, change) => {
    const w = await setup();
    await interrupted(w, 100_000);
    change(w);
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(w.ranges()).toEqual([undefined]);
    expectInstalled(w);
  });

  test('starts from the beginning when the part belongs to an older version of the model', async () => {
    const w = await setup();
    await interrupted(w, 100_000);
    const newer = randomBytes(BODY.length);
    w.catalog.vad = singleFile(newer);
    w.assets['vad.onnx'] = { body: newer };
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(w.ranges()).toEqual([undefined]);
    expect(readFileSync(join(w.dir, 'vad', 'vad.onnx')).equals(newer)).toBe(true);
  });

  test.each([null, 'W/"v1"'])('does not resume when the server gave the validator %s', async (etag) => {
    const w = await setup();
    await interrupted(w, 100_000, { etag });
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(w.ranges()).toEqual([undefined]);
    expectInstalled(w);
  });

  test('a file sent without a length is still checked and installed', async () => {
    const w = await setup({ vad: { length: null } });
    await w.store.ensureModel('vad', w.dir, ignore);
    expectInstalled(w);
  });

  test.each([404, 403, 500, 503])('an answer of %i is an error and keeps the part', async (status) => {
    const w = await setup();
    await interrupted(w, 100_000);
    w.assets['vad.onnx'] = { body: BODY, status };
    const error = await failure(w.store.ensureModel('vad', w.dir, ignore));
    expect(error).toMatchObject({ name: 'ModelError', code: 'http' });
    expect(error.message).toContain(String(status));
    expect(readFileSync(w.part).length).toBe(100_000);
  });

  test('a server that cannot be reached is a network error', async () => {
    const w = await setup({
      options: { fetch: () => Promise.reject(new TypeError('fetch failed')) },
    });
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'network' });
  });
});

describe('a wrong file', () => {
  const nothingLeft = (w: World) => expect(readdirSync(w.dir)).toEqual([]);

  test('rejects a wrong checksum', async () => {
    const wrong = Buffer.from(BODY);
    wrong[200_000] = (wrong[200_000] ?? 0) ^ 1;
    const w = await setup({ vad: { body: wrong } });
    const error = await failure(w.store.ensureModel('vad', w.dir, ignore));
    expect(error).toMatchObject({ name: 'ModelError', code: 'checksum' });
    nothingLeft(w);
  });

  test('the checksum covers the part that was already there', async () => {
    const w = await setup();
    await interrupted(w, 100_000);
    const bytes = readFileSync(w.part);
    bytes[5] = (bytes[5] ?? 0) ^ 1;
    writeFileSync(w.part, bytes);
    const error = await failure(w.store.ensureModel('vad', w.dir, ignore));
    expect(error).toMatchObject({ code: 'checksum' });
    expect(w.ranges()).toEqual(['bytes=100000-']);
    nothingLeft(w);
  });

  test('a whole part that is wrong is deleted without asking the server', async () => {
    const w = await setup();
    await interrupted(w, 100_000);
    writeFileSync(w.part, Buffer.alloc(BODY.length));
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'checksum' });
    expect(w.requests).toEqual([]);
    nothingLeft(w);
  });

  test.each<[string, Partial<Asset>]>([
    ['a longer file', { body: Buffer.concat([BODY, Buffer.from('x')]) }],
    ['a longer file without a length', { body: Buffer.concat([BODY, Buffer.from('x')]), length: null }],
    ['a shorter file', { body: BODY.subarray(1) }],
    ['a shorter file without a length', { body: BODY.subarray(1), length: null }],
    ['an empty file', { body: Buffer.alloc(0) }],
  ])('rejects %s', async (_what, vad) => {
    const w = await setup({ vad });
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'size' });
    nothingLeft(w);
  });

  // The server goes quiet in both, so waiting for the end would end as a stall.
  test('stops reading as soon as too much arrived', async () => {
    const body = Buffer.concat([BODY, Buffer.alloc(1000)]);
    const w = await setup({
      vad: { body, length: null, hangAfter: body.length },
      options: { stallMs: 1000 },
    });
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'size' });
    await eventually(() => w.open.size === 0);
    nothingLeft(w);
  });

  test('a wrong length is refused before anything is read', async () => {
    const w = await setup({
      vad: { length: BODY.length + 1, hangAfter: 0 },
      options: { stallMs: 1000 },
    });
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'size' });
    nothingLeft(w);
  });
});

describe('where it may download from', () => {
  test.each([
    'http://release-assets.githubusercontent.com/1/vad.onnx',
    'https://example.com/vad.onnx',
    'https://release-assets.githubusercontent.com.example.com/vad.onnx',
    'https://release-assets.githubusercontent.com:444/vad.onnx',
    'https://user@github.com/vad.onnx',
    '//example.com/vad.onnx',
    'http://127.0.0.1/vad.onnx',
  ])('refuses a redirect to %s', async (redirect) => {
    const w = await setup({ vad: { redirect } });
    const error = await failure(w.store.ensureModel('vad', w.dir, ignore));
    expect(error).toMatchObject({ name: 'ModelError', code: 'url-refused' });
    expect(w.requests.map((r) => r.address)).toEqual(['github.com/vad.onnx']);
    expect(existsSync(join(w.dir, 'vad'))).toBe(false);
  });

  test('refuses a pinned address that is not on GitHub', async () => {
    const w = await setup();
    w.catalog.vad = { ...w.catalog.vad, url: 'https://example.com/vad.onnx' };
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'url-refused' });
    expect(w.requests).toEqual([]);
  });

  test('gives up on a redirect loop', async () => {
    const w = await setup({ vad: { redirect: '/k2-fsa/vad.onnx' } });
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'http' });
    expect(w.requests.length).toBeLessThan(10);
  });

  test('an error never shows the signed address', async () => {
    const w = await setup({ vad: { status: 403 } });
    const error = await failure(w.store.ensureModel('vad', w.dir, ignore));
    expect(error.message).toContain('release-assets.githubusercontent.com');
    expect(error.message).not.toMatch(/sig|secret/);
  });
});

describe('stopping', () => {
  test('cancel keeps the part, closes the connection, and the next call resumes', async () => {
    const w = await setup({ vad: { hangAfter: 100_000 } });
    const stop = new AbortController();
    const p = failure(w.store.ensureModel('vad', w.dir, ignore, { signal: stop.signal }));
    await eventually(() => existsSync(w.part) && readFileSync(w.part).length === 100_000);
    stop.abort();
    expect(await p).toMatchObject({ name: 'ModelError', code: 'cancelled' });
    await eventually(() => w.open.size === 0);
    w.assets['vad.onnx'] = { body: BODY };
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(w.ranges()).toEqual([undefined, 'bytes=100000-']);
    expectInstalled(w);
  });

  test('a call that is already cancelled does nothing', async () => {
    const w = await setup();
    const signal = AbortSignal.abort();
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore, { signal }))).toMatchObject({
      code: 'cancelled',
    });
    expect(w.requests).toEqual([]);
    expect(existsSync(w.dir)).toBe(false);
  });

  test('cancel while unpacking leaves no half folder and keeps the archive', async () => {
    const w = await setup();
    const stop = new AbortController();
    const onProgress = (p: ModelProgress) => p.phase === 'unpack' && stop.abort();
    let t = 0;
    const store = w.restart({ now: () => (t += 1000) });
    const p = store.ensureModel('segmentation', w.dir, onProgress, { signal: stop.signal });
    expect(await failure(p)).toMatchObject({ code: 'cancelled' });
    expect(readdirSync(w.dir)).toEqual(['demo-model.tar.bz2.part', 'demo-model.tar.bz2.part.json']);
    w.requests.length = 0;
    await store.ensureModel('segmentation', w.dir, ignore);
    expect(w.requests).toEqual([]);
    expect(readdirSync(w.dir)).toEqual(['segmentation']);
  });

  test.each<[string, Partial<Asset>, number]>([
    ['before the answer', { hold: new Promise(() => {}) }, 0],
    ['before the first byte', { hangAfter: 0 }, 0],
    ['halfway', { hangAfter: 100_000 }, 100_000],
  ])('fails when nothing arrives for a while: %s', async (_when, vad, kept) => {
    const w = await setup({ vad, options: { stallMs: 400 } });
    const error = await failure(w.store.ensureModel('vad', w.dir, ignore));
    expect(error).toMatchObject({ name: 'ModelError', code: 'stalled' });
    expect(existsSync(w.part) ? readFileSync(w.part).length : 0).toBe(kept);
    if (!vad.hold) await eventually(() => w.open.size === 0);
  });

  test('a slow download that keeps moving is not stalled', async () => {
    const w = await setup({ vad: { pauseMs: 75 }, options: { stallMs: 1000 } });
    await w.store.ensureModel('vad', w.dir, ignore);
    expectInstalled(w);
  });
});

describe('free space', () => {
  const space = (free: number) => ({ options: { freeBytes: async () => free } });

  test('an archive needs room for the download and for what is in it', async () => {
    const needed = archive('good').length + ENCODER.length + TOKENS.length;
    const w = await setup(space(needed - 1));
    expect(await failure(w.store.ensureModel('segmentation', w.dir, ignore))).toMatchObject({
      name: 'ModelError',
      code: 'no-space',
    });
    expect(w.requests).toEqual([]);
    await w.restart(space(needed).options).ensureModel('segmentation', w.dir, ignore);
    expect(readdirSync(w.dir)).toEqual(['segmentation']);
  });

  test('a single file needs its own size, less what already arrived', async () => {
    const w = await setup();
    await interrupted(w, 100_000);
    const tight = w.restart(space(BODY.length - 100_001).options);
    expect(await failure(tight.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'no-space' });
    expect(w.requests).toEqual([]);
    expect(readFileSync(w.part).length).toBe(100_000);
    await w.restart(space(BODY.length - 100_000).options).ensureModel('vad', w.dir, ignore);
    expectInstalled(w);
  });

  test('reads the real free space of the disk', async () => {
    const w = await setup();
    w.catalog.vad = { ...w.catalog.vad, bytes: Number.MAX_SAFE_INTEGER };
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'no-space' });
  });
});

describe('progress', () => {
  test('is reported at most 10 times per second and only grows', async () => {
    let clock = 0;
    const seen: { at: number; p: ModelProgress }[] = [];
    const w = await setup({ vad: { pauseMs: 10 }, options: { now: () => (clock += 30) } });
    await w.store.ensureModel('vad', w.dir, (p) => seen.push({ at: clock, p }));
    expect(seen.length).toBeGreaterThan(2);
    for (const [i, { at, p }] of seen.entries()) {
      const before = seen[i - 1];
      if (before) expect(at - before.at).toBeGreaterThanOrEqual(100);
      if (before?.p.phase === p.phase) expect(p.done).toBeGreaterThanOrEqual(before.p.done);
      expect(p).toMatchObject({ id: 'vad', total: BODY.length });
      expect(['download', 'verify']).toContain(p.phase);
      expect(p.done).toBeLessThanOrEqual(p.total);
    }
  });

  test('counts what was already there, and names the phase', async () => {
    const w = await setup();
    await interrupted(w, 100_000);
    const seen: ModelProgress[] = [];
    let clock = 0;
    const store = w.restart({ now: () => (clock += 1000) });
    await store.ensureModel('vad', w.dir, (p) => seen.push(p));
    expect(seen.filter((p) => p.phase === 'download')[0]?.done).toBeGreaterThanOrEqual(100_000);
    seen.length = 0;
    await store.ensureModel('segmentation', w.dir, (p) => seen.push(p));
    expect([...new Set(seen.map((p) => p.phase))]).toEqual(['download', 'unpack', 'verify']);
    expect(seen.filter((p) => p.phase === 'unpack').at(-1)).toEqual({
      id: 'segmentation',
      phase: 'unpack',
      done: ENCODER.length + TOKENS.length,
      total: ENCODER.length + TOKENS.length,
    });
    seen.length = 0;
    await w.restart({ now: () => (clock += 1000) }).ensureModel('segmentation', w.dir, (p) => seen.push(p));
    expect([...new Set(seen.map((p) => p.phase))]).toEqual(['verify']);
  });

  test('a progress callback that throws does not stop the download', async () => {
    const w = await setup();
    await w.store.ensureModel('vad', w.dir, () => {
      throw new Error('window closed');
    });
    expectInstalled(w);
  });
});

describe('two callers', () => {
  test('share one download', async () => {
    const w = await setup({ vad: { pauseMs: 5 } });
    let first = 0;
    let second = 0;
    const both = await Promise.all([
      w.store.ensureModel('vad', w.dir, () => first++),
      w.store.ensureModel('vad', relative(process.cwd(), w.dir), () => second++),
    ]);
    expect(both).toEqual([join(w.dir, 'vad'), join(w.dir, 'vad')]);
    expect(w.ranges()).toEqual([undefined]);
    expect(Math.min(first, second)).toBeGreaterThan(0);
  });

  test('do not share it for two folders', async () => {
    const w = await setup();
    await Promise.all([
      w.store.ensureModel('vad', w.dir, ignore),
      w.store.ensureModel('vad', `${w.dir}2`, ignore),
    ]);
    expect(w.ranges()).toEqual([undefined, undefined]);
  });

  test('one cancelling leaves the other its download', async () => {
    const w = await setup({ vad: { pauseMs: 10 } });
    const stop = new AbortController();
    const first = failure(w.store.ensureModel('vad', w.dir, ignore, { signal: stop.signal }));
    const second = w.store.ensureModel('vad', w.dir, ignore);
    await eventually(() => existsSync(w.part));
    stop.abort();
    expect(await first).toMatchObject({ code: 'cancelled' });
    expect(existsSync(join(w.dir, 'vad'))).toBe(false);
    await second;
    expect(w.ranges()).toEqual([undefined]);
    expectInstalled(w);
  });

  test('when both cancel the download stops, and a caller right after them gets a new one', async () => {
    const w = await setup({ vad: { hangAfter: 100_000 } });
    const stops = [new AbortController(), new AbortController()];
    const calls = stops.map((s) => failure(w.store.ensureModel('vad', w.dir, ignore, { signal: s.signal })));
    await eventually(() => existsSync(w.part) && readFileSync(w.part).length === 100_000);
    for (const s of stops) s.abort();
    w.assets['vad.onnx'] = { body: BODY };
    const third = w.store.ensureModel('vad', w.dir, ignore);
    for (const c of calls) expect(await c).toMatchObject({ code: 'cancelled' });
    await third;
    expect(w.ranges()).toEqual([undefined, 'bytes=100000-']);
    expectInstalled(w);
  });

  test('both hear of a failure, and the next call tries again', async () => {
    const w = await setup({ vad: { status: 500 } });
    const calls = [1, 2].map(() => failure(w.store.ensureModel('vad', w.dir, ignore)));
    for (const c of calls) expect(await c).toMatchObject({ code: 'http' });
    w.assets['vad.onnx'] = { body: BODY };
    await w.store.ensureModel('vad', w.dir, ignore);
    expectInstalled(w);
  });
});

describe('archives', () => {
  const files = (w: World) => readdirSync(join(w.dir, 'segmentation')).sort();

  test('unpacks only the listed files', async () => {
    const w = await setup();
    const dir = await w.store.ensureModel('segmentation', w.dir, ignore);
    expect(dir).toBe(join(w.dir, 'segmentation'));
    expect(files(w)).toEqual(['encoder.onnx', 'tokens.txt']);
    expect(readFileSync(join(dir, 'encoder.onnx'), 'utf8')).toBe(ENCODER);
    expect(readFileSync(join(dir, 'tokens.txt'), 'utf8')).toBe(TOKENS);
    expect(readdirSync(w.dir)).toEqual(['segmentation']);
  });

  test.each([
    ['link', 'archive'],
    ['up', 'archive'],
    ['absolute', 'archive'],
    ['missing', 'archive'],
    ['elsewhere', 'archive'],
    ['twice', 'archive'],
    ['longer', 'size'],
    ['altered', 'checksum'],
    ['cut', 'archive'],
    ['notTar', 'archive'],
  ] as const)('refuses an archive with: %s', async (name, code) => {
    const body = archive(name);
    const w = await setup({ demo: { body } });
    w.catalog.segmentation = packed(body);
    const error = await failure(w.store.ensureModel('segmentation', w.dir, ignore));
    expect(error).toMatchObject({ name: 'ModelError', code });
    expect(readdirSync(w.dir)).toEqual([]);
    expect(readdirSync(join(w.dir, '..'))).toEqual(['models']);
  });

  test.each<[string, Buffer]>([
    ['is not bzip2', Buffer.from('plainly not compressed')],
    ['is cut short', archive('good').subarray(0, -20)],
    ['is empty', Buffer.alloc(0)],
  ])('refuses an archive that %s', async (_what, body) => {
    const w = await setup({ demo: { body } });
    w.catalog.segmentation = packed(body);
    expect(await failure(w.store.ensureModel('segmentation', w.dir, ignore))).toMatchObject({
      name: 'ModelError',
      code: 'archive',
    });
    expect(readdirSync(w.dir)).toEqual([]);
  });
});

describe('what is already there', () => {
  const file = (w: World, name: string) => join(w.dir, 'segmentation', name);
  async function installed() {
    const w = await setup();
    await w.store.ensureModel('segmentation', w.dir, ignore);
    w.requests.length = 0;
    return w;
  }
  const expectWhole = (w: World) => {
    expect(readFileSync(file(w, 'encoder.onnx'), 'utf8')).toBe(ENCODER);
    expect(readFileSync(file(w, 'tokens.txt'), 'utf8')).toBe(TOKENS);
    expect(readdirSync(w.dir)).toEqual(['segmentation']);
  };
  const sameSize = TOKENS.replace('b', 'c');

  test('a verified model is answered without the network or another read', async () => {
    const w = await installed();
    const seen: ModelProgress[] = [];
    expect(await w.store.ensureModel('segmentation', w.dir, (p) => seen.push(p))).toBe(
      join(w.dir, 'segmentation'),
    );
    expect(seen).toEqual([]);
    expect(w.requests).toEqual([]);
  });

  test('after the app starts again the model is verified once, without the network', async () => {
    const w = await installed();
    const store = w.restart();
    const seen: ModelProgress[] = [];
    await store.ensureModel('segmentation', w.dir, (p) => seen.push(p));
    expect(seen[0]?.phase).toBe('verify');
    seen.length = 0;
    await store.ensureModel('segmentation', w.dir, (p) => seen.push(p));
    expect(seen).toEqual([]);
    expect(w.requests).toEqual([]);
  });

  test('a file changed while the app was closed is found by its hash and repaired', async () => {
    const w = await installed();
    writeFileSync(file(w, 'tokens.txt'), sameSize);
    await w.restart().ensureModel('segmentation', w.dir, ignore);
    expectWhole(w);
  });

  test('a folder that holds an earlier model under the same name is replaced by the one of the catalogue', async () => {
    // As an install with the earlier speech model meets a catalogue that names its successor: one file of
    // another size, one of the same size with other bytes; and a file the catalogue does not list.
    const w = await installed();
    writeFileSync(file(w, 'encoder.onnx'), `${ENCODER}, as it was before`);
    writeFileSync(file(w, 'tokens.txt'), sameSize);
    writeFileSync(file(w, 'left-over.onnx'), 'of the earlier model');
    await w.restart().ensureModel('segmentation', w.dir, ignore);
    expectWhole(w);
    expect(readdirSync(join(w.dir, 'segmentation')).sort()).toEqual(['encoder.onnx', 'tokens.txt']);
    expect(w.requests.length).toBeGreaterThan(0); // it was downloaded again, not patched
  });

  test.each<[string, (w: World) => void]>([
    ['missing', (w) => rmSync(file(w, 'tokens.txt'))],
    ['of another size', (w) => writeFileSync(file(w, 'tokens.txt'), 'a')],
    [
      'a folder',
      (w) => {
        rmSync(file(w, 'tokens.txt'));
        mkdirSync(file(w, 'tokens.txt'));
      },
    ],
  ])('a file that is %s is repaired, also in the same run', async (_what, change) => {
    const w = await installed();
    change(w);
    await w.store.ensureModel('segmentation', w.dir, ignore);
    expectWhole(w);
  });

  test('a file in place of the folder is replaced', async () => {
    const w = await installed();
    rmSync(join(w.dir, 'segmentation'), { recursive: true });
    writeFileSync(join(w.dir, 'segmentation'), 'x');
    await w.store.ensureModel('segmentation', w.dir, ignore);
    expectWhole(w);
  });

  test('a link in place of the folder is replaced, and what it points to is left alone', async () => {
    const w = await installed();
    const elsewhere = join(w.dir, '..', 'elsewhere');
    await rename(join(w.dir, 'segmentation'), elsewhere);
    await symlink(elsewhere, join(w.dir, 'segmentation'), 'junction');
    await w.restart().ensureModel('segmentation', w.dir, ignore);
    expect((await lstat(join(w.dir, 'segmentation'))).isSymbolicLink()).toBe(false);
    expectWhole(w);
    expect(readdirSync(elsewhere).sort()).toEqual(['encoder.onnx', 'tokens.txt']);
  });

  test('a failed repair leaves the old folder where it was', async () => {
    const w = await installed();
    writeFileSync(file(w, 'tokens.txt'), sameSize);
    w.assets['demo-model.tar.bz2'] = { body: archive('good'), status: 503 };
    expect(await failure(w.restart().ensureModel('segmentation', w.dir, ignore))).toMatchObject({
      code: 'http',
    });
    expect(readFileSync(file(w, 'tokens.txt'), 'utf8')).toBe(sameSize);
  });

  test('what a crash left behind is cleared away', async () => {
    const w = await installed();
    for (const d of ['.segmentation.new', '.segmentation.old']) {
      mkdirSync(join(w.dir, d));
      writeFileSync(join(w.dir, d, 'tokens.txt'), 'half');
    }
    writeFileSync(join(w.dir, 'demo-model.tar.bz2.part'), 'half');
    await w.restart().ensureModel('segmentation', w.dir, ignore);
    expectWhole(w);
    expect(w.requests).toEqual([]);
  });

  test('half a folder left by a crash is never taken as the model', async () => {
    const w = await setup();
    mkdirSync(join(w.dir, '.segmentation.new'), { recursive: true });
    writeFileSync(join(w.dir, '.segmentation.new', 'tokens.txt'), 'half');
    await w.store.ensureModel('segmentation', w.dir, ignore);
    expectWhole(w);
  });
});

// Windows refuses to move a file or folder that another program has open, often only for a moment.
describe('a move that is refused', () => {
  const refused = (code: string) => Object.assign(new Error(`${code}: refused`), { code, syscall: 'rename' });

  test.each(['EPERM', 'EBUSY', 'EACCES'])('for a moment (%s) is tried again', async (code) => {
    let left = 3;
    const w = await setup({
      options: {
        rename: async (a, b) => {
          if (left-- > 0) throw refused(code);
          await rename(a, b);
        },
      },
    });
    await w.store.ensureModel('segmentation', w.dir, ignore);
    expect(readdirSync(w.dir)).toEqual(['segmentation']);
  });

  test('for good is a typed error, and the download is not lost', async () => {
    const w = await setup({
      options: {
        rename: async () => {
          throw refused('EPERM');
        },
      },
    });
    const error = await failure(w.store.ensureModel('segmentation', w.dir, ignore));
    expect(error).toMatchObject({ name: 'ModelError', code: 'disk' });
    w.requests.length = 0;
    await w.restart({ rename }).ensureModel('segmentation', w.dir, ignore);
    expect(w.requests).toEqual([]);
    expect(readdirSync(w.dir)).toEqual(['segmentation']);
  });

  test('in the second step puts the old folder back', async () => {
    const w = await setup();
    await w.store.ensureModel('segmentation', w.dir, ignore);
    const tokens = join(w.dir, 'segmentation', 'tokens.txt');
    writeFileSync(tokens, 'old');
    const store = w.restart({
      rename: async (a, b) => {
        if (String(a).endsWith('.new')) throw refused('EBUSY');
        await rename(a, b);
      },
    });
    expect(await failure(store.ensureModel('segmentation', w.dir, ignore))).toMatchObject({ code: 'disk' });
    expect(readFileSync(tokens, 'utf8')).toBe('old');
  });

  test('a disk that fills up while writing is named as such', async () => {
    const w = await setup({
      options: {
        rename: async () => {
          throw Object.assign(new Error('x'), { code: 'ENOSPC', syscall: 'rename' });
        },
      },
    });
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'no-space' });
  });
});

test('modelPaths points at files that are there after ensureModel', async () => {
  const w = await setup();
  w.catalog.vad = {
    ...singleFile(BODY),
    files: [{ name: 'silero_vad.onnx', bytes: BODY.length, sha256: sha(BODY) }],
  };
  await w.store.ensureModel('vad', w.dir, ignore);
  expect(readFileSync(modelPaths('vad', w.dir).model).equals(BODY)).toBe(true);
});

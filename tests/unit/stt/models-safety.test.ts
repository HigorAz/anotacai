import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { rename } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { claimPath } from '../../../src/core/recording/lock.ts';
import type { ModelProgress } from '../../../src/stt/models.ts';
import { decompress } from '../../../src/stt/unpack.ts';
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
  singleFile,
  type World,
} from './world.ts';

const windows = process.platform === 'win32';
const GONE = 999_999_999; // no such process
const sameSize = TOKENS.replace('b', 'c');
const tokens = (w: World) => join(w.dir, 'segmentation', 'tokens.txt');

async function installed() {
  const w = await setup();
  await w.store.ensureModel('segmentation', w.dir, ignore);
  w.requests.length = 0;
  return w;
}
function expectWhole(w: World) {
  const dir = join(w.dir, 'segmentation');
  expect(readdirSync(dir).sort()).toEqual(['encoder.onnx', 'tokens.txt']);
  expect(readFileSync(join(dir, 'encoder.onnx'), 'utf8')).toBe(ENCODER);
  expect(readFileSync(join(dir, 'tokens.txt'), 'utf8')).toBe(TOKENS);
  expect(readdirSync(w.dir)).toEqual(['segmentation']);
}
/** A folder outside the models folder, with one file in it. */
function outside(w: World, content: string | Buffer = 'precious') {
  const dir = join(w.dir, '..', 'outside');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'precious.txt');
  writeFileSync(file, content);
  return { dir, file };
}

describe('only what was hashed in its final form is answered', () => {
  test('an unpacked file changed before the move is not installed', async () => {
    const w = await setup();
    let t = 0;
    const store = w.restart({ now: () => (t += 1000) });
    const alter = (p: ModelProgress) => {
      if (p.phase === 'verify') return;
      const file = join(w.dir, '.segmentation.new', 'encoder.onnx');
      if (p.done === p.total && existsSync(file)) writeFileSync(file, 'x'.repeat(ENCODER.length));
    };
    expect(await failure(store.ensureModel('segmentation', w.dir, alter))).toMatchObject({
      code: 'checksum',
    });
    expect(readdirSync(w.dir)).toEqual([]);
  });

  test('a file cut during the move is not answered', async () => {
    const w = await setup({
      options: {
        rename: async (from, to) => {
          await rename(from, to);
          if (from.endsWith('.new')) truncateSync(join(to, 'vad.onnx'), 10);
        },
      },
    });
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'checksum' });
    await w.restart({ rename }).ensureModel('vad', w.dir, ignore);
    expectInstalled(w);
  });

  test('a same-size altered file is not answered after a failed repair, in any later call', async () => {
    const w = await installed();
    writeFileSync(tokens(w), sameSize);
    w.assets['demo-model.tar.bz2'] = { body: archive('good'), status: 503 };
    const store = w.restart();
    for (let i = 0; i < 3; i++) {
      expect(await failure(store.ensureModel('segmentation', w.dir, ignore))).toMatchObject({ code: 'http' });
    }
    w.assets['demo-model.tar.bz2'] = { body: archive('good') };
    await store.ensureModel('segmentation', w.dir, ignore);
    expectWhole(w);
  });
});

test('cancel after a single file arrived keeps it for the next call', async () => {
  const w = await setup();
  let t = 0;
  const store = w.restart({ now: () => (t += 1000) });
  const stop = new AbortController();
  const onProgress = (p: ModelProgress) => p.phase === 'verify' && stop.abort();
  expect(await failure(store.ensureModel('vad', w.dir, onProgress, { signal: stop.signal }))).toMatchObject({
    code: 'cancelled',
  });
  expect(readdirSync(w.dir)).toEqual(['vad.onnx.part', 'vad.onnx.part.json']);
  w.requests.length = 0;
  await store.ensureModel('vad', w.dir, ignore);
  expect(w.requests).toEqual([]);
  expectInstalled(w);
});

describe('one writer per model', () => {
  const marker = (w: World) => join(w.dir, '.vad.lock');

  test('a second process is told that the first one is busy', async () => {
    const w = await setup();
    mkdirSync(w.dir);
    writeFileSync(marker(w), `${process.ppid} someone`);
    const error = await failure(w.store.ensureModel('vad', w.dir, ignore));
    expect(error).toMatchObject({ name: 'ModelError', code: 'busy' });
    expect(error.message).toBe('Another copy of Anotaçaí is already installing this model.');
    expect(w.requests).toEqual([]);
    expect(readdirSync(w.dir)).toEqual(['.vad.lock']);
  });

  test('a lock left by a process that is gone is taken over', async () => {
    const w = await setup();
    mkdirSync(w.dir);
    writeFileSync(marker(w), `${GONE} someone`);
    await w.store.ensureModel('vad', w.dir, ignore);
    expectInstalled(w);
  });

  test('a second store in this process is busy too, and free again after a cancel', async () => {
    const w = await setup({ vad: { hangAfter: 100_000 } });
    const stop = new AbortController();
    const first = failure(w.store.ensureModel('vad', w.dir, ignore, { signal: stop.signal }));
    await eventually(() => existsSync(w.part) && statSync(w.part).size === 100_000);
    expect(await failure(w.restart().ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'busy' });
    expect(readFileSync(marker(w), 'utf8')).toMatch(new RegExp(`^${process.pid} `)); // not taken from the first
    stop.abort();
    await first;
    w.assets['vad.onnx'] = { body: BODY };
    await w.restart().ensureModel('vad', w.dir, ignore);
    expectInstalled(w);
  });

  test.each<[string, number, boolean]>([
    ['9 minutes and 50 seconds ago', 590, false],
    ['10 minutes ago', 601, true],
    ['in a time that has not come yet', -601, true],
  ])('a lock refreshed %s by a process that lives', async (_when, seconds, taken) => {
    const w = await setup();
    mkdirSync(w.dir);
    writeFileSync(marker(w), `${process.ppid} someone`);
    const then = Date.now() / 1000 - seconds;
    utimesSync(marker(w), then, then);
    const call = w.store.ensureModel('vad', w.dir, ignore);
    if (!taken) return expect(await failure(call)).toMatchObject({ code: 'busy' });
    await call;
    expectInstalled(w);
  });

  test('a lock with our own process id that nobody here holds is taken over at once', async () => {
    const w = await setup();
    mkdirSync(w.dir);
    writeFileSync(marker(w), `${process.pid} someone`);
    await w.store.ensureModel('vad', w.dir, ignore);
    expectInstalled(w);
  });

  test('while another process takes a stale lock over, this one is busy and leaves it alone', async () => {
    const w = await setup();
    mkdirSync(w.dir);
    const text = `${process.ppid} someone`;
    writeFileSync(marker(w), text);
    const then = Date.now() / 1000 - 700;
    utimesSync(marker(w), then, then);
    const claim = claimPath(marker(w), text);
    writeFileSync(claim, `${process.ppid} other`);
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'busy' });
    expect(readFileSync(marker(w), 'utf8')).toBe(text);
    expect(readFileSync(claim, 'utf8')).toBe(`${process.ppid} other`);
    utimesSync(claim, then, then); // that one died in the middle
    await w.store.ensureModel('vad', w.dir, ignore);
    expectInstalled(w);
  });

  test.skipIf(windows).each<[string, (target: string, name: string) => void]>([
    ['leads to a file', symlinkSync],
    ['leads nowhere', (target, name) => symlinkSync(`${target}-none`, name)],
  ])('a link named like the lock that %s is removed, not followed', async (_what, link) => {
    const w = await setup();
    mkdirSync(w.dir);
    const { file } = outside(w, `${process.ppid} someone`);
    link(file, marker(w));
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(readFileSync(file, 'utf8')).toBe(`${process.ppid} someone`);
    expect(existsSync(`${file}-none`)).toBe(false);
    expectInstalled(w);
  });

  const age = (path: string) => {
    const then = Date.now() / 1000 - 601;
    utimesSync(path, then, then);
  };

  test.each([false, true])('an empty folder named like the lock, 10 minutes old: %s', async (old) => {
    const w = await setup();
    mkdirSync(marker(w), { recursive: true });
    if (old) age(marker(w));
    const call = w.store.ensureModel('vad', w.dir, ignore);
    if (!old) return expect(await failure(call)).toMatchObject({ code: 'disk' });
    await call;
    expectInstalled(w);
  });

  test('an old folder named like the lock with something in it stays, and is a disk error', async () => {
    const w = await setup();
    mkdirSync(marker(w), { recursive: true });
    writeFileSync(join(marker(w), 'kept.txt'), 'x');
    age(marker(w));
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'disk' });
    expect(readFileSync(join(marker(w), 'kept.txt'), 'utf8')).toBe('x');
  });

  // Permissions do not keep the administrator of a machine out, and Windows has none of this kind.
  test.skipIf(windows || process.getuid?.() === 0).each([false, true])(
    'a lock that may not be read, 10 minutes old: %s',
    async (old) => {
      const w = await setup();
      mkdirSync(w.dir);
      writeFileSync(marker(w), `${process.ppid} someone`, { mode: 0 });
      if (old) age(marker(w));
      const call = w.store.ensureModel('vad', w.dir, ignore);
      if (!old) return expect(await failure(call)).toMatchObject({ code: 'busy' });
      await call;
      expectInstalled(w);
    },
  );

  test.each(['', 'not a lock', `${GONE}`, 'x'.repeat(100_000)])(
    'an old lock with broken content is taken over (%#)',
    async (text) => {
      const w = await setup();
      mkdirSync(w.dir);
      writeFileSync(marker(w), text);
      age(marker(w));
      await w.store.ensureModel('vad', w.dir, ignore);
      expectInstalled(w);
    },
  );

  test('a folder named like the lock is a disk error', async () => {
    const w = await setup();
    mkdirSync(marker(w), { recursive: true });
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({
      code: 'disk',
      message: 'A folder is in the way of the model lock.',
    });
  });

  test('a lock taken by another process stops this one, and nothing of the other is touched', async () => {
    const w = await setup();
    let taken = false;
    const take = (p: ModelProgress) => {
      if (p.phase !== 'download' || taken) return;
      taken = true;
      writeFileSync(marker(w), `${process.ppid} other`);
    };
    expect(await failure(w.store.ensureModel('vad', w.dir, take))).toMatchObject({ code: 'busy' });
    expect(taken).toBe(true);
    expect(existsSync(join(w.dir, 'vad'))).toBe(false);
    expect(readFileSync(marker(w), 'utf8')).toBe(`${process.ppid} other`);
    expect(statSync(w.part).size).toBe(BODY.length);
    expect(existsSync(join(w.dir, '.vad.new', 'vad.onnx'))).toBe(true); // it may be the other's by now
  });

  test('a complete model is answered while another process holds the lock', async () => {
    const w = await setup();
    await w.store.ensureModel('vad', w.dir, ignore);
    writeFileSync(marker(w), `${process.ppid} someone`);
    expect(await w.restart().ensureModel('vad', w.dir, ignore)).toBe(join(w.dir, 'vad'));
  });

  test('two names of one folder share one download, and both get the real path back', async () => {
    const w = await setup({ vad: { pauseMs: 10 } });
    mkdirSync(w.dir);
    const alias = join(w.dir, '..', 'alias');
    symlinkSync(w.dir, alias, 'junction');
    const both = await Promise.all([w.dir, alias].map((d) => w.store.ensureModel('vad', d, ignore)));
    expect(both).toEqual([join(w.dir, 'vad'), join(w.dir, 'vad')]);
    expect(w.ranges()).toEqual([undefined]);
    expectInstalled(w);
  });

  // The temporary folder as the system names it is often another spelling: a short 8.3 name on Windows, a path
  // through a link on macOS. Upper case is one wherever the file system does not tell case.
  test.each<[string, (w: World) => string]>([
    ['the temporary folder as the system names it', (w) => w.spelled],
    ['upper case', (w) => join(dirname(w.dir), basename(w.dir).toUpperCase())],
  ])('another spelling of a folder shares download, lock and what is known: %s', async (_what, spell) => {
    const w = await setup({ vad: { hangAfter: 100_000 } });
    mkdirSync(w.dir);
    const other = spell(w);
    const answer = join(w.dir, 'vad');
    if (!existsSync(other)) {
      // The file system tells case: these are two folders, and neither waits for the other.
      w.assets['vad.onnx'] = { body: BODY };
      await Promise.all([w.dir, other].map((d) => w.store.ensureModel('vad', d, ignore)));
      expect(w.ranges()).toEqual([undefined, undefined]);
      for (const d of [w.dir, other]) {
        expect(readFileSync(join(d, 'vad', 'vad.onnx')).equals(BODY)).toBe(true);
      }
      return;
    }
    const stop = new AbortController();
    const first = failure(w.store.ensureModel('vad', w.dir, ignore, { signal: stop.signal }));
    const second = failure(w.store.ensureModel('vad', other, ignore, { signal: stop.signal }));
    await eventually(() => existsSync(w.part) && statSync(w.part).size === 100_000);
    expect(await failure(w.restart().ensureModel('vad', other, ignore))).toMatchObject({ code: 'busy' });
    stop.abort();
    for (const call of [first, second]) expect(await call).toMatchObject({ code: 'cancelled' });
    expect(w.ranges()).toEqual([undefined]);

    w.assets['vad.onnx'] = { body: BODY };
    expect(await w.store.ensureModel('vad', other, ignore)).toBe(answer);
    expect(w.ranges()).toEqual([undefined, 'bytes=100000-']);
    const seen: ModelProgress[] = [];
    expect(await w.store.ensureModel('vad', w.dir, (p) => seen.push(p))).toBe(answer);
    expect(seen).toEqual([]); // known, so not read again
    expectInstalled(w);
  });
});

describe('links are never written through', () => {
  test('a hard link named like the part', async () => {
    const w = await setup();
    await interrupted(w, 100_000);
    const { file } = outside(w, readFileSync(w.part));
    rmSync(w.part);
    linkSync(file, w.part);
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(statSync(file).size).toBe(100_000);
    expect(w.ranges()).toEqual([undefined]);
    expectInstalled(w);
  });

  test.skipIf(windows)(
    'a symbolic link named like the part, whether its target could be continued',
    async () => {
      const w = await setup();
      await interrupted(w, 100_000);
      const { file } = outside(w, readFileSync(w.part));
      rmSync(w.part);
      symlinkSync(file, w.part);
      await w.store.ensureModel('vad', w.dir, ignore);
      expect(statSync(file).size).toBe(100_000);
      expect(w.ranges()).toEqual([undefined]);
      expect(lstatSync(join(w.dir, 'vad', 'vad.onnx')).isFile()).toBe(true);
      expectInstalled(w);
    },
  );

  test.skipIf(windows)('a link named like the part that leads nowhere', async () => {
    const w = await setup();
    mkdirSync(w.dir);
    const target = join(w.dir, '..', 'made-by-the-link');
    symlinkSync(target, w.part);
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(existsSync(target)).toBe(false);
    expectInstalled(w);
  });

  test.skipIf(windows)('a symbolic link named like the note', async () => {
    const w = await setup();
    await interrupted(w, 100_000);
    const { file } = outside(w, readFileSync(`${w.part}.json`));
    const before = readFileSync(file, 'utf8');
    rmSync(`${w.part}.json`);
    symlinkSync(file, `${w.part}.json`);
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(w.ranges()).toEqual([undefined]); // a note behind a link is not trusted
    expectInstalled(w);
  });

  test.each<[string, (target: string, name: string) => void]>([
    ['hard', linkSync],
    ...(windows ? [] : [['symbolic', symlinkSync] as [string, (t: string, n: string) => void]]),
  ])('a %s link that takes the place of the part while the server is asked', async (_kind, link) => {
    const w = await setup();
    await interrupted(w, 100_000);
    const { file } = outside(w, readFileSync(w.part));
    const swapping = (async (address, init) => {
      rmSync(w.part, { force: true });
      link(file, w.part);
      return w.fetch(address, init);
    }) as typeof fetch;
    const store = w.restart({ fetch: swapping });
    expect(await failure(store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'disk' });
    expect(statSync(file).size).toBe(100_000);
  });

  test.each(['.segmentation.new', '.segmentation.old'])('a link named %s', async (name) => {
    const w = await setup();
    mkdirSync(w.dir);
    const { dir, file } = outside(w);
    symlinkSync(dir, join(w.dir, name), 'junction');
    await w.store.ensureModel('segmentation', w.dir, ignore);
    expect(readdirSync(dir)).toEqual(['precious.txt']);
    expect(readFileSync(file, 'utf8')).toBe('precious');
    expectWhole(w);
  });

  test.skipIf(windows)('a link in place of a model file is repaired, even to a good copy', async () => {
    const w = await installed();
    const { dir } = outside(w);
    const copy = join(dir, 'tokens.txt');
    renameSync(tokens(w), copy);
    symlinkSync(copy, tokens(w));
    await w.restart().ensureModel('segmentation', w.dir, ignore);
    expect(lstatSync(tokens(w)).isFile()).toBe(true);
    expect(readFileSync(copy, 'utf8')).toBe(TOKENS);
    expectWhole(w);
  });
});

describe('what the server says never costs a good part', () => {
  const kept = (w: World) => expect(readFileSync(w.part).equals(BODY.subarray(0, 100_000))).toBe(true);

  test.each<[string, Partial<Asset>, string]>([
    ['another length', { body: BODY.subarray(1), range: 'ignore' }, 'size'],
    ['an error page with no length', { body: Buffer.from('sign in'), range: 'ignore', length: null }, 'size'],
    ['too much for the range', { extra: Buffer.from('more'), length: null }, 'size'],
    ['too much for the range, with its length', { extra: Buffer.from('more') }, 'size'],
  ])('%s', async (_what, vad, code) => {
    const w = await setup();
    await interrupted(w, 100_000);
    w.assets['vad.onnx'] = { body: BODY, ...vad };
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code });
    kept(w);
    w.assets['vad.onnx'] = { body: BODY };
    w.requests.length = 0;
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(w.ranges()).toEqual(['bytes=100000-']);
    expectInstalled(w);
  });

  test('a range that ends early is asked again without one', async () => {
    const w = await setup();
    await interrupted(w, 100_000);
    w.assets['vad.onnx'] = { body: BODY, range: 'wrong-end' };
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(w.ranges()).toEqual(['bytes=100000-', undefined]);
    expectInstalled(w);
  });
});

describe('names that are taken', () => {
  test.each(['vad.onnx.part', 'vad.onnx.part.json'])('an empty folder named %s is removed', async (name) => {
    const w = await setup();
    mkdirSync(join(w.dir, name), { recursive: true });
    await w.store.ensureModel('vad', w.dir, ignore);
    expectInstalled(w);
  });

  test.each(['vad.onnx.part', 'vad.onnx.part.json'])(
    'a folder with something in it named %s',
    async (name) => {
      const w = await setup();
      const kept = join(w.dir, name, 'kept.txt');
      mkdirSync(dirname(kept), { recursive: true });
      writeFileSync(kept, 'x');
      const error = await failure(w.store.ensureModel('vad', w.dir, ignore));
      expect(error).toMatchObject({ name: 'ModelError', code: 'disk' });
      expect(error.message).toContain(name);
      expect(readFileSync(kept, 'utf8')).toBe('x');
      expect(w.requests).toEqual([]);
    },
  );
});

test('a part that will be thrown away does not count as used space', async () => {
  const w = await setup();
  await interrupted(w, 100_000);
  const newer = Buffer.from(BODY).reverse();
  w.catalog.vad = singleFile(newer);
  w.assets['vad.onnx'] = { body: newer };
  const freeBytes = async () => newer.length - (existsSync(w.part) ? statSync(w.part).size : 0);
  await w.restart({ freeBytes }).ensureModel('vad', w.dir, ignore);
  expect(readFileSync(join(w.dir, 'vad', 'vad.onnx')).equals(newer)).toBe(true);
});

test('a progress callback that rejects does not stop the download', async () => {
  const w = await setup();
  const rejections: unknown[] = [];
  const hear = (e: unknown) => rejections.push(e);
  process.on('unhandledRejection', hear);
  try {
    await w.store.ensureModel('vad', w.dir, async () => {
      throw new Error('window closed');
    });
    await new Promise((done) => setTimeout(done, 20));
  } finally {
    process.off('unhandledRejection', hear);
  }
  expect(rejections).toEqual([]);
  expectInstalled(w);
});

describe('decompression', () => {
  test('stops at the pinned size of the archive', async () => {
    const w = await setup();
    w.catalog.segmentation = { ...packed(archive('good')), tarBytes: 20_479 };
    expect(await failure(w.store.ensureModel('segmentation', w.dir, ignore))).toMatchObject({
      code: 'archive',
    });
    expect(readdirSync(w.dir)).toEqual([]);
    w.catalog.segmentation = { ...packed(archive('good')), tarBytes: 20_480 };
    await w.store.ensureModel('segmentation', w.dir, ignore);
    expectWhole(w);
  });

  test('an archive without a pinned size is refused', async () => {
    const w = await setup();
    const { tarBytes: _none, ...without } = packed(archive('good'));
    w.catalog.segmentation = without;
    expect(await failure(w.store.ensureModel('segmentation', w.dir, ignore))).toMatchObject({
      code: 'archive',
    });
  });

  test('no more than one block is made beyond the limit', async () => {
    const w = await setup();
    mkdirSync(w.dir);
    const file = join(w.dir, 'wide.tar.bz2');
    writeFileSync(file, archive('wide'));
    let bytes = 0;
    const reading = (async () => {
      for await (const block of decompress(file, 250_000, new AbortController().signal))
        bytes += block.length;
    })();
    expect(await failure(reading)).toMatchObject({ code: 'archive' });
    expect(bytes).toBeGreaterThan(100_000);
    expect(bytes).toBeLessThanOrEqual(250_000);
  });

  test('lets other work run between blocks, so a cancel is heard', async () => {
    const w = await setup();
    mkdirSync(w.dir);
    const file = join(w.dir, 'wide.tar.bz2');
    writeFileSync(file, archive('wide'));
    const stop = new AbortController();
    let blocks = 0;
    const reading = (async () => {
      for await (const _block of decompress(file, Number.MAX_SAFE_INTEGER, stop.signal)) {
        if (++blocks === 1) setImmediate(() => stop.abort(new Error('heard')));
      }
    })();
    expect((await failure(reading)).message).toBe('heard');
    expect(blocks).toBeLessThan(5);
  });

  test('skipped files are read through', async () => {
    const body = archive('wide');
    const w = await setup({ demo: { body } });
    w.catalog.segmentation = { ...packed(body), tarBytes: 3_209_728 };
    await w.store.ensureModel('segmentation', w.dir, ignore);
    expectWhole(w);
  });
});

describe('slow servers', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A server whose only clock is the fake one. `waiting` says that everything it sent was taken. */
  function fakeServer(everyMs: number, bytes: number, first: number) {
    const server = { waiting: false };
    const fakeFetch = (async (_url, init) => {
      const signal = init?.signal;
      if (everyMs === 0) {
        server.waiting = true;
        return new Promise((_done, fail) => signal?.addEventListener('abort', () => fail(signal.reason)));
      }
      const body = new ReadableStream(
        {
          start(controller) {
            let next = first;
            const timer = setInterval(() => {
              server.waiting = false;
              controller.enqueue(new Uint8Array(next));
              next = bytes;
            }, everyMs);
            signal?.addEventListener('abort', () => {
              clearInterval(timer);
              controller.error(signal.reason);
            });
          },
          pull() {
            server.waiting = true;
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(body, { status: 200 });
    }) as typeof fetch;
    return { fakeFetch, server };
  }
  async function slow(everyMs: number, bytes: number, size = BODY.length, first = bytes) {
    const w = await setup();
    w.catalog.vad = singleFile(Buffer.alloc(size));
    const stop = new AbortController();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { fakeFetch, server } = fakeServer(everyMs, bytes, first);
    let code: string | undefined;
    const p = failure(
      w.restart({ fetch: fakeFetch }).ensureModel('vad', w.dir, ignore, { signal: stop.signal }),
    ).then((e) => {
      code = e.code;
    });
    // The disk is real and takes the time it takes: the fake clock stands still until it is done.
    const settled = async () => {
      while (!server.waiting && code === undefined) await new Promise((done) => setImmediate(done));
    };
    await settled();
    const pass = async (ms: number, step: number) => {
      for (let at = 0; at < ms; at += step) {
        await vi.advanceTimersByTimeAsync(Math.min(step, ms - at));
        await settled();
      }
    };
    /** Whether it happens within so many real milliseconds. */
    const within = async (ms: number, ok: () => boolean) => {
      const end = performance.now() + ms;
      while (!ok() && performance.now() < end) await new Promise((done) => setImmediate(done));
      return ok();
    };
    return { w, p, pass, within, code: () => code, stop: () => stop.abort() };
  }

  test('a trickle that never pauses is stalled, and the part is kept', async () => {
    const s = await slow(1_000, 1);
    await s.pass(299_000, 1_000);
    expect(s.code()).toBeUndefined();
    await s.pass(2_000, 1_000);
    await s.p;
    expect(s.code()).toBe('stalled');
    expect(statSync(s.w.part).size).toBeGreaterThan(290);
  });

  test('the lock is refreshed every minute, and losing it ends the download', async () => {
    const s = await slow(10_000, 20_000, 2_000_000);
    const marker = join(s.w.dir, '.vad.lock');
    const age = () => Date.now() - statSync(marker).mtimeMs;
    const old = Date.now() / 1000 - 300;
    utimesSync(marker, old, old);
    await s.pass(59_000, 1_000);
    expect(await s.within(300, () => age() < 200_000)).toBe(false);
    await s.pass(1_000, 1_000);
    expect(await s.within(10_000, () => age() < 200_000)).toBe(true);
    writeFileSync(marker, `${process.ppid} other`);
    await s.pass(60_000, 10_000);
    expect(await s.within(10_000, () => s.code() !== undefined)).toBe(true);
    expect(s.code()).toBe('busy');
    expect(readFileSync(marker, 'utf8')).toBe(`${process.ppid} other`);
  });

  test('60 s of nothing is the limit', async () => {
    const s = await slow(0, 0);
    await s.pass(59_900, 59_900);
    expect(s.code()).toBeUndefined();
    await s.pass(200, 200);
    await s.p;
    expect(s.code()).toBe('stalled');
  });

  test('less than 1 KB per second over 5 minutes is the limit', async () => {
    const s = await slow(10_000, 9_000);
    await s.pass(299_000, 5_000);
    expect(s.code()).toBeUndefined();
    await s.pass(2_000, 1_000);
    await s.p;
    expect(s.code()).toBe('stalled');
  });

  test('a good start does not pay for the next 5 minutes', async () => {
    const s = await slow(10_000, 9_000, 2_000_000, 600_000);
    await s.pass(590_000, 10_000);
    expect(s.code()).toBeUndefined();
    await s.pass(11_000, 1_000);
    await s.p;
    expect(s.code()).toBe('stalled');
  });

  test('a little more than 1 KB per second goes on', async () => {
    const s = await slow(10_000, 10_500, 2 * BODY.length);
    await s.pass(400_000, 5_000);
    expect(s.code()).toBeUndefined();
    s.stop();
    await s.p;
    expect(s.code()).toBe('cancelled');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('a model folder with more in it than the model', () => {
  test.each<[string, string, (path: string) => void]>([
    ['a file', '.DS_Store', (path) => writeFileSync(path, 'x')],
    ['a folder', 'more', (path) => mkdirSync(join(path, 'deep'), { recursive: true })],
    ['a link', 'linked', (path) => symlinkSync(join(path, '..', '..', '..', 'outside'), path, 'junction')],
  ])('%s is ignored and stays, also in the same run', async (_what, name, add) => {
    const w = await installed();
    const { file } = outside(w);
    const path = join(w.dir, 'segmentation', name);
    add(path);
    for (const store of [w.store, w.restart()]) {
      await store.ensureModel('segmentation', w.dir, ignore);
      expect(readdirSync(dirname(path)).sort()).toEqual([name, 'encoder.onnx', 'tokens.txt'].sort());
    }
    expect(w.requests).toEqual([]);
    expect(readFileSync(file, 'utf8')).toBe('precious');
  });

  test('the files of the model are still checked, and a damaged folder is replaced as a whole', async () => {
    const w = await installed();
    writeFileSync(join(w.dir, 'segmentation', 'extra.txt'), 'x');
    writeFileSync(tokens(w), sameSize);
    await w.restart().ensureModel('segmentation', w.dir, ignore);
    expectWhole(w);
  });
});

test('a disk quota that is used up counts as a full disk', async () => {
  const w = await setup({
    options: {
      rename: async () => {
        throw Object.assign(new Error('x'), { code: 'EDQUOT', syscall: 'rename' });
      },
    },
  });
  expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'no-space' });
});

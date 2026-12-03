import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { hashFile, readChunks } from '../../../src/stt/hash.ts';
import { ENCODER } from './archives.ts';
import { hooks } from './racesHooks.ts';
import { expectUntouched, outside, putLink, windows } from './racesSweeps.ts';
import { BODY, cleanUp, expectInstalled, failure, ignore, setup, type World } from './world.ts';

vi.mock('node:fs/promises', async (load) => {
  const { wrapFsPromises } = await import('./racesHooks.ts');
  return wrapFsPromises(await load<Record<string, (...args: unknown[]) => Promise<unknown>>>());
});
afterEach(() => {
  hooks.after = undefined;
  hooks.answer = undefined;
});

describe('what is answered is what was verified', () => {
  test('a path through a link and up again leads where the system says, not where it is spelled', async () => {
    const w = await setup();
    const far = join(w.dir, '..', 'far');
    mkdirSync(join(far, 'inside'), { recursive: true });
    const link = join(w.dir, '..', 'link');
    symlinkSync(join(far, 'inside'), link, 'junction');
    const answer = await w.store.ensureModel('vad', `${link}/../models`, ignore);
    // Windows takes the two parts away before it looks at the disk.
    expect(answer).toBe(join(windows ? w.dir : join(far, 'models'), 'vad'));
    expect(readFileSync(join(answer, 'vad.onnx')).equals(BODY)).toBe(true);
  });

  test('a relative folder is the one it was when the call was made', async () => {
    const w = await setup();
    const before = process.cwd();
    const [one, two] = ['one', 'two'].map((n) => join(w.dir, '..', n)) as [string, string];
    for (const d of [one, two]) mkdirSync(d);
    try {
      process.chdir(one);
      const call = w.store.ensureModel('vad', 'models', ignore);
      process.chdir(two);
      const answer = await call;
      expect(answer).toBe(join(one, 'models', 'vad'));
      expect(readFileSync(join(answer, 'vad.onnx')).equals(BODY)).toBe(true);
      expect(readdirSync(two)).toEqual([]);
    } finally {
      process.chdir(before);
    }
  });

  test('an alias pointed elsewhere in the middle changes nothing', async () => {
    const w = await setup();
    mkdirSync(w.dir);
    const alias = join(w.dir, '..', 'alias');
    symlinkSync(w.dir, alias, 'junction');
    const elsewhere = join(w.dir, '..', 'elsewhere');
    mkdirSync(join(elsewhere, 'vad'), { recursive: true });
    writeFileSync(join(elsewhere, 'vad', 'vad.onnx'), Buffer.alloc(BODY.length));
    let done = false;
    const answer = await w.store.ensureModel('vad', alias, () => {
      if (done) return;
      done = true;
      unlinkSync(alias);
      symlinkSync(elsewhere, alias, 'junction');
    });
    expect(done).toBe(true);
    expect(answer).toBe(join(w.dir, 'vad'));
    expect(readFileSync(join(answer, 'vad.onnx')).equals(BODY)).toBe(true);
    expect(await w.store.ensureModel('vad', alias, ignore)).toBe(join(elsewhere, 'vad'));
    expect(readFileSync(join(elsewhere, 'vad', 'vad.onnx')).equals(BODY)).toBe(true);
  });

  const unverified = (w: World) => {
    renameSync(join(w.dir, 'vad'), join(w.dir, '..', `away-${Math.random()}`));
    mkdirSync(join(w.dir, 'vad'));
    writeFileSync(join(w.dir, 'vad', 'vad.onnx'), Buffer.alloc(BODY.length));
  };

  test('another folder of the same size in its place is verified again, in the same run', async () => {
    const w = await setup();
    await w.store.ensureModel('vad', w.dir, ignore);
    unverified(w);
    await w.store.ensureModel('vad', w.dir, ignore);
    expectInstalled(w);
  });

  test('a folder replaced while it is hashed is not what was verified', async () => {
    const w = await setup();
    await w.store.ensureModel('vad', w.dir, ignore);
    let swaps = 0;
    // After the file was closed: Windows does not let a folder go while a file in it is open.
    hooks.answer = (call, path, answer) => {
      if (call !== 'open' || path !== join(w.dir, 'vad', 'vad.onnx')) return answer;
      const handle = answer as { close(): Promise<void> };
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        if (swaps++ === 0) unverified(w);
      };
      return handle;
    };
    await w.restart().ensureModel('vad', w.dir, ignore);
    expect(swaps).toBeGreaterThan(0);
    expectInstalled(w);
  });

  test('another folder in place of the new one is not filled any further', async () => {
    const w = await setup();
    const fresh = join(w.dir, '.segmentation.new');
    let swaps = 0;
    let looks = 0;
    hooks.after = (call, path) => {
      // The second look at the new folder is the one before the first file is made in it.
      if (call !== 'lstat' || path !== fresh || !existsSync(fresh) || ++looks !== 2) return;
      swaps++;
      renameSync(fresh, join(w.dir, '..', 'away'));
      mkdirSync(fresh);
    };
    expect(await failure(w.store.ensureModel('segmentation', w.dir, ignore))).toMatchObject({ code: 'disk' });
    expect(swaps).toBe(1);
    expect(existsSync(join(w.dir, 'segmentation'))).toBe(false);
  });

  test('a folder replaced after the last look of the work is verified once more', async () => {
    const w = await setup();
    await w.store.ensureModel('vad', w.dir, ignore);
    let swaps = 0;
    // The last call of a known model is the size of its file.
    hooks.after = (call, path) => {
      if (call === 'lstat' && path === join(w.dir, 'vad', 'vad.onnx') && swaps++ === 0) unverified(w);
    };
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(swaps).toBeGreaterThan(1);
    expectInstalled(w);
  });

  test('a folder that keeps being replaced is an error, not an answer', async () => {
    const w = await setup();
    await w.store.ensureModel('vad', w.dir, ignore);
    hooks.after = (call, path) => {
      if (call === 'lstat' && path === join(w.dir, 'vad', 'vad.onnx') && existsSync(join(w.dir, 'vad')))
        unverified(w);
    };
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ name: 'ModelError' });
  });
});

describe('a model folder on another disk', () => {
  test.each(['complete', 'damaged'])('is a disk error when it is %s, and stays', async (state) => {
    const w = await setup();
    await w.store.ensureModel('vad', w.dir, ignore);
    const file = join(w.dir, 'vad', 'vad.onnx');
    if (state === 'damaged') writeFileSync(file, 'damaged');
    const size = statSync(file).size;
    w.requests.length = 0;
    hooks.answer = (call, path, answer) => {
      if (call !== 'lstat' || path !== join(w.dir, 'vad')) return answer;
      const found = answer as { dev: bigint };
      return Object.assign(Object.create(Object.getPrototypeOf(found)), found, { dev: found.dev + 1n });
    };
    expect(await failure(w.restart().ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'disk' });
    expect(statSync(file).size).toBe(size);
    expect(w.requests).toEqual([]);
  });

  test('a folder on another disk inside a damaged model folder is left alone', async () => {
    const w = await setup();
    const deep = join(w.dir, 'vad', 'mounted');
    mkdirSync(deep, { recursive: true });
    writeFileSync(join(deep, 'kept.txt'), 'x');
    hooks.answer = (call, path, answer) => {
      if (call !== 'lstat' || !path.endsWith('mounted')) return answer;
      const found = answer as { dev: bigint };
      return Object.assign(Object.create(Object.getPrototypeOf(found)), found, { dev: found.dev + 1n });
    };
    await w.store.ensureModel('vad', w.dir, ignore);
    expect(readFileSync(join(w.dir, 'vad', 'vad.onnx')).equals(BODY)).toBe(true);
    const aside = readdirSync(w.dir).filter((n) => n !== 'vad');
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(w.dir, aside[0] ?? '', 'mounted', 'kept.txt'), 'utf8')).toBe('x');
  });
});

describe('a file put in the way between two steps', () => {
  test('a note that appears after the old one was removed is not written to', async () => {
    const w = await setup();
    const target = outside(w);
    hooks.after = (call, path) => {
      if (call === 'open' && path === w.part && !existsSync(`${w.part}.json`)) {
        linkSync(join(target, 'precious.txt'), `${w.part}.json`);
      }
    };
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'disk' });
    expectUntouched(target, 'note');
  });

  test('a single file changed after the download was checked is not installed', async () => {
    const w = await setup();
    hooks.after = (call, path) => {
      if (call === 'link' && path.endsWith('vad.onnx')) writeFileSync(path, Buffer.alloc(BODY.length));
    };
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'checksum' });
    expect(readdirSync(w.dir)).toEqual([]);
  });

  test('a single file is copied where the disk has no hard links', async () => {
    const w = await setup();
    hooks.after = (call, path) => {
      if (call !== 'link') return;
      rmSync(path);
      throw Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP', syscall: 'link' });
    };
    await w.store.ensureModel('vad', w.dir, ignore);
    expectInstalled(w);
  });
});

describe('a link put at a leftover of another run', () => {
  test('at any moment of the cleaning never costs a file behind it', async () => {
    const name = '.vad.old-0b7e6a52-6d0e-4a7c-9f0d-0123456789ab';
    let at = 0;
    let placed = 0;
    for (let last = false; !last; at++) {
      const w = await setup();
      mkdirSync(join(w.dir, name, 'deep'), { recursive: true });
      writeFileSync(join(w.dir, name, 'vad.onnx'), 'old');
      const target = outside(w);
      let calls = 0;
      hooks.after = () => {
        if (calls++ !== at || !existsSync(join(w.dir, name))) return;
        putLink(join(w.dir, name), target);
        placed++;
      };
      await w.store.ensureModel('vad', w.dir, ignore);
      hooks.after = undefined;
      last = calls <= at;
      expectUntouched(target, `after call ${at}`);
      await cleanUp();
    }
    expect(placed).toBeGreaterThan(20);
  }, 120_000);
});

describe('a disk without hard links', () => {
  const noLinks = (call: string, path: string) => {
    if (call !== 'link') return;
    rmSync(path, { force: true });
    throw Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP', syscall: 'link' });
  };

  test('a link put at the new folder at any moment never gets a file, nor costs one', async () => {
    for (const kind of ['full', 'empty']) {
      let at = 0;
      let placed = 0;
      for (let last = false; !last; at++) {
        const w = await setup();
        mkdirSync(w.dir);
        const target = kind === 'full' ? outside(w) : join(w.dir, '..', 'empty');
        mkdirSync(target, { recursive: true });
        let calls = 0;
        hooks.after = (call, path) => {
          noLinks(call, path);
          if (calls++ !== at) return;
          try {
            putLink(join(w.dir, '.vad.new'), target);
            placed++;
          } catch (error) {
            const { code } = error as NodeJS.ErrnoException;
            if (!windows || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) throw error;
          }
        };
        await w.store.ensureModel('vad', w.dir, ignore).catch((e: Error) => {
          expect(e.name, `after call ${at}: ${e.message}`).toBe('ModelError');
        });
        hooks.after = undefined;
        last = calls <= at;
        if (kind === 'full') expectUntouched(target, `after call ${at}`);
        else expect(readdirSync(target), `after call ${at}`).toEqual([]);
        await cleanUp();
      }
      expect(placed).toBeGreaterThan(10);
    }
  }, 120_000);

  test('cancel during the copy leaves the part and no half folder', async () => {
    const w = await setup();
    const stop = new AbortController();
    hooks.after = (call, path) => {
      noLinks(call, path);
      if (call === 'open' && path === join(w.dir, '.vad.new', 'vad.onnx')) stop.abort();
    };
    const call = w.store.ensureModel('vad', w.dir, ignore, { signal: stop.signal });
    expect(await failure(call)).toMatchObject({ code: 'cancelled' });
    expect(readdirSync(w.dir).sort()).toEqual(['vad.onnx.part', 'vad.onnx.part.json']);
  });
});

describe('a holder that cannot read its own lock', () => {
  /** Windows answers like this while a virus scanner looks at the file. */
  const refuse = (w: World, times: number) => {
    let left = times;
    hooks.answer = async (call, path, answer) => {
      if (call !== 'open' || path !== join(w.dir, '.vad.lock') || left-- <= 0) return answer;
      await (answer as { close(): Promise<void> }).close();
      throw Object.assign(new Error('EPERM'), { code: 'EPERM', syscall: 'open' });
    };
  };

  test.each([1, 2])('%i times goes on', async (times) => {
    const w = await setup();
    refuse(w, times);
    await w.store.ensureModel('vad', w.dir, ignore);
    expectInstalled(w);
  });

  test('again and again has lost it', async () => {
    const w = await setup();
    refuse(w, 1000);
    expect(await failure(w.store.ensureModel('vad', w.dir, ignore))).toMatchObject({ code: 'busy' });
    expect(existsSync(join(w.dir, 'vad'))).toBe(false);
  });
});

test.skipIf(windows)('reading a file never follows a link', async () => {
  const w = await setup();
  const target = outside(w);
  const link = join(target, '..', 'link.txt');
  symlinkSync(join(target, 'precious.txt'), link);
  const { signal } = new AbortController();
  await expect(hashFile(link, signal)).rejects.toMatchObject({ code: 'ELOOP' });
  await expect(readChunks(link, signal).next()).rejects.toMatchObject({ code: 'ELOOP' });
  await expect(hashFile(join(target, 'precious.txt'), signal)).resolves.toBeDefined();
});

describe('what a damaged folder leaves', () => {
  test('is moved to a private name and removed, and a leftover of that kind is removed later', async () => {
    const w = await setup();
    mkdirSync(join(w.dir, 'segmentation', 'deep'), { recursive: true });
    writeFileSync(join(w.dir, 'segmentation', 'deep', 'more.txt'), 'x');
    const left = join(w.dir, '.segmentation.old-0b7e6a52-6d0e-4a7c-9f0d-0123456789ab');
    mkdirSync(left);
    writeFileSync(join(left, 'tokens.txt'), 'x');
    // Of a leftover that is a link, only the link goes.
    const target = outside(w);
    symlinkSync(target, join(w.dir, '.segmentation.old-1b7e6a52-6d0e-4a7c-9f0d-0123456789ab'), 'junction');
    const other = join(w.dir, '.segmentation.old-notes');
    mkdirSync(other);
    const moved: string[] = [];
    hooks.after = (call, path) => {
      if (call === 'rename') moved.push(path);
    };
    await w.store.ensureModel('segmentation', w.dir, ignore);
    expect(moved.some((p) => /\.segmentation\.old-[0-9a-f-]{36}$/.test(p))).toBe(true);
    expect(readdirSync(w.dir).sort()).toEqual(['.segmentation.old-notes', 'segmentation']);
    expectUntouched(target, 'leftover');
    expect(moved.filter((p) => p === left)).toEqual([]);
    expect(readFileSync(join(w.dir, 'segmentation', 'encoder.onnx'), 'utf8')).toBe(ENCODER);
  });
});

test('the archive is not touched by a link at the new folder, and the next call uses it', async () => {
  const w = await setup();
  const target = outside(w);
  const fresh = join(w.dir, '.segmentation.new');
  hooks.after = (call, path) => {
    if (call === 'mkdir' && path === fresh) putLink(fresh, target);
  };
  expect(await failure(w.store.ensureModel('segmentation', w.dir, ignore))).toMatchObject({ code: 'disk' });
  hooks.after = undefined;
  expectUntouched(target, 'new');
  w.requests.length = 0;
  await w.store.ensureModel('segmentation', w.dir, ignore);
  expect(w.requests).toEqual([]);
  expect(realpathSync.native(join(w.dir, 'segmentation'))).toBe(join(w.dir, 'segmentation'));
});

import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { serializeMeeting } from '../../../../src/core/meetingFile/format.ts';
import { buildIndex, type IndexOptions } from '../../../../src/core/meetingFile/index.ts';
import { createIndexKeeper, INDEX_MAX_AGE_MS } from '../../../../src/core/meetingFile/indexKeeper.ts';
import type { MeetingIndex } from '../../../../src/shared/types.ts';
import { sized } from '../../seeds.ts';
import { FRONT } from './samples.ts';

let root: string;
let folder: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'anotacai-keeper-'));
  folder = join(root, 'meetings');
  mkdirSync(folder);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const put = (name: string, id: string, start = FRONT.start): string => {
  const path = join(folder, name);
  writeFileSync(path, serializeMeeting({ ...FRONT, id, title: `Meeting ${id}`, start }, {}));
  return path;
};

/** buildIndex, counting its calls. */
function counted() {
  const calls: string[] = [];
  const build = (dir: string): Promise<MeetingIndex> => {
    calls.push(dir);
    return buildIndex(dir);
  };
  return { calls, build };
}

test('the index is built once and held while nothing changed', async () => {
  put('a.md', 'a');
  let now = 0;
  const { calls, build } = counted();
  const keeper = createIndexKeeper({ build, now: () => now });
  expect((await keeper.get(folder)).meetings.map((m) => m.id)).toEqual(['a']);
  now += INDEX_MAX_AGE_MS - 1;
  await keeper.get(folder);
  await keeper.get(folder);
  expect(calls).toEqual([folder]);
});

test('a finished meeting file is in the next index', async () => {
  put('a.md', 'a', '2026-11-23T10:00:00-03:00');
  const { calls, build } = counted();
  const keeper = createIndexKeeper({ build, now: () => 0 });
  await keeper.get(folder);
  put('b.md', 'b', '2026-11-24T10:00:00-03:00');
  keeper.changed();
  expect((await keeper.get(folder)).meetings.map((m) => m.id)).toEqual(['b', 'a']);
  expect(calls).toHaveLength(2);
});

test('an index older than its age is built again, so edits by hand are seen', async () => {
  put('a.md', 'a');
  let now = 0;
  const { calls, build } = counted();
  const keeper = createIndexKeeper({ build, now: () => now });
  await keeper.get(folder);
  now += INDEX_MAX_AGE_MS;
  await keeper.get(folder);
  expect(calls).toHaveLength(2);
});

test('a clock set back does not keep an old index for ever', async () => {
  put('a.md', 'a');
  let now = 10 * INDEX_MAX_AGE_MS;
  const { calls, build } = counted();
  const keeper = createIndexKeeper({ build, now: () => now });
  await keeper.get(folder);
  now = 0;
  await keeper.get(folder);
  expect(calls).toHaveLength(2);
});

test('another folder is another index', async () => {
  put('a.md', 'a');
  const other = join(root, 'other');
  mkdirSync(other);
  const { calls, build } = counted();
  const keeper = createIndexKeeper({ build, now: () => 0 });
  await keeper.get(folder);
  expect((await keeper.get(other)).meetings).toEqual([]);
  expect(calls).toEqual([folder, other]);
});

test('calls at the same time share one build', async () => {
  put('a.md', 'a');
  const { calls, build } = counted();
  const keeper = createIndexKeeper({ build, now: () => 0 });
  const [one, two] = await Promise.all([keeper.get(folder), keeper.get(folder)]);
  expect(one).toEqual(two);
  expect(calls).toHaveLength(1);
});

test('a change during a build is not lost: the next call builds again', async () => {
  put('a.md', 'a');
  const { calls, build } = counted();
  const keeper = createIndexKeeper({ build, now: () => 0 });
  const first = keeper.get(folder);
  keeper.changed();
  await first;
  await keeper.get(folder);
  expect(calls).toHaveLength(2);
});

test('a build that fails is not held', async () => {
  let fail = true;
  const keeper = createIndexKeeper({
    build: async (dir) => {
      if (fail) throw new Error('disk');
      return buildIndex(dir);
    },
    now: () => 0,
  });
  await expect(keeper.get(folder)).rejects.toThrow('disk');
  fail = false;
  expect((await keeper.get(folder)).meetings).toEqual([]);
});

// Measured on the build Mac, 2026-11-26: a first build 811 ms, a later one 51 ms. The bound is loose for loaded machines.
// 2,000 with ANOTACAI_SEEDS set; fewer by default, so a loaded machine stays under 10 s.
const FILES = sized(2000, 500);
test(`${FILES} meeting files: a first build, and a later one that reads only what changed`, async () => {
  for (let i = 0; i < FILES; i++) put(`2026-11-${String((i % 28) + 1).padStart(2, '0')} m${i}.md`, `m${i}`);
  let opened = 0;
  const options: IndexOptions = {
    openFile: async (path, flags) => {
      opened++;
      const { open } = await import('node:fs/promises');
      return open(path, flags);
    },
  };
  const t0 = performance.now();
  const first = await buildIndex(folder, options);
  const cold = performance.now() - t0;
  expect(first.meetings).toHaveLength(FILES);
  expect(opened).toBe(FILES);

  const changed = join(folder, '2026-11-01 m0.md');
  utimesSync(changed, new Date(2026, 10, 2), new Date(2026, 10, 2));
  opened = 0;
  const t1 = performance.now();
  const again = await buildIndex(folder, options);
  const warm = performance.now() - t1;
  expect(again.meetings).toHaveLength(FILES);
  expect(opened).toBe(1);
  console.info(`index of ${FILES} files: first ${Math.round(cold)} ms, again ${Math.round(warm)} ms`);
  expect(warm).toBeLessThan(2000); // measured 51 ms, first build 811 ms
}, 10_000);

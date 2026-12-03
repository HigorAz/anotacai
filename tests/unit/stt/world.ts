import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect } from 'vitest';
import { MODELS, type Model, type ModelId } from '../../../src/core/models/catalog.ts';
import { realDisk } from '../../../src/core/recording/disk.ts';
import { createModelStore, type ModelStoreOptions } from '../../../src/stt/models.ts';
import { FULL_SIZE } from '../seeds.ts';
import { archive, ENCODER, TOKENS } from './archives.ts';
import { type Asset, releaseServer } from './server.ts';

// The code under test flushes every file it writes to the disk (datasync, and fsync for the lock), which on a Mac
// costs milliseconds each and is most of the time of the sweeps over every moment of a repair. No test looks at the
// flush, so by default it is left out. With ANOTACAI_SEEDS set the real one runs.
if (!FULL_SIZE) {
  const probe = await open(fileURLToPath(import.meta.url));
  Object.getPrototypeOf(probe).datasync = async () => {};
  realDisk.fsync = () => {};
  await probe.close();
}

export const sha = (b: string | Buffer) => createHash('sha256').update(b).digest('hex');
const RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/test';
export const BODY = randomBytes(300_000);

export const singleFile = (body: Buffer): Model => ({
  url: `${RELEASE}/vad.onnx`,
  bytes: body.length,
  sha256: sha(body),
  files: [{ name: 'vad.onnx', bytes: body.length, sha256: sha(body) }],
});
export const packed = (body: Buffer): Model => ({
  url: `${RELEASE}/demo-model.tar.bz2`,
  bytes: body.length,
  sha256: sha(body),
  folder: 'demo-model',
  tarBytes: 100_000,
  files: [
    { name: 'encoder.onnx', bytes: ENCODER.length, sha256: sha(ENCODER) },
    { name: 'tokens.txt', bytes: TOKENS.length, sha256: sha(TOKENS) },
  ],
});

const cleanups: (() => unknown)[] = [];
/** Runs after each test; a test that makes many worlds calls it itself. */
export async function cleanUp() {
  for (const c of cleanups.splice(0).reverse()) await c();
}
afterEach(cleanUp);

export type Setup = { vad?: Partial<Asset>; demo?: Partial<Asset>; options?: ModelStoreOptions };

/** A fake release with one file (`vad`) and one archive (`segmentation`), an empty folder, and a fresh store. */
export async function setup({ vad, demo, options }: Setup = {}) {
  const assets: Record<string, Asset> = {
    'vad.onnx': { body: BODY, ...vad },
    'demo-model.tar.bz2': { body: archive('good'), ...demo },
  };
  const server = await releaseServer(assets);
  cleanups.push(() => server.close());
  // The code under test works on the real path and answers with it. The temporary folder can be another spelling
  // of that: a short 8.3 name on Windows, a link on macOS. Only the native call takes short names away too.
  const spelled = mkdtempSync(join(tmpdir(), 'anotacai-models-'));
  const root = realpathSync.native(spelled);
  cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const dir = join(root, 'models');
  const catalog: Record<ModelId, Model> = {
    ...MODELS,
    vad: singleFile(BODY),
    segmentation: packed(archive('good')),
  };
  /** A store as it is after the app starts again: it remembers nothing. */
  const restart = (more: ModelStoreOptions = {}) =>
    createModelStore({ catalog, fetch: server.fetch, retryMs: 1, ...options, ...more });
  return {
    ...server,
    spelled: join(spelled, 'models'),
    assets,
    catalog,
    dir,
    restart,
    store: restart(),
    part: join(dir, 'vad.onnx.part'),
  };
}
export type World = Awaited<ReturnType<typeof setup>>;

export const ignore = () => {};
export const failure = async (p: Promise<unknown>) => {
  const error: unknown = await p.then(
    () => new Error('it did not fail'),
    (e) => e,
  );
  return error as Error & { code?: string };
};
export const expectInstalled = (w: World) => {
  expect(readFileSync(join(w.dir, 'vad', 'vad.onnx')).equals(BODY)).toBe(true);
  expect(readdirSync(w.dir)).toEqual(['vad']);
};
/** Leaves the first `bytes` of the file behind, the way a lost connection does. */
export async function interrupted(w: World, bytes: number, vad: Partial<Asset> = {}) {
  w.assets['vad.onnx'] = { body: BODY, ...vad, hangAfter: bytes };
  const error = failure(w.store.ensureModel('vad', w.dir, ignore));
  await eventually(() => existsSync(w.part) && readFileSync(w.part).length === bytes);
  w.cut();
  expect(await error).toMatchObject({ name: 'ModelError', code: 'network' });
  expect(readFileSync(w.part).length).toBe(bytes);
  w.assets['vad.onnx'] = { body: BODY, ...vad };
  w.requests.length = 0;
}
export const eventually = (ok: () => boolean) => expect.poll(ok, { timeout: 5000, interval: 5 }).toBe(true);

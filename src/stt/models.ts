import { randomUUID } from 'node:crypto';
import { link, mkdir, readdir, realpath, rename, stat, statfs } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { MODELS, type Model, type ModelId, modelDir } from '../core/models/catalog.ts';
import { ModelError, type ModelErrorCode } from '../core/models/errors.ts';
import { folderKey } from '../core/models/key.ts';
import { throttle } from '../core/models/throttle.ts';
import { DiskWriteError } from '../core/recording/disk.ts';
import { SinkBusyError } from '../core/recording/lock.ts';
import { download, preparePart, removePart } from './download.ts';
import { type Identity, look, removeTree, same, unlinkIfThere, unlinkOwn } from './folders.ts';
import { hashFile, readChunks } from './hash.ts';
import { lockModel, type ModelLock } from './modelLock.ts';
import { createGuarded, unpack } from './unpack.ts';

export { MODEL_IDS, type ModelId, modelPaths } from '../core/models/catalog.ts';
export { ModelError, type ModelErrorCode } from '../core/models/errors.ts';

export type ModelProgress = {
  id: ModelId;
  phase: 'verify' | 'download' | 'unpack';
  done: number; // bytes of this phase
  total: number;
};
export type EnsureModelOptions = { signal?: AbortSignal };
export type ModelStoreOptions = {
  catalog?: Record<ModelId, Model>;
  fetch?: typeof fetch;
  freeBytes?: (dir: string) => Promise<number>;
  rename?: (from: string, to: string) => Promise<void>;
  now?: () => number;
  stallMs?: number;
  floorMs?: number;
  retryMs?: number;
};

type Report = (phase: ModelProgress['phase'], done: number, total: number) => void;
type Caller = { onProgress: (p: ModelProgress) => void };
type Place = { id: ModelId; root: string; dev: bigint; key: string };
type Job = { callers: Set<Caller>; controller: AbortController; result: Promise<void> };

const PROGRESS_MS = 100;
const BUSY_TRIES = 10;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** The errors after which the download itself is worth nothing. */
const WRONG_DOWNLOAD = new Set<ModelErrorCode>(['checksum', 'size', 'archive']);

const cancelled = () => new ModelError('cancelled', 'The model download was cancelled.');
const total = (files: { bytes: number }[]) => files.reduce((sum, f) => sum + f.bytes, 0);

async function diskSpace(dir: string): Promise<number> {
  const { bavail, bsize } = await statfs(dir);
  return bavail * bsize;
}

function typed(error: unknown): unknown {
  if (error instanceof ModelError) return error;
  if (error instanceof SinkBusyError) {
    const message = 'Another copy of Anotaçaí is already installing this model.';
    return new ModelError('busy', message, { cause: error });
  }
  const { code, syscall } = error as NodeJS.ErrnoException;
  if (code === 'ENOSPC' || code === 'EDQUOT') {
    return new ModelError('no-space', 'The disk is full.', { cause: error });
  }
  if (error instanceof DiskWriteError || (code !== undefined && syscall !== undefined)) {
    return new ModelError('disk', `A model file could not be used (${code}).`, { cause: error });
  }
  return error;
}

/** Where a folder is, read once: the path may mean something else a moment later. */
async function settle(id: ModelId, dir: string): Promise<Place> {
  // Not resolve(): it takes `link/..` away before the system can follow the link.
  const path = process.platform === 'win32' || isAbsolute(dir) ? dir : `${process.cwd()}${sep}${dir}`;
  const whole = process.platform === 'win32' ? resolve(path) : path;
  try {
    await mkdir(whole, { recursive: true });
    const root = await realpath(whole);
    const found = await stat(root, { bigint: true });
    return { id, root, dev: found.dev, key: folderKey(root, id, found, process.platform) };
  } catch (error) {
    throw typed(error);
  }
}

/** Keeps track of what was verified and what is being downloaded. The app needs one, `ensureModel` below. */
export function createModelStore(options: ModelStoreOptions = {}) {
  const catalog = options.catalog ?? MODELS;
  const freeBytes = options.freeBytes ?? diskSpace;
  const renameOnce = options.rename ?? rename;
  const now = options.now ?? (() => performance.now());
  const retryMs = options.retryMs ?? 200;
  const jobs = new Map<string, Job>();
  const verified = new Map<string, Identity>(); // the folder that was hashed

  // Windows refuses to move or remove what a virus scanner is still reading.
  async function patient<T>(action: () => Promise<T>): Promise<T> {
    for (let tries = 1; ; tries++) {
      try {
        return await action();
      } catch (error) {
        const busy = ['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '');
        if (!busy || tries >= BUSY_TRIES) throw error;
        await delay(retryMs);
      }
    }
  }
  const move = (from: string, to: string) => patient(() => renameOnce(from, to));

  /**
   * The folder holds the files of the model with their sizes. No link counts as a file. Anything else in it does
   * no harm, because modelPaths names each file that is loaded.
   */
  async function sizesMatch(model: Model, folder: string): Promise<boolean> {
    if (!(await look(folder))?.isDirectory()) return false;
    for (const f of model.files) {
      const found = await look(join(folder, f.name));
      if (!found?.isFile() || found.size !== BigInt(f.bytes)) return false;
    }
    return true;
  }

  async function hashesMatch(model: Model, folder: string, signal: AbortSignal, report: Report) {
    const all = total(model.files);
    let done = 0;
    for (const f of model.files) {
      const hash = await hashFile(join(folder, f.name), signal, (count) => {
        done += count;
        report('verify', done, all);
      });
      if (hash.digest('hex') !== f.sha256) return false;
    }
    return true;
  }

  /** Which folder was verified, or undefined when it is not complete. */
  async function intact(model: Model, folder: string, signal: AbortSignal, report: Report) {
    const found = await look(folder);
    const whole = (await sizesMatch(model, folder)) && (await hashesMatch(model, folder, signal, report));
    return whole ? found : undefined; // whoever uses this compares it with what is there by then
  }

  const names = ({ id, root }: Place) => ({
    folder: modelDir(id, root),
    fresh: join(root, `.${id}.new`),
    part: join(root, `${basename(new URL(catalog[id].url).pathname)}.part`),
  });
  const privateName = ({ id, root }: Place) => join(root, `.${id}.old-${randomUUID()}`);

  async function removePrivate({ dev }: Place, path: string): Promise<void> {
    await removeTree(path, dev, patient);
  }

  /** A folder is first moved to a name nobody else knows, so nothing is ever removed by way of a shared name. */
  async function discard(place: Place, path: string): Promise<void> {
    const found = await look(path);
    if (!found) return;
    if (!found.isDirectory()) return patient(() => unlinkIfThere(path));
    const aside = privateName(place);
    await move(path, aside);
    await removePrivate(place, aside);
  }

  /** What is still open somewhere is cleared another time. */
  async function tidy(place: Place): Promise<void> {
    const { id, root } = place;
    const { fresh, part } = names(place);
    const left = (await readdir(root)).filter(
      (name) => name.startsWith(`.${id}.old-`) && UUID.test(name.slice(`.${id}.old-`.length)),
    );
    await Promise.allSettled([
      discard(place, fresh),
      discard(place, join(root, `.${id}.old`)),
      removePart(part),
      ...left.map((name) => discard(place, join(root, name))),
    ]);
  }

  // The folder of a model is never on another disk: moving it aside would not be one step.
  async function refuseMount({ id, root, dev }: Place): Promise<void> {
    const found = await look(modelDir(id, root));
    if (found?.isDirectory() && found.dev !== dev) {
      throw new ModelError('disk', 'The model folder is on another disk.');
    }
  }

  async function install(place: Place, signal: AbortSignal, report: Report, lock: ModelLock) {
    const model = catalog[place.id];
    const { folder, fresh, part } = names(place);
    await discard(place, fresh);
    // Another process may have installed it a moment ago.
    const there = await intact(model, folder, signal, report);
    if (there) {
      await tidy(place);
      return there;
    }
    const state = await preparePart(part, model);
    const needed = model.bytes - state.bytes + (model.folder === undefined ? 0 : total(model.files));
    if ((await freeBytes(place.root)) < needed) {
      const mb = Math.ceil(needed / 1e6);
      throw new ModelError('no-space', `The model needs ${mb} MB of free disk space.`);
    }
    await download(model, part, state, {
      fetch: options.fetch ?? fetch,
      stallMs: options.stallMs ?? 60_000,
      floorMs: options.floorMs ?? 300_000,
      signal,
      onBytes: (done) => report('download', done, model.bytes),
    });
    const changed = () => new ModelError('checksum', 'The model files changed while they were installed.');
    try {
      await mkdir(fresh);
      const made = await look(fresh);
      const guard = async () => {
        const found = await look(fresh);
        if (found?.isDirectory() && same(made, found)) return;
        throw new ModelError('disk', 'The new model folder was replaced while it was being filled.');
      };
      await guard();
      await fill(model, part, fresh, signal, report, guard);
      // What is answered is what was hashed here, not what was hashed on its way to the disk.
      if (!(await intact(model, fresh, signal, report))) throw changed();
      await lock.check();
      await guard();
      await swap(fresh, folder, privateName(place));
      if (!(await sizesMatch(model, folder))) throw changed(); // that it is this folder is checked before the answer
      await tidy(place);
      return made;
    } catch (error) {
      // Once the lock is lost, what is there belongs to another process.
      if (!lock.signal.aborted) {
        if (error instanceof ModelError && WRONG_DOWNLOAD.has(error.code)) await removePart(part);
        await discard(place, fresh).catch(() => {});
      }
      throw error;
    }
  }

  /** Makes the files of the model in the new folder. The part stays until the model is in place. */
  async function fill(
    model: Model,
    part: string,
    fresh: string,
    signal: AbortSignal,
    report: Report,
    guard: () => Promise<void>,
  ): Promise<void> {
    const [file] = model.files;
    if (model.folder === undefined && file) return giveName(part, join(fresh, file.name), signal, guard);
    const all = total(model.files);
    let done = 0;
    await unpack(model, part, fresh, signal, guard, (count) => {
      done += count;
      report('unpack', done, all);
    });
  }

  /** A second name for the part, which no file can already have; a copy where the disk has no second names. */
  async function giveName(
    part: string,
    path: string,
    signal: AbortSignal,
    guard: () => Promise<void>,
  ): Promise<void> {
    try {
      await link(part, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error;
      return copyFile(part, path, signal, guard);
    }
    try {
      await guard();
    } catch (error) {
      const own = await look(part);
      if (own) await unlinkOwn(path, own);
      throw error;
    }
  }

  /** What was made is known by its open file, never by its name. */
  async function copyFile(part: string, path: string, signal: AbortSignal, guard: () => Promise<void>) {
    const file = await createGuarded(path, guard);
    try {
      for await (const chunk of readChunks(part, signal)) await file.appendFile(chunk);
      await file.datasync();
    } finally {
      await file.close();
    }
  }

  /** What was there before gets the name `aside`. */
  async function swap(fresh: string, folder: string, aside: string): Promise<void> {
    const replaces = (await look(folder)) !== undefined;
    if (replaces) await move(folder, aside);
    try {
      await move(fresh, folder);
    } catch (error) {
      if (replaces) await move(aside, folder);
      throw error;
    }
  }

  async function locked<T>(place: Place, work: (lock: ModelLock) => Promise<T>): Promise<T> {
    const lock = await lockModel(join(place.root, `.${place.id}`), `model ${place.key}`);
    try {
      return await work(lock);
    } finally {
      lock.release();
    }
  }

  function start(place: Place): Job {
    const { id, root, key } = place;
    const callers = new Set<Caller>();
    const controller = new AbortController();
    const { signal } = controller;
    const due = throttle(PROGRESS_MS);
    const report: Report = (phase, done, all) => {
      if (!due(now())) return;
      for (const c of callers) {
        try {
          const answer: unknown = c.onProgress({ id, phase, done, total: all });
          Promise.resolve(answer).catch(() => {});
        } catch {
          // A window that went away must not end the download of the others.
        }
      }
    };
    const run = async () => {
      try {
        const folder = modelDir(id, root);
        const model = catalog[id];
        await refuseMount(place);
        const known = verified.get(key);
        if (known && same(known, await look(folder)) && (await sizesMatch(model, folder))) return;
        verified.delete(key);
        let found = await intact(model, folder, signal, report);
        // Complete: what another process is doing here does not matter, and cleaning up can wait.
        if (found) await locked(place, () => tidy(place)).catch(() => {});
        else {
          found = await locked(place, (lock) =>
            install(place, AbortSignal.any([signal, lock.signal]), report, lock),
          );
        }
        if (found) verified.set(key, { dev: found.dev, ino: found.ino });
      } catch (error) {
        throw typed(error);
      } finally {
        jobs.delete(key);
      }
    };
    const job: Job = { callers, controller, result: Promise.resolve().then(run) };
    job.result.catch(() => {}); // every caller has its own promise
    jobs.set(key, job);
    return job;
  }

  function attach(job: Job, onProgress: Caller['onProgress'], signal: AbortSignal | undefined) {
    const caller: Caller = { onProgress };
    job.callers.add(caller);
    return new Promise<void>((done, fail) => {
      const leave = () => {
        job.callers.delete(caller);
        if (job.callers.size > 0) return fail(cancelled());
        // The last one out stops the work, and hears back when every file is closed.
        job.controller.abort(cancelled());
        const end = () => fail(cancelled());
        job.result.then(end, end);
      };
      signal?.addEventListener('abort', leave, { once: true });
      const settle = () => {
        job.callers.delete(caller);
        signal?.removeEventListener('abort', leave);
      };
      job.result.then(
        () => {
          settle();
          done();
        },
        (error: unknown) => {
          settle();
          fail(error);
        },
      );
    });
  }

  /**
   * Answers with the real path of the folder of a model that is complete and verified, downloading or repairing
   * it if needed. `dir` is the models folder in app data; give `dirname` of the answer to modelPaths, because
   * `dir` may be an alias that leads elsewhere by then. A model is hashed in full the first time it is asked for
   * in a run; after that only the folder's identity and the sizes are checked. One process installs a model at a
   * time; another one gets a `busy` error. Calls for the same model share one download: a caller that aborts
   * leaves the others alone, and the last one to abort stops the work.
   *
   * Decompressing an archive keeps the thread busy for a minute or more, in steps of about 0.1 s: call this from
   * a utility process, not from Electron's main process.
   */
  async function ensureModel(
    id: ModelId,
    dir: string,
    onProgress: (p: ModelProgress) => void,
    { signal }: EnsureModelOptions = {},
  ): Promise<string> {
    if (signal?.aborted) throw cancelled();
    const place = await settle(id, dir);
    const folder = modelDir(id, place.root);
    for (let tries = 0; tries < 2; ) {
      if (signal?.aborted) throw cancelled();
      const job = jobs.get(place.key) ?? start(place);
      if (job.controller.signal.aborted) {
        await job.result.catch(() => {}); // being stopped: wait until its files are closed
        continue;
      }
      await attach(job, onProgress, signal);
      if (same(verified.get(place.key), await look(folder))) return folder;
      tries++;
    }
    throw new ModelError('disk', 'The model folder was replaced while it was being used.');
  }

  return { ensureModel };
}

export const { ensureModel } = createModelStore();

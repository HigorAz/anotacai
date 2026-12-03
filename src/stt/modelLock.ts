import { randomUUID } from 'node:crypto';
import { lutimes, rmdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { ModelError } from '../core/models/errors.ts';
import { realDisk, retryBusy } from '../core/recording/disk.ts';
import { claimPath, lockFile } from '../core/recording/lock.ts';
import { look, same, unlinkIfThere } from './folders.ts';
import { readChunks } from './hash.ts';

const REFRESH_MS = 60_000;
const STALE_MS = 600_000;
const READ_TRIES = 3;
const RETRY_MS = 100;

// What this process wrote in the markers it holds.
const held = new Set<string>();

export type ModelLock = {
  signal: AbortSignal; // aborted when another process took the lock
  check(): Promise<void>;
  release(): void;
};

const busy = () => new ModelError('busy', 'Another copy of Anotaçaí is already installing this model.');
const never = new AbortController().signal;

/** Undefined when there is no such file. */
async function readText(path: string): Promise<string | undefined> {
  const found = await look(path);
  if (!found?.isFile()) return undefined;
  const parts: Uint8Array[] = [];
  try {
    for await (const part of readChunks(path, never)) parts.push(part);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  return Buffer.concat(parts).toString('utf8');
}

/** For the holder: a virus scanner can be in the way for a moment. Undefined when it stays unreadable. */
async function readPatiently(path: string): Promise<string | undefined> {
  for (let tries = 1; ; tries++) {
    try {
      return await readText(path);
    } catch {
      if (tries === READ_TRIES) return undefined;
      await delay(RETRY_MS);
    }
  }
}

const old = (mtimeMs: bigint) => Math.abs(Date.now() - Number(mtimeMs)) >= STALE_MS;

// lockFile takes over a marker whose process is gone. This adds what a process id cannot tell: the id belongs to
// another program by now, or to this one after the same id came round again, or there is no id that can be read.
async function clearStale(marker: string): Promise<void> {
  const found = await look(marker);
  if (!found) return;
  if (found.isDirectory()) {
    try {
      if (old(found.mtimeMs)) return await rmdir(marker); // only an empty one
    } catch {}
    throw new ModelError('disk', 'A folder is in the way of the model lock.');
  }
  if (!found.isFile()) return unlinkIfThere(marker);
  const text = await readText(marker).catch(() => undefined);
  const ours = text?.startsWith(`${process.pid} `) && !held.has(text);
  if (!old(found.mtimeMs) && !ours) return;
  // Only the holder of the claim on a text removes it; lockFile keeps to the same claim.
  const claim = claimPath(marker, text ?? `unreadable ${found.dev} ${found.ino}`);
  const left = await look(claim);
  if (left && (!left.isFile() || old(left.mtimeMs))) await unlinkIfThere(claim);
  try {
    await writeFile(claim, `${process.pid} ${randomUUID()}`, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
    throw error;
  }
  try {
    const again = await look(marker);
    const fresh = again && again.mtimeMs !== found.mtimeMs;
    const now = await readText(marker).catch(() => undefined);
    if (same(found, again) && !fresh && now === text) await unlinkIfThere(marker);
  } finally {
    await unlinkIfThere(claim);
  }
}

/**
 * One writer per model and folder, across processes, with the marker `${path}.lock`. The holder refreshes it
 * every minute; after 10 minutes without that it is taken over, and the old holder stops. Use it from one thread
 * of a process: threads share a process id and cannot see what the others hold.
 */
export async function lockModel(path: string, identity: string): Promise<ModelLock> {
  const marker = `${path}.lock`;
  await clearStale(marker);
  const unlock = lockFile(path, identity, realDisk);
  let text = '';
  try {
    text = retryBusy(realDisk, () => realDisk.read(marker));
  } catch {
    unlock();
    throw busy();
  }
  held.add(text);
  const lost = new AbortController();
  const isOurs = async () => {
    const ours = (await readPatiently(marker)) === text;
    if (!ours) lost.abort(busy());
    return ours;
  };
  const timer = setInterval(async () => {
    const now = new Date();
    if (await isOurs()) await lutimes(marker, now, now).catch(() => {});
  }, REFRESH_MS);
  return {
    signal: lost.signal,
    async check() {
      await isOurs();
      lost.signal.throwIfAborted();
    },
    release() {
      clearInterval(timer);
      held.delete(text);
      unlock();
    },
  };
}

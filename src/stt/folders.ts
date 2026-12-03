import type { BigIntStats } from 'node:fs';
import { lstat, readdir, rmdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { ModelError } from '../core/models/errors.ts';

// Links and folders that were there before the call, crashes and a second copy of Anotaçaí are handled. A program of
// the same user that swaps names in the models folder between two disk calls is not: it could change every file of
// that user directly. What such a program can still do: swap a private name it finds by listing the folder; show a
// good folder for the hash and put a bad one back; swap twice between two looks; put a link in place of the models
// folder itself.

/** A file or folder, whatever its name. */
export type Identity = { dev: bigint; ino: bigint };

const missing = (error: unknown) =>
  ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');

/** What is at that name itself, not at the end of a link. */
export async function look(path: string): Promise<BigIntStats | undefined> {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
}

export function same(a: Identity | undefined, b: Identity | undefined): boolean {
  return a !== undefined && b !== undefined && a.dev === b.dev && a.ino === b.ino;
}

/** Of a link, the link goes and its target stays. */
export async function unlinkIfThere(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

/** Removes a file this process made, and nothing else that may be at that name by now. */
export async function unlinkOwn(path: string, own: Identity): Promise<void> {
  if (same(own, await look(path))) await unlinkIfThere(path);
}

/** Removes a folder that only this process knows by that name. Links go, what is on another disk stays. */
export async function removeTree(
  path: string,
  dev: bigint,
  patient: <T>(action: () => Promise<T>) => Promise<T>,
): Promise<void> {
  const found = await look(path);
  if (!found) return;
  if (!found.isDirectory()) return patient(() => unlinkIfThere(path));
  if (found.dev !== dev) throw new ModelError('disk', 'A folder on another disk is in the way.');
  for (const name of await readdir(path)) await removeTree(join(path, name), dev, patient);
  await patient(() => rmdir(path));
}

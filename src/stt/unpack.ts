import { createHash, type Hash } from 'node:crypto';
import { type FileHandle, open } from 'node:fs/promises';
import { join } from 'node:path';
import { setImmediate as otherWork } from 'node:timers/promises';
import unbzip2Stream from '@openpgp/unbzip2-stream';
import type { Model, ModelFile } from '../core/models/catalog.ts';
import { ModelError } from '../core/models/errors.ts';
import { readTar } from '../core/models/tar.ts';
import { unlinkOwn } from './folders.ts';
import { readChunks } from './hash.ts';

/** Other work runs between two blocks; one block is about 0.1 s of work and cannot be divided. */
export async function* decompress(
  path: string,
  maxBytes: number,
  signal: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const file = readChunks(path, signal);
  let readError: unknown;
  // Nothing is read ahead, so when the loop ends early no read is left running on the file.
  const input = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { value, done } = await file.next();
          if (done) controller.close();
          else controller.enqueue(value);
        } catch (error) {
          readError = error;
          throw error;
        }
      },
    },
    { highWaterMark: 0 },
  );
  const reader = unbzip2Stream(input, maxBytes).getReader();
  try {
    for (;;) {
      await otherWork();
      signal.throwIfAborted();
      const { value, done } = await reader.read().catch((error: unknown) => {
        if (readError !== undefined) throw readError;
        throw new ModelError('archive', 'The model archive could not be decompressed.', { cause: error });
      });
      if (done) return;
      yield value;
    }
  } finally {
    await file.return(undefined);
  }
}

/** A new file that is in the folder the guard knows, or nowhere. */
export async function createGuarded(path: string, guard: () => Promise<void>): Promise<FileHandle> {
  const handle = await open(path, 'wx');
  try {
    await guard();
    return handle;
  } catch (error) {
    const own = await handle.stat({ bigint: true });
    await handle.close();
    await unlinkOwn(path, own);
    throw error;
  }
}

type Target = { file: ModelFile; handle: FileHandle; hash: Hash };

async function finish({ file, handle, hash }: Target): Promise<void> {
  await handle.datasync();
  await handle.close();
  if (hash.digest('hex') !== file.sha256) {
    throw new ModelError(
      'checksum',
      `${file.name} in the model archive does not have the expected checksum.`,
    );
  }
}

/**
 * Unpacks the listed files of a checked .tar.bz2 into an existing empty folder, and nothing else. `guard` throws
 * when that folder is no longer the one at its name.
 *
 * The system `tar` is not used: users of Windows 10 and 11 report that theirs is built without bzip2 and looks
 * for a `bzip2` program that Windows does not have. Microsoft's page on it does not mention bzip2.
 */
export async function unpack(
  model: Model,
  archive: string,
  folder: string,
  signal: AbortSignal,
  guard: () => Promise<void>,
  onBytes: (count: number) => void,
): Promise<void> {
  const wanted = new Map(model.files.map((f) => [`${model.folder}/${f.name}`, f]));
  let current: Target | undefined;
  try {
    for await (const part of readTar(decompress(archive, model.tarBytes ?? 0, signal))) {
      if (part.type === 'data') {
        if (!current) continue;
        await current.handle.appendFile(part.data);
        current.hash.update(part.data);
        onBytes(part.data.length);
        continue;
      }
      if (current) await finish(current);
      current = undefined;
      const file = wanted.get(part.name);
      if (!file) {
        if (model.files.some((f) => part.name === `${model.folder}/${f.name}`)) {
          throw new ModelError('archive', `The model archive holds ${part.name} twice.`);
        }
        continue;
      }
      wanted.delete(part.name);
      if (part.bytes !== file.bytes) {
        throw new ModelError('size', `${file.name} in the model archive does not have the expected size.`);
      }
      current = {
        file,
        handle: await createGuarded(join(folder, file.name), guard),
        hash: createHash('sha256'),
      };
    }
    if (current) await finish(current);
    current = undefined;
  } finally {
    await current?.handle.close();
  }
  if (wanted.size > 0)
    throw new ModelError('archive', 'The model archive does not hold every expected file.');
}

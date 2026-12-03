import { createHash, type Hash } from 'node:crypto';
import { constants } from 'node:fs';
import { type FileHandle, open, readFile, rmdir, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Model } from '../core/models/catalog.ts';
import { ModelError } from '../core/models/errors.ts';
import { assertAllowedUrl } from '../core/models/urls.ts';
import { look, unlinkIfThere } from './folders.ts';
import { hashFile, NO_FOLLOW } from './hash.ts';

const MAX_REDIRECTS = 5;

export type DownloadContext = {
  fetch: typeof fetch;
  stallMs: number; // without a byte
  floorMs: number; // in which at least 1 KB per second must arrive
  signal: AbortSignal;
  onBytes: (done: number) => void;
};

/** What a part on disk was the start of. It can only be continued while all of this still holds. */
type Note = { url: string; bytes: number; sha256: string; etag: string };

const notePath = (part: string) => `${part}.json`;

/** A plain file with no other name. Anything else could lead a write to another file. */
async function ownFile(path: string) {
  const found = await look(path);
  return found?.isFile() && found.nlink <= 1n ? found : undefined;
}

/** Frees a name. Of a link, the link goes and its target stays; a folder goes only when it is empty. */
async function freeName(path: string): Promise<void> {
  const found = await look(path);
  if (!found) return;
  if (!found.isDirectory()) return unlinkIfThere(path);
  try {
    await rmdir(path);
  } catch (error) {
    throw new ModelError('disk', `A folder named ${basename(path)} is in the way.`, { cause: error });
  }
}

export async function removePart(part: string): Promise<void> {
  await freeName(part);
  await freeName(notePath(part));
}

async function readNote(part: string, model: Model): Promise<string | undefined> {
  try {
    if (!(await ownFile(notePath(part)))) return undefined;
    const note: Partial<Note> | null = JSON.parse(await readFile(notePath(part), 'utf8'));
    const same = note?.url === model.url && note.bytes === model.bytes && note.sha256 === model.sha256;
    return same && typeof note.etag === 'string' && note.etag !== '' ? note.etag : undefined;
  } catch {
    return undefined;
  }
}

export type PartState = { bytes: number; etag: string };

/**
 * How much of the part on disk can be continued, and the validator to do it with. A part that cannot be is
 * removed at once, so that it takes no space from its successor.
 */
export async function preparePart(part: string, model: Model): Promise<PartState> {
  const found = await ownFile(part);
  const etag = await readNote(part, model);
  if (found && found.size > 0n && found.size <= model.bytes && etag !== undefined) {
    return { bytes: Number(found.size), etag };
  }
  await removePart(part);
  return { bytes: 0, etag: '' };
}

// Ends a request that goes quiet, or that brings less than 1 KB (1000 bytes) per second over a whole period.
// For the first, only waiting for the server counts, not writing to the disk.
function stallWatch(ms: number, floorMs: number) {
  const controller = new AbortController();
  let arrived = 0;
  const floor = setInterval(() => {
    if (arrived < floorMs) {
      controller.abort(new ModelError('stalled', 'The model server sent less than 1 KB per second.'));
    }
    arrived = 0;
  }, floorMs);
  return {
    signal: controller.signal,
    count: (bytes: number) => {
      arrived += bytes;
    },
    end: () => clearInterval(floor),
    async during<T>(wait: () => Promise<T>): Promise<T> {
      const timer = setTimeout(() => {
        const seconds = Math.round(ms / 1000);
        controller.abort(new ModelError('stalled', `The model server sent nothing for ${seconds} s.`));
      }, ms);
      try {
        return await wait();
      } catch (error) {
        throw error instanceof ModelError
          ? error
          : new ModelError('network', 'The connection to the model server failed.', { cause: error });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
type StallWatch = ReturnType<typeof stallWatch>;

async function request(
  model: Model,
  headers: Record<string, string>,
  context: DownloadContext,
  watch: StallWatch,
  signal: AbortSignal,
): Promise<{ response: Response; host: string }> {
  let url = assertAllowedUrl(model.url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await watch.during(() =>
      context.fetch(url.href, {
        redirect: 'manual',
        credentials: 'omit',
        headers: { 'accept-encoding': 'identity', ...headers },
        signal,
      }),
    );
    if (response.status < 300 || response.status >= 400) return { response, host: url.host };
    await response.body?.cancel().catch(() => {});
    const location = response.headers.get('location');
    if (location === null) throw new ModelError('http', `${url.host} answered ${response.status}.`);
    url = assertAllowedUrl(location, url.href);
  }
  throw new ModelError('http', 'The model server redirected too many times.');
}

const sizeError = () => new ModelError('size', 'The model file does not have the expected size.');

function usableRange(response: Response, start: number, etag: string, model: Model): boolean {
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '');
  const sent = response.headers.get('etag');
  return (
    range !== null &&
    Number(range[1]) === start &&
    Number(range[2]) === model.bytes - 1 &&
    Number(range[3]) === model.bytes &&
    (sent === null || sent === etag)
  );
}

async function write(file: FileHandle, bytes: Uint8Array, position: number): Promise<void> {
  for (let at = 0; at < bytes.length; ) {
    at += (await file.write(bytes, at, bytes.length - at, position + at)).bytesWritten;
  }
}

/** The part to continue, which must still be what it was. */
async function reopen(part: string, bytes: number): Promise<FileHandle> {
  const file = await open(part, constants.O_RDWR | NO_FOLLOW);
  const found = await file.stat();
  if (found.isFile() && found.nlink <= 1 && found.size === bytes) return file;
  await file.close();
  throw new ModelError('disk', 'The download was changed by something else while it was being continued.');
}

/** A new part. Nothing that is at that name is written to. */
async function create(model: Model, part: string, etag: string): Promise<FileHandle> {
  await removePart(part);
  const file = await open(part, 'wx');
  try {
    const note: Note = { url: model.url, bytes: model.bytes, sha256: model.sha256, etag };
    // A weak validator cannot be used with If-Range: without a note the next try starts over.
    if (/^".*"$/.test(etag)) await writeFile(notePath(part), JSON.stringify(note), { flag: 'wx' });
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function fetchRest(
  model: Model,
  part: string,
  state: PartState,
  context: DownloadContext,
): Promise<Hash> {
  const { bytes: had } = state;
  let { bytes: done, etag } = state;
  let hash = createHash('sha256');
  if (done > 0) {
    hash = await hashFile(part, context.signal);
    context.onBytes(done);
    if (done === model.bytes) return hash;
  }
  const watch = stallWatch(context.stallMs, context.floorMs);
  const abandon = new AbortController(); // closes the connection however this ends
  const signal = AbortSignal.any([context.signal, watch.signal, abandon.signal]);
  try {
    let range: Record<string, string> = done > 0 ? { range: `bytes=${done}-`, 'if-range': etag } : {};
    let { response, host } = await request(model, range, context, watch, signal);
    const unusable =
      response.status === 416 || (response.status === 206 && !usableRange(response, done, etag, model));
    if (done > 0 && unusable) {
      await response.body?.cancel().catch(() => {});
      range = {};
      ({ response, host } = await request(model, range, context, watch, signal));
    }
    const resumed = response.status === 206 && 'range' in range;
    if (response.status !== 200 && !resumed) {
      throw new ModelError('http', `${host} answered ${response.status}.`);
    }
    if (!resumed) {
      done = 0;
      hash = createHash('sha256');
      etag = response.headers.get('etag') ?? '';
    }
    const length = response.headers.get('content-length');
    // A part that could be continued is only given up for an answer that says it is the whole file.
    if (length === null ? had > 0 && !resumed : done + Number(length) !== model.bytes) throw sizeError();
    const file = resumed ? await reopen(part, had) : await create(model, part, etag);
    let wrong = false;
    try {
      const reader = response.body?.getReader();
      while (reader) {
        const { value, done: ended } = await watch.during(() => reader.read());
        if (ended) break;
        watch.count(value.length);
        if (done + value.length > model.bytes) {
          wrong = true;
          break;
        }
        await write(file, value, done);
        hash.update(value);
        done += value.length;
        context.onBytes(done);
        context.signal.throwIfAborted();
      }
      wrong ||= done !== model.bytes;
      if (wrong && resumed) await file.truncate(had);
      await file.datasync();
    } finally {
      await file.close();
    }
    if (!wrong) return hash;
    if (!resumed) await removePart(part);
    throw sizeError();
  } catch (error) {
    // Whatever the network layer throws after an abort, the reason for the abort is the story to tell.
    if (context.signal.aborted) throw context.signal.reason;
    if (watch.signal.aborted) throw watch.signal.reason;
    throw error;
  } finally {
    abandon.abort();
    watch.end();
  }
}

/**
 * Brings `part` to the whole, checked file. A whole file with the wrong content is deleted, and so is what a
 * server sent in the wrong size. A part from before is not: an answer says nothing about it.
 */
export async function download(
  model: Model,
  part: string,
  state: PartState,
  context: DownloadContext,
): Promise<void> {
  const hash = await fetchRest(model, part, state, context);
  if (hash.digest('hex') === model.sha256) return;
  await removePart(part);
  throw new ModelError('checksum', 'The model file does not have the expected checksum.');
}

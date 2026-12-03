import { createHash, type Hash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

const CHUNK = 1 << 20;
/** Refuses to open a link, where the system can. Windows cannot. */
export const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;

/** Reads a file in pieces. The file is closed when the loop over it ends, whatever the reason. */
export async function* readChunks(path: string, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const handle = await open(path, constants.O_RDONLY | NO_FOLLOW);
  try {
    for (;;) {
      signal.throwIfAborted();
      const { bytesRead, buffer } = await handle.read(new Uint8Array(CHUNK), 0, CHUNK);
      if (bytesRead === 0) return;
      yield buffer.subarray(0, bytesRead);
    }
  } finally {
    await handle.close();
  }
}

export async function hashFile(
  path: string,
  signal: AbortSignal,
  onBytes: (count: number) => void = () => {},
): Promise<Hash> {
  const hash = createHash('sha256');
  for await (const chunk of readChunks(path, signal)) {
    hash.update(chunk);
    onBytes(chunk.length);
  }
  return hash;
}

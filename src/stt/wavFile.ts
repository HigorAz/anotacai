import { type FileHandle, open } from 'node:fs/promises';
import { LIMITS, RATE } from '../core/stt/protocol.ts';

const BAD = 'not a 16 kHz mono 16-bit WAV file';

/** The samples of a 16 kHz mono 16-bit WAV file, in pieces of at most `piece`. */
export async function* readWav(
  path: string,
  piece: number = LIMITS.audioSamples,
): AsyncGenerator<Int16Array> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const data = await findData(file, size);
    for (let at = data.from; at < data.to; ) {
      const bytes = new Uint8Array(Math.min(piece * 2, data.to - at));
      await fill(file, bytes, at);
      at += bytes.length;
      yield new Int16Array(bytes.buffer, 0, bytes.length / 2);
    }
  } finally {
    await file.close();
  }
}

/** How many samples a 16 kHz mono 16-bit WAV file holds, from its chunks alone. */
export async function wavSamples(path: string): Promise<number> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const { from, to } = await findData(file, size);
    return (to - from) / 2;
  } finally {
    await file.close();
  }
}

/** All of it at once, as the voice splitter wants it. */
export async function readWhole(path: string, maxSamples: number): Promise<Float32Array> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const { from, to } = await findData(file, size);
    const count = (to - from) / 2;
    if (count > maxSamples) throw new Error('too long');
    const out = new Float32Array(count);
    const block = new Uint8Array(LIMITS.audioSamples * 2);
    for (let done = 0; done < count; ) {
      const bytes = block.subarray(0, Math.min(block.length, (count - done) * 2));
      await fill(file, bytes, from + done * 2);
      const pcm = new Int16Array(bytes.buffer, 0, bytes.length / 2);
      for (let i = 0; i < pcm.length; i++) out[done + i] = (pcm[i] ?? 0) / 32768;
      done += pcm.length;
    }
    return out;
  } finally {
    await file.close();
  }
}

// The chunks of the file up to its samples. A length that is not true (a file that is still being written) counts
// up to the end of the file.
async function findData(file: FileHandle, size: number): Promise<{ from: number; to: number }> {
  const head = Buffer.alloc(12);
  if (size < 12) throw new Error(BAD);
  await fill(file, head, 0);
  if (head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WAVE')
    throw new Error(BAD);
  let known = false;
  for (let at = 12, chunks = 0; at + 8 <= size && chunks < 100; chunks++) {
    const chunk = Buffer.alloc(8);
    await fill(file, chunk, at);
    const id = chunk.toString('latin1', 0, 4);
    const length = chunk.readUInt32LE(4);
    const from = at + 8;
    if (id === 'fmt ' && length >= 16 && from + 16 <= size) {
      const fmt = Buffer.alloc(16);
      await fill(file, fmt, from);
      const tag = fmt.readUInt16LE(0);
      const right = fmt.readUInt16LE(2) === 1 && fmt.readUInt32LE(4) === RATE && fmt.readUInt16LE(14) === 16;
      if ((tag !== 1 && tag !== 0xfffe) || !right) throw new Error(BAD);
      known = true;
    }
    if (id === 'data') {
      if (!known) throw new Error(BAD);
      const bytes = Math.min(length, size - from);
      return { from, to: from + bytes - (bytes % 2) };
    }
    at = from + length + (length % 2);
  }
  throw new Error(BAD);
}

async function fill(file: FileHandle, bytes: Uint8Array, at: number): Promise<void> {
  for (let done = 0; done < bytes.length; ) {
    const { bytesRead } = await file.read(bytes, done, bytes.length - done, at + done);
    if (bytesRead === 0) throw new Error('the file became shorter while it was read');
    done += bytesRead;
  }
}

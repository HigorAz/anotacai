import { closeSync, fstatSync, openSync, readSync, rmSync, statSync } from 'node:fs';
import { type DiskIo, DiskWriteError, onDisk, realDisk, retryBusy, writeAll } from './disk.ts';

const HEADER = 44;
const BLOCK = 1 << 20;

// Writes a mono 16-bit WAV from raw samples: all whole samples in the file, or the first `samples` of them
// (after a crash, pass planRecovery's count). Replaces wavPath when it is complete; never changes pcmPath.
export function pcmToWav(
  pcmPath: string,
  wavPath: string,
  sampleRate: number,
  samples = Number.MAX_SAFE_INTEGER,
  io: DiskIo = realDisk,
): void {
  if (!Number.isSafeInteger(sampleRate) || sampleRate <= 0) throw new RangeError('Bad sample rate.');
  if (!Number.isSafeInteger(samples) || samples < 0) throw new RangeError('Bad sample count.');
  onDisk('writing the WAV file', () => {
    const source = openSync(pcmPath, 'r');
    try {
      for (const path of [wavPath, `${wavPath}.tmp`])
        if (isSameFile(source, path)) throw new DiskWriteError('writing the WAV file', 'ERR_SAME_FILE');
      const size = 2 * Math.min(samples, Math.floor(fstatSync(source).size / 2));
      copy(source, wavPath, wavHeader(size, sampleRate), size, io);
    } finally {
      closeSync(source);
    }
  });
}

// By file identity, since two spellings can name one file where letter case does not matter.
function isSameFile(fd: number, path: string): boolean {
  const a = fstatSync(fd, { bigint: true });
  const b = statSync(path, { bigint: true, throwIfNoEntry: false });
  return b !== undefined && a.ino === b.ino && a.dev === b.dev;
}

function copy(source: number, wavPath: string, head: Buffer, size: number, io: DiskIo): void {
  const temp = `${wavPath}.tmp`;
  try {
    const target = io.open(temp);
    try {
      writeAll(io, target, head, 0);
      const block = Buffer.alloc(BLOCK);
      for (let at = 0; at < size; ) {
        const n = readSync(source, block, 0, Math.min(BLOCK, size - at), at);
        if (n === 0) throw new Error('The samples file became shorter while it was read.');
        writeAll(io, target, block.subarray(0, n), HEADER + at);
        at += n;
      }
    } finally {
      closeSync(target);
    }
    retryBusy(io, () => io.rename(temp, wavPath));
  } catch (e) {
    rmSync(temp, { force: true }); // only the partial copy; the samples stay
    throw e;
  }
}

// The size fields are 32 bits wide and the first one counts 36 bytes more than the samples.
export function wavHeader(size: number, sampleRate: number): Buffer {
  if (size > 0xffffffff - 36) throw new DiskWriteError('writing the WAV file', 'ERR_TOO_LONG');
  const h = Buffer.alloc(HEADER);
  h.write('RIFF', 0, 'latin1');
  h.writeUInt32LE(HEADER - 8 + size, 4);
  h.write('WAVEfmt ', 8, 'latin1');
  h.writeUInt32LE(16, 16); // size of the fmt part
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // one channel
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28); // bytes per second
  h.writeUInt16LE(2, 32); // bytes per sample
  h.writeUInt16LE(16, 34); // bits per sample
  h.write('data', 36, 'latin1');
  h.writeUInt32LE(size, 40);
  return h;
}

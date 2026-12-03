import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { Channel } from '../../shared/types.ts';
import { type DiskIo, DiskWriteError, onDisk, realDisk, writeAll } from './disk.ts';
import { lockFile } from './lock.ts';
import { acquireManifest, CHANNEL_FILES } from './manifest.ts';

export { DiskFullError, type DiskIo, DiskWriteError, realDisk } from './disk.ts';
export { SinkBusyError } from './lock.ts';

// Appends one channel's samples to its file. After append returns, the chunk is flushed to the file, which
// is what recovery reads. If append throws DiskFullError or DiskWriteError, the chunk does not count, what
// came before it is kept, what was written of it is cut off again as far as the disk allows, and the same
// chunk can be appended again. The manifest is told about each chunk; when it cannot be written, that is
// tried again with the next chunk and with close, and the recording goes on.
//
// The path must be me.pcm or others.pcm. An existing file is continued after its last whole sample. A file
// that is open in another sink, here or in another process, is refused with SinkBusyError.
export class PcmSink {
  readonly #channel: Channel;
  readonly #io: DiskIo;
  readonly #fd: number;
  readonly #unlock: () => void;
  readonly #manifest: ReturnType<typeof acquireManifest>;
  #samples: number;
  #tail = false; // bytes after the last accepted sample that could not be cut yet
  #open = true;

  constructor(path: string, io: DiskIo = realDisk) {
    this.#io = io;
    this.#channel = channelOf(path);
    const opened = onDisk('opening the recording', () => {
      const fd = openSync(path, constants.O_RDWR | constants.O_CREAT, 0o600);
      try {
        const { dev, ino } = fstatSync(fd, { bigint: true });
        const unlock = lockFile(path, `${dev}:${ino}`, io);
        return { fd, unlock, samples: Math.floor(fstatSync(fd).size / 2) };
      } catch (e) {
        closeSync(fd);
        throw e;
      }
    });
    this.#fd = opened.fd;
    this.#unlock = opened.unlock;
    this.#samples = opened.samples;
    this.#manifest = acquireManifest(dirname(path));
    this.#manifest.store.prime(io);
  }

  append(pcm: Int16Array): void {
    if (!this.#open) throw new DiskWriteError('recording', 'ERR_SINK_CLOSED');
    if (pcm.length === 0) return;
    // x64 and arm64 run little-endian, so the bytes in memory are the bytes of the file.
    const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    if (this.#tail) this.#cut();
    try {
      onDisk('recording', () => writeAll(this.#io, this.#fd, bytes, this.#samples * 2));
    } catch (e) {
      this.#cut();
      throw e;
    }
    this.#samples += pcm.length;
    if (this.#tail) this.#cut();
    this.#manifest.store.count(this.#channel, this.#samples);
    this.#manifest.store.flush(this.#io);
  }

  samplesWritten(): number {
    return this.#samples;
  }

  close(): void {
    if (!this.#open) return;
    this.#open = false;
    if (this.#tail) this.#cut();
    try {
      onDisk('closing the recording', () => closeSync(this.#fd));
    } finally {
      this.#manifest.store.flush(this.#io);
      this.#manifest.release();
      this.#unlock();
    }
  }

  #cut(): void {
    try {
      this.#io.truncate(this.#fd, this.#samples * 2);
      this.#tail = false;
    } catch {
      this.#tail = true;
    }
  }
}

function channelOf(path: string): Channel {
  const name = basename(path);
  if (name === CHANNEL_FILES.me) return 'me';
  if (name === CHANNEL_FILES.others) return 'others';
  throw new DiskWriteError('opening the recording', 'ERR_NOT_A_CHANNEL_FILE');
}

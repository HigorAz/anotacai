import { closeSync, constants, fchmodSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import type { Channel, Phrase } from '../../shared/types.ts';
import { DiskWriteError, errorCode, isBusy, onDisk, realDisk } from '../recording/disk.ts';
import { parsePhrase, toSamples } from './protocol.ts';

// transcript.jsonl, in a session's folder: one JSON line for each phrase, in the order they were made. It is only
// ever added to. A crash can leave the last line broken. The next phrase then begins on a new line and readers
// skip what is not a phrase.

export const JOURNAL = 'transcript.jsonl';

/** The disk calls of the journal, so a test can make one fail or stop in the middle. */
export type JournalDisk = {
  read(path: string): string;
  open(path: string): number; // what is there or a new file, for reading and writing, for the owner only
  size(fd: number): number;
  lastByte(fd: number, size: number): number;
  write(fd: number, bytes: Uint8Array, offset: number, length: number, position: number): number;
  flush(fd: number): void;
  truncate(fd: number, size: number): void;
  close(fd: number): void;
};

const OPEN = constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0);

export const realJournalDisk: JournalDisk = {
  read: (path) => readFileSync(path, 'utf8'),
  open: (path) => {
    const fd = openSync(path, OPEN, 0o600);
    try {
      fchmodSync(fd, 0o600);
    } catch (e) {
      closeSync(fd);
      throw e;
    }
    return fd;
  },
  size: (fd) => fstatSync(fd).size,
  lastByte: (fd, size) => {
    const last = Buffer.alloc(1);
    return readSync(fd, last, 0, 1, size - 1) === 1 ? (last[0] ?? 0) : 0;
  },
  write: realDisk.write,
  flush: realDisk.fsync,
  truncate: realDisk.truncate,
  close: (fd) => closeSync(fd),
};

/** Where the last phrase of each channel ended, in samples. */
export type Places = Record<Channel, number>;

export class Journal {
  readonly #path: string;
  readonly #disk: JournalDisk;
  readonly #phrases: Phrase[];
  readonly #places: Places = { me: 0, others: 0 };
  #unsure = false; // the file may hold a line that does not count

  /** Throws when the file is there and cannot be read: without it, every phrase would be written again. */
  constructor(dir: string, disk: JournalDisk = realJournalDisk) {
    this.#path = join(dir, JOURNAL);
    this.#disk = disk;
    this.#phrases = readJournal(dir, disk);
    for (const p of this.#phrases) this.#note(p);
  }

  get phrases(): readonly Phrase[] {
    return this.#phrases;
  }

  get places(): Readonly<Places> {
    return this.#places;
  }

  /** When it returns, the phrase is on the disk. When it throws, the phrase does not count. */
  append(phrase: Phrase): void {
    onDisk('keeping the transcript', () => {
      if (this.#unsure) throw new DiskWriteError('keeping the transcript', 'ERR_UNSURE');
      const line = parsePhrase(phrase);
      if (!line || toSamples(line.start) < this.#places[line.channel])
        throw new DiskWriteError('keeping the transcript', 'ERR_NOT_A_PHRASE');
      const fd = patient(() => this.#disk.open(this.#path));
      try {
        const size = this.#disk.size(fd);
        const fresh = size === 0 || this.#disk.lastByte(fd, size) === 10;
        this.#put(fd, Buffer.from(`${fresh ? '' : '\n'}${JSON.stringify(line)}\n`), size);
      } finally {
        this.#disk.close(fd);
      }
      this.#phrases.push(line);
      this.#note(line);
    });
  }

  #put(fd: number, bytes: Uint8Array, at: number): void {
    try {
      for (let done = 0; done < bytes.length; ) {
        const n = this.#disk.write(fd, bytes, done, bytes.length - done, at + done);
        if (n <= 0) throw new DiskWriteError('keeping the transcript', 'ERR_NO_PROGRESS');
        done += n;
      }
      this.#disk.flush(fd);
    } catch (e) {
      // A line that stays would count when the file is read again, so nothing more is added after it here.
      this.#unsure = true;
      this.#disk.truncate(fd, at);
      this.#unsure = false;
      throw e;
    }
  }

  #note(p: Phrase): void {
    this.#places[p.channel] = Math.max(this.#places[p.channel], toSamples(p.end));
  }
}

/** The phrases of a session so far. None when nothing was transcribed yet. */
export function readJournal(dir: string, disk: JournalDisk = realJournalDisk): Phrase[] {
  let text: string;
  try {
    text = patient(() => disk.read(join(dir, JOURNAL)));
  } catch (e) {
    if (errorCode(e) === 'ENOENT') return [];
    throw e;
  }
  const phrases = text.split('\n').flatMap((line) => {
    const p = phraseIn(line);
    return p ? [p] : [];
  });
  // No phrase, and a line that is not one cut short: this is not a journal, and taking it as empty would make every
  // phrase again.
  if (phrases.length === 0 && text.split('\n').some((line) => !torn(line)))
    throw new DiskWriteError('reading the transcript', 'ERR_NOT_A_JOURNAL');
  return phrases;
}

// On Windows a virus scanner or an indexer can hold a file for a moment: tried again at once, as gaps.ts does,
// for at most five times and a tenth of a second.
function patient<T>(action: () => T): T {
  const started = performance.now();
  for (let attempt = 1; ; attempt++) {
    try {
      return action();
    } catch (e) {
      if (attempt === 5 || !isBusy(e) || performance.now() - started >= 100) throw e;
    }
  }
}

// What a crash leaves of a line: nothing, the start of one, or zeros a file system wrote in its place.
const LINE_START = '{"channel":';
function torn(line: string): boolean {
  if (/^\0*$/.test(line)) return true;
  if (!line.startsWith(LINE_START)) return LINE_START.startsWith(line);
  try {
    JSON.parse(line);
    return false; // whole, and no phrase
  } catch {
    return true;
  }
}

function phraseIn(line: string): Phrase | undefined {
  try {
    return parsePhrase(JSON.parse(line));
  } catch {
    return undefined;
  }
}

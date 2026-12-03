import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { Channel, SessionMeta } from '../../shared/types.ts';
import { type DiskIo, errorCode, replaceFile, retryBusy } from './disk.ts';

// session.json: the facts of one session plus how many samples of each channel were accepted. It helps to
// find and name a session. The audio never depends on it.

export const CHANNEL_FILES: Readonly<Record<Channel, string>> = { me: 'me.pcm', others: 'others.pcm' };
export const MANIFEST = 'session.json';

// manifestUnreadable: the facts come from the folder, because the manifest was missing, damaged or could not
// be read. held: the owner has still to say whether to keep it (sessionDir.ts).
export type FoundSession = SessionMeta & { manifestUnreadable?: true; held?: true };
// The folder is the session's identity on disk, so its path is not stored, nor is what its other files say.
export type Manifest = Omit<FoundSession, 'dir' | 'held'> & { samples: Record<Channel, number> };
export type Change = Partial<Pick<SessionMeta, 'finished' | 'transcribed' | 'title' | 'languageChanges'>>;

// Undefined when the content is bad or the file is missing. Throws when it cannot be read now.
export function readManifest(dir: string, io: DiskIo): Manifest | undefined {
  try {
    const m: unknown = JSON.parse(io.read(join(dir, MANIFEST)));
    return isManifest(m) ? m : undefined;
  } catch (e) {
    if (e instanceof SyntaxError || errorCode(e) === 'ENOENT') return undefined;
    throw e;
  }
}

export function writeManifest(dir: string, manifest: Manifest, io: DiskIo): void {
  replaceFile(io, join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
}

// What can be told without the manifest: the folder's name, and the earliest date on it and its audio.
export function factsFromFolder(dir: string, timeZone?: string): Omit<FoundSession, 'dir' | 'held'> {
  const name = basename(dir);
  const dates = [dir, ...Object.values(CHANNEL_FILES).map((f) => join(dir, f))].flatMap(datesOf);
  return {
    sessionId: name,
    startedAt: localTime(dates.length > 0 ? Math.min(...dates) : 0, timeZone),
    title: name,
    source: 'adhoc',
    finished: false,
    transcribed: false,
    manifestUnreadable: true,
  };
}

function formatter(timeZone: string | undefined): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, ...CLOCK });
  } catch {
    return new Intl.DateTimeFormat('en-US', CLOCK);
  }
}

const CLOCK = {
  calendar: 'gregory',
  numberingSystem: 'latn',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
} as const;

// An instant as ISO 8601 in whole seconds with the offset its zone has at that date. The machine's zone
// when none is given or the given one cannot be used.
export function localTime(ms: number, timeZone?: string): string {
  const parts = formatter(timeZone).formatToParts(ms);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const local = `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}`;
  const minutes = Math.round((Date.parse(`${local}Z`) - ms) / 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const size = Math.abs(minutes);
  return `${local}${minutes < 0 ? '-' : '+'}${pad(Math.floor(size / 60))}:${pad(size % 60)}`;
}

// The manifest of one session while anything in this process uses it: read once, kept in memory, written
// whole. What could not be written stays and goes out with the next flush.
export class ManifestStore {
  readonly #dir: string;
  #manifest: Manifest | undefined;
  #counts: Partial<Record<Channel, number>> = {};
  #change: Change = {};
  #dirty = false;

  constructor(dir: string) {
    this.#dir = dir;
  }

  // Reads it early, so that later damage on disk does no harm. Failing is fine.
  prime(io: DiskIo): void {
    try {
      this.#manifest ??= readManifest(this.#dir, io);
    } catch {
      // read again on the first flush
    }
  }

  count(channel: Channel, samples: number): void {
    this.#counts[channel] = samples;
    this.#dirty = true;
  }

  change(change: Change): void {
    this.#change = { ...this.#change, ...change };
    this.#dirty = true;
  }

  // Never throws. Returns what went wrong, if anything.
  flush(io: DiskIo): { error: unknown } | undefined {
    if (!this.#dirty) return undefined;
    try {
      retryBusy(io, () => {
        const m = this.#load(io);
        const samples = {
          me: Math.max(m.samples.me, this.#counts.me ?? 0),
          others: Math.max(m.samples.others, this.#counts.others ?? 0),
        };
        writeManifest(this.#dir, { ...m, ...this.#change, samples }, io);
      });
      this.#dirty = false;
      return undefined;
    } catch (error) {
      return { error };
    }
  }

  #load(io: DiskIo): Manifest {
    this.#manifest ??= readManifest(this.#dir, io);
    if (this.#manifest) return this.#manifest;
    // Bad content may still hold a title worth saving, so the first one is kept beside the new manifest.
    const path = join(this.#dir, MANIFEST);
    if (existsSync(path) && !existsSync(`${path}.bad`)) io.rename(path, `${path}.bad`);
    this.#manifest = { ...factsFromFolder(this.#dir), samples: { me: 0, others: 0 } };
    return this.#manifest;
  }
}

const open = new Map<string, { store: ManifestStore; users: number }>();

// Everything in this process that uses one folder shares one store, so nobody writes over another's change.
export function acquireManifest(dir: string): { store: ManifestStore; release: () => void } {
  const key = realPath(dir);
  const entry = open.get(key) ?? { store: new ManifestStore(dir), users: 0 };
  open.set(key, entry);
  entry.users++;
  const release = () => {
    if (--entry.users === 0) open.delete(key);
  };
  return { store: entry.store, release };
}

function realPath(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return resolve(dir);
  }
}

function datesOf(path: string): number[] {
  try {
    const s = statSync(path);
    return [s.birthtimeMs, s.mtimeMs].filter((ms) => ms > 0);
  } catch {
    return [];
  }
}

function isManifest(value: unknown): value is Manifest {
  if (typeof value !== 'object' || value === null) return false;
  const m = value as Record<string, unknown>;
  const samples = (m.samples ?? {}) as Record<string, unknown>;
  return (
    [m.sessionId, m.startedAt, m.title].every((v) => typeof v === 'string') &&
    ['calendar', 'adhoc', 'import'].includes(m.source as string) &&
    [m.eventId, m.link, m.app].every((v) => v === undefined || typeof v === 'string') &&
    [m.finished, m.transcribed].every((v) => typeof v === 'boolean') &&
    [samples.me, samples.others].every((v) => Number.isSafeInteger(v) && (v as number) >= 0)
  );
}

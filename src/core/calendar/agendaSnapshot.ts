import { randomUUID } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { CalendarEvent, Person, Platform } from '../../shared/types.ts';
import { currentUntil } from './agenda.ts';
import { detectJoinLink } from './links.ts';

// The agenda for the MCP server, which runs while the app may be closed. It reads it with `agendaSchema` of
// src/core/claude/agendaFile.ts; a test checks what is written here against that.

export const AGENDA_FILE = 'agenda.json';
const MAX_EVENTS = 1000;

export type SnapshotEvent = {
  id: string;
  title: string;
  start: string;
  end: string;
  isAllDay: boolean;
  organizer?: Person;
  location?: string;
  platform?: Platform;
};
/** `skipped`: events that could not be written. */
export type AgendaSnapshot = {
  version: 1;
  writtenAt: string;
  until: string;
  events: SnapshotEvent[];
  skipped?: number;
};

// A location often is a link to join, which the server has no use for. Left out: any `scheme:` followed by other
// than a digit or a space ("Room 3: 2nd floor" and "10:30" stay), `www.`, a host or an IP address with a path, port or
// query after it, a percent-encoded `://`, and a host written with a full-width dot.
const LINKS = [
  /\b[a-z][a-z0-9+.-]{0,30}:(?=[^\d\s])/i,
  /\bwww\./i,
  /[\w-]\.[a-z]{2,24}(?::\d{1,5})?[/?#]/i,
  /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?[/?#]/,
  /%3a%2f%2f/i,
  /\w[\u3002\uff0e\uff61]\w/,
];

const holdsLink = (location: string) =>
  LINKS.some((link) => link.test(location)) || detectJoinLink({ location }) !== undefined;

const isText = (v: unknown): v is string => typeof v === 'string';
const isOptionalText = (v: unknown) => v === undefined || isText(v);

/** What the file needs of an event. A provider might give anything. */
function isWritable(e: CalendarEvent): boolean {
  const o = e.organizer as unknown;
  const person = (p: unknown) =>
    typeof p === 'object' &&
    p !== null &&
    isOptionalText((p as Person).name) &&
    isOptionalText((p as Person).email);
  return (
    isText(e.id) &&
    isText(e.title) &&
    isText(e.start) &&
    isText(e.end) &&
    typeof e.isAllDay === 'boolean' &&
    isOptionalText(e.location) &&
    isOptionalText(e.platform) &&
    (o === undefined || person(o))
  );
}

/** No text of the invite, nobody who is invited, no copies and no link. */
function snapshotEvent(e: CalendarEvent): SnapshotEvent {
  const { name, email } = e.organizer ?? {};
  const organizer = { ...(name !== undefined && { name }), ...(email !== undefined && { email }) };
  return {
    id: e.id,
    title: e.title,
    start: e.start,
    end: e.end,
    isAllDay: e.isAllDay,
    ...(e.organizer && { organizer }),
    ...(e.location !== undefined && !holdsLink(e.location) && { location: e.location }),
    ...(e.platform !== undefined && { platform: e.platform }),
  };
}

/**
 * The events the owner sees, as they were at `writtenAt`. With too many, those nearest to `now` are kept: what runs
 * and what comes next, then what is over, the latest first. `until` is then where what is to come stops being whole.
 */
export function agendaSnapshot(
  given: CalendarEvent[],
  at: { writtenAt: Date; until: Date; now: Date },
): AgendaSnapshot {
  const events = given.filter(isWritable);
  const skipped = given.length - events.length;
  const now = at.now.getTime();
  const start = (e: CalendarEvent) => Date.parse(e.start);
  const ahead = events.filter((e) => currentUntil(e) > now).sort((a, b) => start(a) - start(b));
  const over = events.filter((e) => currentUntil(e) <= now).sort((a, b) => currentUntil(b) - currentUntil(a));
  const kept = [...ahead, ...over].slice(0, MAX_EVENTS);
  const firstLeft = ahead[MAX_EVENTS];
  const until = firstLeft ? Math.min(at.until.getTime(), start(firstLeft)) : at.until.getTime();
  return {
    version: 1,
    writtenAt: at.writtenAt.toISOString(),
    until: new Date(until).toISOString(),
    events: kept.sort((a, b) => start(a) - start(b)).map(snapshotEvent),
    ...(skipped > 0 && { skipped }),
  };
}

export type SnapshotDisk = {
  platform: string;
  writeFile(
    path: string,
    text: string,
    options: { mode: number; flag: string; flush: boolean },
  ): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  sleep(ms: number): Promise<void>;
};

const REAL_DISK: SnapshotDisk = {
  platform: process.platform,
  writeFile,
  rename,
  remove: (path) => rm(path, { force: true }),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

// On Windows a virus scanner or the search index holds a file open for a moment.
const BUSY = ['EBUSY', 'EPERM', 'EACCES'];
const WAITS = [20, 40, 80, 160, 200];
const isBusy = (e: unknown) => BUSY.includes((e as NodeJS.ErrnoException).code ?? '');

const tempPath = (path: string) => join(dirname(path), `.agenda-${randomUUID()}.tmp`);
const TEMP = /^\.agenda-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;

export type SyncDisk = {
  platform: string;
  sleep(ms: number): void;
  writeFile(path: string, text: string, options: { mode: number; flag: string; flush: boolean }): void;
  rename(from: string, to: string): void;
  remove(path: string): void;
};
const REAL_SYNC: SyncDisk = {
  platform: process.platform,
  sleep: (ms) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  },
  writeFile: writeFileSync,
  rename: renameSync,
  remove: (path) => rmSync(path, { force: true }),
};

function replaceNow(path: string, text: string, disk: SyncDisk): void {
  const temp = tempPath(path);
  try {
    disk.writeFile(temp, text, { mode: 0o600, flag: 'wx', flush: true });
    for (let i = 0; ; i++) {
      try {
        disk.rename(temp, path);
        break;
      } catch (e) {
        const wait = WAITS[i];
        if (disk.platform !== 'win32' || !isBusy(e) || wait === undefined) throw e;
        disk.sleep(wait);
      }
    }
  } catch (e) {
    try {
      disk.remove(temp);
    } catch {
      // the next start sweeps it
    }
    throw e;
  }
}

/** `wanted` is asked right before the file is replaced. */
async function replace(path: string, text: string, disk: SnapshotDisk, wanted: () => boolean): Promise<void> {
  const temp = tempPath(path);
  try {
    await disk.writeFile(temp, text, { mode: 0o600, flag: 'wx', flush: true });
    for (let i = 0; ; i++) {
      try {
        if (!wanted()) throw Object.assign(new Error('closed'), { code: 'closed' });
        return await disk.rename(temp, path);
      } catch (e) {
        const wait = WAITS[i];
        if (disk.platform !== 'win32' || !isBusy(e) || wait === undefined) throw e;
        await disk.sleep(wait);
      }
    }
  } catch (e) {
    await disk.remove(temp).catch(() => {});
    throw e;
  }
}

/**
 * Writes the agenda so that only the owner may read it, and the file is the old one or all of the new one. One at a
 * time: of those that come meanwhile only the last is written.
 */
export function createSnapshotWriter(deps: {
  path: string;
  onError: (code: string) => void;
  disk?: Partial<SnapshotDisk>;
  sync?: Partial<SyncDisk>;
}): { write(snapshot: AgendaSnapshot): Promise<void>; writeNow(snapshot: AgendaSnapshot): void } {
  const disk = { ...REAL_DISK, ...deps.disk };
  const sync = { ...REAL_SYNC, platform: disk.platform, ...deps.sync };
  let next: AgendaSnapshot | undefined;
  let running: Promise<void> | undefined;
  let closed = false;
  let final: string | undefined;

  async function run(): Promise<void> {
    await swept;
    while (next) {
      const text = `${JSON.stringify(next)}\n`;
      next = undefined;
      try {
        await replace(deps.path, text, disk, () => !closed);
        // The quit came while this one was renamed: what it wrote is the last word.
        if (final !== undefined) replaceNow(deps.path, final, sync);
      } catch (e) {
        deps.onError((e as NodeJS.ErrnoException).code ?? 'failed');
      }
    }
    running = undefined;
  }

  const write = (snapshot: AgendaSnapshot) => {
    if (closed) return Promise.resolve();
    next = snapshot;
    running ??= run();
    return running;
  };
  /** For the quit: written before this returns, and nothing that was under way is written after it. */
  const writeNow = (snapshot: AgendaSnapshot) => {
    closed = true;
    next = undefined;
    final = `${JSON.stringify(snapshot)}\n`;
    try {
      replaceNow(deps.path, final, sync);
    } catch (e) {
      deps.onError((e as NodeJS.ErrnoException).code ?? 'failed');
    }
  };
  const swept = sweep(dirname(deps.path), disk).catch(() => {});
  return { write, writeNow };
}

/** What writes that were cut off left behind. */
async function sweep(dir: string, disk: SnapshotDisk): Promise<void> {
  for (const name of await readdir(dir).catch(() => [] as string[]))
    if (TEMP.test(name)) await disk.remove(join(dir, name)).catch(() => {});
}

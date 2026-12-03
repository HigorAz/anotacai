import { lstatSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BRAND_FILE } from '../../shared/brand.ts';

// Until 2026-11-26 the app was called Resenha and kept its data in a folder of that name. At the first start
// under the new name that folder is moved, whole, to the new one. This file and notes.ts beside it are the only
// code that knows the earlier name.

export const EARLIER_FOLDER = 'Resenha';
/** Written into the data folder when it is moved: the notes still have to follow (notes.ts). */
export const STATE_FILE = 'brand-migration.json';
export type MigrationState = { from: string; notes: 'pending' | 'done' };

/**
 * What the app itself keeps in its data folder. A folder with none of these holds nothing of the owner's: only
 * what Chromium writes at any start, also at one that ends before the app reads its settings (a test build
 * started without its folder leaves such a folder behind, measured on 2026-11-26).
 */
const OURS = ['settings.json', 'sessions', 'models', STATE_FILE];
/** Where such a folder goes, inside the data folder, when the earlier one takes its place. Never deleted. */
export const SET_ASIDE = 'set-aside-at-move';

/** What Chromium keeps in a data folder while an app runs on it. Stale in a folder that was moved. */
const LOCKS = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'] as const;
/** How many folders set aside are told apart before the move is refused. */
const SET_ASIDE_MOST = 20;

export type MoveIo = {
  /** A file, a folder or a link with this name, whatever it points to. */
  exists: (path: string) => boolean;
  rename: (from: string, to: string) => void;
  /** What a link points to; undefined when there is none or it is no link. */
  readLink: (path: string) => string | undefined;
  /** Whether this process exists and is the earlier app. Only asked, never signalled. */
  alive: (pid: number) => boolean;
  /** Whether this process exists, whatever it runs: for the lock of the new folder. */
  running: (pid: number) => boolean;
  /** A file's text; undefined when it cannot be read. */
  read: (path: string) => string | undefined;
  remove: (path: string) => void;
  write: (path: string, text: string) => void;
};

/** A start that must not go on: the sentence is for the owner. */
export class MoveRefused extends Error {}

const running = (lock: string) =>
  'Resenha, the earlier name of this app, is still running. Quit it (right-click its menu bar icon, Quit), ' +
  'then open Anotaçaí again: your settings and recordings move over at that start. If Resenha is not ' +
  `running, delete ${lock} and open Anotaçaí again.`;
const failed = (code: string) =>
  `The settings and recordings of Resenha, the earlier name of this app, could not be moved to their new ` +
  `folder${code ? ` (${code})` : ''}. Nothing was changed. Quit Resenha if it is open, then open Anotaçaí again.`;

/**
 * The process that holds the folder, from the lock link "<host>-<pid>". The host is not compared: a computer's
 * name follows its network, so a running app could look like another computer's and have its folder moved
 * under it. The process is asked about instead.
 */
function holder(dir: string, io: MoveIo): number | undefined {
  const pid = /-(\d+)$/.exec(io.readLink(join(dir, LOCKS[0])) ?? '')?.[1];
  return pid === undefined ? undefined : Number(pid);
}

/**
 * `appData` is the folder that holds every app's data folder. Moves the earlier folder to the new name when
 * only the earlier one is there, and says so:
 * - `nothing`: there is no earlier folder;
 * - `both`: both are there and the new one holds settings, recordings or models: neither is touched, and the
 *   new one is used;
 * - `moved`: the earlier folder is now the new one, with the state file in it. A new folder that held nothing
 *   of the app's own is inside it now, as `set-aside-at-move`.
 * Refuses, with nothing changed, while the earlier app runs on its folder or when the move fails: starting on
 * an empty folder would look like a first start and hide what the owner has.
 */
export function moveEarlierData(appData: string, io: MoveIo): 'nothing' | 'both' | 'moved' {
  const from = join(appData, EARLIER_FOLDER);
  const to = join(appData, BRAND_FILE);
  if (!io.exists(from)) return 'nothing';
  const taken = io.exists(to);
  if (taken) {
    const held = holder(to, io);
    // Any process on the new folder's lock keeps it: it is this app, which the test for the earlier app misses.
    if (OURS.some((name) => io.exists(join(to, name))) || (held !== undefined && io.running(held)))
      return 'both';
  }
  const pid = holder(from, io);
  if (pid !== undefined && io.alive(pid)) throw new MoveRefused(running(join(from, LOCKS[0])));
  const refused = (error: unknown) =>
    new MoveRefused(failed((error as NodeJS.ErrnoException | null)?.code ?? ''));
  // First what the move leaves behind it, while the folder still has its earlier name: a start that ends
  // between two steps then leaves the earlier folder whole, and the next start does it all again.
  // The state file: without it the notes would never follow, so a move without it is refused.
  const stateFile = join(from, STATE_FILE);
  try {
    // One that is there and says pending is from a start that ended before the move. Anything else in its
    // place (an empty file left by a start that ended while writing it, a stray one) is written again.
    if (parseState(io.read(stateFile))?.notes !== 'pending') {
      const state: MigrationState = { from: EARLIER_FOLDER, notes: 'pending' };
      io.remove(stateFile);
      io.write(stateFile, `${JSON.stringify(state)}\n`);
    }
  } catch (error) {
    throw refused(error);
  }
  // The locks nobody holds: removed before the move, so that a lock taken on the new folder is never removed.
  for (const name of LOCKS) {
    try {
      io.remove(join(from, name));
    } catch {
      // Chromium takes over a lock nobody holds.
    }
  }
  let aside = join(from, SET_ASIDE);
  for (let n = 2; taken && io.exists(aside); n++) {
    if (n > SET_ASIDE_MOST) throw refused(undefined);
    aside = join(from, `${SET_ASIDE}-${n}`);
  }
  if (taken) {
    try {
      io.rename(to, aside);
    } catch (error) {
      throw refused(error);
    }
  }
  try {
    io.rename(from, to);
  } catch (error) {
    if (taken) {
      try {
        io.rename(aside, to); // as it was
      } catch {
        // The earlier folder is whole either way, and the next start finds no new folder in its way.
      }
    }
    throw refused(error);
  }
  return 'moved';
}

/** The state file's content, or undefined when it is not there or is not ours. */
export function parseState(text: string | undefined): MigrationState | undefined {
  if (text === undefined) return undefined;
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== 'object' || raw === null) return undefined;
    const { from, notes } = raw as Record<string, unknown>;
    if (from !== EARLIER_FOLDER || (notes !== 'pending' && notes !== 'done')) return undefined;
    return { from, notes };
  } catch {
    return undefined;
  }
}

/** The real file system. `alive` is the caller's: how to tell the earlier app differs by where this runs. */
export function fsMoveIo(alive: (pid: number) => boolean): MoveIo {
  return {
    exists(path) {
      try {
        lstatSync(path);
        return true;
      } catch (error) {
        // Anything but "not there" counts as there: the folder is then left alone.
        return (error as NodeJS.ErrnoException).code !== 'ENOENT';
      }
    },
    rename: renameSync,
    readLink(path) {
      try {
        return readlinkSync(path);
      } catch {
        return undefined;
      }
    },
    alive,
    running: processExists,
    read(path) {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return undefined;
      }
    },
    remove: (path) => rmSync(path, { force: true }),
    write: (path, text) => writeFileSync(path, text, { flag: 'wx' }),
  };
}

/** Signal 0 only asks whether the process exists; EPERM means it does, as another user's. */
export function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Whether the process is the earlier app, so that a lock left by a crash whose number another program got later
 * does not stop the move for good. `commandOf` answers the program's path, or undefined when it cannot tell:
 * then the process counts as the earlier app, since moving the folder under a running app is the worse mistake.
 * The earlier app run from its sources is called Electron, so that name counts too.
 */
export function isEarlierApp(pid: number, commandOf: (pid: number) => string | undefined): boolean {
  if (!processExists(pid)) return false;
  const command = commandOf(pid);
  return (
    command === undefined || /(^|[\\/])(Resenha|Electron)( Helper[^\\/]*)?(\.exe)?$/i.test(command.trim())
  );
}

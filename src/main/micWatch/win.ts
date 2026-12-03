import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { readFile as fsReadFile, rm, stat } from 'node:fs/promises';
import { win32 } from 'node:path';
import type { Timers } from '../../core/recording/captures.ts';
import {
  decodeRegExport,
  isMicRegistry,
  micExportArgs,
  parseMicRegistry,
  regPath,
} from '../../core/recording/micRegistry.ts';

// The microphone watch on Windows: reg.exe reads the system's record of which apps use the microphone
// (core/recording/micRegistry.ts) every MIC_POLL_MS, one read at a time, and each change goes to the same ad hoc
// prompt as on macOS (callWatch.ts), which waits 5 s of use before it offers. Anotaçaí's own use is left out.
// A registry that cannot be read three times in a row, or no Windows folder to run reg.exe from, turns detection off: the settings say so, the microphone
// counts as idle, and it is tried again every MIC_RETRY_MS. Reminders and manual starts work either way. Logs
// name an app by its executable only, never its folder.

export const MIC_POLL_MS = 2000;
export const MIC_RETRY_MS = 30_000;
const MAX_EXPORT = 1024 * 1024;
const FAILURES_OFF = 3;

/** `final`: nothing will change by trying again soon, so detection is off at once. */
export type MicRead = { ok: true; stdout: string } | { ok: false; code: string; final?: true };
export type MicWatchState = 'on' | 'off';

export type WinMicWatchDeps = {
  read(): Promise<MicRead>;
  timers: Timers;
  /** Anotaçaí's own executable, by each of its paths (ownPaths). */
  own: string | readonly string[];
  live(on: boolean): void;
  /** The registry cannot be read: until it can, nobody knows whether another app has the microphone. */
  unknown?(): void;
  state(state: MicWatchState): void;
  log(line: string): void;
  /** Removes what a read may have left (the export file): at start, before the first read, and at stop. */
  clear?: () => Promise<void> | void;
};

/** An app by the last part of its name: the executable, or the package of a packaged app. */
const shortName = (app: string) => win32.basename(app);

export function startWinMicWatch(deps: WinMicWatchDeps): { stop(): void } {
  let stopped = false;
  let timer: unknown;
  let failures = 0;
  let state: MicWatchState | undefined;
  let live: boolean | undefined;
  let users = '';

  const setState = (next: MicWatchState) => {
    if (next === state) return;
    state = next;
    deps.state(next);
  };
  const setLive = (on: boolean) => {
    if (on === live) return;
    live = on;
    deps.live(on);
  };

  function failed(code: string, final = false): number {
    failures++;
    if (failures < FAILURES_OFF && !final) return MIC_POLL_MS;
    if (state !== 'off') deps.log(`mic-watch: cannot read the registry (${code})`);
    setState('off');
    setLive(false);
    // Idle for the offer, so no call stays live for ever; not known for who must not take it for idle. Told
    // last, and what is read next is told whatever it is.
    live = undefined;
    deps.unknown?.();
    users = '';
    return MIC_RETRY_MS;
  }

  function read(result: MicRead): number {
    if (!result.ok) return failed(result.code, result.final === true);
    if (!isMicRegistry(result.stdout)) return failed('not-the-key');
    failures = 0;
    setState('on');
    const { inUseBy } = parseMicRegistry(result.stdout, deps.own);
    const names = inUseBy.map(shortName).join(', ');
    if (names !== users || live === undefined)
      deps.log(names === '' ? 'mic-watch: idle' : `mic-watch: in use by ${names}`);
    users = names;
    setLive(inUseBy.length > 0);
    return MIC_POLL_MS;
  }

  async function poll(first = false): Promise<void> {
    timer = undefined;
    if (first) {
      try {
        await deps.clear?.();
      } catch {
        // A file that cannot go now is replaced by the next export.
      }
      if (stopped) return;
    }
    let wait: number;
    try {
      const result = await deps.read();
      if (stopped) return;
      wait = read(result);
    } catch {
      if (stopped) return;
      wait = failed('error');
    }
    timer = deps.timers.set(() => void poll(), wait);
  }

  void poll(true);
  return {
    stop() {
      stopped = true;
      if (timer !== undefined) deps.timers.clear(timer);
      timer = undefined;
      void Promise.resolve()
        .then(() => deps.clear?.())
        .catch(() => {});
    },
  };
}

type ExecFile = (
  file: string,
  args: readonly string[],
  options: {
    shell: false;
    windowsHide: true;
    timeout: number;
    maxBuffer: number;
    encoding: 'utf8';
  },
  done: (error: (Error & { code?: unknown; killed?: boolean }) | null, stdout: string) => void,
) => unknown;

const codeOf = (error: Error & { code?: unknown; killed?: boolean }): string => {
  if (error.killed) return 'timeout';
  const { code } = error;
  if (typeof code === 'number') return `exit-${code}`;
  return typeof code === 'string' && /^[A-Z_]{1,60}$/.test(code) ? code : 'error';
};

/**
 * One run of reg.exe as a program, never through a shell: `reg export` of the key to `temp`, a file in app data,
 * read as UTF-16 (decodeRegExport) and removed. Its text, unlike that of `reg query`, does not depend on the code
 * page of the console, so a user folder in any letters reads back exactly. What fails says only its code.
 */
export function regRead(deps: {
  env: Record<string, string | undefined>;
  temp: string;
  run?: ExecFile;
  readFile?: (path: string) => Promise<Uint8Array>;
  size?: (path: string) => Promise<number>;
  remove?: (path: string) => Promise<void>;
}): () => Promise<MicRead> {
  const run = deps.run ?? (execFile as unknown as ExecFile);
  const readFile = deps.readFile ?? ((path: string) => fsReadFile(path));
  const size = deps.size ?? (async (path: string) => (await stat(path)).size);
  const remove = deps.remove ?? ((path: string) => rm(path, { force: true }));
  const file = regPath(deps.env);
  const options = {
    shell: false,
    windowsHide: true,
    timeout: 5000,
    // reg export writes to the file; what it prints is a line.
    maxBuffer: 64 * 1024,
    encoding: 'utf8',
  } as const;
  return async () => {
    if (file === undefined) return { ok: false, code: 'no-windows-folder', final: true };
    try {
      const error = await new Promise<Parameters<Parameters<ExecFile>[3]>[0]>((resolve) => {
        run(file, micExportArgs(deps.temp), options, (e) => resolve(e));
      });
      if (error) return { ok: false, code: codeOf(error) };
      let bytes: Uint8Array;
      try {
        // Checked before it is read: a file that big is no export of this key.
        if ((await size(deps.temp)) > MAX_EXPORT) return { ok: false, code: 'too-large' };
        bytes = await readFile(deps.temp);
      } catch {
        return { ok: false, code: 'no-file' };
      }
      return { ok: true, stdout: decodeRegExport(bytes) };
    } finally {
      await remove(deps.temp).catch(() => {});
    }
  };
}

/** Removes the export file of regRead, if there is one. */
export function regClear(
  temp: string,
  remove: (path: string) => Promise<void> = (path) => rm(path, { force: true }),
): () => Promise<void> {
  return () => remove(temp);
}

/** Anotaçaí's executable by its path and, on Windows, its long path, which an 8.3 short name may hide. */
export function ownPaths(
  execPath: string,
  realpath: (path: string) => string = realpathSync.native,
): string[] {
  let long: string;
  try {
    long = realpath(execPath);
  } catch {
    return [execPath];
  }
  return long === execPath ? [execPath] : [execPath, long];
}

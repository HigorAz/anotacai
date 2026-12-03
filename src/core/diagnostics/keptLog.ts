// The app's own log file, for the few lines somebody has to be able to read afterwards. What a packaged app
// writes to its console is kept nowhere on macOS (measured 2026-12-02: none of its lines in the system log), so
// a line that someone has to be able to read afterwards goes here: where the live window was dragged to, and
// what the voices of a recording were counted as. Lines hold numbers and codes, never a title, a name, a note or
// a word of a meeting, as every log line of the app.

/** Its name, in the app's data folder. */
export const KEPT_LOG_FILE = 'diagnostics.log';
/** The file is cut back to `KEPT_LOG_KEEP` once it is longer than this (in characters). */
export const KEPT_LOG_MAX = 256 * 1024;
/** What is left of it then: its newest lines. */
export const KEPT_LOG_KEEP = 128 * 1024;
/** One line is no longer than this: a line is a few numbers, and nothing long belongs in it. */
export const KEPT_LINE_MAX = 300;

/** A line as the file holds it: the time, then the text on one line. */
export function keptLine(at: number, text: string): string {
  const one = text
    .replace(/\p{Cc}+/gu, ' ')
    .trim()
    .slice(0, KEPT_LINE_MAX);
  return `${new Date(at).toISOString()} ${one}\n`;
}

/**
 * The file cut back to its newest whole lines, when it grew past `max`; undefined while it has not, so nothing
 * is written.
 */
export function trimmedLog(text: string, max = KEPT_LOG_MAX, keep = KEPT_LOG_KEEP): string | undefined {
  if (text.length <= max) return undefined;
  const tail = text.slice(-keep);
  const first = tail.indexOf('\n');
  // The first of them is the end of a line that was cut: it goes.
  return first === -1 ? '' : tail.slice(first + 1);
}

export type KeptLogDisk = {
  append(file: string, text: string): void;
  read(file: string): string;
  write(file: string, text: string): void;
};

/** After this many lines the length of the file is looked at again. */
export const KEPT_LOG_LOOK_EVERY = 200;

/**
 * Adds lines to the file. A log never breaks what it logs: a disk that fails costs the line, silently. The file
 * is looked at when the first line is added and every `KEPT_LOG_LOOK_EVERY` lines after, and cut back then.
 */
export function createKeptLog(deps: { file: string; disk: KeptLogDisk; now?: () => number }) {
  const now = deps.now ?? Date.now;
  let added = 0;
  const cut = () => {
    try {
      const less = trimmedLog(deps.disk.read(deps.file));
      if (less !== undefined) deps.disk.write(deps.file, less);
    } catch {
      // None yet, or one that cannot be read: nothing to cut.
    }
  };
  return {
    add(text: string): void {
      if (added % KEPT_LOG_LOOK_EVERY === 0) cut();
      added++;
      try {
        deps.disk.append(deps.file, keptLine(now(), text));
      } catch {
        // The line is lost.
      }
    },
  };
}

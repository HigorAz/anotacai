import type { Timers } from '../../core/recording/captures.ts';
import { parseWindowLine, type WindowPerson } from '../../core/transcript/callWindow.ts';
import type { WatchChild } from '../micWatch/mac.ts';

// The helper's `teams watch` as a process that runs while a recording does (macOS only): each line is one look
// at the window of a Microsoft Teams call, with who its People panel or its captions show as speaking
// (core/transcript/callWindow.ts). The helper is told the names the app knows and whether it may open the People
// panel itself, on its stdin, again whenever they change, and ends when stdin closes. One that ends by itself is
// started again after a while, longer each time, up to a minute. Only codes are logged: never a name.
//
// The helper opens the panel for a while and closes it again (TeamsWatch.swift, PeopleOpener). When the watch is
// stopped while a panel it opened is open, the helper closes it before it goes: it is given END_GRACE_MS from
// the end of its stdin, and what it says of the panel in that time is still passed on.

export type TeamsWatchDeps = {
  spawn(): WatchChild;
  timers: Timers;
  /** The names the app knows of the people in the meeting (its invite): a caption by one of them is told. */
  names(): string[];
  /** Whether the helper may open the People panel of the call that is on: the switch, and nothing done yet. */
  opens(): boolean;
  /**
   * The owner's switch alone (Settings.callWindowOpensPeople). The helper asks it before it opens again a panel
   * that Teams closed at once, when `opens` already says no for that call.
   */
  allows(): boolean;
  /** What the helper did about the People panel: its code (core/transcript/callWindow.ts peopleNoteLine). */
  did?(code: string): void;
  /** One look at the window; `at` is the time of the helper's clock in ms. */
  read(read: { at: number; people?: WindowPerson[]; caption?: string }): void;
  /** The helper cannot look, by its own code (`not-trusted`: Accessibility is not allowed). Told once a run. */
  cannot?(code: string): void;
  log(code: string): void;
};

const AGAIN_MS = [1000, 5000, 15_000, 60_000];
/** A line is at most a few hundred rows of a name each: more is not one. */
const LINE_MOST = 200_000;
/** How long a helper whose stdin was closed has to close the panel it opened, before it is ended. */
export const END_GRACE_MS = 2000;

export function startTeamsWatch(deps: TeamsWatchDeps): { stop(): void; tell(): void } {
  let child: WatchChild | undefined;
  let stopped = false;
  let tries = 0;
  let timer: unknown;
  const said = new Set<string>();

  /** The names the app knows and whether the panel may be opened, as they are now: a line to the helper. */
  function tell(to: WatchChild | undefined = child): void {
    try {
      to?.stdin?.write(
        `${JSON.stringify({ names: deps.names(), openPeople: deps.opens(), peopleAllowed: deps.allows() })}\n`,
      );
    } catch {
      deps.log('teams-watch-names');
    }
  }

  function begin(): void {
    timer = undefined;
    if (stopped) return;
    let c: WatchChild;
    try {
      c = deps.spawn();
    } catch {
      deps.log('teams-watch-spawn');
      again();
      return;
    }
    child = c;
    let rest = '';
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      if (child === c) child = undefined;
      again();
    };
    c.stdout?.setEncoding('utf8');
    c.stdout?.on('data', (text: string) => {
      rest += text;
      const lines = rest.split('\n');
      rest = lines.pop() ?? '';
      if (rest.length > LINE_MOST) rest = '';
      for (const line of lines) {
        const found = parseWindowLine(line);
        if (!found) continue;
        // After the stop, only what it did about the panel is heard: a look belongs to a recording that is over.
        if (stopped && found.type !== 'note') continue;
        // A helper that looks is one that works. What it did about the People panel does not say so: one that
        // ends right after a press is not started again any sooner for it.
        if (found.type !== 'note') tries = 0;
        if (found.type === 'read') {
          const { type: _, ...read } = found;
          deps.read(read);
        } else if (found.type === 'note') {
          deps.did?.(found.code);
        } else if (!said.has(found.code)) {
          said.add(found.code);
          deps.log(`teams-watch-${found.code}`);
          deps.cannot?.(found.code);
        }
      }
    });
    c.on('exit', end);
    c.on('error', () => {
      deps.log('teams-watch-error');
      end();
    });
    // A helper whose input cannot be written looks without the names: the panel still tells.
    c.stdin?.on('error', () => {});
    tell(c);
  }

  function again(): void {
    if (stopped) return;
    const wait = AGAIN_MS[Math.min(tries, AGAIN_MS.length - 1)] ?? 60_000;
    tries++;
    timer = deps.timers.set(begin, wait);
  }

  begin();
  return {
    /** The settings or the meeting changed: the helper is told again. */
    tell: () => tell(),
    stop() {
      stopped = true;
      if (timer !== undefined) deps.timers.clear(timer);
      const c = child;
      child = undefined;
      if (!c) return;
      c.stdin?.end();
      let gone = false;
      const kill = deps.timers.set(() => {
        if (!gone) c.kill();
      }, END_GRACE_MS);
      c.on('exit', () => {
        gone = true;
        deps.timers.clear(kill);
      });
    },
  };
}

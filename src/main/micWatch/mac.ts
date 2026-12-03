import type { Readable, Writable } from 'node:stream';
import { parseMicLine } from '../../core/recording/callWatch.ts';
import type { Timers } from '../../core/recording/captures.ts';

// The helper's `mic watch` as a process that runs as long as the app (macOS only). Each line says whether the
// default microphone is used by any process; the debounce and Anotaçaí's own capture are the prompt's business
// (callWatch.ts). A helper that ends is started again after a while, longer each time, up to a minute. stop
// closes its stdin, which ends it, and kills it as well. Only codes are logged.

export type WatchChild = {
  stdout: Readable | null;
  stdin: Writable | null;
  on(event: 'exit', listener: () => void): unknown;
  on(event: 'error', listener: (e: Error) => void): unknown;
  kill(): boolean;
};

export type MicWatchDeps = {
  spawn(): WatchChild;
  timers: Timers;
  live(on: boolean): void;
  /** The helper ended: until it runs again nobody knows whether another app has the microphone. */
  unknown?(): void;
  log(code: string): void;
};

const AGAIN_MS = [1000, 5000, 15_000, 60_000];

export function startMicWatch(deps: MicWatchDeps): { stop(): void } {
  let child: WatchChild | undefined;
  let stopped = false;
  let tries = 0;
  let timer: unknown;

  function begin(): void {
    timer = undefined;
    if (stopped) return;
    let c: WatchChild;
    try {
      c = deps.spawn();
    } catch {
      deps.log('mic-watch-spawn');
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
      // Unknown again. For the offer that is as if it were idle, so no call stays live for ever; who must not
      // take it for idle (the end of a call that is recorded) is told that it is not known.
      deps.live(false);
      deps.unknown?.();
      again();
    };
    c.stdout?.setEncoding('utf8');
    c.stdout?.on('data', (text: string) => {
      rest += text;
      const lines = rest.split('\n');
      rest = lines.pop() ?? '';
      if (rest.length > 1000) rest = '';
      for (const line of lines) {
        const m = parseMicLine(line);
        if (!m) continue;
        if ('live' in m) {
          tries = 0;
          deps.live(m.live);
        } else deps.log(`mic-watch-${m.error}`);
      }
    });
    c.on('exit', end);
    c.on('error', () => {
      deps.log('mic-watch-error');
      end();
    });
  }

  function again(): void {
    if (stopped) return;
    const wait = AGAIN_MS[Math.min(tries, AGAIN_MS.length - 1)] ?? 60_000;
    tries++;
    timer = deps.timers.set(begin, wait);
  }

  begin();
  return {
    stop() {
      stopped = true;
      if (timer !== undefined) deps.timers.clear(timer);
      const c = child;
      child = undefined;
      c?.stdin?.end();
      c?.kill();
    },
  };
}

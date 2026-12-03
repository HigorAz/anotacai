import { parseCaptureMessage } from './captureProtocol.ts';
import type { Timers } from './captures.ts';
import type { CapturePort } from './windowSource.ts';

// The names of the microphones, for the settings. A capture window is opened for the question alone and closed
// once it answered: a recording that runs has a window of its own, which this never touches. No names (an empty
// list) when the window cannot be made, goes away, or does not answer in time.

export const DEVICES_ANSWER_MS = 5000;

/** hold: the owner asked for the look, so the window may hold the system's microphone for it (captureProtocol.ts). */
export function askMicrophones(port: CapturePort, timers: Timers, hold = false): Promise<string[]> {
  return new Promise((resolve) => {
    let over = false;
    let asked = false;
    let timer: unknown;
    const end = (names: string[]) => {
      if (over) return;
      over = true;
      timers.clear(timer);
      try {
        port.close();
      } catch {
        // A window that cannot be destroyed is gone already.
      }
      resolve(names);
    };
    timer = timers.set(() => end([]), DEVICES_ANSWER_MS);
    try {
      port.open(
        (raw) => {
          if (over) return;
          const m = parseCaptureMessage(raw);
          if (m?.type === 'ready' && !asked) {
            asked = true;
            port.send(hold ? { type: 'devices', id: 1, hold: true } : { type: 'devices', id: 1 });
          } else if (m?.type === 'devices' && m.id === 1) end(m.names);
        },
        () => end([]),
      );
    } catch {
      end([]);
    }
  });
}

/**
 * Looks one after the other, and never a queue of them: while one runs, every look asked for shares the one
 * that runs next, which may hold the microphone if any of them may. A look that fails gives no names.
 */
export function oneLookAtATime(
  ask: (hold: boolean) => Promise<string[]>,
): (hold: boolean) => Promise<string[]> {
  let running: Promise<string[]> | undefined;
  let next: { hold: boolean; answer: Promise<string[]> } | undefined;
  const run = (hold: boolean): Promise<string[]> => {
    const mine = ask(hold)
      .catch(() => [])
      .finally(() => {
        if (running === mine) running = undefined;
      });
    running = mine;
    return mine;
  };
  return (hold) => {
    // One that waits is owed the next run: whoever asks before it starts joins it, also in the moment between
    // the end of the look that ran and the start of the one that waits.
    if (next) {
      next.hold ||= hold;
      return next.answer;
    }
    const before = running;
    if (!before) return run(hold);
    const waiting = { hold, answer: Promise.resolve<string[]>([]) };
    waiting.answer = before.then(() => {
      next = undefined;
      return run(waiting.hold);
    });
    next = waiting;
    return waiting.answer;
  };
}

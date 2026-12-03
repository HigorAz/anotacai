import type { Agenda, RecordingStatus } from '../../shared/types.ts';
import { currentUntil } from '../calendar/agenda.ts';
import { startMs } from '../calendar/overlap.ts';

const MINUTE = 60_000;
const SECOND = 1000;

/**
 * Milliseconds until the menu bar text can change: every second in the last minute before a start or before the
 * end of a running meeting, else the next minute of the clock, or the next whole minute before one of those.
 */
export function nextTickDelay(now: Date, agenda: Agenda): number {
  const t = now.getTime();
  const starts = agenda.next.map(startMs);
  const waits = [...starts, ...agenda.current.map(currentUntil)].map((m) => m - t).filter((w) => w > 0);
  if (waits.some((w) => w <= MINUTE)) return SECOND - (t % SECOND);
  return Math.min(MINUTE - (t % MINUTE), ...waits.map((w) => w % MINUTE || MINUTE));
}

function tickDelay(now: Date, agenda: Agenda, recording: RecordingStatus): number {
  const t = now.getTime();
  if (recording.state === 'recording') return SECOND - (t % SECOND);
  // Paused and saving show a fixed text.
  return recording.state === 'idle' ? nextTickDelay(now, agenda) : MINUTE - (t % MINUTE);
}

export type TickerDeps = {
  now: () => Date;
  /** Starts a timer and returns what cancels it. */
  setTimer: (fn: () => void, ms: number) => () => void;
  agenda: (now: Date) => Agenda;
  recording: () => RecordingStatus;
  render: (agenda: Agenda, recording: RecordingStatus, now: Date) => void;
  onError?: (error: unknown) => void;
};

/**
 * Keeps the display current. Every tick reads the clock again and nothing is counted, so a sleep, a late timer
 * or a changed clock cannot leave it wrong. Call `refresh` on wake and whenever the data changes; asked for while
 * rendering, it runs once after it. There is never more than one timer.
 */
export function createTicker(deps: TickerDeps): { start(): void; refresh(): void; stop(): void } {
  let cancel: (() => void) | undefined;
  let running = false;
  let busy = false;
  let again = false;

  function showNow(): number {
    let delay = MINUTE;
    try {
      const now = deps.now();
      const agenda = deps.agenda(now);
      const recording = deps.recording();
      delay = tickDelay(now, agenda, recording);
      deps.render(agenda, recording, now);
    } catch (e) {
      try {
        deps.onError?.(e);
      } catch {
        // A log that fails must not stop the clock.
      }
    }
    return delay;
  }

  function tick(): void {
    if (busy) {
      again = true;
      return;
    }
    cancel?.();
    cancel = undefined;
    if (!running) return;
    busy = true;
    again = false;
    let delay = showNow();
    if (again && running) {
      // Once, so a render that always asks cannot hang the app. What it still wants waits a second.
      again = false;
      delay = showNow();
      if (again) delay = Math.min(delay, SECOND);
    }
    busy = false;
    if (running) cancel = deps.setTimer(tick, delay);
  }

  return {
    start() {
      running = true;
      tick();
    },
    refresh: tick,
    stop() {
      running = false;
      cancel?.();
      cancel = undefined;
    },
  };
}

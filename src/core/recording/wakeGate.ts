import type { Timers } from './captures.ts';

// Which wakes of the system are wakes of the owner (ruling FM: only a real wake or a click reopens the
// microphone). A sleeping Mac wakes now and then without its owner (dark wakes), and the system may announce
// those as a resume too, so a resume alone wakes nothing. It counts once the owner touched the machine after it:
// the system's idle time is shorter than the time since the resume. An unlock of the screen or a user that
// becomes active again wakes at once. A click on record or resume is a wake as well; the service does that.

export type WakeGateDeps = {
  timers: Timers;
  /** Seconds since the last input of the owner, as the system counts them. May throw. */
  idleSec(): number;
  suspend(): void;
  wake(): void;
};

export const WAKE_POLL_MS = 1000;

export function createWakeGate(deps: WakeGateDeps) {
  const { timers } = deps;
  let asleep = false;
  let poll: unknown;
  let since = 0; // ms of polling since the resume

  function stopPolling(): void {
    if (poll !== undefined) timers.clear(poll);
    poll = undefined;
  }

  function wake(): void {
    stopPolling();
    if (!asleep) return;
    asleep = false;
    deps.wake();
  }

  function look(): void {
    poll = undefined;
    since += WAKE_POLL_MS;
    let idle: number;
    try {
      idle = deps.idleSec();
    } catch {
      idle = Number.POSITIVE_INFINITY;
    }
    if (Number.isFinite(idle) && idle * 1000 < since) wake();
    else poll = timers.set(look, WAKE_POLL_MS);
  }

  return {
    suspend(): void {
      stopPolling();
      if (asleep) return;
      asleep = true;
      deps.suspend();
    },
    resume(): void {
      if (!asleep) return;
      stopPolling();
      since = 0;
      poll = timers.set(look, WAKE_POLL_MS);
    },
    /** The screen was unlocked or the user became active. */
    unlocked: wake,
    stop: stopPolling,
  };
}

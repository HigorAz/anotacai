import { CALL_OVER_MS } from '../recording/callWatch.ts';
import type { Timers } from '../recording/captures.ts';

// The People panel of a call is opened by the app once in a call (the helper's `teams watch` presses its button,
// TeamsWatch.swift). The helper keeps that for as long as it runs, and it runs only while a recording does: a
// second recording in the same call starts a helper that knows nothing of the first. So what was done in a call
// is kept here, in the app, across recordings: once the helper said anything about the panel (it pressed, it
// found it open, the owner closed it), no helper is let open it again until the call is over.
//
// A call is over as it is for the rest of the app (callWatch.ts): every other app let go of the microphone
// CALL_OVER_MS ago and none took it since. The owner chose that a panel that went away stays closed for the
// call (2026-12-02); found by the security review of the change, which showed that "once in a call" was once in
// a recording.

/**
 * Should the microphone watch never say that the call is over (it cannot tell on this computer), a call is taken
 * to be over this long after the panel was first seen to: no call lasts longer, and without it People would be
 * opened in one call a run of the app.
 */
export const PEOPLE_SETTLED_MOST_MS = 6 * 3600_000;

export type PeopleOnce = {
  /** Whether a helper may open the panel now: nothing was done about it in the call that is on. */
  may(): boolean;
  /** A helper said what it did about the panel (any of its notes): the call is settled. */
  did(): void;
  /** What the microphone watch says of the other apps: in use, let go, or not known. */
  mic(state: 'live' | 'idle' | 'unknown'): void;
};

/** `changed`: what `may` says is another now, so a helper that runs is told. */
export function createPeopleOnce(deps: { timers: Timers; changed?(): void }): PeopleOnce {
  let settled = false;
  let idle = false;
  let over: unknown;
  let longest: unknown;
  const forget = (timer: unknown): undefined => {
    if (timer !== undefined) deps.timers.clear(timer);
    return undefined;
  };
  const free = (): void => {
    over = forget(over);
    longest = forget(longest);
    if (!settled) return;
    settled = false;
    deps.changed?.();
  };
  const wait = (): void => {
    over = forget(over);
    if (settled && idle) over = deps.timers.set(free, CALL_OVER_MS);
  };
  return {
    may: () => !settled,
    did() {
      if (settled) return;
      settled = true;
      longest = deps.timers.set(free, PEOPLE_SETTLED_MOST_MS);
      wait();
      deps.changed?.();
    },
    mic(state) {
      idle = state === 'idle';
      wait();
    },
  };
}

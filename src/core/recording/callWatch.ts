import type { Timers } from './captures.ts';
import {
  IDLE_MS,
  isForbidden,
  NO_CALL,
  type Offer,
  type PromptContext,
  type PromptState,
  prompt,
} from './prompt.ts';

// Runs prompt.ts for the app: it keeps the state, sets the timer each step asks for (lookAt) and hands an offer
// to the shell, which shows the ad hoc card or notification. The microphone comes from the helper's `mic watch`
// (one JSON line per change); the context is read at each step, so own capture, recording and the meeting that
// is on count as they are then. Times are of a clock that counts sleep and does not jump.

export type MicLine = { live: boolean } | { error: string };

/** One line of `mic watch`: live or idle, or an error code. Anything else is nothing. */
export function parseMicLine(line: string): MicLine | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line.trim());
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const { live, error } = value as Record<string, unknown>;
  if (typeof live === 'boolean') return { live };
  if (typeof error === 'string' && /^[a-z][a-z-]{0,40}$/.test(error)) return { error };
  return undefined;
}

export type CallWatchDeps = {
  timers: Timers;
  now(): number;
  context(): PromptContext;
  offer(offer: Offer): void;
  /** The call is over: every other app let go of the microphone CALL_OVER_MS ago and none took it since. */
  over?(): void;
};

/**
 * How long the microphone must stay idle before a call counts as over: as long as the offer waits before it
 * takes what comes next for another call (prompt.ts). Apps let go of the microphone for a moment (a change of
 * device, a mute in some of them); were the question about a call to go sooner than a new one can come, a mute
 * of 20 s would lose it for the rest of the call.
 */
export const CALL_OVER_MS = IDLE_MS;

export function createCallWatch(deps: CallWatchDeps) {
  const { timers } = deps;
  let state: PromptState = NO_CALL;
  let timer: unknown;
  let stopped = false;
  // Its own timer: `over` is about the microphone alone, whatever the offer made of the call.
  let live = false;
  let overTimer: unknown;

  function heard(now: boolean): void {
    if (now === live) return;
    live = now;
    if (overTimer !== undefined) timers.clear(overTimer);
    overTimer = undefined;
    if (!live)
      overTimer = timers.set(() => {
        overTimer = undefined;
        if (!stopped) deps.over?.();
      }, CALL_OVER_MS);
  }

  function step(e: Parameters<typeof prompt>[1]): void {
    if (stopped) return;
    if (timer !== undefined) timers.clear(timer);
    timer = undefined;
    const next = prompt(state, e, deps.context());
    state = next.state;
    if (next.lookAt !== undefined) {
      const wait = Math.max(0, next.lookAt - deps.now());
      timer = timers.set(() => {
        timer = undefined;
        step({ type: 'look', at: deps.now() });
      }, wait);
    }
    if (next.offer) deps.offer(next.offer);
  }

  return {
    mic(live: boolean): void {
      if (!stopped) heard(live);
      step({ type: 'mic', live, at: deps.now() });
    },
    dismissed(): void {
      step({ type: 'dismissed', at: deps.now() });
    },
    /** Whether another app has the microphone now, as far as the watch was told. */
    micLive: (): boolean => live,
    /** Something in the context changed: own capture, recording, the rules or the meeting. */
    look(): void {
      step({ type: 'look', at: deps.now() });
    },
    /** What the owner accepts now may not be recorded as another meeting (ruling FJ). */
    forbidden(): boolean {
      return isForbidden(state, deps.now());
    },
    stop(): void {
      stopped = true;
      if (timer !== undefined) timers.clear(timer);
      timer = undefined;
      if (overTimer !== undefined) timers.clear(overTimer);
      overTimer = undefined;
    },
  };
}

export const OFFER_CLICK_MS = 120_000;

/** A card clicked long after it was shown may be about a call that is over: it opens the popover instead. */
export function offerClick(shownAt: number, clickedAt: number): 'record' | 'open' {
  const age = clickedAt - shownAt;
  return age >= 0 && age <= OFFER_CLICK_MS ? 'record' : 'open';
}

import type { RecordingStatus } from '../../shared/types.ts';
import type { Timers } from './captures.ts';

// When to stop a recording because its call is over. Pure: the shell feeds in what happens and keeps the state
// that comes back. Times are milliseconds of a clock that counts sleep and does not jump.
//
// A call is taken to be over when, in a recording during which another app had the microphone, every other app
// has let go of it for 15 s and nobody has made a sound for as long, on either side (`quiet`, which the
// recording service says: Status.callQuiet). Then the owner is asked, and the recording stops by itself 30 s
// later unless Keep recording is pressed (the owner's decision, 2026-11-27).
//
// What keeps it from stopping what goes on:
// - Some apps let go of the microphone when the owner mutes. Then the other side is still heard, and nothing
//   is asked while it is: both signs are needed, and either one coming back takes the question away.
// - A meeting in a room, recorded by hand, in which some app used the microphone for a moment (a dictation, a
//   voice note): the room talks on the owner's side, so it is not quiet; and a room's recording never heard an
//   other side, whose silence would then say nothing (the service asks that it was heard before).
// - A microphone watch that cannot say (its helper ended) is not an idle microphone: nothing is asked.
// - A recording with no call in it never had another app on the microphone, and is never asked.
// - Keep recording holds until another app takes the microphone again: the same quiet is not asked twice.
// - Paused, asleep or being finished, nothing is asked and a question that is shown goes. After a resume or a
//   wake the 15 s start again: the owner has just said, or shown, that the recording goes on.
// - The recording is stopped only while the question is still on the screen (the shell says): one that was
//   closed some other way counts as kept.

export const CALL_END_AFTER_MS = 15_000;
export const CALL_END_COUNTDOWN_MS = 30_000;
/** How long both sides must have been silent, in seconds of the recording, for the service to say `callQuiet`. */
export const CALL_END_QUIET_SEC = CALL_END_AFTER_MS / 1000;

export type Mic = 'live' | 'idle' | 'unknown';
export type CallEndEvent =
  | { type: 'mic'; mic: Mic; at: number }
  | { type: 'status'; state: RecordingStatus['state']; sessionId?: string; quiet: boolean; at: number }
  | { type: 'keep'; at: number }
  | { type: 'sleep'; at: number }
  | { type: 'wake'; at: number }
  | { type: 'look'; at: number };
export type CallEndState = {
  mic: Mic;
  /** Since when the microphone is idle, while it is. */
  idleSince?: number;
  /** The recording that runs, and whether it records now (not paused, asleep or being finished). */
  session?: string;
  recording: boolean;
  /** The computer sleeps, or woke with nobody at it yet. */
  asleep?: boolean;
  quiet: boolean;
  /** Another app had the microphone during this recording. */
  hadCall: boolean;
  /** Keep recording was pressed, or it was stopped here: not asked again until the microphone is taken again. */
  kept: boolean;
  /** When the question was shown: the recording stops CALL_END_COUNTDOWN_MS after it. */
  askedAt?: number;
};
/**
 * `ask`: show the question, which says the recording stops in `stopInMs`. `unask`: take it away. `stop`: the
 * countdown ended, stop the recording (the question goes with it). `lookAt`: step again then.
 */
export type CallEndStep = {
  state: CallEndState;
  ask?: { stopInMs: number };
  unask?: true;
  stop?: true;
  lookAt?: number;
};

export const NO_RECORDING: CallEndState = {
  mic: 'unknown',
  recording: false,
  quiet: false,
  hadCall: false,
  kept: false,
};

export function callEnd(before: CallEndState, e: CallEndEvent): CallEndStep {
  const { at } = e;
  if (!Number.isFinite(at)) return { state: before };
  const state = follow(before, e);
  const asked = before.askedAt !== undefined;
  const ended =
    state.recording &&
    !state.asleep &&
    state.hadCall &&
    !state.kept &&
    state.mic === 'idle' &&
    state.idleSince !== undefined &&
    state.quiet;
  if (!ended) return asked ? { state: { ...state, askedAt: undefined }, unask: true } : { state };
  if (state.askedAt === undefined) {
    const from = (state.idleSince ?? at) + CALL_END_AFTER_MS;
    if (at < from) return { state, lookAt: from };
    return {
      state: { ...state, askedAt: at },
      ask: { stopInMs: CALL_END_COUNTDOWN_MS },
      lookAt: at + CALL_END_COUNTDOWN_MS,
    };
  }
  const stopAt = state.askedAt + CALL_END_COUNTDOWN_MS;
  if (at < stopAt) return { state, lookAt: stopAt };
  // Stopped once: `kept` holds until the status says the recording is over, so it is not stopped twice. The
  // question has had its answer: it goes.
  return { state: { ...state, askedAt: undefined, kept: true }, unask: true, stop: true };
}

function follow(before: CallEndState, e: CallEndEvent): CallEndState {
  if (e.type === 'keep') return before.askedAt === undefined ? before : { ...before, kept: true };
  if (e.type === 'look') return before;
  // Asleep, nothing is asked and the time that passes does not count: awake again, the wait starts anew.
  if (e.type === 'sleep') return { ...before, asleep: true };
  if (e.type === 'wake')
    return { ...before, asleep: false, idleSince: before.mic === 'idle' ? e.at : undefined };
  if (e.type === 'mic') {
    if (e.mic === before.mic) return before;
    const live = e.mic === 'live';
    return {
      ...before,
      mic: e.mic,
      idleSince: e.mic === 'idle' ? e.at : undefined,
      // Taken again: this is a call, and what was kept was the quiet before it.
      ...(live && before.session !== undefined && { hadCall: true, kept: false }),
    };
  }
  const session = e.state === 'idle' ? undefined : e.sessionId;
  const fresh = session !== before.session;
  const recording = session !== undefined && e.state === 'recording';
  // Resumed: the owner has just said that it goes on. The wait starts again from here.
  const resumed = !fresh && recording && !before.recording;
  return {
    ...before,
    session,
    recording,
    ...(resumed && { idleSince: before.mic === 'idle' ? e.at : undefined }),
    quiet: e.quiet,
    // A recording that starts while another app has the microphone is of that call.
    hadCall: fresh ? session !== undefined && before.mic === 'live' : before.hadCall,
    kept: fresh ? false : before.kept,
    askedAt: fresh ? undefined : before.askedAt,
  };
}

export type CallEndDeps = {
  timers: Timers;
  now(): number;
  /** Whether the owner wants recordings stopped when their call ends (the setting). */
  on(): boolean;
  ask(stopInMs: number): void;
  unask(): void;
  /** Whether the question is on the screen now. A recording is stopped only while it is. */
  showing(): boolean;
  stop(): void;
};

/** Runs callEnd for the app: keeps the state, sets the timer each step asks for, and tells the shell. */
export function createCallEndWatch(deps: CallEndDeps) {
  const { timers } = deps;
  let state: CallEndState = NO_RECORDING;
  let timer: unknown;
  let stopped = false;

  function step(e: CallEndEvent): void {
    if (stopped) return;
    if (timer !== undefined) timers.clear(timer);
    timer = undefined;
    const shown = state.askedAt !== undefined;
    const next = callEnd(state, e);
    state = next.state;
    // Turned off: it follows what happens, so that turning it on asks at once what it would have asked, and
    // says and does nothing meanwhile. A question that was shown when it was turned off goes.
    if (!deps.on()) {
      state = { ...state, askedAt: undefined };
      if (shown) deps.unask();
      return;
    }
    if (next.lookAt !== undefined) {
      const wait = Math.max(0, next.lookAt - deps.now());
      timer = timers.set(() => {
        timer = undefined;
        step({ type: 'look', at: deps.now() });
      }, wait);
    }
    // Its time is up. Asked before it is taken away: a question that is gone already (closed some other way,
    // or another one took its place) was not left unanswered, and nothing is stopped.
    const answered = next.stop === true && !deps.showing();
    if (next.unask) deps.unask();
    if (next.ask) deps.ask(next.ask.stopInMs);
    if (next.stop && !answered) deps.stop();
  }

  return {
    mic(mic: Mic): void {
      step({ type: 'mic', mic, at: deps.now() });
    },
    status(status: {
      state: RecordingStatus['state'];
      sessionId?: string | undefined;
      callQuiet: boolean;
    }): void {
      step({
        type: 'status',
        state: status.state,
        ...(status.sessionId !== undefined && { sessionId: status.sessionId }),
        quiet: status.callQuiet,
        at: deps.now(),
      });
    },
    /** Keep recording. */
    keep(): void {
      step({ type: 'keep', at: deps.now() });
    },
    /** The computer goes to sleep. */
    sleep(): void {
      step({ type: 'sleep', at: deps.now() });
    },
    /** The owner is back at it. */
    wake(): void {
      step({ type: 'wake', at: deps.now() });
    },
    /** The setting changed. */
    look(): void {
      step({ type: 'look', at: deps.now() });
    },
    asking: (): boolean => state.askedAt !== undefined,
    stop(): void {
      stopped = true;
      if (timer !== undefined) timers.clear(timer);
      timer = undefined;
    },
  };
}

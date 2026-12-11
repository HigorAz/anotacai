import type { Timers } from '../recording/captures.ts';

// The dictation key, as the owner presses it. A press held longer than HOLD_MS talks until it is let go; a shorter
// one (a tap) starts it, and the next press ends it. Escape (cancel) drops what was said. It ends by itself after
// MAX_MS, keeping what was said. It is refused while a recording runs, since the meeting would hear it anyway, and
// a recording that starts (or is resumed) drops it. A paused recording hears nothing, so dictation goes on then.
// `begin` opens the microphone; `end` closes it and, with keep, makes the text, after which `finished` says the
// text was typed (or could not be). Nothing here knows audio or text.

export type DictationPhase = 'idle' | 'listening' | 'transcribing';
export const HOLD_MS = 300;
export const MAX_MS = 120_000;

/**
 * Whether a recording in this state (RecordingStatus['state']) refuses dictation: one that records, starts or
 * stops does; a paused one drops what comes in, so the meeting never hears the dictation.
 */
export const recordingRefusesDictation = (state: string): boolean => state !== 'idle' && state !== 'paused';

export type DictationDeps = {
  timers: Timers;
  now(): number;
  recording(): boolean;
  begin(): void;
  end(keep: boolean): void;
  refuse(code: 'recording'): void;
  changed(phase: DictationPhase): void;
};

export function createDictation(deps: DictationDeps) {
  let phase: DictationPhase = 'idle';
  let downAt = 0;
  let held = false; // the press that began it is still down
  let swallowUp = false; // the up of the press that ended a tap's dictation
  let cap: unknown;

  const go = (next: DictationPhase) => {
    phase = next;
    deps.changed(next);
  };

  function stop(keep: boolean): void {
    if (phase !== 'listening') return;
    if (cap !== undefined) deps.timers.clear(cap);
    cap = undefined;
    held = false;
    deps.end(keep);
    go(keep ? 'transcribing' : 'idle');
  }

  return {
    phase: () => phase,
    down(): void {
      if (phase === 'transcribing') return;
      if (phase === 'listening') {
        // The second tap.
        swallowUp = true;
        stop(true);
        return;
      }
      if (deps.recording()) {
        deps.refuse('recording');
        return;
      }
      downAt = deps.now();
      held = true;
      swallowUp = false;
      deps.begin();
      go('listening');
      cap = deps.timers.set(() => stop(true), MAX_MS);
    },
    up(): void {
      if (swallowUp) {
        swallowUp = false;
        return;
      }
      if (phase !== 'listening' || !held) return;
      held = false;
      if (deps.now() - downAt >= HOLD_MS) stop(true);
    },
    cancel: () => stop(false),
    recordingStarted: () => stop(false),
    /** The text was typed, or could not be: the next press starts again. */
    finished(): void {
      if (phase === 'transcribing') go('idle');
    },
  };
}

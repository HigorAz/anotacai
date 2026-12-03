import type { RecordingStatus } from '../../shared/types.ts';
import type { AnnounceEntry } from '../recording/announce.ts';

// What the live window is told of the recording that runs, for the buttons in its bar: Pause or Resume, Stop, the
// notice to copy, and Start recording while none runs. Before, the window showed the transcript and the notes of a
// recording that could only be paused or stopped from the tray, the popover or a hotkey (the owner, 2026-11-30).
// The buttons say only that they were pressed: the main process pauses, resumes, stops or starts.

export type LiveControls = {
  state: RecordingStatus['state'];
  /** No recording runs and one can be made on this machine: the bar offers Start recording. */
  start?: true;
  /** When the recording that runs started (RecordingStatus.startedAt): the bar says since when. */
  since?: string;
  /** Copy notice (recording/announce.ts), while it records or is paused: never while it is being finished. */
  announce?: AnnounceEntry[];
  /** The hotkey of the first button, as it is shown (hotkeys.ts hotkeyLabel): of Start, or of Pause and Resume. */
  hotkey?: string;
};

/**
 * `available`: a recording can be made here. `announce`: the entries of the notice for the recording that runs.
 * `hotkeys`: the labels of the pause and the record hotkeys, empty for one that is off, cannot be read, or that
 * the system did not give the app (another app holds the keys).
 */
export function liveControlsOf(
  status: Pick<RecordingStatus, 'state' | 'startedAt'>,
  available: boolean,
  announce: AnnounceEntry[],
  hotkeys: { pause: string; record: string },
): LiveControls {
  const { state } = status;
  if (state === 'idle')
    return {
      state,
      ...(available && { start: true as const }),
      ...(available && hotkeys.record !== '' && { hotkey: hotkeys.record }),
    };
  const since = status.startedAt === undefined ? {} : { since: status.startedAt };
  if (state === 'stopping') return { state, ...since };
  return {
    state,
    ...since,
    ...(announce.length > 0 && { announce }),
    ...(hotkeys.pause !== '' && { hotkey: hotkeys.pause }),
  };
}

/**
 * What a press of Pause or of Resume does to the recording as it is when the press arrives: a second press of
 * Pause that comes before the button was drawn again must not resume what the first one paused, and so record
 * what the owner meant to keep out.
 */
export function pauseTo(
  state: RecordingStatus['state'],
  to: 'pause' | 'resume',
): 'pause' | 'resume' | undefined {
  if (to === 'pause') return state === 'recording' ? 'pause' : undefined;
  return state === 'paused' ? 'resume' : undefined;
}

/** How long after a press of Pause a press of Resume is not taken: the time of a double click. */
export const RESUME_AFTER_PAUSE_MS = 500;

/**
 * Whether a press of a button of the recording counts, given the last press of Pause or Resume in that window.
 * Only a Resume right after a Pause is dropped: the second click of a double click on Pause lands on Resume once
 * the button is drawn again, and would undo the pause. A press of Pause always counts, so a recording never goes
 * on because a press was held back. For the live window's bar and the popover's.
 */
export function takesPress(
  action: string,
  last: { action: string; at: number } | undefined,
  now: number,
): boolean {
  return !(action === 'resume' && last?.action === 'pause' && now - last.at < RESUME_AFTER_PAUSE_MS);
}

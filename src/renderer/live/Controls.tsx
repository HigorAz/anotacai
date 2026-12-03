import { isoInZone } from '../../core/calendar/zone.ts';
import type { LiveControls } from '../../core/display/liveControls.ts';

import type { AnnounceLanguage } from '../../core/recording/announce.ts';

// The guard of a double click is the popover's too: it lives in core.
export { takesPress } from '../../core/display/liveControls.ts';

export type ControlAction = 'start' | 'pause' | 'resume' | 'stop';

const LABELS: Record<ControlAction, string> = {
  start: 'Start recording',
  pause: 'Pause',
  resume: 'Resume',
  stop: 'Stop',
};

/**
 * The buttons for a state of the recording, in their order. None until the window is told, or while it finishes.
 * `running`: the window still shows a recording that runs (LiveView.phase is live). The window is told that none
 * runs a moment before its own recording is over (its end is being written), and Start is not offered then.
 */
export function controlButtons(controls: LiveControls | undefined, running = false): ControlAction[] {
  if (!controls) return [];
  if (controls.state === 'recording') return ['pause', 'stop'];
  if (controls.state === 'paused') return ['resume', 'stop'];
  if (controls.state === 'idle' && controls.start && !running) return ['start'];
  return [];
}

/** "since 14:05", in the time of the place, as the popover's bar says it. Nothing for a start that is no time. */
function sinceText(since: string | undefined, timeZone: string): string | undefined {
  const started = since === undefined ? Number.NaN : Date.parse(since);
  return Number.isFinite(started) ? `since ${isoInZone(started, timeZone).slice(11, 16)}` : undefined;
}

/**
 * The buttons of the recording in the bar of the live window: since when it records, the notice to copy, then
 * Pause or Resume and Stop last, or Start recording while none runs. The hotkey is shown on the button it presses
 * (LiveControls.hotkey: the first one). What a press does is decided in the main process, for the recording that
 * runs then.
 */
export function RecordingControls({
  controls,
  running = false,
  timeZone,
  onPress,
  onAnnounce,
}: {
  controls: LiveControls | undefined;
  /** The window shows a recording that runs (controlButtons). */
  running?: boolean;
  timeZone: string;
  onPress: (action: ControlAction) => void;
  onAnnounce: (language: AnnounceLanguage) => void;
}) {
  const buttons = controlButtons(controls, running);
  const announce = controls?.announce ?? [];
  const since = sinceText(controls?.since, timeZone);
  if (buttons.length === 0 && announce.length === 0 && since === undefined) return null;
  return (
    <div className="controls">
      {since !== undefined && <span className="since">{since}</span>}
      {announce.map((entry) => (
        <button
          key={entry.language}
          type="button"
          data-announce={entry.language}
          onClick={() => onAnnounce(entry.language)}
        >
          {entry.label}
        </button>
      ))}
      {buttons.map((action, i) => (
        // Named by what it does alone (the label): the hotkey beside it is for the eye.
        <button
          key={action}
          type="button"
          data-control={action}
          aria-label={LABELS[action]}
          onClick={() => onPress(action)}
        >
          {LABELS[action]}
          {i === 0 && controls?.hotkey && <kbd>{controls.hotkey}</kbd>}
        </button>
      ))}
    </div>
  );
}

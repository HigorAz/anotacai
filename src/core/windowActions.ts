import type { RecordResult, ReminderButtonId } from '../shared/ipc.ts';
import type { Agenda } from '../shared/types.ts';
import { pickJoinTarget } from './calendar/join.ts';
import { openable } from './calendar/menu.ts';
import type { ReminderDesk } from './display/reminderDesk.ts';
import type { HotkeyAction } from './hotkeys.ts';
import type { Language } from './recording/language.ts';
import type { RecordingControl } from './recordingControl.ts';

export type WindowActions = {
  /** Opens the meeting's link. False when there is none that may be opened. */
  join(eventId: string): boolean;
  record(eventId?: string, language?: Language): Promise<RecordResult>;
  /** False when the card has no such row or button now. `language`: of Join and record, as the row shows it. */
  press(key: string, button: ReminderButtonId, language?: Language): Promise<boolean>;
  hotkey(action: HotkeyAction): void;
};

/**
 * What a button or a hotkey does. Links come from the agenda the main process holds, never from a window, and
 * open only when `openable` allows them.
 */
export function createWindowActions(deps: {
  now: () => Date;
  agenda: (now: Date) => Agenda;
  joinAddress: (eventId: string, now: Date) => string | undefined;
  open: (url: string) => void;
  recording: RecordingControl;
  desk: ReminderDesk;
}): WindowActions {
  const openUrl = (url: string | undefined): boolean => {
    const address = openable(url);
    if (address !== undefined) deps.open(address);
    return address !== undefined;
  };

  async function record(eventId?: string, language?: Language): Promise<RecordResult> {
    if (!deps.recording.available()) return { ok: false, code: 'unavailable' };
    try {
      return await deps.recording.start(eventId, language);
    } catch {
      return { ok: false, code: 'failed' };
    }
  }

  function join(eventId: string): boolean {
    return openUrl(deps.joinAddress(eventId, deps.now()));
  }

  return {
    join,
    record,
    async press(key, button, language) {
      const now = deps.now();
      const effects = deps.desk.press(deps.agenda(now), now, key, button);
      if (effects === undefined) return false;
      for (const effect of effects) {
        if (effect.type === 'open-url') openUrl(effect.url);
        else await record(effect.eventId, language);
      }
      return true;
    },
    hotkey(action) {
      if (action === 'join-next') {
        const now = deps.now();
        const target = pickJoinTarget(deps.agenda(now), now);
        if (target) join(target.id);
      } else if (action === 'record') {
        // Start or stop (design section 7). A port without a toggle can only start.
        const toggle = deps.recording.toggleRecord;
        if (!toggle) void record();
        else if (deps.recording.available()) void toggle().catch(() => undefined);
      } else if (action === 'pause' && deps.recording.available()) deps.recording.togglePause?.();
      else if (action === 'video' && deps.recording.available())
        void deps.recording.toggleVideo?.().catch(() => undefined);
    },
  };
}

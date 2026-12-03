import { ACCOUNT_IDS, type AccountId } from '../calendar/accounts.ts';
import type { CalendarView } from '../calendar/view.ts';
import { defaultFolders, type Settings } from '../settings/schema.ts';
import type { ModelStep } from './modelSetup.ts';

// What the first-run window shows: the folder notes go to, the calendar and the microphone as steps the owner
// clicks, and the model. Nothing here asks for anything; a click in the window does, through the main process.

/** allow: the calendar of the Mac; sign-in: Outlook; settings: feeds and the rest are set up there. */
export type CalendarStep = 'allow' | 'sign-in' | 'connected' | 'settings';
/** ask: only macOS can show its prompt to an app, and only on a click. */
export type MicrophoneStep = 'ask' | 'granted' | 'denied' | 'unknown';

export type FirstRunView = {
  platform: string;
  folder: string;
  calendar: CalendarStep;
  /** The accounts that can be connected with a click from here. Absent: none. */
  connect?: AccountId[];
  microphone: MicrophoneStep;
  model: ModelStep;
  /** The sizes, as the window says them. */
  size: string;
};

export function calendarStep(view: CalendarView): CalendarStep {
  if (view.actions.allow) return 'allow';
  if (needsSignIn(view)) return 'sign-in';
  return view.providers.some((p) => p.state === 'ok') ? 'connected' : 'settings';
}

/** The first account that needs a sign-in again, if any does. */
export function needsSignIn(view: CalendarView): { account: AccountId; id: string } | undefined {
  for (const account of ACCOUNT_IDS) {
    const found = view.actions.accounts[account].list.find((a) => a.state === 'needs-auth');
    if (found) return { account, id: found.id };
  }
  return undefined;
}

/** The services this build can sign in to with a click, of which no account is connected yet. */
export function connectable(view: CalendarView): AccountId[] {
  return ACCOUNT_IDS.filter((id) => {
    const { connect, list } = view.actions.accounts[id];
    return connect && list.length === 0;
  });
}

/** From Electron's getMediaAccessStatus. */
export function microphoneStep(status: string, platform: string): MicrophoneStep {
  if (status === 'granted') return 'granted';
  if (status === 'denied' || status === 'restricted') return 'denied';
  return status === 'not-determined' && platform === 'darwin' ? 'ask' : 'unknown';
}

export function meetingsFolderOf(settings: Settings, platform: string, home: string): string {
  return settings.meetingsFolder ?? defaultFolders(platform, home).meetings;
}

/** What a folder dialog answered, as a change of the settings; the settings check the path itself. */
export function chosenFolder(answer: {
  canceled: boolean;
  filePaths: string[];
}): { meetingsFolder: string } | undefined {
  const [path] = answer.filePaths;
  return !answer.canceled && answer.filePaths.length === 1 && path ? { meetingsFolder: path } : undefined;
}

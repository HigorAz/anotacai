import type { AccountId } from '../../core/calendar/accounts.ts';
import { PROVIDER_NAMES } from '../../core/calendar/menu.ts';
import type { CalendarView } from '../../core/calendar/view.ts';
import type { AccessState, PasteResult } from '../../core/dictation/setup.ts';
import {
  acceleratorProblem,
  hotkeyClash,
  hotkeyProblems,
  type KeyPress,
  pressedKeys,
} from '../../core/hotkeys.ts';
import type { Settings } from '../../core/settings/schema.ts';
import type { SettingsPatch } from '../../shared/ipc.ts';
import type { FilterSettings } from '../../shared/types.ts';

export const PAGES = [
  { id: 'calendars', label: 'Calendars' },
  { id: 'filters', label: 'Filters' },
  { id: 'reminders', label: 'Reminders' },
  { id: 'rules', label: 'Rules' },
  { id: 'recording', label: 'Recording' },
  { id: 'vocabulary', label: 'Vocabulary' },
  { id: 'notes', label: 'Notes' },
  { id: 'claude', label: 'Claude' },
  { id: 'hotkeys', label: 'Hotkeys' },
  { id: 'dictation', label: 'Dictation' },
  { id: 'meetings', label: 'Meeting files' },
  { id: 'speakers', label: 'Speakers' },
  { id: 'about', label: 'About' },
] as const;
export type PageId = (typeof PAGES)[number]['id'];

/** What the Dictation page says of Accessibility. */
export const ACCESS_TEXT: Record<AccessState, string> = {
  allowed: 'Accessibility is allowed for Anotaçaí.',
  'not-allowed': 'Accessibility is not allowed for Anotaçaí yet.',
  unknown: 'Anotaçaí could not tell whether Accessibility is allowed.',
  'not-needed': 'Windows asks no permission for this.',
};

/** What the Dictation page says of a test paste, and while one waits. */
export const PASTE_TEXT: Record<PasteResult | 'waiting', string> = {
  waiting: 'Click in a text field of another app now: the sentence is typed there in 3 seconds.',
  pasted:
    'Sent. "Anotaçaí can type here." should be in the field; if it is not, that field does not take a paste.',
  'not-trusted': 'Not typed: Accessibility is not allowed yet. The sentence is on the clipboard.',
  'secure-input': 'Not typed: a password field had the focus. The sentence is on the clipboard.',
  elevated:
    'Not typed: the window in front runs as administrator, where Windows lets no other app type. The sentence is on the clipboard.',
  'no-keys': 'Not typed: Windows PowerShell could not be run on this computer.',
  failed: 'The test could not run.',
  unsupported: 'Dictation is not on this system yet.',
};

type FilterKey = Exclude<keyof FilterSettings, 'calendarIds'>;

export const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'hideDeclined', label: 'Hide declined meetings' },
  { key: 'hideAllDay', label: 'Hide all-day events' },
  { key: 'hideCancelled', label: 'Hide cancelled meetings' },
  { key: 'hideTentative', label: 'Hide tentative meetings' },
  { key: 'hideLinkless', label: 'Hide meetings without a link' },
];

export const filterPatch = (key: FilterKey, on: boolean): SettingsPatch => ({ filters: { [key]: on } });

const LEADS = [0, 30, 60, 120, 300, 600];

function leadLabel(sec: number): string {
  if (sec === 0) return 'When it starts';
  if (sec % 60 !== 0) return `${sec} seconds before`;
  const minutes = sec / 60;
  return minutes === 1 ? '1 minute before' : `${minutes} minutes before`;
}

/** The usual leads, and the one that is set when it is none of them. */
export function leadChoices(current: number): { sec: number; label: string }[] {
  const all = LEADS.includes(current) ? LEADS : [...LEADS, current].sort((a, b) => a - b);
  return all.map((sec) => ({ sec, label: leadLabel(sec) }));
}

const BRIEF_LEADS = [5, 10, 15, 30, 60];

/** The usual leads of the brief, in minutes, and the one that is set when it is none of them. */
export function briefLeadChoices(current: number): { min: number; label: string }[] {
  const all = BRIEF_LEADS.includes(current) ? BRIEF_LEADS : [...BRIEF_LEADS, current].sort((a, b) => a - b);
  return all.map((min) => ({ min, label: min === 1 ? '1 minute before' : `${min} minutes before` }));
}

const MAX_FOLDER = 1024;

/** Back to the default daily folder. */
export const DEFAULT_DAILY_FOLDER: SettingsPatch = { dailyFolder: null };

/** A folder for the daily notes, as the settings take it. Empty changes nothing. */
export function dailyFolderPatch(text: string): { patch?: SettingsPatch; problem?: string } {
  const folder = text.trim();
  if (folder === '') return {};
  if (!/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(folder)) return { problem: 'The folder must be a full path.' };
  if (folder.length > MAX_FOLDER) return { problem: 'The path is too long.' };
  return { patch: { dailyFolder: folder } };
}

type HotkeySetting = 'hotkeyJoin' | 'hotkeyRecord' | 'hotkeyPause' | 'hotkeyVideo' | 'hotkeyDictate';

export const HOTKEYS: { setting: HotkeySetting; label: string }[] = [
  { setting: 'hotkeyJoin', label: 'Join the next meeting' },
  { setting: 'hotkeyRecord', label: 'Start or stop recording' },
  { setting: 'hotkeyPause', label: 'Pause recording' },
  { setting: 'hotkeyVideo', label: "Record a video's sound, without the microphone" },
  { setting: 'hotkeyDictate', label: 'Dictate: hold to talk, or tap to start and tap to stop' },
];

const labelOf = (setting: HotkeySetting) => HOTKEYS.find((h) => h.setting === setting)?.label ?? setting;
export const sameKeysProblem = (same: HotkeySetting) => `the same keys as ${labelOf(same)}`;
export const TAKEN = 'another app has these keys';

/** What is wrong with a hotkey as it is saved: one before it has its keys, or another app holds them. */
export type HotkeyProblem = { setting: HotkeySetting; problem: string };

/** Duplicates as saved, and the hotkeys another app holds. */
export function hotkeyProblemsOf(settings: Settings, taken: HotkeySetting[]): HotkeyProblem[] {
  return [
    ...hotkeyProblems(settings).map(({ setting, same }) => ({ setting, problem: sameKeysProblem(same) })),
    ...taken.map((setting) => ({ setting, problem: TAKEN })),
  ];
}

/** Empty turns it off. Keys another hotkey has are refused before they are saved. */
export function hotkeyPatch(
  settings: Settings,
  setting: HotkeySetting,
  text: string,
): { patch: SettingsPatch } | { problem: string } {
  const keys = text.trim();
  const problem = keys === '' ? undefined : acceleratorProblem(keys);
  if (problem !== undefined) return { problem };
  const clash = hotkeyClash(settings, setting, keys);
  if (clash !== undefined) return { problem: sameKeysProblem(clash) };
  return { patch: { [setting]: keys } };
}

export const UNUSABLE_KEY = 'Anotaçaí cannot use this key in a hotkey';

/** What a press in a hotkey field does while it listens. */
export type HotkeyPressResult =
  | { kind: 'save'; patch: SettingsPatch }
  | { kind: 'problem'; problem: string } // nothing saved, and it keeps listening
  | { kind: 'wait' } // only modifiers so far
  | { kind: 'cancel' } // Escape: the keys stay as they were
  | { kind: 'pass' }; // Tab: the focus moves on, as in any field

const bare = (p: KeyPress) => !p.ctrlKey && !p.altKey && !p.metaKey && !p.shiftKey;

/** Escape keeps the keys, Backspace or Delete alone turns the hotkey off, anything else is the keys pressed. */
export function hotkeyPress(
  settings: Settings,
  setting: HotkeySetting,
  press: KeyPress,
  platform: string,
): HotkeyPressResult {
  if (press.code === 'Escape') return { kind: 'cancel' };
  if (press.code === 'Tab' && !press.ctrlKey && !press.altKey && !press.metaKey) return { kind: 'pass' };
  const pressed =
    (press.code === 'Backspace' || press.code === 'Delete') && bare(press)
      ? { keys: '' }
      : pressedKeys(press, platform);
  if (pressed === 'wait') return { kind: 'wait' };
  if (pressed === 'unusable') return { kind: 'problem', problem: UNUSABLE_KEY };
  const result = hotkeyPatch(settings, setting, pressed.keys);
  return 'problem' in result
    ? { kind: 'problem', problem: result.problem }
    : { kind: 'save', patch: result.patch };
}

export function graphPatch(clientId: string, tenant: string): SettingsPatch {
  const id = clientId.trim();
  const t = tenant.trim();
  return { calendars: { graph: { ...(id !== '' && { clientId: id }), ...(t !== '' && { tenant: t }) } } };
}

/** One account of a service on its card. `signIn`: it needs a sign-in again. */
export type AccountRow = { id: string; name: string; calendarId: string; state: string; signIn: boolean };

/**
 * What the card of a service says and offers. `line` is what it says as a whole; `connect` is the label of the
 * button that signs in to one more account, absent when there is no such button.
 */
export type AccountCard = { line?: string; connect?: string; signInAgain: string; rows: AccountRow[] };

const ACCOUNT_NAMES: Record<AccountId, { short: string; connect: string }> = {
  google: { short: 'Google', connect: 'Google Calendar' },
  graph: { short: 'Microsoft', connect: 'Microsoft' },
};

const ACCOUNT_STATES = {
  ok: 'Connected.',
  waiting: 'Not read yet.',
  'needs-auth': 'Needs a sign-in.',
  error: 'Not working.',
} as const;

export function accountCard(calendar: CalendarView, id: AccountId): AccountCard {
  const can = calendar.actions.accounts[id];
  const { short, connect } = ACCOUNT_NAMES[id];
  const rows = can.list.map((a) => ({
    id: a.id,
    name: a.name,
    calendarId: a.calendarId,
    state: a.detail ?? ACCOUNT_STATES[a.state],
    signIn: a.state === 'needs-auth',
  }));
  const none = can.connect
    ? can.own
      ? 'Not connected. Your own registration is in use.'
      : 'Not connected.'
    : `This build has no registration of its own for ${short}. Use your own below, or a calendar link.`;
  const line =
    rows.length === 0 ? none : can.full ? `No more ${short} accounts can be connected.` : undefined;
  return {
    ...(line !== undefined && { line }),
    ...(can.connect && {
      connect: rows.length === 0 ? `Connect ${connect}` : `Add another ${short} account`,
    }),
    signInAgain: `Sign in to ${short} again`,
    rows,
  };
}

const STATES = { ok: 'Working', 'needs-auth': 'Needs access', error: 'Not working', off: 'Off' } as const;

export function providerLines(calendar: CalendarView): { id: string; name: string; state: string }[] {
  return calendar.providers.map((p) => ({
    id: p.id,
    name: PROVIDER_NAMES[p.id],
    state: p.detail ?? STATES[p.state],
  }));
}

export type { Settings };

const FEED_PROBLEMS: Record<string, string> = {
  name: 'Give the calendar a name.',
  address: 'The address must be an https link to a calendar.',
  secret: 'The address could not be kept in the system keychain.',
  id: 'That calendar link is not there any more.',
};
const FEED_OTHER = 'The settings changed meanwhile. Try again.';

/** Why a feed was not saved, as sentences. */
export function feedProblemText(problems: string[]): string {
  return [...new Set(problems.map((p) => FEED_PROBLEMS[p] ?? FEED_OTHER))].join(' ');
}

export type FeedForm = { name: string; address: string };

/** The form after a feed was saved: empty, or as typed with why it was refused. */
export function afterFeedSave(
  form: FeedForm,
  result: { problems: string[] },
): { form: FeedForm; problem?: string } {
  if (result.problems.length === 0) return { form: { name: '', address: '' } };
  return { form, problem: feedProblemText(result.problems) };
}

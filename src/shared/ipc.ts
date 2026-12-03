import type { AccountId } from '../core/calendar/accounts.ts';
import type { FeedChange, FeedResult } from '../core/calendar/feedBook.ts';
import type { CalendarView } from '../core/calendar/view.ts';
import type { ConnectEntryId, ConnectPanelView } from '../core/claude/connectPanel.ts';
import type { ProbeResult } from '../core/claude/connectProbe.ts';
import type { SummaryItem } from '../core/claude/summaryRunner.ts';
import type { DictationView, PasteResult } from '../core/dictation/setup.ts';
import type { DictationStrip } from '../core/dictation/strip.ts';
import type { AskAction, AskView } from '../core/display/ask.ts';
import type { LiveControls } from '../core/display/liveControls.ts';
import type { RecordingNow } from '../core/display/recordingNow.ts';
import type { ReminderView } from '../core/display/reminderDesk.ts';
import type { ModelStep } from '../core/firstRun/modelSetup.ts';
import type { FirstRunView } from '../core/firstRun/view.ts';
import type { HotkeySetting } from '../core/hotkeys.ts';
import type { ImagePreview, PastedImage } from '../core/liveImages.ts';
import type { LinesPush, LiveView } from '../core/liveLines.ts';
import type { AnnounceEntry, AnnounceLanguage } from '../core/recording/announce.ts';
import type { DeleteAnswer } from '../core/recording/deleteRecording.ts';
import type { Language } from '../core/recording/language.ts';
import type { NoticeAction, RecordingNotice } from '../core/recording/notices.ts';
import type { RulePreview } from '../core/rules/edit.ts';
import type { ListChange } from '../core/settings/lists.ts';
import type { Settings } from '../core/settings/schema.ts';
import type { CorrectionResult } from '../core/transcript/correction.ts';
import type { SpeakerMeetingView } from '../core/transcript/speakerFlow.ts';
import type { WindowKind } from '../core/windows.ts';

/** `micWatch`, Windows only: whether the registry of the apps that use the microphone can be read. */
export type AppInfo = { version: string; commit: string; platform: string; micWatch?: 'on' | 'off' };
/** `revision` is of the file the settings came from. `problems`: see SettingsService. */
export type SettingsResult = { settings: Settings; problems: string[]; revision: string };
/** The keys to change, and the revision of the last `settings:get` when a list is replaced. */
export type SettingsPatch = Record<string, unknown> & { revision?: string };

/** What a recording that was asked for came to. `code` says why it did not start. */
export type RecordResult = { ok: boolean; code?: string };

/** What the popover shows. `recording`: whether recording can start at all, so whether Rec is offered. */
export type PopoverView = {
  calendar: CalendarView;
  /** The clock of the main process, which the popover shows by. It is told again at every tick while open. */
  now: string;
  recording: boolean;
  /** Meetings a rule says never to record: no Rec for them. */
  noRecord: string[];
  /** As the platform shows it, or empty. */
  recordHotkey: string;
  platform: string;
  /** Meetings Claude may summarize once the owner says yes, those being summarized, and those that failed. */
  summaries: SummaryItem[];
  /** A recording runs: the live window is offered. */
  live?: true;
  /** The recording that runs, is paused or is being finished: the popover says so and offers Pause and Stop. */
  recordingNow?: RecordingNow;
  /**
   * Manual recordings of the last days, each with Rename and Delete (core/display/namePrompt.ts). `deleting`: a
   * delete of it was asked, and this says what became of it (core/recording/deleteRecording.ts).
   */
  recent: { id: string; title: string; stamp: string; start: string; deleting?: string; deletable?: true }[];
  /** What a Delete of a recent recording came to when it was refused or failed, in one line. */
  deleteNotice?: string;
  /**
   * The main language each Rec would start with (core/recording/language.ts): a recording of no meeting, and
   * each meeting by its id. The popover shows it beside Rec, and the owner may change it before pressing.
   */
  languages?: { adhoc: Language; events: Record<string, Language> };
  /** While a recording runs or is paused: Copy notice, in its main language or both (core/recording/announce.ts). */
  announce?: AnnounceEntry[];
};

/** The window that names a manual recording: the date and time its file keeps, and the name to change. */
export type NameView = {
  /** The recording asked about, which its Delete names back; none when none is. */
  id?: string;
  /** Delete in place of a name is offered (RecordingDelete.mayOffer). */
  deletable?: true;
  stamp: string;
  title: string;
  placeholder: string;
  problem?: string;
};

/** The Claude page of the settings. The API key is never in it, only whether there is one. */
export type ClaudeView = { keySet: boolean; cliFound: boolean; cliPath?: string; problem?: string };

/** How to connect Claude to the Anotaçaí server: the texts to paste, or why there are none. */
export type ConnectView =
  | Omit<Extract<ConnectPanelView, { ok: true }>, 'launch'>
  | Extract<ConnectPanelView, { ok: false }>;

export type ReminderButtonId = 'join' | 'join-and-record' | 'dismiss';

/** The meetings folder in use. `sync`: the service that copies it elsewhere, for a warning. */
/** The folders in use. `dailyDefault` is the daily folder of this system when none is set. */
export type FolderView = { meetings: string; sync?: string; daily?: string; dailyDefault?: string };

/** The Speakers page: the latest meetings with voices, and voice memory. No print ever comes to a window. */
/** `models`: the download of the speaker models, while they are missing and voices would be told apart. */
export type SpeakersView = {
  meetings: SpeakerMeetingView[];
  voiceMemory: boolean;
  /** Names from the window of a call are read (Settings.callWindowNames); absent where that is not offered. */
  callWindowNames?: boolean;
  /** The app opens the People panel of a call itself (Settings.callWindowOpensPeople); absent as callWindowNames is. */
  callWindowOpensPeople?: boolean;
  /** Prints in the voice memory file, also while it is off. */
  remembered: number;
  /** There is a voice memory file that cannot be read now; it is kept. */
  unreadable?: true;
  /** The last voice could not be stored: no encryption now, or it failed. */
  cannotStore?: true;
  models?: ModelStep;
  /** Why the last name was not taken. */
  problem?: string;
};
/** A recording held by a never-record rule, waiting for the owner's Keep or Delete. */
export type HeldView = { sessionId: string; startedAt: string; title: string };
/** The microphones that are connected, by name. asked: the owner pressed Look again, so an empty list means
 * that none was found, not that the names are hidden until the microphone is on. */
export type MicrophoneList = { names: string[]; asked: boolean };
/** What the pill shows: the tray's line (trayText). */
export type PillView = { text: string };

/** What each window may ask the main process. Each channel: its arguments and its answer. */
type SettingsInvoke = {
  'app:info': { args: []; result: AppInfo };
  'settings:get': { args: []; result: SettingsResult };
  'settings:set': { args: [patch: SettingsPatch]; result: SettingsResult };
  'calendar:get': { args: []; result: CalendarView };
  /** Asks the calendars again and answers when they have. */
  'calendar:refresh': { args: []; result: CalendarView };
  /** The address of a feed goes in here and never comes back. */
  'calendar:save-feed': { args: [change: FeedChange]; result: FeedResult };
  'calendar:remove-feed': { args: [id: string]; result: FeedResult };
  /** Each is a click of the owner, as in the menu. */
  'calendar:allow': { args: []; result: CalendarView };
  /** Signs in to one more account of a service. An account that is connected already has its sign-in renewed. */
  'calendar:connect': { args: [account: AccountId]; result: CalendarView };
  /** Signs in again to one account that needs it. */
  'calendar:sign-in-again': { args: [account: AccountId, id: string]; result: CalendarView };
  /** Signs out of one account and takes it off the list. The others are not touched. */
  'calendar:disconnect': { args: [account: AccountId, id: string]; result: CalendarView };
  /** Another name for an account. An empty one gives it back its plain one. */
  'calendar:rename-account': { args: [account: AccountId, id: string, name: string]; result: CalendarView };
  /** The owner's own client of Google: the id goes to the settings, the secret is kept encrypted. Empty: none. */
  'calendar:google-client': {
    args: [client: { clientId: string; clientSecret: string }];
    result: { problem?: string; calendar: CalendarView };
  };
  /** Puts the address an administrator approves the Microsoft sign-in at on the clipboard. False: there is none. */
  'calendar:copy-admin-link': { args: []; result: boolean };
  /** The hotkeys whose keys another app holds. */
  'settings:hotkeys': { args: []; result: { taken: HotkeySetting[] } };
  // A hotkey field listens (true) or stopped (false): the global hotkeys are let go meanwhile.
  'settings:hotkeys-listen': { args: [boolean]; result: undefined };
  /** Where meeting files go, and the sync service that folder is in. */
  'settings:folders': { args: []; result: FolderView };
  'settings:claude': { args: []; result: ClaudeView };
  /** The API key goes in here and never comes back. */
  'settings:claude-key': { args: [key: string]; result: ClaudeView };
  'settings:claude-key-remove': { args: []; result: ClaudeView };
  /** Looks for Claude Code again. */
  'settings:claude-find': { args: []; result: ClaudeView };
  /** Opens a dialog in the main process; the file chosen is checked there. */
  'settings:claude-choose': { args: []; result: ClaudeView };
  /** Looks for Node again each time. */
  'settings:connect': { args: []; result: ConnectView };
  /** The main process puts the text of that entry on the clipboard. False when there is no such entry. */
  'settings:connect-copy': { args: [id: ConnectEntryId]; result: boolean };
  /** Starts the server once, as Claude would, and tells whether it answered. */
  'settings:connect-test': { args: []; result: ProbeResult };
  /** A rule as typed, checked by the matcher against today's meetings. Nothing is saved or sent anywhere. */
  'settings:rule-preview': { args: [rule: Record<string, unknown>]; result: RulePreview };
  /** One rule or term added, replaced or removed; main makes the list from the settings (settings/lists.ts). */
  'settings:list': { args: [change: ListChange]; result: SettingsResult };
  /** The second speech model, for Transcribe again (core/models/turbo.ts). */
  'settings:turbo': { args: []; result: ModelStep };
  /** A click: downloads it, resumes it, or tries again. */
  'settings:turbo-download': { args: []; result: ModelStep };
  'settings:turbo-pause': { args: []; result: ModelStep };
  /** The held recordings, oldest first. */
  'settings:held': { args: []; result: HeldView[] };
  /** The names of the microphones that are connected, for the choice on the Recording page. true: the owner
   * pressed Look again, so the system's microphone may be opened for a moment to read them. */
  'settings:microphones': { args: [boolean]; result: MicrophoneList };
  /** The owner's Keep or Delete of one of them; the held recordings after it. */
  'settings:held-decide': { args: [sessionId: string, choice: 'keep' | 'delete']; result: HeldView[] };
  /** Whether macOS allows Anotaçaí Accessibility, which the paste of dictated text needs. */
  'dictation:status': { args: []; result: DictationView };
  /** For the strip of a dictation when its page loads: what it shows now. */
  'dictation:strip': { args: []; result: DictationStrip };
  /** macOS asks the owner; the state is read again after. */
  'dictation:allow': { args: []; result: DictationView };
  /** After a moment to click into a field, the fixed test sentence is typed there. */
  'dictation:test-paste': { args: []; result: PasteResult };
  'speakers:get': { args: []; result: SpeakersView };
  /** A name for a voice of a meeting; `ok` is false when nothing was changed. */
  'speakers:name': {
    args: [sessionId: string, label: string, name: string];
    result: SpeakersView & { ok: boolean };
  };
  /** Delete-all of voice memory. */
  'speakers:forget-voices': { args: []; result: SpeakersView };
  /** A click: downloads the speaker models, resumes them, or tries again. */
  'speakers:download': { args: []; result: SpeakersView };
  'speakers:pause': { args: []; result: SpeakersView };
};
type PopoverInvoke = {
  'popover:get': { args: []; result: PopoverView };
  /** Opens the meeting's link through the checks of the main process. False when there was none to open. */
  'popover:join': { args: [eventId: string]; result: boolean };
  /** `language`: the one shown beside that Rec, as the owner left it; null for a recording of no meeting. */
  'popover:record': { args: [eventId?: string | null, language?: Language]; result: RecordResult };
  /** Stops the recording that runs. False when none does. */
  'popover:stop': { args: []; result: boolean };
  /** Pauses the recording that runs, or goes on with the one that is paused. */
  'popover:pause': { args: [to: 'pause' | 'resume']; result: undefined };
  /** Puts the fixed recording notice of that language on the clipboard; never a text from the page. */
  'popover:announce': { args: [language: AnnounceLanguage]; result: boolean };
  'popover:settings': { args: []; result: undefined };
  /** One audio file dropped on the popover, by its path (shared/drop.ts). A refusal is told by a notice. */
  'popover:import': { args: [path: string]; result: { ok: boolean } };
  /** The owner's Yes or Not this one for a summary. False when nothing waits for an answer. */
  'popover:summary': { args: [meetingId: string, answer: 'yes' | 'no']; result: boolean };
  // Rename of a recent manual recording: the name window opens for it.
  'popover:rename': { args: [meetingId: string]; result: undefined };
  /**
   * Delete of a recent recording: the main process asks the owner in a dialog of its own, and deletes only on its
   * delete button (core/recording/deleteRecording.ts). The page only asks.
   */
  'popover:delete': { args: [meetingId: string]; result: DeleteAnswer };
  /** Opens the live window. False when no recording runs. */
  'popover:live': { args: []; result: boolean };
  /** The never-record switch: a rule by the meeting's id or its series id (rules/switch.ts). False when none was added. */
  'popover:never-record': { args: [eventId: string, scope: 'meeting' | 'series']; result: boolean };
};
/** The live window: what it shows, and the owner's notes as they are typed. The lines come as `live:lines`. */
type LiveInvoke = {
  'live:get': { args: []; result: LiveView };
  /** `revision`: of the text the window was last given, which this one was typed from. */
  'live:notes': { args: [revision: number, text: string]; result: LiveView };
  /** The recording notices that hold now (core/recording/notices.ts). They come again as `live:notices-changed`. */
  'live:notices': { args: []; result: RecordingNotice[] };
  /** The owner changed the main language of the recording that runs: from now on. Answers with the view after it. */
  'live:language': { args: [language: Language]; result: LiveView };
  /** Stop or Keep recording, under the stop suggestion. Answers with the notices after it. */
  'live:notice-press': { args: [action: NoticeAction]; result: RecordingNotice[] };
  /**
   * A paste with an image and no text on the clipboard: the main process reads the clipboard itself and saves the
   * image (core/liveImages.ts). No bytes and no path come from the window; it is given the line to put in its notes.
   */
  'live:paste-image': { args: []; result: PastedImage };
  /** The small pictures of this meeting's images by their names (meetingFile/images.ts), those that are there. */
  'live:images': { args: [names: string[]]; result: ImagePreview[] };
  /** Opens one image of this meeting, by its name, in the app the system has for it. */
  'live:open-image': { args: [name: string]; result: boolean };
  /**
   * A word of the transcript corrected (core/transcript/correction.ts): `heard` becomes one more mishearing of
   * `term` in the vocabulary, as the Settings page adds one. It can only add; the answer says why it did not.
   */
  'live:correct': { args: [heard: string, term: string]; result: CorrectionResult };
  /** The terms of the vocabulary, each once, for the owner to pick from while correcting a word. */
  'live:terms': { args: []; result: string[] };
  /** Delete of the recording the window shows, once it is over: asked by the main process, as popover:delete. */
  'live:delete': { args: [meetingId: string]; result: DeleteAnswer };
  /**
   * The buttons of the recording in the window's bar (core/display/liveControls.ts): what runs now, which comes
   * again as `live:recording-changed`. The four presses say only which button was pressed, as popover:record,
   * popover:pause, popover:stop and popover:announce do: the main process starts a recording by hand, pauses or
   * resumes and stops the one that runs, and copies the fixed notice of the language named.
   */
  'live:recording': { args: []; result: LiveControls };
  'live:record': { args: []; result: RecordResult };
  'live:pause': { args: [to: 'pause' | 'resume']; result: undefined };
  'live:stop': { args: []; result: boolean };
  'live:announce': { args: [language: AnnounceLanguage]; result: boolean };
};
type ReminderInvoke = {
  'reminder:get': { args: []; result: ReminderView | null };
  /** `language`: for Join and record, the one the row shows, as the owner left it. */
  'reminder:press': {
    args: [key: string, button: ReminderButtonId, language?: Language];
    result: ReminderView | null;
  };
  /** Opens the brief of a meeting, which only the main process knows the path of. False when there is none. */
  'reminder:brief': { args: [eventId: string]; result: boolean };
  /** The never-record switch, as on the popover; answers with what the card shows next. */
  'reminder:never-record': {
    args: [eventId: string, scope: 'meeting' | 'series'];
    result: ReminderView | null;
  };
};

/** Each is a click of the owner, and answers with what the window shows next. */
type FirstRunInvoke = {
  'firstrun:get': { args: []; result: FirstRunView };
  /** Downloads the model, resumes it, or tries again after a failure. */
  'firstrun:download': { args: []; result: FirstRunView };
  'firstrun:pause': { args: []; result: FirstRunView };
  /** Allows the calendar of the Mac, or signs in to Outlook. */
  'firstrun:calendar': { args: []; result: FirstRunView };
  /** Signs in to an account from the setup window. */
  'firstrun:connect': { args: [account: AccountId]; result: FirstRunView };
  'firstrun:microphone': { args: []; result: FirstRunView };
  /** Asks for the folder meeting notes go to. */
  'firstrun:folder': { args: []; result: FirstRunView };
  'firstrun:close': { args: []; result: undefined };
};

type PillInvoke = {
  'pill:get': { args: []; result: PillView };
  // A right click on it: the main process shows its menu.
  'pill:menu': { args: []; result: undefined };
};

type NameInvoke = {
  'name:get': { args: []; result: NameView };
  'name:save': { args: [typed: string]; result: { ok: boolean } };
  'name:keep': { args: []; result: undefined };
  /** Delete in place of a name: asked by the main process, as popover:delete. Nothing is named. */
  'name:delete': { args: [meetingId: string]; result: DeleteAnswer };
};

type AskInvoke = {
  /** The question that is shown, or null when there is none. */
  'ask:get': { args: []; result: AskView | null };
  /** A button of the question with this id. Which button, never what it does: the main process decides. */
  'ask:press': { args: [id: number, action: AskAction, language?: Language]; result: undefined };
};

export type Invoke = SettingsInvoke &
  PopoverInvoke &
  ReminderInvoke &
  FirstRunInvoke &
  LiveInvoke &
  PillInvoke &
  NameInvoke &
  AskInvoke;

/** What the main process tells windows. */
export type Push = {
  'settings:changed': Settings;
  'calendar:changed': CalendarView;
  'popover:changed': PopoverView;
  'reminder:changed': ReminderView | null;
  'firstrun:changed': FirstRunView;
  'live:changed': LiveView;
  'live:lines': LinesPush;
  'live:notices-changed': RecordingNotice[];
  'live:recording-changed': LiveControls;
  'speakers:changed': SpeakersView;
  'pill:changed': PillView;
  'name:changed': NameView;
  'ask:changed': AskView | null;
  /** The words of a dictation as they are spoken, for its strip. */
  'dictation:strip-changed': DictationStrip;
  /** Something in AppInfo changed while the settings are open: the microphone watch on Windows. */
  'app:info-changed': AppInfo;
  /** The download of the second speech model moved. */
  'settings:turbo-changed': ModelStep;
};

// Records rather than lists, so leaving a channel out does not compile.
const INVOKE: Record<keyof Invoke, true> = {
  'app:info': true,
  'settings:get': true,
  'settings:set': true,
  'calendar:get': true,
  'calendar:refresh': true,
  'calendar:save-feed': true,
  'calendar:remove-feed': true,
  'calendar:allow': true,
  'calendar:connect': true,
  'calendar:sign-in-again': true,
  'calendar:disconnect': true,
  'calendar:rename-account': true,
  'calendar:google-client': true,
  'calendar:copy-admin-link': true,
  'settings:hotkeys': true,
  'settings:hotkeys-listen': true,
  'settings:folders': true,
  'settings:claude': true,
  'settings:claude-key': true,
  'settings:claude-key-remove': true,
  'settings:claude-find': true,
  'settings:claude-choose': true,
  'settings:connect': true,
  'settings:connect-copy': true,
  'settings:connect-test': true,
  'settings:rule-preview': true,
  'settings:list': true,
  'settings:held': true,
  'settings:microphones': true,
  'settings:held-decide': true,
  'settings:turbo': true,
  'settings:turbo-download': true,
  'settings:turbo-pause': true,
  'dictation:status': true,
  'dictation:strip': true,
  'dictation:allow': true,
  'dictation:test-paste': true,
  'speakers:get': true,
  'speakers:name': true,
  'speakers:forget-voices': true,
  'speakers:download': true,
  'speakers:pause': true,
  'popover:get': true,
  'popover:join': true,
  'popover:record': true,
  'popover:stop': true,
  'popover:pause': true,
  'popover:announce': true,
  'popover:settings': true,
  'popover:import': true,
  'popover:summary': true,
  'popover:rename': true,
  'popover:delete': true,
  'popover:never-record': true,
  'reminder:get': true,
  'reminder:press': true,
  'reminder:brief': true,
  'reminder:never-record': true,
  'firstrun:get': true,
  'firstrun:download': true,
  'firstrun:pause': true,
  'firstrun:calendar': true,
  'firstrun:connect': true,
  'firstrun:microphone': true,
  'firstrun:folder': true,
  'firstrun:close': true,
  'popover:live': true,
  'live:get': true,
  'live:notes': true,
  'live:notices': true,
  'live:language': true,
  'live:notice-press': true,
  'live:paste-image': true,
  'live:images': true,
  'live:open-image': true,
  'live:correct': true,
  'live:terms': true,
  'live:delete': true,
  'live:recording': true,
  'live:record': true,
  'live:pause': true,
  'live:stop': true,
  'live:announce': true,
  'pill:get': true,
  'pill:menu': true,
  'name:get': true,
  'name:save': true,
  'name:keep': true,
  'name:delete': true,
  'ask:get': true,
  'ask:press': true,
};
const PUSH: Record<keyof Push, true> = {
  'settings:changed': true,
  'calendar:changed': true,
  'popover:changed': true,
  'reminder:changed': true,
  'firstrun:changed': true,
  'live:changed': true,
  'live:lines': true,
  'live:notices-changed': true,
  'live:recording-changed': true,
  'speakers:changed': true,
  'pill:changed': true,
  'name:changed': true,
  'ask:changed': true,
  'dictation:strip-changed': true,
  'app:info-changed': true,
  'settings:turbo-changed': true,
};
export const INVOKE_CHANNELS = Object.keys(INVOKE) as readonly (keyof Invoke)[];
export const PUSH_CHANNELS = Object.keys(PUSH) as readonly (keyof Push)[];

const REMINDER = {
  invoke: ['reminder:get', 'reminder:press', 'reminder:brief', 'reminder:never-record'],
  push: ['reminder:changed'],
} as const;

/** The channels of each window, and nothing more. The main process refuses any other from it. */
export const SURFACES = {
  popover: {
    invoke: [
      'popover:get',
      'popover:join',
      'popover:record',
      'popover:stop',
      'popover:pause',
      'popover:announce',
      'popover:settings',
      'popover:summary',
      'popover:rename',
      'popover:delete',
      'popover:live',
      'popover:never-record',
    ],
    push: ['popover:changed'],
  },
  card: REMINDER,
  alert: REMINDER,
  settings: {
    invoke: [
      'app:info',
      'settings:get',
      'settings:set',
      'calendar:get',
      'calendar:refresh',
      'calendar:save-feed',
      'calendar:remove-feed',
      'calendar:allow',
      'calendar:connect',
      'calendar:sign-in-again',
      'calendar:disconnect',
      'calendar:rename-account',
      'calendar:google-client',
      'calendar:copy-admin-link',
      'settings:hotkeys',
      'settings:hotkeys-listen',
      'settings:folders',
      'settings:claude',
      'settings:claude-key',
      'settings:claude-key-remove',
      'settings:claude-find',
      'settings:claude-choose',
      'settings:connect',
      'settings:connect-copy',
      'settings:connect-test',
      'settings:rule-preview',
      'settings:list',
      'settings:held',
      'settings:microphones',
      'settings:held-decide',
      'settings:turbo',
      'settings:turbo-download',
      'settings:turbo-pause',
      'dictation:status',
      'dictation:allow',
      'dictation:test-paste',
      'speakers:get',
      'speakers:name',
      'speakers:forget-voices',
      'speakers:download',
      'speakers:pause',
    ],
    push: [
      'settings:changed',
      'calendar:changed',
      'speakers:changed',
      'app:info-changed',
      'settings:turbo-changed',
    ],
  },
  firstrun: {
    invoke: [
      'firstrun:get',
      'firstrun:download',
      'firstrun:pause',
      'firstrun:calendar',
      'firstrun:connect',
      'firstrun:microphone',
      'firstrun:folder',
      'firstrun:close',
    ],
    push: ['firstrun:changed'],
  },
  live: {
    invoke: [
      'live:get',
      'live:notes',
      'live:language',
      'live:notices',
      'live:notice-press',
      'live:paste-image',
      'live:images',
      'live:open-image',
      'live:correct',
      'live:terms',
      'live:delete',
      'live:recording',
      'live:record',
      'live:pause',
      'live:stop',
      'live:announce',
    ],
    push: ['live:changed', 'live:lines', 'live:notices-changed', 'live:recording-changed'],
  },
  pill: { invoke: ['pill:get', 'pill:menu'], push: ['pill:changed'] },
  name: { invoke: ['name:get', 'name:save', 'name:keep', 'name:delete'], push: ['name:changed'] },
  dictation: { invoke: ['dictation:strip'], push: ['dictation:strip-changed'] },
  ask: { invoke: ['ask:get', 'ask:press'], push: ['ask:changed'] },
} as const satisfies Record<WindowKind, { invoke: readonly (keyof Invoke)[]; push: readonly (keyof Push)[] }>;

/**
 * Channels only the preload of a window uses, never its page: the page's bridge (SURFACES) does not offer them, and
 * the main process takes them from that window alone. popover:import: the path of a dropped file (shared/drop.ts).
 */
export const PRELOAD_ONLY = {
  popover: ['popover:import'],
  card: [],
  alert: [],
  settings: [],
  firstrun: [],
  live: [],
  pill: [],
  name: [],
  dictation: [],
  ask: [],
} as const satisfies Record<WindowKind, readonly (keyof Invoke)[]>;

export const mayInvokeFromPreload = (kind: WindowKind, channel: string): boolean =>
  (PRELOAD_ONLY[kind] as readonly string[]).includes(channel);

export type InvokeOf<K extends WindowKind> = (typeof SURFACES)[K]['invoke'][number];
export type PushOf<K extends WindowKind> = (typeof SURFACES)[K]['push'][number];

/** What the preload gives the window of kind `K`. */
export type Bridge<K extends WindowKind> = {
  invoke<C extends InvokeOf<K>>(channel: C, ...args: Invoke[C]['args']): Promise<Invoke[C]['result']>;
  on<C extends PushOf<K>>(channel: C, listener: (value: Push[C]) => void): () => void;
};

export const mayInvoke = (kind: WindowKind, channel: string): boolean =>
  (SURFACES[kind].invoke as readonly string[]).includes(channel);
export const mayHear = (kind: WindowKind, channel: string): boolean =>
  (SURFACES[kind].push as readonly string[]).includes(channel);

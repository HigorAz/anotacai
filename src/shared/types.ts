// Names every module uses. Source: the implementation plan, "Shared interfaces".

import type { Language, LanguageChange } from '../core/recording/language.ts';

export type Person = { name?: string; email?: string };
export type Platform = 'teams' | 'zoom' | 'meet' | 'webex' | 'other';
export type ProviderId = 'graph' | 'google' | 'eventkit' | 'ics';

export type CalendarEvent = {
  id: string; // `${uid}:${occurrence start in UTC}`, stable across providers
  providerId: ProviderId;
  calendarId: string;
  seriesId?: string;
  title: string;
  titleCut?: true; // the title is not whole
  start: string;
  end: string;
  isAllDay: boolean; // ISO 8601 with offset
  status: 'confirmed' | 'tentative' | 'cancelled';
  myResponse: 'accepted' | 'declined' | 'tentative' | 'none' | 'organizer' | 'unknown';
  organizer?: Person;
  attendees: Person[];
  attendeesKnown: boolean;
  groupGuest?: true; // a guest is a group address (a list): the people behind it are not in `attendees`
  location?: string;
  bodyText?: string;
  joinUrl?: string;
  platform?: Platform;
  // what rules, reminders and the next merge need of the other copies of a merged event
  // (`kept`: the kept copy itself, as it was before others moved its start or end)
  copies?: (Pick<
    CalendarEvent,
    | 'providerId'
    | 'calendarId'
    | 'id'
    | 'title'
    | 'titleCut'
    | 'start'
    | 'end'
    | 'organizer'
    | 'attendees'
    | 'attendeesKnown'
    | 'joinUrl'
  > & { kept?: true })[];
};
export type ProviderStatus = {
  state: 'ok' | 'needs-auth' | 'error' | 'off';
  detail?: string;
  attendeesKnown: boolean;
  lastSync?: string;
};
export interface CalendarProvider {
  readonly id: ProviderId;
  status(): Promise<ProviderStatus>;
  listEvents(from: Date, to: Date): Promise<CalendarEvent[]>;
}

export type Agenda = {
  current: CalendarEvent[];
  next: CalendarEvent[];
  today: CalendarEvent[];
  tomorrow: CalendarEvent[];
  freeUntil?: string;
  stale: boolean;
};
export type RecordingStatus = {
  state: 'idle' | 'recording' | 'paused' | 'stopping';
  sessionId?: string;
  startedAt?: string;
  title?: string;
};

export type Rule = {
  id: string;
  effect: 'never-record' | 'auto-record' | 'full-screen-alert' | 'allow-summary' | 'block-summary';
  match: {
    titlePattern?: string;
    attendeeEmail?: string;
    attendeeDomain?: string;
    calendarId?: string;
    minAttendees?: number;
    maxAttendees?: number;
  };
};
export type RuleDecision = {
  record: 'never' | 'ask' | 'auto';
  alert: 'card' | 'full-screen';
  summary: 'ask' | 'allow' | 'block';
  gongOnCall: boolean;
  uncheckedRules: string[];
}; // rule ids that needed attendees the provider did not give

export type Channel = 'me' | 'others';
export type Phrase = {
  channel: Channel;
  start: number;
  end: number;
  text: string;
  lang?: 'pt' | 'en';
  speaker?: string;
  echo?: true;
  /**
   * When each word of the text begins (the text split at single spaces), in seconds after the start of the phrase,
   * where the recognizer told it (stt/wordTimes.ts). Absent for a model that tells none and in journals written
   * before.
   */
  words?: number[];
  /**
   * Who speaks in the phrase when more than one voice does: each voice with the second of the phrase it begins at,
   * the first at 0 (transcript/speakers.ts). Only while a transcript is made: the journal never holds it, and
   * what is shown has one phrase for each voice (transcript/cut.ts cutVoices).
   */
  voices?: VoiceRun[];
}; // seconds from session start
export type VoiceRun = { from: number; speaker: string };
export type SttRequest =
  | { type: 'load'; model: 'parakeet-v3' | 'whisper-turbo' }
  | { type: 'audio'; sessionId: string; channel: Channel; pcm: Int16Array; offsetSec: number }
  | { type: 'flush'; sessionId: string }
  | { type: 'transcribe-file'; sessionId: string; channel: Channel; wavPath: string }
  | { type: 'diarize'; sessionId: string; wavPath: string }
  | { type: 'unload' };
export type SttEvent =
  | { type: 'ready' }
  | { type: 'phrase'; sessionId: string; phrase: Phrase }
  | { type: 'diarization'; sessionId: string; turns: { start: number; end: number; speaker: string }[] }
  | { type: 'done'; sessionId: string }
  | { type: 'error'; sessionId?: string; message: string };

export type MeetingFront = {
  id: string;
  title: string;
  start: string;
  end?: string;
  /**
   * When the recording itself began (SessionMeta.startedAt), which the times of the Transcript count from; `start` is
   * the event's for a calendar meeting. Absent in files of older versions, whose lines have the clock time of day.
   */
  recording_start?: string;
  source: 'calendar' | 'adhoc' | 'import';
  organizer?: Person;
  attendees: Person[];
  join_url?: string;
  platform?: Platform;
  /** A video's: the page it was watched on, and the app it played in. */
  link?: string;
  app?: string;
  /** Guessed from the text afterwards (transcript/lang.ts). */
  languages: string[];
  /** The main language the owner chose for the recording (recording/language.ts); absent in older files. */
  main_language?: Language;
  speakers: string[];
  /**
   * pending: waits to be asked or run. done: written. off: not sent, by the switch or a rule. declined: the owner
   * said Not this one, which no start and no change of the switch asks or offers again.
   */
  summary: 'done' | 'off' | 'pending' | 'declined';
  calendar_event_id?: string;
  series_id?: string;
};
export type OwnedSection = 'Summary' | 'Action items' | 'Transcript';

export type FilterSettings = {
  hideDeclined: boolean;
  hideAllDay: boolean;
  hideCancelled: boolean;
  hideTentative: boolean;
  hideLinkless: boolean;
  calendarIds?: string[];
};
export type SessionMeta = {
  sessionId: string;
  dir: string;
  startedAt: string;
  title: string;
  source: MeetingFront['source'];
  eventId?: string;
  /** A video's page and app, when they could be read as the recording began. */
  link?: string;
  app?: string;
  /** The main language it started with (recording/language.ts); absent in a session of an older version. */
  language?: Language;
  /** Each change of it during the recording, in order. */
  languageChanges?: LanguageChange[];
  finished: boolean;
  transcribed: boolean;
};
export type SessionState =
  // src/core/recording/session.ts
  | { tag: 'idle' }
  | { tag: 'starting'; id: string }
  | { tag: 'recording'; id: string; startedAt: string; pausedMs: number }
  | { tag: 'paused'; id: string; since: string; pausedMs: number }
  | { tag: 'finalizing'; id: string }
  | { tag: 'failed'; id: string; reason: string }; // audio is always kept on failure
export type SessionEvent =
  | { type: 'START'; id: string; title: string; at: string }
  | { type: 'CAPTURE_OK'; id: string }
  | { type: 'CAPTURE_FAILED'; id: string; reason: string }
  | { type: 'CHANNEL_ENDED'; id: string; channel: Channel }
  | { type: 'CHANNEL_RESTORED'; id: string; channel: Channel }
  | { type: 'PAUSE'; at: string }
  | { type: 'RESUME'; at: string }
  | { type: 'STOP' }
  | { type: 'SUSPEND'; at: string }
  | { type: 'WAKE'; at: string }
  | { type: 'DISK_ERROR'; id: string; code: string }
  | { type: 'STT_DONE'; id: string }
  | { type: 'STT_FAILED'; id: string; reason: string };
export type SessionEffect =
  | { type: 'startCapture' | 'stopCapture' | 'pauseCapture' | 'resumeCapture' | 'finalizeStt' }
  | { type: 'reacquire'; channel: Channel; attempt: number }
  | { type: 'writeGapMarker'; at: string }
  | { type: 'warn'; code: 'noOtherSide' | 'diskFull' | 'channelLost' }
  | { type: 'indicator'; on: boolean };
export type VocabEntry = { term: string; mishearings: string[] };
export type ActionItem = { text: string; done: boolean; owner?: string; meetingId: string };
export type MeetingIndex = {
  meetings: (MeetingFront & { path: string })[];
  skipped: { path: string; reason: string }[];
};

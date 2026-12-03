import { posix, win32 } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { ACCOUNT_NAME_MAX, MAX_ACCOUNTS } from '../calendar/accounts.ts';
import { DEFAULT_FILTERS } from '../calendar/filters.ts';
import { DEFAULT_MODEL } from '../claude/backends/anthropicApi.ts';
import { acceleratorProblem } from '../hotkeys.ts';
import { MICROPHONE_NAME_MAX } from '../recording/microphone.ts';
import { VOCAB_LIMITS } from '../transcript/vocabulary.ts';
import { isOwnDomain, MAX_OWN_DOMAINS } from './ownDomains.ts';

const folder = z
  .string()
  .max(1024)
  .regex(/^(?:\/|[A-Za-z]:[\\/]|\\\\)/, 'must be an absolute path');
const on = (value: boolean) => z.boolean().default(value);
const whole = (min: number, max: number, value: number) => z.number().int().min(min).max(max).default(value);
/** As Electron spells it; empty is off. */
const hotkey = (value: string) =>
  z
    .string()
    .refine((text) => text === '' || acceleratorProblem(text) === undefined, 'must be a hotkey')
    .default(value);

export const FiltersSchema = z.looseObject({
  hideDeclined: on(DEFAULT_FILTERS.hideDeclined),
  hideAllDay: on(DEFAULT_FILTERS.hideAllDay),
  hideCancelled: on(DEFAULT_FILTERS.hideCancelled),
  hideTentative: on(DEFAULT_FILTERS.hideTentative),
  hideLinkless: on(DEFAULT_FILTERS.hideLinkless),
  calendarIds: z.array(z.string().max(1024)).optional(),
});

const MAX_FEEDS = 20;

/** What a feed is called. Its address is a secret: it is in the SecretStore under `id`, and nowhere else. */
const FeedSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  name: z
    .string()
    .min(1)
    .max(100)
    .refine((name) => !name.includes('://'), 'must not be an address'),
});

export type FeedEntry = z.infer<typeof FeedSchema>;

/**
 * An account the owner signed in to (calendar/accounts.ts). Its sign-in is a secret: it is in the SecretStore
 * under a name made of `id`, and nowhere else.
 */
const AccountSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  name: z
    .string()
    .max(ACCOUNT_NAME_MAX)
    .refine((name) => !name.includes('://'), 'must not be an address'),
  key: z.string().min(1).max(300).optional(),
});

const AccountsSchema = z
  .array(AccountSchema)
  .max(MAX_ACCOUNTS)
  .refine((list) => new Set(list.map((a) => a.id)).size === list.length, 'must not be twice');

/** A name or term with what the transcription has been heard to make of it (transcript/vocabulary.ts). */
const VocabSchema = z.strictObject({
  term: z.string().trim().min(1).max(VOCAB_LIMITS.text),
  mishearings: z.array(z.string().max(VOCAB_LIMITS.text)).max(VOCAB_LIMITS.mishearings),
});

/** `eventkit` is absent until the owner allows or refuses it. Absent or false, the calendar of the Mac is not read. */
export const CalendarsSchema = z.object({
  eventkit: z.boolean().optional(),
  hiddenIds: z.array(z.string().max(1024)).default([]),
  feeds: z
    .array(FeedSchema)
    .max(MAX_FEEDS)
    .refine((feeds) => new Set(feeds.map((f) => f.id)).size === feeds.length, 'must not be twice')
    .default([]),
  // The accounts signed in to, by service. Absent for a service in settings written before there could be
  // several: then `connected` below says whether its one account is on (calendar/accounts.ts, `accountsOf`).
  accounts: z
    .strictObject({ google: AccountsSchema.optional(), graph: AccountsSchema.optional() })
    .optional(),
  // `connected`: the first account is on. It is still written for a build from before there could be several.
  // With an app of their own (`clientId`) Microsoft was on as long as the id is there.
  graph: z
    .object({
      clientId: z.string().max(100).optional(),
      tenant: z.string().max(256).optional(),
      connected: z.boolean().optional(),
    })
    .default({}),
  // `clientId`: a client of the owner's own, whose secret is kept encrypted, not here.
  google: z
    .object({ connected: z.boolean().optional(), clientId: z.string().max(200).optional() })
    .default({}),
});

// Keys a newer version wrote survive an older one: the store keeps them, and `filters` is loose.
export const SettingsSchema = z.object({
  filters: FiltersSchema.default(DEFAULT_FILTERS),
  calendars: CalendarsSchema.default({ hiddenIds: [], feeds: [], graph: {}, google: {} }),
  reminderLeadSec: whole(0, 3600, 60),
  calendarPollSec: whole(30, 3600, 120),
  maxTitle: whole(5, 100, 30),
  launchAtLogin: on(false),
  // Teams links open the desktop app through msteams: when on.
  teamsDesktop: on(false),
  hotkeyJoin: hotkey('Control+Alt+J'),
  hotkeyRecord: hotkey('Control+Alt+R'),
  hotkeyPause: hotkey('Control+Alt+P'),
  // A video's sound, without the microphone: starts one, or stops the one it started.
  hotkeyVideo: hotkey('Control+Alt+V'),
  // Dictation: held, it talks until let go; tapped, it starts, and the next tap ends it.
  hotkeyDictate: hotkey('Control+Alt+D'),
  // A short sound when the microphone of a dictation hears.
  dictationSound: on(true),
  // The words of a dictation show in a small window while they are spoken (core/dictation/strip.ts).
  dictationLive: on(true),
  // The microphone of recordings and dictation, by its name as the system gives it (core/recording/microphone.ts);
  // empty is the system's own choice. One that is not connected falls back to the system's.
  microphone: z.string().max(MICROPHONE_NAME_MAX).default(''),
  // Kept exactly as written. The rule matcher checks each one and fails closed on what it cannot read.
  rules: z.array(z.unknown()).default([]),
  gongAddress: z.string().max(320).optional(),
  // The owner's own mail domains (settings/ownDomains.ts): who on an invite is inside. The language a recording
  // starts with goes by it (recording/language.ts).
  ownDomains: z
    .array(z.string().refine(isOwnDomain, 'must be a mail domain in lower case'))
    .max(MAX_OWN_DOMAINS)
    .refine((list) => new Set(list).size === list.length, 'must not be twice')
    .default([]),
  audioRetention: z
    .union([z.literal('forever'), z.literal('delete-after-transcript'), z.number().int().min(1).max(3650)])
    .default(7),
  // For how long nobody must have spoken before a stop is suggested (core/recording/notices.ts).
  silenceStopSec: whole(30, 3600, 60),
  // A recording of a call is stopped when the call is over, after a question with 30 s to say no
  // (core/recording/callEnd.ts).
  stopWhenCallEnds: on(true),
  // The live window (transcript and notes) opens by itself when a recording starts.
  liveOnStart: on(false),
  // Each line started in the live window's notes gets the time since the recording started in front, as the
  // transcript lines have it (core/noteStamps.ts).
  noteStamps: on(true),
  // The one switch that lets a meeting's text go to Claude: 'ask' is on (each meeting is asked, an allow rule
  // runs without asking), 'off' sends and asks nothing. Off for a new install. 'always', the third value before,
  // is read as on: such a meeting is asked again, so nothing is sent that was not sent before.
  summaries: z.preprocess((v) => (v === 'always' ? 'ask' : v), z.enum(['ask', 'off']).default('off')),
  // How summaries reach Claude: the Claude Code command line, or the API with the key in the SecretStore.
  summaryBackend: z.enum(['cli', 'api']).default('cli'),
  summaryModel: z
    .string()
    .max(100)
    .regex(/^claude-[a-z0-9][a-z0-9-]*$/)
    .default(DEFAULT_MODEL),
  // Where Claude Code is, found once and kept, since the app gets a minimal PATH.
  claudePath: folder.optional(),
  // A brief before each meeting that is shown, and the daily digest. Both stay on this computer.
  briefs: on(true),
  briefLeadMin: whole(1, 120, 10),
  digest: on(true),
  voiceMemory: on(false),
  // Who the window of a call shows as speaking is read to name the voices (macOS, Microsoft Teams:
  // core/transcript/callWindow.ts). On unless the owner turns it off (the owner's choice, 2026-12-02).
  callWindowNames: on(true),
  // While it reads the window of a call, the app opens the People panel of the call itself, once in a call, so
  // the owner need not (the owner's choice, 2026-12-02). Off: it reads only what the owner opened.
  callWindowOpensPeople: on(true),
  meetingsFolder: folder.optional(),
  // null: the owner went back to the default folder.
  dailyFolder: folder.nullable().optional(),
  vocabulary: z.array(VocabSchema).max(2000).default([]),
  // The pill with the tray's line. Unset: on for Windows, off for macOS (display/pill.ts).
  pill: z.boolean().optional(),
});

export type Settings = z.infer<typeof SettingsSchema>;

export function defaultSettings(): Settings {
  return SettingsSchema.parse({});
}

/** What calendars that cannot be used fall to: none is read. */
export const CLOSED_CALENDARS: Settings['calendars'] = {
  eventkit: false,
  hiddenIds: [],
  feeds: [],
  graph: {},
  google: {},
};

/** What a privacy value that cannot be used falls to: nothing is sent, deleted, learned or read. */
export const CLOSED = {
  summaries: 'off',
  audioRetention: 'forever',
  voiceMemory: false,
  callWindowNames: false,
  callWindowOpensPeople: false,
  calendars: CLOSED_CALENDARS,
} as const;

/** Has no effect the rule matcher knows, so it holds auto-record and allow-summary for every meeting. */
export const UNREADABLE_RULE = { id: 'unreadable-settings' };

export const isUnreadableRule = (rule: unknown) => isDeepStrictEqual(rule, UNREADABLE_RULE);

/** The settings when the file cannot be trusted. Rules may be lost with it, so there is one nobody can read. */
export function closedSettings(): Settings {
  return { ...defaultSettings(), ...CLOSED, rules: [UNREADABLE_RULE] };
}

/** Where meeting files and daily notes go when the owner has not chosen. */
export function defaultFolders(platform: string, home: string): { meetings: string; daily: string } {
  const root = platform === 'win32' ? win32.join(home, 'Anotacai') : posix.join(home, 'notes');
  const join = platform === 'win32' ? win32.join : posix.join;
  return { meetings: join(root, 'meetings'), daily: join(root, 'daily') };
}

/** The folders of meeting notes and daily notes. Only a default daily folder is made when it is missing. */
export function notesFolders(
  settings: Pick<Settings, 'meetingsFolder' | 'dailyFolder'>,
  platform: string,
  home: string,
): { meetings: string; daily: string; makeDaily: boolean } {
  const defaults = defaultFolders(platform, home);
  return {
    meetings: settings.meetingsFolder ?? defaults.meetings,
    daily: settings.dailyFolder ?? defaults.daily,
    makeDaily: settings.dailyFolder == null,
  };
}

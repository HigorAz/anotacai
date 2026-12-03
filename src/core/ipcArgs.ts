import { z } from 'zod';
import type { Invoke } from '../shared/ipc.ts';
import { ACCOUNT_IDS, ACCOUNT_NAME_MAX } from './calendar/accounts.ts';
import { CONNECT_ENTRY_IDS } from './claude/connectPanel.ts';
import { ASK_ACTIONS } from './display/ask.ts';
import { MAX_NOTES } from './liveLines.ts';
import { isImageName, MAX_IMAGE_NAME, MAX_IMAGES } from './meetingFile/images.ts';
import { ANNOUNCE_LANGUAGES } from './recording/announce.ts';
import { isRecordingId } from './recording/deleteRecording.ts';
import { LANGUAGES } from './recording/language.ts';
import { LIST_LIMITS } from './settings/lists.ts';
import { isPlainText } from './transcript/correction.ts';
import { VOCAB_LIMITS } from './transcript/vocabulary.ts';

const none = z.tuple([]);
/** Which account of a service: the id the settings keep it under. */
const accountId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const MAX_PATCH = 64 * 1024;
/** What it takes as JSON; what cannot be written as JSON, such as a BigInt, is too large. */
function sizeOf(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? Number.POSITIVE_INFINITY;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
/** A patch is written to the settings file, so its size is bounded as a whole. */
const patch = z.record(z.string().max(100), z.unknown()).refine((p) => sizeOf(p) <= MAX_PATCH, 'too large');
const id = z.string().min(1).max(1024);
/** A rule as typed: the matcher judges it, this only bounds it. */
const rule = z
  .record(z.string().max(100), z.unknown())
  .refine((r) => sizeOf(r) <= LIST_LIMITS.ruleBytes, 'too large');
const entry = z.unknown().refine((e) => sizeOf(e) <= LIST_LIMITS.vocabBytes, 'too large');
const place = z.number().int().min(0).max(100_000);
/** The main language of a recording: one of the three, never anything a page made up. */
const language = z.enum(LANGUAGES);
const revision = z.string().max(200);
/** The id of one recording, of the app's own form (deleteRecording.ts): never a path, a title or a list. */
const recordingId = z.string().max(40).refine(isRecordingId, 'not a recording id');
/** The name of an image of the meeting the live window shows, of the app's own form: never a path. */
const imageName = z.string().max(MAX_IMAGE_NAME).refine(isImageName, 'not an image name');
/** A heard text or a term from the live window: of the vocabulary's length, one line, no control character. */
const vocabText = z.string().min(1).max(VOCAB_LIMITS.text).refine(isPlainText, 'not plain text');
/** One item of a list, or the place of one to remove (settings/lists.ts). */
const listChange = z.union([
  z.strictObject({ key: z.literal('rules'), revision, index: place.optional(), item: rule }),
  z.strictObject({ key: z.literal('vocabulary'), revision, index: place.optional(), item: entry }),
  z.strictObject({ key: z.enum(['rules', 'vocabulary']), revision, remove: place }),
]);

/** What each channel takes from a window. Anything else is refused before a handler sees it. */
export const INVOKE_ARGS: { [C in keyof Invoke]: z.ZodType<Invoke[C]['args']> } = {
  'app:info': none,
  'settings:get': none,
  'settings:set': z.tuple([patch]),
  'calendar:get': none,
  'calendar:refresh': none,
  'calendar:save-feed': z.tuple([
    z.strictObject({
      id: z.string().max(40).optional(),
      name: z.string().max(200).optional(),
      address: z.string().max(4096).optional(),
    }),
  ]),
  'calendar:remove-feed': z.tuple([z.string().min(1).max(40)]),
  'calendar:allow': none,
  'calendar:connect': z.tuple([z.enum(ACCOUNT_IDS)]),
  'calendar:sign-in-again': z.tuple([z.enum(ACCOUNT_IDS), accountId]),
  'calendar:disconnect': z.tuple([z.enum(ACCOUNT_IDS), accountId]),
  'calendar:rename-account': z.tuple([z.enum(ACCOUNT_IDS), accountId, z.string().max(ACCOUNT_NAME_MAX * 2)]),
  'calendar:google-client': z.tuple([
    z.strictObject({ clientId: z.string().max(200), clientSecret: z.string().max(200) }),
  ]),
  'calendar:copy-admin-link': none,
  'settings:hotkeys': none,
  'settings:hotkeys-listen': z.tuple([z.boolean()]),
  'settings:folders': none,
  // The key is checked again in the main process; this only bounds it.
  'settings:claude-key': z.tuple([z.string().max(1000)]),
  'settings:claude': none,
  'settings:claude-key-remove': none,
  'settings:claude-find': none,
  'settings:claude-choose': none,
  'settings:connect': none,
  // Which text to copy, never the text: the main process makes it.
  'settings:connect-copy': z.tuple([z.enum(CONNECT_ENTRY_IDS)]),
  'settings:connect-test': none,
  'settings:rule-preview': z.tuple([rule]),
  'settings:list': z.tuple([listChange]),
  'settings:held': none,
  'settings:microphones': z.tuple([z.boolean()]),
  'settings:turbo': none,
  'settings:turbo-download': none,
  'settings:turbo-pause': none,
  // Each is a click: the main process decides what runs, and the test sentence is its own.
  'dictation:status': none,
  'dictation:strip': none,
  'dictation:allow': none,
  'dictation:test-paste': none,
  'settings:held-decide': z.tuple([
    z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/),
    z.enum(['keep', 'delete']),
  ]),
  'speakers:get': none,
  // A session id is a folder name (core/stt/protocol.ts); the main process looks the session up.
  'speakers:name': z.tuple([
    z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/),
    z.string().min(1).max(100),
    z.string().max(200),
  ]),
  'speakers:forget-voices': none,
  'speakers:download': none,
  'speakers:pause': none,
  'popover:get': none,
  'popover:join': z.tuple([id]),
  'popover:record': z.union([z.tuple([]), z.tuple([id]), z.tuple([id.nullable(), language])]),
  'popover:stop': none,
  'popover:pause': z.tuple([z.enum(['pause', 'resume'])]),
  // Which language, never the text: the main process has the two texts (recording/announce.ts).
  'popover:announce': z.tuple([z.enum(ANNOUNCE_LANGUAGES)]),
  'popover:settings': none,
  'popover:never-record': z.tuple([id, z.enum(['meeting', 'series'])]),
  'popover:import': z.tuple([z.string().min(1).max(4096)]),
  'popover:summary': z.tuple([id, z.enum(['yes', 'no'])]),
  'popover:rename': z.tuple([id]),
  // One id of the app's form: the main process decides whether it may be deleted, and asks the owner itself.
  'popover:delete': z.tuple([recordingId]),
  'reminder:get': none,
  'reminder:press': z.union([
    z.tuple([z.string().min(1).max(2100), z.enum(['join', 'join-and-record', 'dismiss'])]),
    z.tuple([z.string().min(1).max(2100), z.literal('join-and-record'), language]),
  ]),
  // The id of the meeting, never a path: the main process looks the brief up.
  'reminder:brief': z.tuple([id]),
  'reminder:never-record': z.tuple([id, z.enum(['meeting', 'series'])]),
  // Each is a click: what it does is decided in the main process, never by the page.
  'firstrun:get': none,
  'firstrun:download': none,
  'firstrun:pause': none,
  'firstrun:calendar': none,
  'firstrun:connect': z.tuple([z.enum(ACCOUNT_IDS)]),
  'firstrun:microphone': none,
  'firstrun:folder': none,
  'firstrun:close': none,
  'popover:live': none,
  // The revision of the text the window was given, and what it has now.
  'live:get': none,
  'live:notes': z.tuple([
    z
      .number()
      .int()
      .min(0)
      .max(2 ** 31),
    z.string().max(MAX_NOTES),
  ]),
  'live:language': z.tuple([language]),
  'live:notices': none,
  // Which button, never what it does: the main process decides.
  'live:notice-press': z.tuple([z.enum(['stop', 'keep'])]),
  // A paste is a request and nothing more: the main process reads the clipboard itself.
  'live:paste-image': none,
  // Names only: the main process joins them to this meeting's folder of images, and nothing else.
  'live:images': z.tuple([z.array(imageName).max(MAX_IMAGES)]),
  'live:open-image': z.tuple([imageName]),
  // The text as selected and the term, nothing else: the main process makes the change of the list itself.
  'live:correct': z.tuple([vocabText, vocabText]),
  'live:terms': none,
  'live:delete': z.tuple([recordingId]),
  // The buttons of the recording: that one was pressed, and for the notice its language, never a text.
  'live:recording': none,
  'live:record': none,
  'live:pause': z.tuple([z.enum(['pause', 'resume'])]),
  'live:stop': none,
  'live:announce': z.tuple([z.enum(ANNOUNCE_LANGUAGES)]),
  'pill:get': none,
  'pill:menu': none,
  'name:get': none,
  // What was typed; MeetingFiles.rename cuts and checks it (retitle.ts).
  'name:save': z.tuple([z.string().max(2_000)]),
  'name:keep': none,
  'name:delete': z.tuple([recordingId]),
  'ask:get': none,
  // Which question and which button, never what it does: the main process decides.
  'ask:press': z.union([
    z.tuple([z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), z.enum(ASK_ACTIONS)]),
    z.tuple([z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), z.literal('record'), language]),
  ]),
};

/** The arguments as checked, or undefined when they are not what the channel takes. */
export function argsOf<C extends keyof Invoke>(channel: C, args: unknown[]): Invoke[C]['args'] | undefined {
  const parsed = INVOKE_ARGS[channel].safeParse(args);
  return parsed.success ? parsed.data : undefined;
}

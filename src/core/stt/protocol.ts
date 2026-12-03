import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type { Phrase, SttEvent, SttRequest } from '../../shared/types.ts';

// The messages between the app and the transcription process. Each side checks what it gets before it uses it.
// Beyond SttRequest and SttEvent of the shared types there are two requests and three events that only these two
// sides know: the place in a session where the audio does not go on (cut), a session that is given up (drop,
// answered by dropped), how far the audio of a channel was dealt with (progress), and the voice prints of a
// diarization, which come right before its turns (voices). Audio is answered by
// progress, by an error, or by dropped. A request that is refused is answered by an error.

export const RATE = 16_000;
export const LIMITS = {
  audioSamples: 10 * RATE, // of one message
  queuedSamples: 60 * RATE, // of all messages not dealt with yet
  queuedRequests: 1000,
  sessions: 8,
  hours: 24, // the last place in a session
  path: 4096,
  phraseSamples: 512, // the shortest phrase: one frame of the detector
  textPerSec: 50, // characters of a phrase for each second of it, far more than anyone says
  text: 200, // characters any phrase may have, however short
  turns: 100_000,
  message: 200,
  phraseSec: 25,
  voices: 100, // prints of one diarization
  printSize: 1024, // numbers of one print
  pieces: 12, // of one phrase that a print is made of (stt/pieces.ts)
} as const;

export type WorkerRequest =
  | SttRequest
  /** partials: what the phrase that is open says so far is told too, as 'partial' events. A dictation's audio
   * only: a meeting waits for its phrases. */
  | (Extract<SttRequest, { type: 'audio' }> & { partials: true })
  /** prints: each phrase of this channel comes with a voice print of each of its pieces, from this audio on and
   * until audio of the channel comes without it. A meeting's other side only (transcript/liveVoices.ts). */
  | (Extract<SttRequest, { type: 'audio' }> & { prints: true })
  /** voices: a print of each voice too, before the turns; only while voice memory is on. */
  | { type: 'diarize'; sessionId: string; wavPath: string; voices: true }
  | { type: 'cut'; sessionId: string; channel: 'me' | 'others' }
  | { type: 'drop'; sessionId: string };
/** The print of one voice of a diarization, for voice memory (core/transcript/voiceMemory.ts). */
export type VoicePrint = { speaker: string; print: number[] };
/**
 * The voice print of one piece of a phrase: where the piece is in the phrase, in seconds, and its print. Beside the
 * phrase in its message, never in it: a phrase is what the journal keeps, and a print is never written to disk.
 */
export type PiecePrint = { from: number; to: number; print: number[] };
export type WorkerEvent =
  | Exclude<SttEvent, { type: 'phrase' }>
  | { type: 'phrase'; sessionId: string; phrase: Phrase; prints?: PiecePrint[] }
  | { type: 'voices'; sessionId: string; voices: VoicePrint[] }
  /** speaking: a phrase is open at that place, so what came since the last phrase is not silence. */
  | { type: 'progress'; sessionId: string; channel: 'me' | 'others'; samples: number; speaking?: true }
  /** The text so far of the phrase that began at `start` and is still being spoken. Its phrase comes after. */
  | { type: 'partial'; sessionId: string; channel: 'me' | 'others'; start: number; text: string }
  | { type: 'dropped'; sessionId: string };

/** What went wrong, as a code. A message of the process never holds text of a meeting or a path. */
export const ERROR_CODES = [
  'malformed',
  'not-loaded',
  'load-failed',
  'busy',
  'too-many-sessions',
  'out-of-order',
  'decode-failed',
  'file-refused',
  'diarize-failed',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** The most characters a phrase of this many samples may have. */
export const textLimit = (samples: number): number =>
  Math.max(LIMITS.text, Math.floor((samples / RATE) * LIMITS.textPerSec));

const MAX_SEC = LIMITS.hours * 3600;

/** A time on the sample grid. Seconds made by dividing a sample count by the rate survive JSON and this. */
export const toSamples = (seconds: number): number => Math.round(seconds * RATE);
export const toSeconds = (samples: number): number => samples / RATE;

/** Also a folder name in the recordings folder, so it is as strict as one. */
const sessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/);
const channel = z.enum(['me', 'others']);
const seconds = z
  .number()
  .min(0)
  .max(MAX_SEC)
  .refine((s) => toSeconds(toSamples(s)) === s);

// Not instanceof: an array that came from another thread or a test's realm has another constructor.
const isSamples = (v: unknown): v is Int16Array =>
  ArrayBuffer.isView(v) && Object.prototype.toString.call(v) === '[object Int16Array]';
const pcm = z.custom<Int16Array>(isSamples).refine((v) => v.length > 0 && v.length <= LIMITS.audioSamples);

/** A network path would make the process send the owner's sign-in to another machine on Windows. */
const wavPath = z
  .string()
  .max(LIMITS.path)
  .refine((p) => isAbsolute(p) && !p.includes('\0') && !/^[\\/]{2}/.test(p));

const requests = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('load'), model: z.enum(['parakeet-v3', 'whisper-turbo']) }),
  z.strictObject({
    type: z.literal('audio'),
    sessionId,
    channel,
    pcm,
    offsetSec: seconds,
    partials: z.literal(true).optional(),
    prints: z.literal(true).optional(),
  }),
  z.strictObject({ type: z.literal('flush'), sessionId }),
  z.strictObject({ type: z.literal('transcribe-file'), sessionId, channel, wavPath }),
  z.strictObject({ type: z.literal('diarize'), sessionId, wavPath, voices: z.literal(true).optional() }),
  z.strictObject({ type: z.literal('unload') }),
  z.strictObject({ type: z.literal('cut'), sessionId, channel }),
  z.strictObject({ type: z.literal('drop'), sessionId }),
]);

/**
 * Whether `words` can be the start of each word of a phrase's text: one for each word of it (split at single
 * spaces), in seconds from the start of a phrase that is `seconds` long, none before the one before it. The
 * engine asks this before it sends word times (stt/wordTimes.ts), so a phrase is never refused for them.
 */
export function validWords(text: string, words: readonly number[], seconds: number): boolean {
  if (words.length !== text.split(' ').length) return false;
  let before = 0;
  for (const at of words) {
    if (typeof at !== 'number' || !Number.isFinite(at) || at < before || at > seconds) return false;
    before = at;
  }
  return true;
}

const span = { start: seconds, end: seconds };
const phrase = z
  .strictObject({
    channel,
    ...span,
    text: z
      .string()
      .min(1)
      .max(textLimit(LIMITS.phraseSec * RATE)),
    lang: z.enum(['pt', 'en']).optional(),
    // No text has more words than characters.
    words: z
      .array(z.number())
      .max(textLimit(LIMITS.phraseSec * RATE))
      .optional(),
  })
  .refine((p) => {
    const samples = toSamples(p.end) - toSamples(p.start);
    return (
      samples >= LIMITS.phraseSamples &&
      samples <= LIMITS.phraseSec * RATE &&
      p.text.length <= textLimit(samples) &&
      (p.words === undefined || validWords(p.text, p.words, toSeconds(samples)))
    );
  });
const piecePrint = z
  .strictObject({
    from: z.number().min(0).max(LIMITS.phraseSec),
    to: z.number().min(0).max(LIMITS.phraseSec),
    print: z.array(z.number().finite()).min(1).max(LIMITS.printSize),
  })
  .refine((p) => p.to > p.from);
const turn = z
  .strictObject({
    start: z.number().min(0).max(MAX_SEC),
    end: z.number().min(0).max(MAX_SEC),
    speaker: z.string().min(1).max(100),
  })
  .refine((t) => t.end > t.start);

const events = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready') }),
  z
    .strictObject({
      type: z.literal('phrase'),
      sessionId,
      phrase,
      prints: z.array(piecePrint).max(LIMITS.pieces).optional(),
    })
    // Prints are of pieces of the phrase they come with, and only the other side is ever asked for them.
    .refine(
      (e) =>
        e.prints === undefined ||
        (e.phrase.channel === 'others' &&
          e.prints.every((p) => p.to <= e.phrase.end - e.phrase.start + 1e-6)),
    ),
  z.strictObject({
    type: z.literal('diarization'),
    sessionId,
    // No more voices than a voices message takes.
    turns: z
      .array(turn)
      .max(LIMITS.turns)
      .refine((t) => new Set(t.map((x) => x.speaker)).size <= LIMITS.voices),
  }),
  z.strictObject({ type: z.literal('done'), sessionId }),
  z.strictObject({
    type: z.literal('partial'),
    sessionId,
    channel,
    start: seconds,
    text: z
      .string()
      .min(1)
      .max(textLimit(LIMITS.phraseSec * RATE)),
  }),
  z.strictObject({
    type: z.literal('error'),
    sessionId: sessionId.optional(),
    message: z.string().max(LIMITS.message),
  }),
  z.strictObject({
    type: z.literal('progress'),
    sessionId,
    channel,
    samples: z
      .int()
      .min(0)
      .max(MAX_SEC * RATE),
    speaking: z.literal(true).optional(),
  }),
  z.strictObject({ type: z.literal('dropped'), sessionId }),
  z.strictObject({
    type: z.literal('voices'),
    sessionId,
    voices: z
      .array(
        z.strictObject({
          speaker: z.string().min(1).max(100),
          print: z.array(z.number().finite()).min(1).max(LIMITS.printSize),
        }),
      )
      .max(LIMITS.voices),
  }),
]);

// What is not even readable (a getter that throws, a proxy) is refused like anything else that is wrong.
function parse<T>(schema: z.ZodType<T>, message: unknown): T | undefined {
  try {
    const found = schema.safeParse(message);
    return found.success ? found.data : undefined;
  } catch {
    return undefined;
  }
}

export const parseRequest = (message: unknown): WorkerRequest | undefined =>
  parse<WorkerRequest>(requests, message);
export const parseEvent = (message: unknown): WorkerEvent | undefined => parse<WorkerEvent>(events, message);

/** The line of a phrase in the journal has the same shape as a phrase from the process. */
export const parsePhrase = (value: unknown): z.infer<typeof phrase> | undefined => parse(phrase, value);

/** The session a refused message was about, when it says so in a usable way. */
export function sessionOf(message: unknown): string | undefined {
  try {
    const found = sessionId.safeParse((message as { sessionId?: unknown } | null)?.sessionId);
    return found.success ? found.data : undefined;
  } catch {
    return undefined;
  }
}

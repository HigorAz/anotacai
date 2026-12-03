import type { Channel, SttRequest } from '../../shared/types.ts';
import { detectLang } from '../transcript/lang.ts';
import { piecesOf } from './pieces.ts';
import {
  type ErrorCode,
  LIMITS,
  type PiecePrint,
  parseRequest,
  RATE,
  sessionOf,
  textLimit,
  toSamples,
  toSeconds,
  type VoicePrint,
  type WorkerEvent,
  type WorkerRequest,
} from './protocol.ts';
import { type Segment, Segmenter, type SpeechDetector } from './segmenter.ts';
import { wordStarts } from './wordTimes.ts';

// What the transcription process does with its messages, without the process, the models or the files. One
// request at a time, in the order they came, so phrases come in order too. Only drop and unload act at once: they
// end what waits, and what is being worked on as soon as it lets them.

export type ModelName = Extract<SttRequest, { type: 'load' }>['model'];
/**
 * What a recognizer heard in a phrase. tokens and times: the pieces of words it wrote and when each began, in
 * seconds from the start of the samples, for a model that tells them (stt/wordTimes.ts).
 */
export type Heard = { text: string; tokens?: string[]; times?: number[] };
export interface LoadedModel {
  recognize(samples: Float32Array): Promise<Heard>;
  detector(): SpeechDetector;
  free(): void;
}
export type Turn = { start: number; end: number; speaker: string };
export type EngineParts = {
  load(model: ModelName): Promise<LoadedModel>;
  /** The samples of a WAV file in pieces no longer than a message. Throws when it is not 16 kHz mono 16-bit. */
  readWav(path: string): AsyncIterable<Int16Array>;
  diarize(path: string): Promise<Turn[]>;
  /**
   * A voice print of a piece of speech, for the voices of a meeting while it is recorded. Optional: without it,
   * or when it gives none or fails, the phrase comes without that print.
   */
  print?(samples: Float32Array): Promise<number[] | undefined>;
  /** A print of each voice of the turns, for voice memory. Optional: without it, or when it fails, turns alone. */
  voices?(path: string, turns: Turn[]): Promise<VoicePrint[]>;
  emit(event: WorkerEvent): void;
  /** Milliseconds, for how long a partial took. The clock of the process when absent. */
  now?(): number;
};

/**
 * How often an open phrase is read for a dictation (partials), in samples of it: not before `least` was spoken,
 * then after each `step` more, and never sooner than `slow` times the audio a decode took to make, so that a
 * slow machine is asked less often and not ever further behind.
 */
export const PARTIAL = { least: 0.5 * RATE, step: 0.4 * RATE, slow: 2 } as const;

// A failure that has a code of its own.
class Refused extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, cause?: unknown) {
    super(code, { cause });
    this.code = code;
  }
}

// over: nothing more comes of it. closing: its end is waiting or being made, and nothing can come after that.
// read: the open phrase of a dictation as it was last read for a partial (where it began, how much of it, and
// how long the decode took).
type Session = {
  channels: Partial<Record<Channel, Segmenter>>;
  /** Whether the last audio of the channel asked for voice prints: a phrase a cut or the end closes has them too. */
  prints: Partial<Record<Channel, boolean>>;
  over: boolean;
  closing: boolean;
  read?: { start: number; samples: number; tookMs: number };
};
type Job = { request: WorkerRequest; session: Session | undefined; samples: number };

const CHANNELS: readonly Channel[] = ['me', 'others'];

export class Engine {
  readonly #parts: EngineParts;
  readonly #sessions = new Map<string, Session>();
  readonly #jobs: Job[] = [];
  #model: LoadedModel | undefined;
  #name: ModelName | undefined;
  #queued = 0;
  #working = false;

  constructor(parts: EngineParts) {
    this.#parts = parts;
  }

  /** Samples that wait or are being worked on. */
  get queued(): number {
    return this.#queued;
  }

  /** Never throws. */
  handle(message: unknown) {
    const request = parseRequest(message);
    if (!request) return this.#refuse('malformed', sessionOf(message));
    if (request.type === 'unload') for (const [id, s] of [...this.#sessions]) this.#end(id, s);
    if (request.type === 'drop') this.#end(request.sessionId, this.#sessions.get(request.sessionId));
    let session: Session | undefined;
    const samples = request.type === 'audio' ? request.pcm.length : 0;
    if (request.type !== 'load' && request.type !== 'unload' && request.type !== 'drop') {
      const id = request.sessionId;
      session = this.#sessions.get(id);
      if (!session && this.#sessions.size >= LIMITS.sessions) return this.#refuse('too-many-sessions', id);
      if (session?.closing) return this.#refuse('out-of-order', id);
      if (this.#queued + samples > LIMITS.queuedSamples || this.#jobs.length >= LIMITS.queuedRequests)
        return this.#refuse('busy', id);
      session ??= { channels: {}, prints: {}, over: false, closing: false };
      if (request.type === 'flush' || request.type === 'transcribe-file') session.closing = true;
      this.#sessions.set(id, session);
    }
    this.#queued += samples;
    this.#jobs.push({ request, session, samples });
    void this.#work();
  }

  #end(id: string, session: Session | undefined): void {
    if (session) session.over = true;
    if (this.#sessions.get(id) === session) this.#sessions.delete(id);
  }

  #refuse(code: ErrorCode, sessionId: string | undefined): void {
    this.#parts.emit({ type: 'error', ...(sessionId !== undefined && { sessionId }), message: code });
  }

  async #work(): Promise<void> {
    if (this.#working) return;
    this.#working = true;
    for (let job = this.#jobs.shift(); job; job = this.#jobs.shift()) {
      try {
        if (!job.session?.over) await this.#do(job.request, job.session);
      } catch (e) {
        const id = 'sessionId' in job.request ? job.request.sessionId : undefined;
        // A session that was dropped has its answer. Another cannot go on: a phrase of it may be lost.
        if (!job.session?.over) this.#refuse(codeOf(e, job.request), id);
        if (id !== undefined) this.#end(id, job.session);
      }
      this.#queued -= job.samples;
    }
    this.#working = false;
  }

  async #do(request: WorkerRequest, session: Session | undefined): Promise<void> {
    const { emit } = this.#parts;
    switch (request.type) {
      case 'load':
        return this.#load(request.model);
      case 'unload':
        return this.#free();
      case 'drop':
        return emit({ type: 'dropped', sessionId: request.sessionId });
    }
    if (!session) return;
    const { sessionId } = request;
    switch (request.type) {
      case 'audio': {
        const { channel, pcm } = request;
        session.prints[channel] = 'prints' in request && request.prints === true;
        const segmenter = this.#segmenter(session, channel, toSamples(request.offsetSec));
        await this.#transcribe(sessionId, session, channel, segmenter.push(pcm));
        if (!session.over)
          emit({
            type: 'progress',
            sessionId,
            channel,
            samples: segmenter.place,
            // Told so that a silence can be told from a phrase that is still being spoken.
            ...(segmenter.speaking && { speaking: true as const }),
          });
        if ('partials' in request) await this.#partial(sessionId, session, channel, segmenter);
        return;
      }
      case 'cut': {
        const segments = session.channels[request.channel]?.close() ?? [];
        return this.#transcribe(sessionId, session, request.channel, segments);
      }
      case 'flush':
        for (const channel of CHANNELS) {
          const segments = session.channels[channel]?.close() ?? [];
          await this.#transcribe(sessionId, session, channel, segments);
        }
        return this.#done(sessionId, session);
      case 'transcribe-file': {
        const segmenter = new Segmenter(this.#loaded().detector(), 0);
        for await (const pcm of this.#parts.readWav(request.wavPath)) {
          await this.#transcribe(sessionId, session, request.channel, segmenter.push(pcm));
          if (session.over) return;
          emit({ type: 'progress', sessionId, channel: request.channel, samples: segmenter.place });
        }
        await this.#transcribe(sessionId, session, request.channel, segmenter.close());
        return this.#done(sessionId, session);
      }
      case 'diarize': {
        const turns = await this.#parts.diarize(request.wavPath);
        const voices =
          'voices' in request && request.voices ? await this.#voices(request.wavPath, turns) : [];
        if (!session.over && voices.length > 0) emit({ type: 'voices', sessionId, voices });
        if (!session.over) emit({ type: 'diarization', sessionId, turns });
        if (Object.keys(session.channels).length === 0 && !this.#waits(session))
          this.#end(sessionId, session);
      }
    }
  }

  async #voices(path: string, turns: Turn[]): Promise<VoicePrint[]> {
    if (!this.#parts.voices || turns.length === 0) return [];
    try {
      return await this.#parts.voices(path, turns);
    } catch {
      return []; // the names are suggested without them
    }
  }

  #waits(session: Session): boolean {
    return this.#jobs.some((j) => j.session === session);
  }

  #done(sessionId: string, session: Session): void {
    if (session.over) return;
    this.#end(sessionId, session);
    this.#parts.emit({ type: 'done', sessionId });
  }

  #segmenter(session: Session, channel: Channel, place: number): Segmenter {
    const known = session.channels[channel] ?? new Segmenter(this.#loaded().detector(), place);
    if (known.place !== place) throw new Refused('out-of-order');
    session.channels[channel] = known;
    return known;
  }

  async #transcribe(id: string, session: Session, channel: Channel, segments: Segment[]): Promise<void> {
    for (const { start, end, pcm } of segments) {
      if (session.over) return;
      const heard = await this.#recognize(pcm);
      const text = heard.text
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, textLimit(end - start));
      // Dropped while it was being heard: nothing of it goes out.
      if (session.over || text === '') continue;
      const lang = detectLang(text);
      const words = wordStarts(text, heard.tokens, heard.times, toSeconds(end - start));
      const phrase = {
        channel,
        start: toSeconds(start),
        end: toSeconds(end),
        text,
        ...(lang && { lang }),
        ...(words && { words }),
      };
      const prints = session.prints[channel] ? await this.#prints(pcm) : [];
      if (session.over) return;
      this.#parts.emit({ type: 'phrase', sessionId: id, phrase, ...(prints.length > 0 && { prints }) });
    }
  }

  // A voice print of each piece of a phrase. Never fails the phrase: a piece whose print fails, or is not a print
  // the app takes (protocol.ts), is left out, since a message the app cannot read would end this process.
  async #prints(pcm: Int16Array): Promise<PiecePrint[]> {
    const { print } = this.#parts;
    if (!print) return [];
    const out: PiecePrint[] = [];
    for (const { from, to } of piecesOf(pcm.length)) {
      const samples = new Float32Array(to - from);
      for (let i = 0; i < samples.length; i++) samples[i] = (pcm[from + i] ?? 0) / 32768;
      let made: unknown;
      try {
        made = await print(samples);
      } catch {
        continue;
      }
      if (!Array.isArray(made) || made.length === 0 || made.length > LIMITS.printSize) continue;
      // By place, not with every(): a place that holds nothing is no number either.
      let numbers = true;
      for (let i = 0; i < made.length && numbers; i++)
        numbers = typeof made[i] === 'number' && Number.isFinite(made[i]);
      if (!numbers) continue;
      out.push({ from: toSeconds(from), to: toSeconds(to), print: made as number[] });
    }
    return out.slice(0, LIMITS.pieces);
  }

  // What the open phrase says so far, for a dictation. Only when nothing waits: audio, an end and every phrase
  // come first. It changes nothing of the phrase, and one that fails is passed over: the phrase is still made.
  async #partial(id: string, session: Session, channel: Channel, segmenter: Segmenter): Promise<void> {
    if (session.over || session.closing || this.#jobs.length > 0) return;
    const open = segmenter.open();
    if (!open) {
      delete session.read;
      return;
    }
    const last = session.read?.start === open.start ? session.read : undefined;
    const samples = open.pcm.length;
    const wait = Math.max(PARTIAL.step, ((last?.tookMs ?? 0) / 1000) * RATE * PARTIAL.slow);
    if (samples < PARTIAL.least || (last && samples - last.samples < wait)) return;
    const now = this.#parts.now ?? (() => performance.now());
    const began = now();
    let text: string;
    try {
      text = (await this.#recognize(open.pcm)).text.replace(/\s+/g, ' ').trim().slice(0, textLimit(samples));
    } catch {
      return;
    }
    session.read = { start: open.start, samples, tookMs: now() - began };
    if (session.over || session.closing || text === '') return;
    this.#parts.emit({ type: 'partial', sessionId: id, channel, start: toSeconds(open.start), text });
  }

  async #recognize(pcm: Int16Array): Promise<Heard> {
    const samples = new Float32Array(pcm.length);
    for (let i = 0; i < pcm.length; i++) samples[i] = (pcm[i] ?? 0) / 32768;
    const model = this.#loaded();
    try {
      return await model.recognize(samples);
    } catch (e) {
      throw new Refused('decode-failed', e);
    }
  }

  #loaded(): LoadedModel {
    if (!this.#model) throw new Refused('not-loaded');
    return this.#model;
  }

  async #load(name: ModelName): Promise<void> {
    if (this.#name !== name || !this.#model) {
      this.#free();
      this.#model = await this.#parts.load(name);
      this.#name = name;
    }
    this.#parts.emit({ type: 'ready' });
  }

  #free(): void {
    const model = this.#model;
    this.#model = undefined;
    this.#name = undefined;
    // Their detectors went with it. unload has ended them before; these lose the model to another one.
    for (const [id, session] of [...this.#sessions]) {
      if (Object.keys(session.channels).length === 0) continue;
      this.#end(id, session);
      this.#refuse('not-loaded', id);
    }
    model?.free();
  }
}

function codeOf(e: unknown, request: WorkerRequest): ErrorCode {
  if (e instanceof Refused) return e.code;
  switch (request.type) {
    case 'load':
      return 'load-failed';
    case 'diarize':
      return 'diarize-failed';
    case 'transcribe-file':
      return 'file-refused';
    default:
      return 'decode-failed';
  }
}

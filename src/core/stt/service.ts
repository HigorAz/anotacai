import type { Channel, Phrase } from '../../shared/types.ts';
import { errorCode } from '../recording/disk.ts';
import { markEchoedPhrases, mergeChannels } from '../transcript/merge.ts';
import type { ModelName } from './engine.ts';
import type { Journal } from './journal.ts';
import {
  ERROR_CODES,
  type PiecePrint,
  parseEvent,
  RATE,
  toSamples,
  toSeconds,
  type VoicePrint,
  type WorkerEvent,
  type WorkerRequest,
} from './protocol.ts';

// Runs the transcription of the sessions. The audio is on the disk (the recording flushes it there), so it is
// always read from there: a session that is live only says how far its files go. At any moment the process works
// on one request. So nothing waits in memory, and a process that dies or hangs is known to have done so over one
// session. A session that is still recording goes first; the others wait their turn.
//
// A phrase is in the journal before anything else sees it. When the process dies, hangs (no answer for a minute of
// work) or refuses, it is ended and a new one goes on from where the last phrase in the journal of each channel
// ended: the same phrases come out (segmenter.ts). Three times for one session, then the session has failed; its
// audio and journal stay, and catchUp can be called again later, also in another run of the app.
//
// hold: nothing more of the session is read, heard or kept, and what is being heard is dropped. The model stays
// for the others. A session that is held on the disk is never read (isHeld), whatever is called.
//
// Without a model sessions wait; load starts them. unload ends the process, which is the only sure way to get the
// memory of a model back; what was open goes on from the journal after the next load. Codes go out, never an
// error's words, a path or text.
//
// The model takes over a gigabyte (measured 2026-11-27 with footprint on the installed app: about 1,267 MB idle),
// so the process ends once nothing has needed it for IDLE_MS, and a new one is started for the next session or
// split. The model stays the wanted one: a session that comes then waits for the load, and its audio is on the
// disk meanwhile, so nothing of it is lost; its phrases come once the model is in. A load that fails then is tried
// again as a crash is (RESTARTS, RESTART_MS apart); when those are spent, what waits fails with `model` and is told,
// as at the start, but the model stays wanted: it loaded in this run, so the next need tries afresh.

export type SttSession = { sessionId: string; dir: string };
export type SessionPhase = 'waiting' | 'live' | 'catching-up' | 'held';
export type Failure = 'worker' | 'model' | 'journal' | 'audio';
export type ServiceEvent =
  | { type: 'phrase'; sessionId: string; phrase: Phrase }
  /** All phrases by time, echoes marked. The caller writes the file and marks the session transcribed. */
  | { type: 'done'; sessionId: string; phrases: Phrase[] }
  /** detail: an error code of the system or of the process. */
  | { type: 'failed'; sessionId: string; reason: Failure; detail: string }
  | { type: 'model'; state: 'ready' | 'failed'; detail?: string }
  /**
   * How far the audio of a channel was heard, in seconds of the recording, and whether someone is speaking at
   * that place. With the phrases, it says for how long nobody has spoken (core/recording/speechQuiet.ts).
   */
  | { type: 'heard'; sessionId: string; channel: 'me' | 'others'; placeSec: number; speaking: boolean }
  /** voices: the print of each voice, when the process could make them; for voice memory only. */
  | {
      type: 'diarization';
      sessionId: string;
      turns: { start: number; end: number; speaker: string }[];
      voices?: VoicePrint[];
    };

export type SttPort = { post(message: WorkerRequest): void; kill(): void };
export type SttPortHandlers = { message(message: unknown): void; exit(): void };
export type SttServiceParts = {
  /** May throw. */
  spawn(handlers: SttPortHandlers): SttPort;
  audio: {
    /** Whole samples in the channel's file; 0 when there is none. */
    length(dir: string, channel: Channel): Promise<number>;
    read(dir: string, channel: Channel, from: number, count: number): Promise<Int16Array>;
  };
  journal(dir: string): Journal;
  /** Where phrases must end, in samples, in order (timeMap.cutPlaces of gaps.jsonl). */
  cuts(dir: string): readonly number[];
  /** Anything but a clear no counts as yes. */
  isHeld(dir: string): boolean;
  emit(event: ServiceEvent): void;
  after(ms: number, then: () => void): () => void;
  /** IDLE_MS unless given: the test build makes it seconds, to see the model go and come back. */
  idleMs?: number;
  /**
   * The app tells the voices of the other side apart while a meeting is recorded (transcript/liveVoices.ts).
   * wanted: whether this session's audio of the other side is to come with voice prints, asked for each piece of
   * audio. heard: a phrase of the other side that is in the journal, with the prints of its pieces; called before
   * the app is told of the phrase. Prints go nowhere else: not into the journal, not into an event. Either may
   * throw, which costs the prints and nothing more.
   */
  voices?: {
    wanted(session: SttSession): boolean;
    heard(session: SttSession, phrase: Phrase, prints: PiecePrint[]): void;
  };
};

export const PIECE = 5 * RATE;
export const HANG_MS = 60_000;
export const RESTARTS = 3;
/** A split of a long meeting may take an hour: one that fails is tried once more, then given up for the run. */
export const DIARIZE_RESTARTS = 1;
export const RESTART_MS = 1000;
/**
 * A live session whose audio of the other side is further behind than this is not asked for voice prints: they
 * take a moment for each piece, and the words come first.
 */
export const PRINTS_BEHIND_SEC = 15;
/**
 * How long the process stays without anything to do before it ends. Long enough for what follows the end of a
 * transcription (the meeting file is written, then its voices are split) and for a meeting that comes right after
 * another, so those do not pay a load; short enough that an idle app gives the memory back within minutes.
 */
export const IDLE_MS = 5 * 60_000;

// One session. sent: how far the process has dealt with it. known: how far its files go.
type Job = SttSession & {
  kind: 'session';
  journal: Journal;
  sent: Record<Channel, number>;
  known: Record<Channel, number>;
  ended: boolean; // no more audio comes
  measured: boolean; // the files were, after it ended
  fed: boolean; // the process knows of it
  cuts: readonly number[]; // as they were when it was last fed
  restarts: number;
  over: boolean;
};
type Diarize = SttSession & {
  kind: 'diarize';
  wavPath: string;
  ms: number;
  restarts: number;
  prints: boolean; // a print of each voice is asked for too
  voices?: VoicePrint[]; // of the process that is diarizing it now
};
// What the process, or a file, is being waited for. until: where the audio that it has ends.
type InFlight =
  | { doing: 'read' | 'flush'; job: Job }
  | { doing: 'audio'; job: Job; channel: Channel; until: number }
  | { doing: 'drop'; sessionId: string }
  | { doing: 'diarize'; task: Diarize };

const CHANNELS: readonly Channel[] = ['me', 'others'];

export class SttService {
  readonly #parts: SttServiceParts;
  readonly #jobs = new Map<string, Job>();
  readonly #diarize: Diarize[] = [];
  readonly #held = new Set<string>();
  #wanted: ModelName | undefined;
  #port: SttPort | undefined;
  #ready = false;
  #proven = false; // it was ready since load was called
  #loadTries = 0; // ends of the process that no session is to blame for, since it last did something
  #inFlight: InFlight | undefined;
  #cooling = false;
  #cancelCooling = () => {};
  #cancelWatch = () => {};
  #cancelIdle: (() => void) | undefined; // set while the process waits to end for want of work
  #stopped = false;

  constructor(parts: SttServiceParts) {
    this.#parts = parts;
  }

  /** The model files must be complete (ensureModel). */
  load(model: ModelName): void {
    if (this.#wanted !== model) this.#endProcess();
    this.#loadTries = 0;
    this.#proven = this.#ready;
    this.#wanted = model;
    if (this.#ready) this.#parts.emit({ type: 'model', state: 'ready' });
    this.#pump();
  }

  unload(): void {
    this.#wanted = undefined;
    this.#endProcess();
  }

  /** Ends everything without a word. What is not done is found again by catchUp in another run. */
  stop(): void {
    this.#stopped = true;
    this.#wanted = undefined;
    for (const job of this.#jobs.values()) job.over = true;
    this.#jobs.clear();
    this.#diarize.length = 0;
    this.#endProcess();
  }

  /** A session that is being recorded. Tell audio how far its files go, and finish when no more comes. */
  live(session: SttSession): 'started' | 'running' | 'held' | 'failed' {
    return this.#add(session, false);
  }

  /** A session whose recording is over. */
  catchUp(session: SttSession): 'started' | 'running' | 'held' | 'failed' {
    return this.#add(session, true);
  }

  /** The channel's file goes up to here, flushed. */
  audio(sessionId: string, channel: Channel, samples: number): void {
    const job = this.#jobs.get(sessionId);
    if (!job) return;
    job.known[channel] = Math.max(job.known[channel], samples);
    this.#pump();
  }

  finish(sessionId: string): void {
    const job = this.#jobs.get(sessionId);
    if (!job) return;
    job.ended = true;
    this.#pump();
  }

  /** From here on nothing of the session is made. catchUp starts it again when the owner keeps it. */
  hold(sessionId: string): void {
    this.#held.add(sessionId);
    this.forget(sessionId);
  }

  /** As if the service had never heard of it. Its files stay. */
  forget(sessionId: string): void {
    const waiting = this.#diarize.filter((d) => d.sessionId !== sessionId);
    this.#diarize.splice(0, this.#diarize.length, ...waiting);
    const job = this.#jobs.get(sessionId);
    if (job) this.#remove(job);
    else if (this.#inFlight?.doing === 'diarize' && this.#inFlight.task.sessionId === sessionId)
      this.#drop(sessionId, true);
    this.#pump();
  }

  /** Splits a WAV file of `seconds` into voices: after all transcription, and never while a session records. */
  diarize(session: SttSession, wavPath: string, seconds: number, prints = false): void {
    const { sessionId, dir } = session;
    if (this.#stopped || this.#held.has(sessionId)) return;
    if (this.#isHeld(dir)) {
      this.hold(sessionId);
      return;
    }
    this.#diarize.push({
      kind: 'diarize',
      sessionId,
      dir,
      wavPath,
      ms: HANG_MS + Math.max(0, seconds) * 1000,
      restarts: 0,
      prints,
    });
    this.#pump();
  }

  status(sessionId: string): { phase: SessionPhase; behindSec: number } | undefined {
    const job = this.#jobs.get(sessionId);
    if (!job) return this.#held.has(sessionId) ? { phase: 'held', behindSec: 0 } : undefined;
    const behind = Math.max(0, ...CHANNELS.map((c) => job.known[c] - job.sent[c]));
    const phase = this.#ready ? (job.ended ? 'catching-up' : 'live') : 'waiting';
    return { phase, behindSec: behind / RATE };
  }

  #add(session: SttSession, ended: boolean): 'started' | 'running' | 'held' | 'failed' {
    const { sessionId, dir } = session;
    if (this.#stopped) return 'failed';
    const running = this.#jobs.get(sessionId);
    if (running) {
      if (ended) this.finish(sessionId);
      return 'running';
    }
    if (this.#isHeld(dir)) {
      this.hold(sessionId);
      return 'held';
    }
    this.#held.delete(sessionId);
    let journal: Journal;
    try {
      journal = this.#parts.journal(dir);
    } catch (e) {
      this.#parts.emit({ type: 'failed', sessionId, reason: 'journal', detail: errorCode(e) });
      return 'failed';
    }
    if (!ended) this.#yieldSplit();
    this.#jobs.set(sessionId, {
      kind: 'session',
      sessionId,
      dir,
      journal,
      sent: { ...journal.places },
      known: { me: 0, others: 0 },
      ended,
      measured: false,
      fed: false,
      cuts: [],
      restarts: 0,
      over: false,
    });
    this.#pump();
    return 'started';
  }

  // A split that runs gives way to a session that records: the process is ended with it, and the split starts
  // again from the beginning once no session records. That is not counted as a restart of either.
  #yieldSplit(): void {
    const flight = this.#inFlight;
    if (flight?.doing !== 'diarize') return;
    delete flight.task.voices;
    this.#endProcess();
  }

  #isHeld(dir: string): boolean {
    try {
      return this.#parts.isHeld(dir) !== false;
    } catch {
      return true;
    }
  }

  // What is worked on next. A session that is recording comes before all others.
  #next(): Job | Diarize | undefined {
    const jobs = [...this.#jobs.values()];
    const pending = (j: Job) => CHANNELS.some((c) => j.sent[c] < j.known[c]);
    const ended = jobs.find((j) => j.ended);
    // A split may take minutes of the process: none starts while a session records.
    const recording = jobs.some((j) => !j.ended);
    return jobs.find((j) => !j.ended && pending(j)) ?? ended ?? (recording ? undefined : this.#diarize[0]);
  }

  #pump(): void {
    this.#work();
    this.#rest();
  }

  // The process ends IDLE_MS after it last had anything to do; anything that comes meanwhile keeps it. Not while
  // it loads: a load is watched by HANG_MS, and one cut off by this would only be started again.
  #rest(): void {
    const needed = this.#jobs.size > 0 || this.#diarize.length > 0 || this.#inFlight !== undefined;
    if (needed || !this.#port || !this.#ready) {
      this.#stayAwake();
      return;
    }
    this.#cancelIdle ??= this.#parts.after(this.#parts.idleMs ?? IDLE_MS, () => {
      this.#cancelIdle = undefined;
      this.#endProcess();
    });
  }

  #stayAwake(): void {
    this.#cancelIdle?.();
    this.#cancelIdle = undefined;
  }

  #work(): void {
    if (this.#stopped || this.#inFlight || this.#cooling || this.#wanted === undefined) return;
    const next = this.#next();
    if (!this.#port) {
      // Started by load, and again only for someone: a model takes a lot of memory.
      if (next || this.#jobs.size > 0 || !this.#proven) this.#spawn(this.#wanted);
      return;
    }
    if (!this.#ready || !next) return;
    if (next.kind === 'diarize') {
      if (this.#isHeld(next.dir)) {
        this.hold(next.sessionId);
        return;
      }
      this.#inFlight = { doing: 'diarize', task: next };
      const { sessionId, wavPath } = next;
      this.#post(
        { type: 'diarize', sessionId, wavPath, ...(next.prints && { voices: true as const }) },
        next.ms,
      );
      return;
    }
    const flight: InFlight = { doing: 'read', job: next };
    this.#inFlight = flight;
    this.#feed(next, flight).catch((e: unknown) => {
      this.#inFlight = undefined;
      if (!next.over) this.#fail(next, 'audio', errorCode(e));
      this.#pump();
    });
  }

  // Reads the next piece of the channel that is furthest behind and gives it to the process.
  async #feed(job: Job, flight: InFlight): Promise<void> {
    const { audio } = this.#parts;
    const { dir, sessionId } = job;
    const port = this.#port;
    // What was waited for may no longer be wanted, or the process may be another one by now.
    const stale = () => job.over || this.#port !== port || !this.#ready;
    const giveUp = () => {
      if (this.#inFlight === flight) this.#inFlight = undefined;
      this.#pump();
    };
    if (this.#isHeld(dir)) {
      this.hold(sessionId);
      return giveUp();
    }
    if (job.ended && !job.measured) {
      const [me, others] = await Promise.all([audio.length(dir, 'me'), audio.length(dir, 'others')]);
      job.known = { me, others };
      job.measured = true;
      if (stale()) return giveUp();
      if (this.#isHeld(dir)) {
        this.hold(sessionId);
        return giveUp();
      }
    }
    const behind = CHANNELS.filter((c) => job.sent[c] < job.known[c]);
    const channel = behind.sort((a, b) => job.sent[a] - job.sent[b])[0];
    if (channel === undefined) {
      if (!job.ended) return giveUp();
      this.#inFlight = { doing: 'flush', job };
      return this.#post({ type: 'flush', sessionId }, HANG_MS);
    }
    const cuts = this.#parts.cuts(dir);
    if (this.#passed(job, cuts)) return giveUp();
    const from = job.sent[channel];
    const cut = cuts.find((c) => c > from) ?? Number.POSITIVE_INFINITY;
    const until = Math.min(from + PIECE, job.known[channel], cut);
    const pcm = await audio.read(dir, channel, from, until - from);
    if (stale()) return giveUp();
    if (this.#isHeld(dir)) {
      this.hold(sessionId);
      return giveUp();
    }
    if (pcm.length === 0) {
      job.known[channel] = from; // the file is shorter than was said
      return giveUp();
    }
    this.#inFlight = { doing: 'audio', job, channel, until: from + pcm.length };
    job.fed = true;
    if (cuts.includes(from)) this.#post({ type: 'cut', sessionId, channel }, HANG_MS);
    const prints = this.#wantsPrints(job, channel);
    this.#post(
      { type: 'audio', sessionId, channel, pcm, offsetSec: from / RATE, ...(prints && { prints }) },
      HANG_MS,
    );
  }

  // Voice prints are asked for the other side only, not of a session the process had to be started again for
  // (whatever went wrong, the words matter more), and not while a live one is far behind.
  #wantsPrints(job: Job, channel: Channel): true | undefined {
    const voices = this.#parts.voices;
    if (!voices || channel !== 'others' || job.restarts > 0) return undefined;
    if (!job.ended && job.known.others - job.sent.others > PRINTS_BEHIND_SEC * RATE) return undefined;
    try {
      return voices.wanted(job) === true ? true : undefined;
    } catch {
      return undefined;
    }
  }

  // A place where phrases must end may be noted after the audio went past it. The process then starts the session
  // again from the journal, so that the phrases are the ones a new process would make after a crash. One that the
  // journal went past already changes nothing, there or after a crash.
  #passed(job: Job, cuts: readonly number[]): boolean {
    const late = cuts.filter((c) => !job.cuts.includes(c));
    job.cuts = cuts;
    const missed = late.some((c) => CHANNELS.some((ch) => job.journal.places[ch] < c && c < job.sent[ch]));
    if (!missed || !job.fed) return false;
    job.sent = { ...job.journal.places };
    job.fed = false;
    this.#drop(job.sessionId, true);
    return true;
  }

  #spawn(model: ModelName) {
    this.#ready = false;
    let port: SttPort | undefined;
    const mine = () => port !== undefined && this.#port === port;
    try {
      port = this.#parts.spawn({
        message: (m) => mine() && this.#message(m),
        exit: () => mine() && this.#trouble('exit'),
      });
    } catch (e) {
      return this.#trouble(errorCode(e));
    }
    this.#port = port;
    this.#post({ type: 'load', model }, HANG_MS);
  }

  #post(message: WorkerRequest, ms: number) {
    if (!this.#port) return;
    this.#watch(ms);
    try {
      this.#port.post(message);
    } catch {
      this.#trouble('post');
    }
  }

  #watch(ms: number): void {
    this.#cancelWatch();
    this.#cancelWatch = this.#parts.after(ms, () => this.#trouble('hang'));
  }

  #message(raw: unknown) {
    const event = parseEvent(raw);
    const flight = this.#inFlight;
    if (!event) return this.#trouble('malformed');
    switch (event.type) {
      case 'ready':
        if (this.#ready) return;
        this.#cancelWatch();
        this.#ready = true;
        this.#proven = true;
        this.#parts.emit({ type: 'model', state: 'ready' });
        return this.#pump();
      case 'phrase':
        return this.#phrase(event, flight);
      case 'progress':
        if (flight?.doing !== 'audio' || flight.job.sessionId !== event.sessionId) return this.#unless(event);
        if (flight.channel !== event.channel || flight.until !== event.samples)
          return this.#trouble('bad-answer');
        flight.job.sent[event.channel] = event.samples;
        // Of a recording that still runs only: for one that is over nobody asks whether anyone speaks.
        if (!flight.job.ended)
          this.#parts.emit({
            type: 'heard',
            sessionId: event.sessionId,
            channel: event.channel,
            placeSec: toSeconds(event.samples),
            speaking: event.speaking === true,
          });
        return this.#landed();
      case 'done': {
        if (flight?.doing !== 'flush' || flight.job.sessionId !== event.sessionId) return this.#unless(event);
        const { job } = flight;
        if (this.#isHeld(job.dir)) {
          this.#landed(false);
          return this.hold(job.sessionId);
        }
        job.over = true;
        this.#jobs.delete(job.sessionId);
        this.#landed(false);
        const phrases = markEchoedPhrases(mergeChannels([...job.journal.phrases]));
        this.#parts.emit({ type: 'done', sessionId: job.sessionId, phrases });
        return this.#pump();
      }
      case 'dropped':
        if (flight?.doing === 'drop' && flight.sessionId === event.sessionId) this.#landed();
        return;
      case 'voices':
        if (flight?.doing !== 'diarize' || flight.task.sessionId !== event.sessionId)
          return this.#unless(event);
        flight.task.voices = event.voices;
        return;
      case 'diarization': {
        if (flight?.doing !== 'diarize' || flight.task.sessionId !== event.sessionId)
          return this.#unless(event);
        const { voices } = flight.task;
        this.#diarize.splice(this.#diarize.indexOf(flight.task), 1);
        this.#landed(false);
        if (this.#isHeld(flight.task.dir)) return this.hold(event.sessionId);
        this.#parts.emit(voices ? { ...event, voices } : event);
        return this.#pump();
      }
      case 'error':
        // An answer to what was given up already.
        if (event.sessionId !== undefined && flight?.doing === 'drop') return;
        return this.#trouble(
          (ERROR_CODES as readonly string[]).includes(event.message) ? event.message : 'worker',
        );
    }
  }

  // What was being made when its session was dropped may still come. Anything else that nobody asked for means
  // that the process cannot be trusted.
  #unless(event: Extract<WorkerEvent, { sessionId: string }>): void {
    const flight = this.#inFlight;
    if (flight?.doing === 'drop' && flight.sessionId === event.sessionId) return;
    if (this.#jobs.get(event.sessionId) === undefined) return;
    this.#trouble('bad-answer');
  }

  #phrase(event: Extract<WorkerEvent, { type: 'phrase' }>, flight: InFlight | undefined) {
    const { sessionId, phrase } = event;
    if ((flight?.doing !== 'audio' && flight?.doing !== 'flush') || flight.job.sessionId !== sessionId)
      return this.#unless(event);
    const { job } = flight;
    const until = flight.doing === 'audio' ? flight.until : job.sent[phrase.channel];
    const expected = flight.doing !== 'audio' || flight.channel === phrase.channel;
    if (!expected || toSamples(phrase.start) < job.journal.places[phrase.channel])
      return this.#trouble('bad-answer');
    if (toSamples(phrase.end) > until) return this.#trouble('bad-answer');
    if (this.#isHeld(job.dir)) return this.hold(sessionId);
    try {
      job.journal.append(phrase);
    } catch (e) {
      return this.#fail(job, 'journal', errorCode(e));
    }
    if (event.prints && event.prints.length > 0 && phrase.channel === 'others') {
      try {
        this.#parts.voices?.heard(job, phrase, event.prints);
      } catch {
        // The prints are lost; the phrase is not.
      }
    }
    this.#parts.emit({ type: 'phrase', sessionId, phrase });
    this.#watch(HANG_MS); // only an answer to what it was given shows that it is not hanging
  }

  #landed(pump = true): void {
    this.#cancelWatch();
    this.#loadTries = 0;
    this.#inFlight = undefined;
    if (pump) this.#pump();
  }

  // Nothing more comes of the job, whatever is being done for it.
  #remove(job: Job): void {
    job.over = true;
    this.#jobs.delete(job.sessionId);
    const flight = this.#inFlight;
    const busy = flight !== undefined && 'job' in flight && flight.job === job && flight.doing !== 'read';
    if (busy || (job.fed && this.#ready)) this.#drop(job.sessionId, busy);
  }

  // busy: the process is working on it, and what comes next waits for its answer, which may never come.
  #drop(sessionId: string, busy: boolean): void {
    if (busy) {
      this.#inFlight = { doing: 'drop', sessionId };
      this.#watch(HANG_MS);
    }
    try {
      this.#port?.post({ type: 'drop', sessionId });
    } catch {
      this.#trouble('post');
    }
  }

  #fail(job: Job, reason: Failure, detail: string): void {
    if (job.over) return;
    this.#remove(job);
    this.#parts.emit({ type: 'failed', sessionId: job.sessionId, reason, detail });
    this.#pump();
  }

  // The process is of no use any more: it died, hangs, or said what it cannot have to say.
  #trouble(detail: string): void {
    const flight = this.#inFlight;
    this.#endProcess();
    this.#cooling = true;
    this.#cancelCooling = this.#parts.after(RESTART_MS, () => {
      this.#cooling = false;
      this.#pump();
    });
    if (flight?.doing === 'audio' || flight?.doing === 'flush') {
      if (++flight.job.restarts > RESTARTS) this.#fail(flight.job, 'worker', detail);
    } else if (flight?.doing === 'diarize') {
      delete flight.task.voices; // the next process makes its own
      if (++flight.task.restarts <= DIARIZE_RESTARTS) return;
      this.#diarize.splice(this.#diarize.indexOf(flight.task), 1);
      this.#parts.emit({ type: 'failed', sessionId: flight.task.sessionId, reason: 'worker', detail });
    } else if (++this.#loadTries > RESTARTS) this.#modelFailed(detail); // not over anything it was given
  }

  #modelFailed(detail: string): void {
    // A model that never loaded in this run is not there; one that did may fail to load again (memory, an exit at
    // the load) and is tried afresh at the next need, never without one.
    if (!this.#proven) this.#wanted = undefined;
    this.#loadTries = 0;
    this.#parts.emit({ type: 'model', state: 'failed', detail });
    for (const job of [...this.#jobs.values()]) this.#fail(job, 'model', detail);
    for (const { sessionId } of this.#diarize.splice(0))
      this.#parts.emit({ type: 'failed', sessionId, reason: 'model', detail });
  }

  // Everything the process knew is gone with it, so each session goes on from its journal.
  #endProcess(): void {
    const port = this.#port;
    this.#port = undefined;
    this.#ready = false;
    this.#cancelWatch();
    this.#cancelCooling();
    this.#stayAwake();
    this.#cooling = false;
    if (this.#inFlight?.doing !== 'read') this.#inFlight = undefined;
    for (const job of this.#jobs.values()) {
      job.sent = { ...job.journal.places };
      job.fed = false;
    }
    try {
      port?.kill();
    } catch {
      // it is gone
    }
  }
}

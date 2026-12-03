import type {
  CalendarEvent,
  Channel,
  RecordingStatus,
  RuleDecision,
  SessionEffect,
  SessionEvent,
  SessionMeta,
} from '../../shared/types.ts';
import type { AudioSource } from './audioSource.ts';
import { CALL_END_QUIET_SEC } from './callEnd.ts';
import { HEALTH_WATCHED, type HealthFault } from './captureHealth.ts';
import { captureCodeOf, type HealthStepDone } from './captureProtocol.ts';
import { type Capture, Captures, settle, type Timers } from './captures.ts';
import { DiskFullError, DiskWriteError, errorCode, isFull } from './disk.ts';
import { GapLog, type GapMark, type GapReason, type Moment } from './gaps.ts';
import { isLanguage, type Language, languageAt } from './language.ts';
import { LevelCounter, type LevelCounts } from './levelCounts.ts';
import { localTime } from './manifest.ts';
import { checkSilence, type TrackedState, toRecordingStatus, transition } from './session.ts';
import { SessionAudio, type Sink } from './sessionAudio.ts';
import { SessionExistsError } from './sessionDir.ts';
import { type SilenceOptions, SilenceTracker } from './silence.ts';
import type { SpeechQuiet } from './speechQuiet.ts';
import { type Block, CHANNELS, RATE, TUNING, type Tuning } from './timeline.ts';

// Runs one recording at a time, from a click to the finished transcript. It owns the state of session.ts,
// carries out its effects, and is meant to be wrapped thinly: the shell gives it the capture (audioSource.ts),
// the sinks, the folders, the clocks, the rules and the transcription, and passes on clicks, sleep and wake.
//
// Rules. Every start and resume asks decide first, and a start that waited asks again when its turn comes. 'never'
// refuses, as does anything that is not an answer, and callForbidden: the call that is live went live under a
// never-record rule (prompt.ts). autoStart is for auto-record rules and needs 'auto'; start is for what the owner
// clicked. The shell calls rulesChanged when rules, the calendar or the meeting's own switch changed: a recording
// that is now under a never-record rule is stopped, its audio is kept, and the session is held. So is one that is
// under such a rule when it ends for any other reason, or before its transcription starts. Rules that cannot be
// read change nothing about a running recording.
//
// Held. Nothing is made of a held session and nothing of it is deleted until the owner says so (sessionDir.ts:
// releaseSession, findHeldSessions). The hold is the first thing a stop writes, and is tried until it is there;
// after a minute it no longer keeps the app open. status().held lists those of this run. The shell calls
// heldDecided when the owner chose: true means that it can act now, false that a session that is still being
// written remembers it and says so when it ends ('ended', decided).
//
// Time. A session's clock starts with it and counts 16 kHz samples (timeline.ts); both files follow it. What
// is missing on a channel (start-up, sleep, a lost or quiet channel) is written as silence there. A pause stops
// the clock and writes nothing. After a pause and a stop both files get as long as the clock says. At most 10
// minutes of one sleep count. A capture that was still starting in a longer sleep places its audio by its own
// clock, up to 5 s ahead of the session's. gaps.jsonl (gaps.ts) and 'gap' events say where time was left out and
// where a channel is silent because nothing was captured, for half a second or more. A mark that cannot be
// written is told once, is tried again with the next one and at the end, and stops nothing.
//
// Disk. One append a turn of the event loop, of a second or, when it is behind, up to 5 s, so that the files are
// equally long but for one append. A channel whose chunks have not come is waited for, up to 5 s of an app that
// runs. Over 10 s of audio in memory is told as slowDisk, once a minute at most; at 10 minutes the recording ends
// as a disk error. Nothing that was delivered is thrown away: after a stop it is written, however long that
// takes, and only then the files are closed and the session marked and transcribed. status().writing lists the
// sessions with audio that should be on disk and is not; a crash loses that.
//
// Pause and stop. What was captured before them and comes later is still taken, until the source says that it has
// given all (2 s and 5 s at most, and one turn more if the app was blocked); what was captured after them never
// is. A sleep is the same: audio from its place on is dropped and lies in its gap, audio from before it is written.
//
// Sleep. After suspend nothing opens the microphone but wake or a click of the owner, and only with an answer of
// the rules: a sleeping machine runs now and then, and such dark wakes must not record. A start that is not up
// yet is cancelled (told as startCancelled on the wake), auto starts are refused, a paused session stays paused,
// and a recording shows as paused: audio that arrives is dropped and lies in the sleep's gap. When the app has run
// for over a minute of a sleep the owner is told once (stillPaused), and nothing else happens. A click on record
// or resume is a wake for the recording that sleeps: start says what became of it (woke), resume goes on with it.
// Rules that cannot be read, or a forbidden call, pause it at the wake (rulesUnknown, callForbidden).
//
// Never two captures, as far as sources keep their word (captures.ts), and the indicator is on from before the
// capture starts until it is known to be down. A start while the last capture is still going down waits up to
// 10 s for it.
//
// Disk errors end the recording as failed: what was accepted is tried once more, the files are closed and kept,
// and the session stays unfinished, so that recovery finds it at the next launch. Nothing is ever deleted. Making
// the folder and marking the session are tried again for about 4 seconds on DiskFullError and DiskWriteError; each
// try at a folder has a new session id. A transcription that does not answer is given up after 10 minutes and the
// length of the recording. The app may quit when openSessions is empty, which it will be.
//
// Status, results, events and warnings carry codes, never an error's words or a path.
//
// status().startedAt is when the recording began. shown() is for the menu bar, pill and windows, which show
// the time since startedAt: there it is moved so that this leaves out pauses.
//
// newSessionId must give another id each time. clock.monotonic is milliseconds of a clock that counts sleep and
// never jumps; now is the wall clock and may. suspend must come before the machine sleeps and wake after.

export type StartRequest = {
  title: string;
  source: SessionMeta['source'];
  eventId?: string;
  scheduledEnd?: string;
  event?: CalendarEvent;
  /** Only these are captured (a video's sound: others alone); both when absent. The rest is silence, never lost. */
  channels?: readonly Channel[];
  /** The page a video was watched on, and the app it played in, for the meeting file. */
  link?: string;
  app?: string;
  /** The main language it starts with (language.ts). */
  language?: Language;
};
export type Refusal =
  | 'never-record'
  | 'rules-unknown'
  | 'not-auto'
  | 'already-recording'
  | 'cancelled'
  | 'asleep'
  | 'disk-full'
  | 'disk-error'
  | 'failed';
// detail is a code: an error code of the system, or a Failure. woke: the click was a wake for the recording that
// slept, which goes on or is paused now.
export type StartResult =
  | { ok: true; sessionId: string }
  | { ok: false; reason: Refusal; detail?: string; woke?: 'recording' | 'paused' };
// What ended a recording, as codes: the capture or the transcription, what refused it, or a disk error's code.
export type Failure =
  | Refusal
  | 'capture-failed'
  | 'capture-stuck'
  | 'source-failed'
  | 'pause-failed'
  | 'no-indicator'
  | 'transcription-failed'
  | 'transcription-timeout';
export type Warning = {
  code:
    | 'noOtherSide'
    | 'diskFull'
    | 'channelLost'
    | 'captureStuck'
    | 'notMarked'
    | 'notHeld'
    | 'gapsNotSaved'
    | 'slowDisk'
    | 'rulesUnknown'
    | 'callForbidden'
    | 'stillPaused'
    | 'startCancelled';
  sessionId?: string; // not for a start that was cancelled
};
export type Status = RecordingStatus & {
  recordedMs: number;
  preparing: boolean;
  indicator: boolean;
  suggestStop: boolean;
  noOtherSide: boolean; // while the other side is silent and Me is heard (the warning is told once a session)
  /** When someone last spoke, in seconds of the recording, as far as the transcription said (speechQuiet.ts). */
  spokeAtSec?: number;
  // While it records: both sides have been silent for CALL_END_QUIET_SEC, and the other side, which was heard
  // before in this recording, is not lost or refused (callEnd.ts).
  callQuiet: boolean;
  otherSideRefused: boolean; // the capture window was refused the system audio, until it comes back
  lost: Channel[];
  refusedSamples: number;
  writing: string[]; // sessions with audio in memory that should be on disk
  held: string[]; // sessions of this run that wait for the owner
  failure?: string;
  /** The main language of the recording that runs or is paused, as it is now (language.ts). */
  language?: Language;
};
export type ServiceEvent =
  | { type: 'change'; status: Status }
  | { type: 'stopSuggested'; sessionId: string }
  | { type: 'gap'; sessionId: string; mark: GapMark }
  /** The capture found a stream dead and did step about it (captureHealth.ts); count: in this recording. */
  | {
      type: 'health';
      sessionId: string;
      channel: Channel;
      fault: HealthFault;
      step: HealthStepDone;
      count: number;
    }
  | {
      type: 'ended';
      meta: Omit<SessionMeta, 'dir'>;
      failure?: string;
      held?: true;
      decided?: HeldChoice; // what the owner chose while it was still being written
      levels?: LevelCounts; // seconds per band of level, per side (levelCounts.ts)
    };
export type HeldChoice = 'keep' | 'delete';
export type RecordingDeps = {
  createSource(): AudioSource;
  openSink(dir: string, channel: Channel): Sink;
  sessions: {
    create(meta: SessionMeta): string;
    mark(
      dir: string,
      change: Partial<Pick<SessionMeta, 'finished' | 'transcribed' | 'languageChanges'>>,
    ): void;
    gaps(dir: string, marks: readonly GapMark[]): void; // appendGaps
    hold(dir: string): void; // holdSession
  };
  newSessionId(): string;
  decide(request: StartRequest): RuleDecision;
  callForbidden(): boolean; // prompt.ts: isForbidden now
  finalizeStt(meta: SessionMeta): Promise<void>;
  clock: { now(): Date; monotonic(): number };
  timers: Timers;
  indicator(on: boolean): void;
  warn(warning: Warning): void;
  settings(): { stopAfterSilenceSec?: number; silence?: SilenceOptions };
  timeZone?: string;
  tuning?: Partial<Tuning>;
};
export type RecordingService = {
  start(request: StartRequest): Promise<StartResult>;
  autoStart(request: StartRequest): Promise<StartResult>;
  stop(): boolean;
  pause(): boolean;
  resume(): { ok: true } | { ok: false; reason: 'never-record' | 'rules-unknown' | 'not-paused' };
  suspend(): void;
  wake(): void;
  /**
   * For how long nobody has spoken in a recording, as the transcription heard it, and up to where it heard
   * (speechQuiet.ts). Nothing for a recording that is not the one that runs.
   */
  speech(sessionId: string, heard: SpeechQuiet): void;
  rulesChanged(): void;
  status(): Status;
  shown(): RecordingStatus;
  openSessions(): string[];
  heldDecided(sessionId: string, choice: HeldChoice): boolean;
  /**
   * The owner changed the main language of the recording that runs or is paused: from the place the recording is
   * at now on. False when none does. A change that cannot be written is kept in memory and told (notMarked).
   */
  setLanguage(language: Language): boolean;
  on(listener: (e: ServiceEvent) => void): () => void;
};

// Everything one recording has beside its state.
type Session = {
  readonly id: string;
  readonly request: StartRequest;
  readonly audio: SessionAudio;
  readonly silence: SilenceTracker;
  meta: SessionMeta;
  capture?: Capture;
  over: boolean; // stopped or failed; nothing about its capture matters any more
  wrapped: boolean; // its files are closed
  toFinish: boolean; // it is to be marked and transcribed once they are
  failure?: string;
  held: boolean;
  heldOnDisk: boolean;
  holdTries: number;
  decided?: HeldChoice;
  readonly auto: boolean;
  tailTo?: number; // until when, while what was captured before a pause or stop may still come
  tail?: unknown; // timer that ends that
  tailWasLive: boolean; // it recorded until then
  tailAt?: Moment; // when that was
  endAt?: Moment; // when the recording ended
  sleepFrom: number; // the place a sleep began
  triedAgain: boolean;
  toldSlow?: number; // when the owner was last told
  ran: number; // seconds the app ran on time in an announced sleep
  toldStillPaused: boolean; // in this sleep
  heldInSleep: boolean; // the source was told to hold, since something was still opening
  readonly quiet: Record<Channel, number>; // seconds the app ran and a channel gave nothing
  readonly gaps: GapLog;
  unsaved: GapMark[];
  toldGaps: boolean;
  readonly spoke: Set<Channel>; // channels that were heard at all
  readonly levels: LevelCounter; // seconds per band of level, for the silence threshold (levelCounts.ts)
  readonly healthFaults: Record<Channel, number>; // dead streams the capture found (captureHealth.ts)
  readonly healthTold: Set<HealthStepDone>; // steps told in this recording, each once
  seen: { place: number; mono: number }; // both clocks at the last look
  tries: Partial<Record<Channel, Try>>;
  opening: number; // reacquires the source has not answered, also ones that were given up
  asleep: boolean;
  toldNoOtherSide: boolean;
  othersRefused: boolean; // the last try of Others was refused ('denied'), until one opens
  suggestStop: boolean;
  callQuiet: boolean; // as the status last said it
  speech?: SpeechQuiet; // what the transcription last said of who speaks
  quietFromSec?: number; // a silence counts from here: where the recording was last resumed or woken
  languageWrite?: unknown; // the timer of a change of the main language not written yet
  tick?: unknown;
  // The timer of the next turn of writing. One owner at a time: while the session records, write sets it (one
  // append a turn) and clears it when it runs; the stop clears it (stopCapture), and from then on only rest sets
  // it, and its timer clears it when it fires. A pump asked for while one writes is refused, and its caller sets
  // the timer only when none is set: a call from inside the pump that set one is the same turn. Listeners hear
  // what a pump caused only after its caller has done this (told), so none of them runs in between.
  pumping?: unknown;
  diskError?: string;
};
// One reacquire.
type Try = { opened: boolean; timer?: unknown };
type Preparing = { cancel: (why: 'cancelled' | 'asleep') => void; cancelled?: 'cancelled' | 'asleep' };

const TICK_MS = 1000;
/**
 * Changes of the main language kept per session; past that a change still holds, in the place of the last one
 * kept. A page that sent changes without end would otherwise grow session.json without end.
 */
export const MAX_LANGUAGE_CHANGES = 100;
/** Changes that come together are written once, this long after the last; at the end at once. */
export const LANGUAGE_WRITE_MS = 300;
const RETRY_MS = [250, 500, 1000, 2000];
const SAME_TRY_IDS = 20; // new ids at once when a folder name is taken
const REACQUIRE_AFTER_MS = [0, 1000, 3000];
const REACQUIRE_ANSWER_MS = 10_000;
const FREE_MS = 10_000;
const HOLD_AGAIN_MS = 10_000;
const UNWRITTEN_MS = 1000; // time not on the session clock that makes a stall
const SPEECH_BEHIND_SEC = 30; // a transcription further behind the recording says nothing of who speaks now
const HOLD_WAIT_TRIES = 10; // about a minute
const TAIL_MS = { pause: 2000, stop: 5000 };
const ON_TIME_MS = 1500; // between two ticks while the app runs
const STILL_PAUSED_SEC = 60; // of an app that runs in an announced sleep
const LATE_TIMER_MS = 250; // after that the app was blocked, and what came meanwhile waits behind the timer
const SLOW_SEC = 10;
const SLOW_AGAIN_MS = 60_000;
const TOO_SLOW_SEC = 600;
const TOO_SLOW = 'ERR_DISK_TOO_SLOW';
const STT_MS = 600_000; // and the length of the recording

export function createRecordingService(deps: RecordingDeps): RecordingService {
  const tuning: Tuning = { ...TUNING, ...deps.tuning };
  const { timers, clock } = deps;
  const quietTicks = Math.max(2, Math.ceil(tuning.late / RATE)); // one tick may be a block of the app
  const listeners = new Set<(e: ServiceEvent) => void>();
  const sessions = new Map<string, Session>(); // recording or being finished
  const queue: SessionEvent[] = [];
  const outbox: ServiceEvent[] = [];
  let state: TrackedState = { tag: 'idle' };
  let current: Session | undefined; // the newest session that began
  let preparing: Preparing | undefined;
  const held = new Set<string>(); // sessions of this run that wait for the owner
  let running = false; // dispatch is at work
  let asleep = false; // a sleep was announced and no wake
  let startCancelled = false; // by that sleep
  let wanted = false; // the state machine wants the indicator on
  let lit = false;
  let delivering = false;
  let writing = 0; // a pump of a session's audio is at work

  const captures = new Captures(
    timers,
    () => {
      light();
      changed();
    },
    (c) => warn('captureStuck', c.sessionId),
  );

  function isLive(): boolean {
    return state.tag === 'starting' || state.tag === 'recording' || state.tag === 'paused';
  }

  function live(): Session | undefined {
    return isLive() ? current : undefined;
  }

  function settings(): ReturnType<RecordingDeps['settings']> {
    try {
      return deps.settings();
    } catch {
      return {};
    }
  }

  const shownState = () => toRecordingStatus(state).state;
  const iso = () => clock.now().toISOString();

  // Runs one event and all that follow from it. What an effect causes while it runs waits in the queue.
  function dispatch(e: SessionEvent): void {
    queue.push(e);
    if (running) return;
    running = true;
    try {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const step = transition(state, next, {});
        if (next.type === 'START' && step.state !== state) current = sessions.get(next.id);
        state = step.state;
        for (const effect of step.effects) if (current) run(effect, current);
      }
    } finally {
      running = false;
    }
    outbox.unshift({ type: 'change', status: status() });
    deliver();
  }

  function run(effect: SessionEffect, s: Session): void {
    switch (effect.type) {
      case 'indicator':
        wanted = effect.on;
        if (!light() && effect.on) {
          s.over = true;
          captureFailed(s, 'no-indicator');
        }
        return;
      case 'startCapture':
        startCapture(s);
        return;
      case 'stopCapture':
        stopCapture(s);
        return;
      case 'pauseCapture':
        pauseCapture(s);
        return;
      case 'resumeCapture':
        resumeCapture(s);
        return;
      case 'reacquire':
        reacquire(s, effect.channel, effect.attempt);
        return;
      case 'finalizeStt':
        s.toFinish = true;
        conclude(s);
        return;
      case 'writeGapMarker':
        return; // suspend does it, also for a capture that is still starting
      case 'warn':
        warn(effect.code, s.id);
        return;
    }
  }

  function startCapture(s: Session): void {
    if (s.over) return;
    try {
      s.audio.open((c) => deps.openSink(s.meta.dir, c));
    } catch (e) {
      diskError(s, e);
      return;
    }
    tick(s);
    captures.whenFree(FREE_MS, (free) => {
      if (s.over) return;
      const refused = free ? refuse(s.request, s.auto, true) : 'capture-stuck'; // it may have waited
      if (refused) captureFailed(s, refused);
      else begin(s);
    });
  }

  /** The channels the session captures. One it does not is down from the start: silence, never a gap or a loss. */
  const capturedOf = (s: Session): readonly Channel[] => s.request.channels ?? CHANNELS;

  function begin(s: Session): void {
    let source: AudioSource;
    for (const c of CHANNELS) if (!capturedOf(s).includes(c)) s.audio.setDown(c, true);
    try {
      source = deps.createSource();
      source.on('pcm', (channel, pcm, at) => {
        // A channel the session does not capture is never written, whatever a source sends.
        if (!capturedOf(s).includes(channel)) return;
        const until = takesUntil(s);
        const n = until === undefined ? pcm.length : Math.min(pcm.length, until - at.offset);
        if (!(n > 0)) return;
        if (!runs(s)) notQuiet(s);
        s.quiet[channel] = 0;
        const heardTo = s.audio.heardTo(channel);
        const first = s.audio.add(channel, pcm.subarray(0, n), at);
        if (first !== undefined) heardAgain(s, channel, heardTo, first);
        if (s.over) rest(s);
        else pump(s);
        watchDisk(s);
      });
      source.on('ended', (channel) => {
        if (!s.over && capturedOf(s).includes(channel)) ended(s, channel);
      });
      source.on('health', (channel, fault, step) => {
        if (!s.over && capturedOf(s).includes(channel)) dead(s, channel, fault, step);
      });
    } catch {
      captureFailed(s, 'source-failed');
      return;
    }
    const capture = captures.begin(source, s.id);
    s.capture = capture;
    settle(
      () => source.start(s.audio.position(), s.request.channels),
      () => {
        captures.started(capture, true);
        if (!s.over) dispatch({ type: 'CAPTURE_OK', id: s.id });
      },
      () => {
        captures.started(capture, false);
        if (!s.over) captureFailed(s, 'capture-failed');
      },
    );
    if (shownState() === 'paused') pauseCapture(s);
  }

  function captureFailed(s: Session, reason: Failure): void {
    dispatch({ type: 'CAPTURE_FAILED', id: s.id, reason });
  }

  // Up to which place audio is taken now: undefined while there is no limit, 0 for none.
  function takesUntil(s: Session): number | undefined {
    if (s.over || shownState() !== 'recording') return s.tailTo ?? 0;
    return s.asleep ? s.sleepFrom : undefined;
  }

  // The hold comes before anything else: a forced quit must not leave a forbidden session like any other.
  function stopCapture(s: Session): void {
    if (s.capture && !s.held && refuse(s.request, false) === 'never-record') hold(s);
    const wasRecording = !s.asleep && !s.gaps.isOpen('both');
    s.over = true;
    s.endAt = now();
    // What it ended with is written before anything is made of it.
    writeLanguage(s);
    s.suggestStop = false;
    cancelTries(s);
    timers.clear(s.tick);
    timers.clear(s.pumping);
    s.pumping = undefined;
    if (s.tailTo === undefined) beginTail(s, wasRecording);
    if (state.tag === 'failed') s.failure = state.reason;
    if (s.capture) captures.release(s.capture, () => awaitTail(s, 0)); // a turn later, which may write as well
    if (!s.capture || s.failure !== undefined) endTail(s);
    else if (s.tail === undefined) awaitTail(s, TAIL_MS.stop);
    rest(s);
  }

  // The clock stands still. What was captured before this may still come, until endTail.
  function beginTail(s: Session, wasLive: boolean): void {
    s.audio.hold();
    s.tailAt = now();
    s.tailTo = s.asleep ? s.sleepFrom : s.audio.place();
    s.tailWasLive = wasLive;
  }

  function awaitTail(s: Session, ms: number): void {
    if (s.tailTo === undefined) return;
    timers.clear(s.tail);
    const due = clock.monotonic() + ms;
    s.tail = timers.set(() => {
      if (clock.monotonic() - due > LATE_TIMER_MS) awaitTail(s, 0);
      else endTail(s);
    }, ms);
  }

  function endTail(s: Session): void {
    if (s.tailTo === undefined) return;
    s.tailTo = undefined;
    timers.clear(s.tail);
    s.tail = undefined;
    s.audio.seal();
    if (s.tailWasLive) notHeardAtEnd(s);
    if (s.over) {
      for (const c of GAP_CHANNELS) note(s, s.gaps.close(c, s.audio.place(), s.endAt ?? now()));
      rest(s);
    } else write(s);
    s.tailAt = undefined;
  }

  // After the end: one append a turn until all is written, then the files are closed. A disk error is tried again
  // once, unless one ended the recording.
  function rest(s: Session): void {
    restNow(s);
    told();
  }

  function restNow(s: Session): void {
    if (s.wrapped || s.pumping !== undefined) return;
    let error: unknown;
    try {
      if (pumpAudio(s)) {
        s.pumping ??= timers.set(() => {
          s.pumping = undefined;
          rest(s);
          watchDisk(s);
        }, 0);
        return;
      }
      if (s.tailTo !== undefined) return;
    } catch (e) {
      if (s.diskError === undefined && !s.triedAgain) {
        s.triedAgain = true;
        rest(s);
        return;
      }
      error = e;
    }
    s.tailTo = undefined;
    timers.clear(s.tail);
    const closing = s.audio.close();
    error ??= closing;
    saveGaps(s);
    s.wrapped = true;
    if (error !== undefined) notWritten(s, codeOf(error));
    conclude(s);
    changed();
  }

  // A disk that does not keep up.
  function watchDisk(s: Session): void {
    const sec = s.audio.waiting() / RATE;
    const at = clock.monotonic();
    if (sec > SLOW_SEC && at - (s.toldSlow ?? Number.NEGATIVE_INFINITY) >= SLOW_AGAIN_MS) {
      s.toldSlow = at;
      warn('slowDisk', s.id);
    }
    if (sec < TOO_SLOW_SEC || s.over) return;
    s.diskError = TOO_SLOW;
    dispatch({ type: 'DISK_ERROR', id: s.id, code: TOO_SLOW });
  }

  // After the capture is over: the state may be about another session by now.
  function notWritten(s: Session, code: string): void {
    s.failure ??= code;
    if (s.diskError !== undefined) return; // told already
    if (state.tag === 'finalizing' && state.id === s.id) dispatch({ type: 'DISK_ERROR', id: s.id, code });
    else if (isFull(code)) warn('diskFull', s.id);
  }

  // Goes on once the files are closed and, if the session is held, that is on disk.
  function conclude(s: Session): void {
    if (!s.wrapped || (s.held && !s.heldOnDisk)) return;
    if (s.failure !== undefined) leave(s, s.failure);
    else if (s.toFinish) void finish(s);
  }

  // A rule forbids this recording: nothing is made of it until the owner says so. Until that is on disk the
  // session stays open, and the next launch would not know.
  function hold(s: Session): void {
    s.held = true;
    held.add(s.id);
    const attempt = () => {
      const i = s.holdTries++;
      try {
        deps.sessions.hold(s.meta.dir);
      } catch {
        if (i === RETRY_MS.length) warn('notHeld', s.id);
        timers.set(attempt, RETRY_MS[i] ?? HOLD_AGAIN_MS);
        return;
      }
      s.heldOnDisk = true;
      if (i > 0) conclude(s); // at once, whoever held it goes on
    };
    attempt();
  }

  function pauseCapture(s: Session): void {
    cancelTries(s);
    s.suggestStop = false;
    try {
      const given = s.capture?.source.pause();
      if (!given || s.tailTo === undefined) return;
      const end = () => awaitTail(s, 0);
      awaitTail(s, TAIL_MS.pause);
      given.then(end, end);
    } catch {
      captureFailed(s, 'pause-failed');
    }
  }

  function resumeCapture(s: Session): void {
    s.audio.release();
    look(s);
    notQuiet(s);
    endGap(s, 'both', s.audio.place());
    resumeSource(s);
  }

  function resumeSource(s: Session): void {
    try {
      s.capture?.source.resume(s.audio.position());
    } catch {
      for (const c of capturedOf(s)) ended(s, c);
    }
  }

  function ended(s: Session, channel: Channel): void {
    s.audio.setDown(channel, true);
    beginGap(s, channel, 'lost', s.audio.heardTo(channel));
    dispatch({ type: 'CHANNEL_ENDED', id: s.id, channel });
  }

  // The capture found a stream dead (captureHealth.ts) and opened it again itself ('rebuilt'), or could not
  // ('failed'), or it was the second time ('again'). The last two are followed by an 'ended', which reacquires as
  // for any stream that ends: that is what decides whether the side is lost. Only the watched side is heard, and
  // each step once in a recording, so a page that says it over and over fills neither the log nor anything else.
  function dead(s: Session, channel: Channel, fault: HealthFault, step: HealthStepDone): void {
    if (!HEALTH_WATCHED.includes(channel)) return;
    s.healthFaults[channel]++;
    if (s.healthTold.has(step)) return;
    s.healthTold.add(step);
    emit({ type: 'health', sessionId: s.id, channel, fault, step, count: s.healthFaults[channel] });
  }

  function reacquire(s: Session, channel: Channel, attempt: number): void {
    const { capture } = s;
    // A wake asks for both; a channel the session does not capture is never opened.
    if (!capture || !capturedOf(s).includes(channel)) return;
    timers.clear(s.tries[channel]?.timer);
    const t: Try = { opened: false };
    s.tries[channel] = t;
    const fail = () => {
      timers.clear(t.timer);
      if (s.over || s.tries[channel] !== t) return;
      ended(s, channel);
    };
    const open = () => {
      t.opened = true;
      s.opening++;
      s.audio.setDown(channel, false); // wait a little for its first chunk
      t.timer = timers.set(fail, REACQUIRE_ANSWER_MS);
      settle(
        () => capture.source.reacquire(channel, s.audio.position(channel)),
        () => {
          s.opening--;
          timers.clear(t.timer);
          if (s.over) return captures.cameUp(capture);
          const newest = s.tries[channel];
          if (newest !== t && newest?.opened) return; // that one replaced this stream
          if (newest !== t) timers.clear(newest?.timer); // late, and the next one is not needed any more
          s.audio.setDown(channel, false);
          if (channel === 'others') s.othersRefused = false;
          dispatch({ type: 'CHANNEL_RESTORED', id: s.id, channel });
        },
        (e) => {
          s.opening--;
          // A refusal (by Anotaçaí's own handlers or by the system) is told at once: no silence will end it.
          if (channel === 'others' && !s.over && !s.othersRefused && captureCodeOf(e) === 'denied') {
            s.othersRefused = true;
            changed();
          }
          fail();
        },
      );
    };
    const after = REACQUIRE_AFTER_MS[attempt - 1] ?? 0;
    if (after === 0) open();
    else t.timer = timers.set(open, after);
  }

  // What waits is not made any more. A try that is under way may still work.
  function cancelTries(s: Session): void {
    for (const t of Object.values(s.tries)) timers.clear(t.timer);
  }

  // Only disk errors come out of these; anything else would be a fault of ours and ends the recording as well.
  function diskError(s: Session, e: unknown): void {
    s.diskError = codeOf(e);
    dispatch({ type: 'DISK_ERROR', id: s.id, code: s.diskError });
  }

  function onAudio(s: Session, action: () => void): void {
    try {
      action();
    } catch (e) {
      diskError(s, e);
    }
  }

  function pump(s: Session): void {
    if (s.pumping === undefined) write(s);
  }

  // One append now and one in each later turn of the event loop, while there is something to write. What comes
  // meanwhile makes the next ones larger.
  function write(s: Session): void {
    timers.clear(s.pumping);
    s.pumping = undefined;
    onAudio(s, () => {
      const more = pumpAudio(s);
      // A stop from inside the pump made rest the owner; rest goes on with what is left.
      if (s.over) rest(s);
      else if (more) s.pumping ??= timers.set(() => write(s), 0);
    });
    told();
  }

  // One append. What it causes is told to the listeners by its caller, once the caller has set its timer and
  // handled a disk error (told): a listener that stops the recording at a change the levels of a block made (the
  // end of a call does) would otherwise run in the middle of the write loop (measured 2026-11-28), and one that
  // ran before the catch would stop a session whose disk error is not handled yet.
  function pumpAudio(s: Session): boolean {
    writing++;
    try {
      return s.audio.pump(1);
    } finally {
      writing--;
    }
  }

  // What waited for a pump to be over.
  function told(): void {
    if (writing === 0 && !running) deliver();
  }

  function tick(s: Session): void {
    s.tick = timers.set(() => {
      tick(s);
      const onTime = runs(s);
      if (shownState() === 'recording' && !s.asleep) {
        noteStall(s);
        if (onTime) for (const c of capturedOf(s)) noteQuiet(s, c);
        else notQuiet(s);
      }
      s.ran = onTime && asleep ? s.ran + 1 : 0;
      look(s);
      if (s.ran > STILL_PAUSED_SEC && s.asleep && !s.toldStillPaused) {
        s.toldStillPaused = true;
        warn('stillPaused', s.id);
      }
      pump(s);
    }, TICK_MS);
  }

  function look(s: Session): void {
    s.seen = { place: s.audio.place(), mono: clock.monotonic() };
  }

  // Time nobody announced, more than is written of it.
  function noteStall(s: Session): void {
    const { place, mono } = s.seen;
    const here = s.audio.place();
    if (clock.monotonic() - mono - msOf(here - place) < UNWRITTEN_MS) return;
    const end = moment(s, here);
    s.gaps.open('both', 'stall', place, { wall: end.wall - (end.mono - mono), mono });
    note(s, s.gaps.close('both', here, end));
  }

  // Whether the app has run since the last look, or was blocked.
  function runs(s: Session): boolean {
    return clock.monotonic() - s.seen.mono <= ON_TIME_MS;
  }

  function notQuiet(s: Session): void {
    for (const c of CHANNELS) {
      s.quiet[c] = 0;
      s.audio.setQuiet(c, false);
    }
  }

  // The app runs and a channel gives nothing. Right after it was blocked that says nothing.
  function noteQuiet(s: Session, c: Channel): void {
    s.quiet[c]++;
    if (s.quiet[c] < quietTicks) return;
    s.audio.setQuiet(c, true);
    const heardTo = s.audio.heardTo(c);
    if (s.audio.place() - heardTo > tuning.late + RATE) beginGap(s, c, notHeard(s, c), heardTo);
  }

  // A channel has audio again: its gap is over, or was too short for anybody to see.
  function heardAgain(s: Session, c: Channel, heardTo: number, first: number): void {
    if (first - heardTo >= tuning.mark) s.gaps.open(c, notHeard(s, c), heardTo, moment(s, heardTo));
    endGap(s, c, first);
    s.spoke.add(c);
  }

  // What a channel did not say before a pause, a sleep or the end.
  function notHeardAtEnd(s: Session): void {
    const place = s.audio.place();
    for (const c of capturedOf(s)) {
      const heardTo = s.audio.heardTo(c);
      if (s.gaps.isOpen(c) || place - heardTo < tuning.mark) continue;
      s.gaps.open(c, notHeard(s, c), heardTo, moment(s, heardTo));
      endGap(s, c, place);
    }
  }

  function notHeard(s: Session, c: Channel): GapReason {
    return s.spoke.has(c) ? 'late' : 'start';
  }

  function now(): Moment {
    return { wall: clock.now().getTime(), mono: clock.monotonic() };
  }

  // When a place on the session clock was, if nothing was left out since.
  function moment(s: Session, place: number): Moment {
    const ago = msOf(s.audio.place() - place);
    const { wall, mono } = s.tailAt ?? now();
    return { wall: wall - ago, mono: mono - ago };
  }

  function beginGap(s: Session, c: GapMark['channel'], reason: GapReason, place: number): void {
    note(s, s.gaps.open(c, reason, place, moment(s, place)));
  }

  function endGap(s: Session, c: GapMark['channel'], place: number): void {
    note(s, s.gaps.close(c, place, moment(s, place)));
  }

  function note(s: Session, mark: GapMark | undefined): void {
    if (!mark) return;
    s.unsaved.push(mark);
    saveGaps(s);
    emit({ type: 'gap', sessionId: s.id, mark });
  }

  // Marks that cannot be written wait for the next one.
  function saveGaps(s: Session): void {
    if (s.unsaved.length === 0) return;
    try {
      deps.sessions.gaps(s.meta.dir, s.unsaved);
      s.unsaved = [];
    } catch {
      if (!s.toldGaps) warn('gapsNotSaved', s.id);
      s.toldGaps = true;
    }
  }

  function heard(s: Session, levels: Block['level'], atSec: number, sec: number): void {
    for (const c of CHANNELS) {
      const level = levels[c];
      if (level === undefined) continue;
      s.levels.add(c, level, sec);
      s.silence.push(c, level, atSec);
      if (s === current) check(s);
    }
  }

  function check(s: Session): void {
    const { stopAfterSilenceSec } = settings();
    const step = checkSilence(state, s.silence, { speechQuietSec: speechQuietSec(s), stopAfterSilenceSec });
    const unheard = otherSideUnheard();
    state = step.state;
    if (step.effects.length > 0 && !s.toldNoOtherSide) {
      s.toldNoOtherSide = true;
      warn('noOtherSide', s.id);
    }
    // Told when it turns, like the other things the levels say.
    const quiet = callQuiet(s);
    const turned = quiet !== s.callQuiet;
    s.callQuiet = quiet;
    if (step.suggestStop === s.suggestStop) {
      if (otherSideUnheard() !== unheard || turned) changed();
      return;
    }
    s.suggestStop = step.suggestStop;
    if (s.suggestStop) emit({ type: 'stopSuggested', sessionId: s.id });
    changed();
  }

  // After a stop: marks, transcribes and marks again. The rules are asked once more until the transcription
  // starts. A held session is only marked.
  async function finish(s: Session): Promise<void> {
    askAgain(s);
    if (s.held && !s.heldOnDisk) return; // conclude comes back here when it is
    const finished = await mark(s, { finished: true });
    askAgain(s);
    if (s.held && !s.heldOnDisk) return;
    if (s.held) {
      dispatch({ type: 'STT_DONE', id: s.id });
      leave(s);
      return;
    }
    let over = false;
    const end = (failure?: Failure) => {
      if (over) return;
      over = true;
      timers.clear(timer);
      if (failure) dispatch({ type: 'STT_FAILED', id: s.id, reason: failure });
      else dispatch({ type: 'STT_DONE', id: s.id });
      leave(s, failure);
    };
    const timer = timers.set(() => end('transcription-timeout'), STT_MS + msOf(s.audio.place()));
    settle(
      () => deps.finalizeStt(s.meta),
      async () => {
        // One warning is enough.
        if (finished && !over) await mark(s, { transcribed: true });
        end();
      },
      () => end('transcription-failed'),
    );
  }

  function askAgain(s: Session): void {
    if (!s.held && refuse(s.request, false) === 'never-record') hold(s);
  }

  async function mark(s: Session, change: Partial<Pick<SessionMeta, 'finished' | 'transcribed'>>) {
    for (let i = 0; ; i++) {
      try {
        deps.sessions.mark(s.meta.dir, change);
        s.meta = { ...s.meta, ...change };
        return true;
      } catch (e) {
        const wait = isTyped(e) ? RETRY_MS[i] : undefined;
        if (wait === undefined) {
          warn('notMarked', s.id);
          return false;
        }
        await new Promise<void>((resolve) => timers.set(resolve, wait));
      }
    }
  }

  // All is done but the hold, which the disk has refused for a minute. It is still tried, and reported.
  function waitsForHoldOnly(s: Session): boolean {
    return s.wrapped && s.held && !s.heldOnDisk && s.holdTries >= HOLD_WAIT_TRIES;
  }

  function leave(s: Session, failure?: string): void {
    if (!sessions.delete(s.id)) return;
    const { dir: _path, ...meta } = s.meta;
    if (s.decided) held.delete(s.id);
    emit({
      type: 'ended',
      meta,
      ...(failure !== undefined && { failure }),
      ...(s.held && { held: true as const }),
      ...(s.decided && { decided: s.decided }),
      levels: s.levels.counts(),
    });
  }

  // opening: the microphone is to be opened for it now, so the call that is live counts too.
  function refuse(request: StartRequest, auto: boolean, opening = false): Refusal | undefined {
    let record: RuleDecision['record'];
    try {
      if (opening && deps.callForbidden()) return 'never-record';
      record = deps.decide(request).record;
    } catch {
      return 'rules-unknown';
    }
    if (record === 'never') return 'never-record';
    if (record !== 'ask' && record !== 'auto') return 'rules-unknown';
    return auto && record !== 'auto' ? 'not-auto' : undefined;
  }

  async function prepare(request: StartRequest, auto: boolean): Promise<StartResult> {
    if (auto && asleep) return { ok: false, reason: 'asleep' };
    const slept = asleep;
    if (slept) wake(); // a click is a yes, and means that somebody is there
    if (slept && isLive()) {
      const woke = shownState() === 'recording' ? 'recording' : 'paused';
      return { ok: false, reason: 'already-recording', woke };
    }
    const first = refuse(request, auto, true);
    if (first) return { ok: false, reason: first };
    if (preparing || isLive()) return { ok: false, reason: 'already-recording' };
    let goOn = () => {};
    const p: Preparing = {
      cancel: (why) => {
        p.cancelled = why;
        goOn();
      },
    };
    preparing = p;
    try {
      changed();
      for (let i = 0; ; i++) {
        const made = p.cancelled ? undefined : create(request, auto);
        if (made && 'session' in made) return launch(made.session);
        const wait = made && isTyped(made.error) ? RETRY_MS[i] : undefined;
        if (made && wait === undefined) return { ok: false, ...refusalOf(made.error) };
        if (made)
          await new Promise<void>((resolve) => {
            const timer = timers.set(resolve, wait ?? 0);
            goOn = () => {
              timers.clear(timer);
              resolve();
            };
          });
        if (p.cancelled) return { ok: false, reason: p.cancelled };
        const again = refuse(request, auto, true);
        if (again) return { ok: false, reason: again };
      }
    } finally {
      if (preparing === p) {
        preparing = undefined;
        changed();
      }
    }
  }

  // Each try has an id of its own, since a try that failed may leave a folder behind.
  function create(request: StartRequest, auto: boolean): { session: Session } | { error: unknown } {
    for (let i = 0; ; i++) {
      try {
        const id = deps.newSessionId();
        const { title, source, eventId, link, app, language } = request;
        const startedAt = localTime(clock.now().getTime(), deps.timeZone);
        const facts = {
          sessionId: id,
          startedAt,
          title,
          source,
          ...(eventId !== undefined && { eventId }),
          ...(link !== undefined && { link }),
          ...(app !== undefined && { app }),
          ...(isLanguage(language) && { language }),
        };
        const meta: SessionMeta = { ...facts, dir: '', finished: false, transcribed: false };
        meta.dir = deps.sessions.create(meta);
        const session: Session = {
          id,
          request,
          meta,
          audio: new SessionAudio(tuning, clock.monotonic, (levels, at, sec) =>
            heard(session, levels, at, sec),
          ),
          silence: new SilenceTracker(settings().silence),
          levels: new LevelCounter(settings().silence?.threshold),
          healthFaults: { me: 0, others: 0 },
          healthTold: new Set(),
          over: false,
          wrapped: false,
          toFinish: false,
          held: false,
          heldOnDisk: false,
          holdTries: 0,
          auto,
          tailWasLive: false,
          triedAgain: false,
          sleepFrom: 0,
          ran: 0,
          toldStillPaused: false,
          heldInSleep: false,
          quiet: { me: 0, others: 0 },
          gaps: new GapLog(),
          unsaved: [],
          toldGaps: false,
          spoke: new Set(),
          seen: { place: 0, mono: clock.monotonic() },
          tries: {},
          opening: 0,
          asleep: false,
          toldNoOtherSide: false,
          othersRefused: false,
          suggestStop: false,
          callQuiet: false,
        };
        return { session };
      } catch (error) {
        if (!(error instanceof SessionExistsError) || i === SAME_TRY_IDS) return { error };
      }
    }
  }

  function launch(s: Session): StartResult {
    sessions.set(s.id, s);
    dispatch({ type: 'START', id: s.id, title: s.meta.title, at: s.meta.startedAt });
    if (state.tag !== 'failed' || state.id !== s.id) return { ok: true, sessionId: s.id };
    const { reason } = state;
    return { ok: false, reason: s.diskError === undefined ? 'failed' : diskRefusal(reason), detail: reason };
  }

  function stop(): boolean {
    if (cancelPreparing('cancelled')) return true;
    if (!live()) return false;
    dispatch({ type: 'STOP' });
    return true;
  }

  function cancelPreparing(why: 'cancelled' | 'asleep'): boolean {
    if (!preparing || isLive()) return false;
    preparing.cancel(why);
    preparing = undefined;
    changed();
    return true;
  }

  function pause(): boolean {
    const s = live();
    if (!s || shownState() !== 'recording') return false;
    beginTail(s, !s.asleep);
    dispatch({ type: 'PAUSE', at: iso() });
    const paused = live() === s && shownState() === 'paused';
    if (!paused) return false;
    if (s.asleep) endGap(s, 'both', s.audio.place());
    s.asleep = false;
    beginGap(s, 'both', 'pause', s.audio.place());
    if (s.tail === undefined)
      endTail(s); // the source has nothing more
    else pump(s);
    return live() === s;
  }

  // In a sleep the click is a wake first.
  function resume(): ReturnType<RecordingService['resume']> {
    const slept = live()?.asleep;
    const no = asleep ? wake() : undefined;
    if (no) return { ok: false, reason: no };
    const s = live();
    if (slept && shownState() === 'recording') return { ok: true };
    if (!s || shownState() !== 'paused') return { ok: false, reason: 'not-paused' };
    const refused = refusedNow(s);
    if (refused === 'never') endForbidden(s);
    if (refused === 'unknown') warn('rulesUnknown', s.id);
    if (refused) return { ok: false, reason: refused === 'unknown' ? 'rules-unknown' : 'never-record' };
    endTail(s);
    dispatch({ type: 'RESUME', at: iso() });
    s.quietFromSec = s.audio.place() / RATE;
    return { ok: true };
  }

  // Until wake, by the system or a click of the owner, the microphone does not open.
  function speech(sessionId: string, heard: SpeechQuiet): void {
    const s = current;
    if (!s || s.id !== sessionId || s.over) return;
    if (![heard.quietSec, heard.placeSec, heard.spokeAtSec].every(Number.isFinite)) return;
    s.speech = heard;
    check(s);
  }

  function suspend(): void {
    asleep = true;
    if (cancelPreparing('asleep')) startCancelled = true;
    const s = live();
    if (!s) return;
    if (state.tag === 'starting') {
      startCancelled = true;
      captureFailed(s, 'asleep');
      return;
    }
    cancelTries(s);
    endTail(s);
    if (live() !== s) return;
    if (s.opening > 0 && shownState() === 'recording' && !s.heldInSleep) {
      s.heldInSleep = true;
      try {
        void s.capture?.source.pause(); // what comes up now comes up held
      } catch {
        captureFailed(s, 'pause-failed');
        return;
      }
    }
    s.audio.sleep();
    dispatch({ type: 'SUSPEND', at: iso() });
    if (live() !== s || s.asleep || shownState() !== 'recording') return;
    s.asleep = true;
    s.sleepFrom = s.audio.place();
    notHeardAtEnd(s);
    beginGap(s, 'both', 'sleep', s.sleepFrom);
    s.audio.flush();
    pump(s);
  }

  // A recording goes on only if the rules say so now. Without an answer it is paused, as if by the owner. Returns
  // why it does not go on.
  function wake(): 'never-record' | 'rules-unknown' | undefined {
    asleep = false;
    if (startCancelled) warn('startCancelled');
    startCancelled = false;
    const s = live();
    if (!s) return undefined;
    const no = refusedNow(s);
    if (no === 'never') {
      endForbidden(s);
      return 'never-record';
    }
    if (no !== undefined && pause()) warn(no === 'forbidden' ? 'callForbidden' : 'rulesUnknown', s.id);
    // Without a suspend before it a wake opens nothing, so that no stream would carry a new run.
    if (live() === s && state.track?.suspendedAt !== undefined) {
      s.audio.wake(s.asleep ? s.sleepFrom : (s.tailTo ?? 0));
      look(s);
      notQuiet(s);
      if (s.asleep) endGap(s, 'both', s.audio.place());
      s.asleep = false;
      s.toldStillPaused = false;
      if (s.heldInSleep && shownState() === 'recording') resumeSource(s);
      s.heldInSleep = false;
      dispatch({ type: 'WAKE', at: iso() });
      s.quietFromSec = s.audio.place() / RATE;
    }
    if (no === undefined) return undefined;
    return no === 'forbidden' ? 'never-record' : 'rules-unknown';
  }

  // 'never': its own rules forbid the recording. 'forbidden': the call that is live is another one that may not be.
  function refusedNow(s: Session): 'never' | 'forbidden' | 'unknown' | undefined {
    const own = refuse(s.request, false);
    if (own !== undefined) return own === 'never-record' ? 'never' : 'unknown';
    const opening = refuse(s.request, false, true);
    if (opening === undefined) return undefined;
    return opening === 'never-record' ? 'forbidden' : 'unknown';
  }

  function rulesChanged(): void {
    const s = live();
    if (s && refuse(s.request, false) === 'never-record') endForbidden(s);
  }

  function endForbidden(s: Session): void {
    hold(s);
    stop();
  }

  function status(): Status {
    const shown = toRecordingStatus(state);
    const s = shown.state === 'idle' ? undefined : current;
    const lost = state.track?.lost;
    return {
      ...shown,
      ...(live()?.asleep && { state: 'paused' as const }), // nothing is recorded until somebody wakes it
      recordedMs: s ? Math.floor((s.audio.place() * 1000) / RATE) : 0,
      preparing: preparing !== undefined,
      indicator: lit,
      suggestStop: s?.suggestStop ?? false,
      noOtherSide: s !== undefined && otherSideUnheard(),
      callQuiet: s !== undefined && callQuiet(s),
      ...(s?.speech && { spokeAtSec: s.speech.spokeAtSec }),
      otherSideRefused: s?.othersRefused === true && shown.state !== 'stopping', // while it records or is paused
      lost: CHANNELS.filter((c) => lost?.[c]),
      refusedSamples: current?.audio.refused() ?? 0,
      writing: [...sessions.values()]
        .filter((x) => (x.over ? !x.wrapped : x.tailTo !== undefined || x.audio.unwritten()))
        .map((x) => x.id),
      held: [...held],
      ...(state.tag === 'failed' && { failure: state.reason }),
      ...(s && shown.state !== 'stopping' && languageOf(s) !== undefined && { language: languageOf(s) }),
    };
  }

  function languageOf(s: Session): Language | undefined {
    return languageAt(s.meta, Number.POSITIVE_INFINITY);
  }

  function setLanguage(language: Language): boolean {
    const s = live();
    if (!s || !isLanguage(language)) return false;
    if (languageOf(s) === language) return true;
    // Its place is where the recording is now, whenever it is written.
    const change = { atSec: Math.round((s.audio.place() * 1000) / RATE) / 1000, language };
    const kept = s.meta.languageChanges ?? [];
    const languageChanges =
      kept.length < MAX_LANGUAGE_CHANGES ? [...kept, change] : [...kept.slice(0, -1), change];
    s.meta = { ...s.meta, languageChanges };
    timers.clear(s.languageWrite);
    s.languageWrite = timers.set(() => writeLanguage(s), LANGUAGE_WRITE_MS);
    changed();
    return true;
  }

  /** The changes of the main language into session.json, if some are not there yet. */
  function writeLanguage(s: Session): void {
    if (s.languageWrite === undefined) return;
    timers.clear(s.languageWrite);
    s.languageWrite = undefined;
    const { languageChanges } = s.meta;
    if (languageChanges === undefined) return;
    try {
      deps.sessions.mark(s.meta.dir, { languageChanges });
    } catch {
      warn('notMarked', s.id);
    }
  }

  // Only while it records: a pause or a sleep hears nobody, and says nothing of the other side.
  /**
   * For how long nobody has spoken, when the transcription keeps up with the recording. One that is far behind
   * (a model that loaded late, a busy computer) says what was, not what is: then nothing is known.
   */
  function speechQuietSec(s: Session): number | undefined {
    if (!s.speech) return undefined;
    // An other side that is not recorded may be talking: who speaks is then not known.
    if (state.track?.lost.others || s.othersRefused) return undefined;
    const recordedSec = s.audio.place() / RATE;
    if (recordedSec - s.speech.placeSec > SPEECH_BEHIND_SEC) return undefined;
    // What was silent before a resume or a wake does not count: the owner has just said that it goes on.
    const sinceSec = s.speech.placeSec - (s.quietFromSec ?? 0);
    return Math.max(0, Math.min(s.speech.quietSec, sinceSec));
  }

  /**
   * Nobody has made a sound for a while, on either side, as far as the levels of a recording that runs say; and
   * the silence of the other side means something: it was heard before, and its channel is not lost or refused.
   * A side whose levels stopped coming is not silent (bothSilentFor asks for both to be reporting now).
   */
  function callQuiet(s: Session): boolean {
    if (state.tag !== 'recording' || live()?.asleep) return false;
    if (state.track?.lost.others || s.othersRefused) return false;
    return s.silence.everAudible('others') && s.silence.bothSilentFor(CALL_END_QUIET_SEC);
  }

  function otherSideUnheard(): boolean {
    return state.tag === 'recording' && !live()?.asleep && state.track?.otherSideWarned === true;
  }

  function shown(): RecordingStatus {
    const { state: tag, sessionId, title, recordedMs } = status();
    if (tag === 'idle') return { state: tag };
    const startedAt = new Date(clock.now().getTime() - recordedMs).toISOString();
    return { state: tag, sessionId, startedAt, title };
  }

  // Returns whether the indicator is as it must be.
  function light(): boolean {
    const on = wanted || captures.mayRun();
    if (on === lit) return true;
    try {
      deps.indicator(on);
      lit = on;
      return true;
    } catch {
      return false;
    }
  }

  function warn(code: Warning['code'], sessionId?: string): void {
    try {
      deps.warn({ code, ...(sessionId !== undefined && { sessionId }) });
    } catch {
      // a warning that cannot be shown changes nothing
    }
  }

  function changed(): void {
    emit({ type: 'change', status: status() });
  }

  // Listeners never run in the middle of an event, nor of a pump.
  function emit(e: ServiceEvent): void {
    outbox.push(e);
    if (!running) deliver();
  }

  function deliver(): void {
    if (delivering || writing > 0) return;
    delivering = true;
    for (let e = outbox.shift(); e; e = outbox.shift())
      for (const listener of [...listeners])
        try {
          listener(e);
        } catch {
          // a listener's fault is its own
        }
    delivering = false;
  }

  return {
    start: (request) => prepare(request, false),
    autoStart: (request) => prepare(request, true),
    stop,
    pause,
    resume,
    suspend,
    speech,
    wake: () => void wake(),
    rulesChanged,
    status,
    shown,
    openSessions: () => [...sessions.values()].filter((s) => !waitsForHoldOnly(s)).map((s) => s.id),
    setLanguage,
    heldDecided: (id, choice) => {
      const s = sessions.get(id);
      if (s?.held) s.decided = choice; // told when it ends
      if (s || !held.delete(id)) return false;
      changed();
      return true;
    },
    on: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

const GAP_CHANNELS = ['both', ...CHANNELS] as const;

const msOf = (samples: number) => (samples * 1000) / RATE;

function isTyped(e: unknown): boolean {
  return e instanceof DiskFullError || e instanceof DiskWriteError;
}

function diskRefusal(code: string): Refusal {
  return isFull(code) ? 'disk-full' : 'disk-error';
}

function refusalOf(e: unknown): { reason: Refusal; detail: string } {
  const code = codeOf(e);
  return isTyped(e) ? { reason: diskRefusal(code), detail: code } : { reason: 'failed', detail: code };
}

// An error's code if it looks like one, never its words.
function codeOf(e: unknown): string {
  const code = errorCode(e);
  return /^[A-Z][A-Z0-9_]{0,40}$/.test(code) ? code : 'UNKNOWN';
}

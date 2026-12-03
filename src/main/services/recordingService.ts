import { join } from 'node:path';
import { modelArrival } from '../../core/firstRun/modelSetup.ts';
import type { AudioSource } from '../../core/recording/audioSource.ts';
import type { Timers } from '../../core/recording/captures.ts';
import { appendGaps, readGaps } from '../../core/recording/gaps.ts';
import { CHANNEL_FILES, localTime } from '../../core/recording/manifest.ts';
import { PcmSink } from '../../core/recording/pcmSink.ts';
import type { Offer, PromptContext } from '../../core/recording/prompt.ts';
import {
  createRecordingService,
  type RecordingDeps,
  type RecordingService,
  type StartRequest,
  type StartResult,
  type Status,
  type Warning,
} from '../../core/recording/service.ts';
import {
  createSessionDir,
  holdSession,
  isHeld,
  markSession,
  scanSessions,
} from '../../core/recording/sessionDir.ts';
import type { ServiceEvent as SttEvent, SttService } from '../../core/stt/service.ts';
import { cutPlaces } from '../../core/stt/timeMap.ts';
import type {
  CalendarEvent,
  Phrase,
  RecordingStatus,
  RuleDecision,
  SessionMeta,
} from '../../shared/types.ts';

// The recording service of core with what it needs on this computer: the capture (windowSource over the hidden
// window), files in app data, the rules and the transcription. Nothing here imports Electron, so it is tested
// with a fake source and a real disk.
//
// The transcription is fed from the files: each append tells it how far the channel's file goes, flushed, and
// it reads the audio from there (core/stt/service.ts). Nothing from the capture window reaches it, so the journal
// holds what is on disk. A session without a model ready is finished untranscribed and left for catchUp in a
// later run, so that a stop never waits ten minutes for a model that is not there.

export type SttPart = Pick<SttService, 'live' | 'audio' | 'finish' | 'forget' | 'catchUp'>;

export type RecordedToday = { day: string; ids: string[] };

export type AppRecordingDeps = {
  root: string; // the sessions folder in app data
  createSource(): AudioSource;
  stt: SttPart;
  sttReady(): boolean;
  decide(request: StartRequest): RuleDecision;
  callForbidden(): boolean;
  indicator(on: boolean): void;
  warn(warning: Warning): void;
  settings: RecordingDeps['settings'];
  /** neverRecordOn: a meeting under a never-record rule is on while another recording runs. adhocRefused: an ad
   * hoc start was refused since such a meeting is on; rule is the id of a rule that makes it so. */
  notify?(notice: { code: 'neverRecordOn' | 'adhocRefused'; eventId: string; rule?: string }): void;
  /** The meetings that are on now by the calendar. */
  current?(): readonly CalendarEvent[];
  /** The id of a never-record rule that covers the meeting. */
  ruleFor?(event: CalendarEvent): string | undefined;
  /** A recording started; its folder is made. For the meeting file. */
  started?(session: SessionMeta): void;
  /** A recording is over; held: a never-record rule holds it. */
  ended?(sessionId: string, held: boolean): void;
  /**
   * All phrases of a finished transcription, of this run or caught up, for the meeting file. True once that file
   * (or its copy in app data) is on disk: only then does the session count as transcribed.
   */
  transcribed?(sessionId: string, phrases: Phrase[], dir: string): Promise<boolean>;
  /** A catch-up of an earlier session is over: ok once its meeting file is on disk and it is marked. */
  caughtUp?(sessionId: string, ok: boolean): void;
  /**
   * The meetings that had a recording today (auto-record started it, or the owner did and stopped it), kept in app
   * data, so that a relaunch during the meeting does not record it by itself again. May throw.
   */
  recordedToday?: { read(): unknown; write(value: RecordedToday): void };
  newSessionId(): string;
  timeZone?: string;
  clock?: RecordingDeps['clock'];
  timers?: Timers;
};

/** How long a quit waits for the final write of a meeting file. */
export const FINAL_WAIT_MS = 10_000;

export const realTimers: Timers = {
  set: (action, ms) => setTimeout(action, ms),
  clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

// Measured on macOS 27.2: process.hrtime goes on through sleep (it matched the time since boot within 4 s after
// a sleep of more than 2 minutes). On Windows it is QueryPerformanceCounter, not measured here.
export const realClock: RecordingDeps['clock'] = {
  now: () => new Date(),
  monotonic: () => Number(process.hrtime.bigint() / 1000n) / 1000,
};

export function createAppRecording(deps: AppRecordingDeps): {
  service: RecordingService;
  /**
   * The microphone watch offers a call. Under an auto-record rule the meeting that is on records by itself
   * (started), once a meeting and never after it was recorded in this run; any other offer is asked.
   */
  offered(offer: Offer, then: { ask(offer: Offer): void; started(sessionId: string): void }): Promise<void>;
  sttEvent(e: SttEvent): void;
  contextChanged(current: readonly CalendarEvent[]): void;
  tick(): void;
  quitReady(): boolean;
  finalsWritten(): Promise<void>;
  catchUp(root: string): string[];
} {
  const transcribing = new Set<string>(); // files closed and marked: only the transcription is left
  const caughtUp = new Map<string, string>(); // session id to folder, of sessions of an earlier run
  const ids = new Map<string, string>(); // dir to session id
  const dirs = new Map<string, string>(); // session id to dir, of sessions of this run
  const meetingOf = new Map<string, string | undefined>(); // session id to the event it records
  const told = new Set<string>(); // never-record meetings the owner was told about in this recording
  const waiting = new Map<string, { resolve(): void; reject(e: Error): void }>();
  const finals = new Set<Promise<boolean>>(); // final writes of meeting files that are not on disk yet
  let waitedOut = false; // a quit waited FINAL_WAIT_MS for them: what is not written is caught up later
  let modelUp = false; // the transcription said ready, and has not said failed since
  const timers = deps.timers ?? realTimers;

  // The meeting file of a finished transcription. A failure, or none at all, is not written.
  function written(sessionId: string, phrases: Phrase[], dir: string): Promise<boolean> {
    const final = (deps.transcribed?.(sessionId, phrases, dir) ?? Promise.resolve(true)).catch(() => false);
    finals.add(final);
    void final.then(() => finals.delete(final));
    return final;
  }

  const core = createRecordingService({
    createSource: deps.createSource,
    openSink(dir, channel) {
      const sink = new PcmSink(join(dir, CHANNEL_FILES[channel]));
      const sessionId = ids.get(dir);
      return {
        append(pcm) {
          sink.append(pcm);
          if (sessionId !== undefined) deps.stt.audio(sessionId, channel, sink.samplesWritten());
        },
        samplesWritten: () => sink.samplesWritten(),
        close: () => sink.close(),
      };
    },
    sessions: {
      create(meta) {
        const dir = createSessionDir(deps.root, meta);
        ids.set(dir, meta.sessionId);
        dirs.set(meta.sessionId, dir);
        deps.stt.live({ sessionId: meta.sessionId, dir });
        deps.started?.({ ...meta, dir });
        return dir;
      },
      mark: (dir, change) => markSession(dir, change),
      gaps: (dir, marks) => appendGaps(dir, marks),
      hold: (dir) => holdSession(dir),
    },
    newSessionId: deps.newSessionId,
    decide: deps.decide,
    callForbidden: deps.callForbidden,
    finalizeStt(meta) {
      // The session ends as failed and is forgotten below.
      if (!deps.sttReady()) return Promise.reject(new Error('no model'));
      transcribing.add(meta.sessionId);
      return new Promise<void>((resolve, reject) => {
        waiting.set(meta.sessionId, { resolve, reject });
        deps.stt.finish(meta.sessionId);
      });
    },
    clock: deps.clock ?? realClock,
    timers,
    indicator: deps.indicator,
    warn: deps.warn,
    settings: deps.settings,
    ...(deps.timeZone !== undefined && { timeZone: deps.timeZone }),
  });

  const neverOf = (event: CalendarEvent): boolean => {
    try {
      return (
        deps.decide({ title: event.title, source: 'calendar', eventId: event.id, event }).record === 'never'
      );
    } catch {
      return false; // unreadable rules refuse the start in core already
    }
  };
  // A start while a never-record meeting is on by the calendar may be that meeting, whatever it is started as, on
  // both systems: refused whether or not the microphone watch saw the call (fail closed, as ruling FJ). An ad hoc
  // start, and Rec on any other row, alike (final review).
  // Meetings that had a recording today, in this run or one before it (recordedToday).
  const clockOf = deps.clock ?? realClock;
  const today = () => localTime(clockOf.now().getTime(), deps.timeZone).slice(0, 10);
  let recordedDay = today();
  const recorded = new Set<string>(readRecorded(deps.recordedToday, recordedDay));
  const noteRecorded = (eventId: string) => {
    if (today() !== recordedDay) {
      recordedDay = today();
      recorded.clear();
    }
    recorded.add(eventId);
    try {
      deps.recordedToday?.write({ day: recordedDay, ids: [...recorded] });
    } catch {
      // known for this run only
    }
  };
  const remember = async (request: StartRequest, start: () => Promise<StartResult>) => {
    const forbidding = (deps.current?.() ?? []).find((e) => e.id !== request.eventId && neverOf(e));
    if (forbidding) {
      const rule = deps.ruleFor?.(forbidding);
      deps.notify?.({ code: 'adhocRefused', eventId: forbidding.id, ...(rule !== undefined && { rule }) });
      return { ok: false, reason: 'never-record' } as const;
    }
    const r = await start();
    if (r.ok) {
      meetingOf.set(r.sessionId, request.eventId);
      if (request.eventId !== undefined) noteRecorded(request.eventId);
      told.clear();
    }
    return r;
  };
  const service: RecordingService = {
    ...core,
    start: (request) => remember(request, () => core.start(request)),
    autoStart: (request) => remember(request, () => core.autoStart(request)),
  };

  // A meeting that is on now, under a never-record rule, and is not the one being recorded: the recording goes
  // on (it is another meeting) and the owner is told, once for each such meeting.
  function neverOn(current: readonly CalendarEvent[]): void {
    const { state, sessionId } = core.status();
    if ((state !== 'recording' && state !== 'paused') || sessionId === undefined) return;
    const own = meetingOf.get(sessionId);
    for (const event of current) {
      if (event.id === own || told.has(event.id)) continue;
      if (!neverOf(event)) continue;
      told.add(event.id);
      deps.notify?.({ code: 'neverRecordOn', eventId: event.id });
    }
  }

  core.on((e) => {
    if (e.type !== 'ended') return;
    transcribing.delete(e.meta.sessionId);
    // A session that is over without a transcription (held, failed) is not read any more in this run.
    if (e.held || e.failure !== undefined) {
      deps.stt.forget(e.meta.sessionId);
      waiting.get(e.meta.sessionId)?.reject(new Error('ended'));
      waiting.delete(e.meta.sessionId);
    }
    deps.ended?.(e.meta.sessionId, e.held === true);
    dirs.delete(e.meta.sessionId);
  });

  /** An auto-record start of a meeting that is on: never twice for one meeting, nor after one was recorded. */
  async function autoRecord(eventId: string): Promise<StartResult | undefined> {
    if (today() !== recordedDay) {
      recordedDay = today();
      recorded.clear();
    }
    if (recorded.has(eventId)) return undefined;
    const event = (deps.current?.() ?? []).find((e) => e.id === eventId);
    if (!event) return undefined;
    return service.autoStart({
      title: event.title,
      source: 'calendar',
      eventId: event.id,
      ...(event.end !== undefined && { scheduledEnd: event.end }),
      event,
    });
  }

  const app: ReturnType<typeof createAppRecording> = {
    service,
    async offered(offer, then) {
      if (offer.record === 'auto' && offer.event) {
        const r = await autoRecord(offer.event.id).catch(() => undefined);
        if (r?.ok) {
          then.started(r.sessionId);
          return;
        }
      }
      // Asked as any call: also an auto-record meeting that was recorded once, or whose start was refused.
      then.ask({ ...offer, record: 'ask' });
    },
    /** The rules, the settings or the calendar changed: the recording asks its rules again. */
    contextChanged(current) {
      core.rulesChanged();
      neverOn(current);
    },
    /** Time passed: a meeting may have come on. */
    tick() {
      neverOn(deps.current?.() ?? []);
    },
    /** Audio that is not on disk yet is never left behind; a transcription that runs is caught up later. */
    quitReady: () =>
      (finals.size === 0 || waitedOut) &&
      core.status().writing.length === 0 &&
      core.openSessions().every((id) => transcribing.has(id)),
    /** When the final writes of meeting files are on disk, or FINAL_WAIT_MS has passed: the quit waits that long. */
    finalsWritten() {
      if (finals.size === 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const timer = timers.set(() => {
          waitedOut = true;
          resolve();
        }, FINAL_WAIT_MS);
        void Promise.all([...finals]).then(() => {
          timers.clear(timer);
          resolve();
        });
      });
    },
    /** Finished sessions of earlier runs that have no transcript yet. Unfinished ones are recovery's (task 24). */
    catchUp(root) {
      const found = scanSessions(root).sessions.filter(
        (s) => s.finished && !s.transcribed && !s.held && !s.manifestUnreadable && !caughtUp.has(s.sessionId),
      );
      for (const s of found) {
        caughtUp.set(s.sessionId, s.dir);
        deps.stt.catchUp({ sessionId: s.sessionId, dir: s.dir });
      }
      return found.map((s) => s.sessionId);
    },
    sttEvent(e) {
      // What stopped while the model was loading ended untranscribed: it is caught up now, never twice. Only when
      // the model was not ready: the process that is loaded again after an idle time (core/stt/service.ts IDLE_MS)
      // says ready too, and a catch-up that failed in this run is not to be tried at each of those.
      if (e.type === 'model') {
        const was = modelUp;
        modelUp = e.state === 'ready';
        if (!modelUp || was) return;
        try {
          app.catchUp(deps.root);
        } catch {
          // Found again at the next launch.
        }
        return;
      }
      if (e.type !== 'done' && e.type !== 'failed') return;
      const earlier = caughtUp.get(e.sessionId);
      if (earlier !== undefined) {
        caughtUp.delete(e.sessionId);
        if (e.type !== 'done') {
          deps.caughtUp?.(e.sessionId, false);
          return;
        }
        void written(e.sessionId, e.phrases, earlier).then((ok) => {
          let marked = false;
          try {
            if (ok) markSession(earlier, { transcribed: true });
            marked = ok;
          } catch {
            // Not marked: caught up again at the next launch, from its journal.
          }
          deps.caughtUp?.(e.sessionId, marked);
        });
        return;
      }
      const waiter = waiting.get(e.sessionId);
      waiting.delete(e.sessionId);
      if (e.type === 'done') {
        const dir = dirs.get(e.sessionId);
        const final = dir === undefined ? Promise.resolve(true) : written(e.sessionId, e.phrases, dir);
        // Marked transcribed by the recording service once the file is on disk; otherwise left for a catch-up.
        void final.then((ok) => (ok ? waiter?.resolve() : waiter?.reject(new Error('not written'))));
      } else waiter?.reject(new Error(e.reason));
    },
  };
  return app;
}

/** The ids kept for `day`, or none when what is kept is of another day or cannot be read. */
function readRecorded(store: AppRecordingDeps['recordedToday'], day: string): string[] {
  try {
    const value = store?.read() as Partial<RecordedToday> | undefined;
    if (value?.day !== day || !Array.isArray(value.ids)) return [];
    return value.ids.filter((id): id is string => typeof id === 'string').slice(0, 1000);
  } catch {
    return [];
  }
}

/** What the microphone watch (callWatch.ts) is told at each step, the same on macOS and Windows. */
export function watchContext(
  status: Status,
  decision: RuleDecision,
  event: CalendarEvent | undefined,
  lit = false,
): PromptContext {
  return {
    ownCapture: lit || status.indicator,
    recording: status.state,
    decision,
    ...(event && { event: { id: event.id, title: event.title } }),
  };
}

/** Where phrases must end, for the transcription: the places of gaps.jsonl where the clock left real time. */
export const sessionCuts = (dir: string): readonly number[] => cutPlaces(readGaps(dir));

/**
 * When the first-run setup has put the model in place: the transcription takes the models folder ensureModel
 * answered, loads the model, then catches up as at launch.
 */
export const modelArrivedFor = (
  app: { catchUp(root: string): string[] },
  root: string,
  stt: { modelsAt(dir: string): void; load: SttService['load'] },
): ((dir: string) => void) =>
  modelArrival({
    load(dir) {
      stt.modelsAt(dir);
      stt.load('parakeet-v3');
    },
    catchUp: () => app.catchUp(root),
  });
export { isHeld };

/** The tray's status: a capture that may still capture shows as recording, whatever the session says. */
export function trayStatus(shown: RecordingStatus, lit: boolean): RecordingStatus {
  return lit && shown.state === 'idle' ? { state: 'recording' } : shown;
}

/**
 * What runs at launch, in this order. Recovery cleans the meetings folder before anything writes there; the cut
 * diarizations are resumed whatever the steps before did, and before the sweep can take their audio.
 */
export function launchSteps(steps: {
  recover(): void;
  deliverKept(): void;
  catchUp(): string[];
  resume(): void;
  sweep(): void;
  log(what: string): void;
}): void {
  try {
    steps.recover();
    steps.deliverKept();
    const found = steps.catchUp();
    if (found.length > 0) steps.log(`catching up ${found.length}`);
  } catch {
    steps.log('catch up failed');
  }
  steps.resume();
  steps.sweep();
}

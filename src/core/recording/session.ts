import type {
  Channel,
  RecordingStatus,
  SessionEffect,
  SessionEvent,
  SessionState,
} from '../../shared/types.ts';
import type { SilenceTracker } from './silence.ts';

// The life of one recording. Pure: the shell feeds events in, keeps the state that comes back and carries
// out the effects in order. What the shell must do:
// - stopCapture also cancels a startCapture or reacquire that has not answered yet.
// - pauseCapture holds every stream that is up, cancels pending reacquires, and holds a capture that is still
//   starting as soon as it comes up. It may come more than once. After it, no audio is kept until
//   resumeCapture, whatever arrives.
// - Send CHANNEL_ENDED again when a reacquire fails, and CHANNEL_RESTORED when it works.
// - Put the session's own id on every event that has one. Events about another session change nothing here;
//   the transcription of an earlier session ends on its own.
// - Call checkSilence after each level and keep the state it returns.
// - Never send START for a meeting a never-record rule covers; that is not checked here.
//
// Reacquires: three in a row per channel, and ten in a session per channel so that one that keeps coming
// and going ends in a warning too, once per recording. A restore starts the three again, not the ten. The reacquires that WAKE
// and RESUME ask for are not counted in the ten.

// SessionState plus what the machine must remember between events. Plain SessionState values are accepted
// and treated as having no history.
export type Track = {
  title: string;
  startedAt: string;
  attempts: Record<Channel, number>; // the latest reacquire's number; 0 after a restore
  total: Record<Channel, number>; // reacquires after CHANNEL_ENDED in this session
  pending: Record<Channel, boolean>; // a reacquire was asked for and no restore has answered it
  lost: Record<Channel, boolean>; // given up and warned
  reacquireOnResume: Record<Channel, boolean>; // ended, cancelled by PAUSE, or slept while paused
  pauseAt?: string; // PAUSE came before the capture was up
  resumeWaits: boolean; // RESUME came while asleep
  suspendedAt?: string; // set between SUSPEND and WAKE
  otherSideWarned: boolean;
};
export type TrackedState = SessionState & { track?: Track };
// transition does not use scheduledEnd; the stop suggestion is in checkSilence.
export type SessionContext = { scheduledEnd?: string };
export type Step = { state: TrackedState; effects: SessionEffect[] };

type Live = Extract<TrackedState, { tag: 'starting' | 'recording' | 'paused' }>;

const MAX_ATTEMPTS = 3;
const MAX_TOTAL = 10;
const NO_OTHER_SIDE_SEC = 20;
const STOP_AFTER_SILENCE_SEC = 60;
const DISK_FULL = new Set(['ENOSPC', 'EDQUOT']);

export function transition(s: SessionState, e: SessionEvent, _ctx: SessionContext): Step {
  const state: TrackedState = s;
  switch (state.tag) {
    case 'idle':
      return e.type === 'START' ? start(e) : stay(state);
    case 'failed':
    case 'finalizing':
      // The session before keeps its audio; a new one can begin.
      if (e.type === 'START') return e.id !== state.id ? start(e) : stay(state);
      return state.tag === 'finalizing' ? finalizing(state, e) : stay(state);
    default:
      return live(state, e);
  }
}

// Warns when the other side is not heard, and says whether to suggest stopping. suggestStop is true for as
// long as the suggestion holds: nobody has spoken for stopAfterSilenceSec (the owner's setting, 60 when there is
// none), as the transcription heard it (speechQuietSec, speechQuiet.ts; unknown, nothing is suggested). At any
// time and for any recording: before, it was only after the scheduled end of a meeting of the calendar, and by
// how loud both sides were, with a level that was never measured against a room. The warning comes once per loss.
export function checkSilence(
  s: SessionState,
  tracker: SilenceTracker,
  ctx: { speechQuietSec?: number | undefined; stopAfterSilenceSec?: number },
): Step & { suggestStop: boolean } {
  const state: TrackedState = s;
  const track = trackOf(state);
  if (state.tag !== 'recording' || track.suspendedAt !== undefined)
    return { ...stay(state), suggestStop: false };

  const suggestStop =
    ctx.speechQuietSec !== undefined &&
    ctx.speechQuietSec >= (ctx.stopAfterSilenceSec ?? STOP_AFTER_SILENCE_SEC);
  if (track.otherSideWarned)
    return tracker.audible('others')
      ? { ...go({ ...state, track: { ...track, otherSideWarned: false } }), suggestStop }
      : { ...stay(state), suggestStop };
  if (!tracker.othersSilentWhileMicActive(NO_OTHER_SIDE_SEC)) return { ...stay(state), suggestStop };
  const warned = { ...state, track: { ...track, otherSideWarned: true } };
  return { ...go(warned, { type: 'warn', code: 'noOtherSide' }), suggestStop };
}

// A starting session already shows as recording, because the microphone may be live.
export function toRecordingStatus(s: SessionState): RecordingStatus {
  const state: TrackedState = s;
  if (state.tag === 'idle' || state.tag === 'failed') return { state: 'idle' };
  const shown = { starting: 'recording', recording: 'recording', paused: 'paused', finalizing: 'stopping' };
  const { startedAt, title, pauseAt } = trackOf(state);
  return {
    state: pauseAt === undefined ? (shown[state.tag] as RecordingStatus['state']) : 'paused',
    sessionId: state.id,
    ...(startedAt && { startedAt }),
    ...(title && { title }),
  };
}

function live(state: Live, e: SessionEvent): Step {
  const track = trackOf(state);
  const asleep = track.suspendedAt !== undefined;
  const { id } = state;
  if ('id' in e && e.id !== id) return stay(state);
  switch (e.type) {
    case 'CAPTURE_OK': {
      if (state.tag !== 'starting') return stay(state);
      const { pauseAt, ...rest } = track;
      return pauseAt === undefined
        ? go({ tag: 'recording', id, startedAt: track.startedAt, pausedMs: 0, track })
        : go({ tag: 'paused', id, since: pauseAt, pausedMs: 0, track: rest }, { type: 'pauseCapture' });
    }

    case 'CAPTURE_FAILED':
      return fail(id, e.reason);
    case 'DISK_ERROR':
      return fail(id, e.code, e.code);

    case 'STOP':
      return go(
        { tag: 'finalizing', id, track: { ...track, pauseAt: undefined } },
        { type: 'stopCapture' },
        { type: 'finalizeStt' },
        { type: 'indicator', on: false },
      );

    case 'PAUSE':
      return pause(state, track, e.at);
    case 'RESUME':
      if (!isPausing(state, track) || track.resumeWaits) return stay(state);
      return asleep ? go({ ...state, track: { ...track, resumeWaits: true } }) : resume(state, track, e.at);

    case 'SUSPEND': {
      if (asleep) return stay(state);
      const next = { ...state, track: { ...track, suspendedAt: e.at } };
      return state.tag === 'recording' ? go(next, { type: 'writeGapMarker', at: e.at }) : go(next);
    }

    case 'WAKE':
      return asleep ? wake(state, track, e.at) : stay(state);
    case 'CHANNEL_ENDED':
      return channelEnded(state, track, e.channel);
    case 'CHANNEL_RESTORED':
      return channelRestored(state, track, e.channel);
    default:
      return stay(state);
  }
}

// PAUSE has been accepted, also before the capture is up.
function isPausing(state: Live, track: Track): boolean {
  return state.tag === 'paused' || track.pauseAt !== undefined;
}

function pause(state: Live, track: Track, at: string): Step {
  if (isPausing(state, track))
    return track.resumeWaits ? go({ ...state, track: { ...track, resumeWaits: false } }) : stay(state);
  const reacquireOnResume = both((c) => track.reacquireOnResume[c] || track.pending[c]);
  const held: Track = { ...track, reacquireOnResume };
  return state.tag === 'recording'
    ? go(
        { tag: 'paused', id: state.id, since: at, pausedMs: state.pausedMs, track: held },
        { type: 'pauseCapture' },
      )
    : go({ ...state, track: { ...held, pauseAt: at } }, { type: 'pauseCapture' });
}

function resume(state: Live, track: Track, at: string): Step {
  const { pauseAt: _over, ...rest } = track;
  const back = CHANNELS.filter((c) => track.reacquireOnResume[c]);
  const next: Track = {
    ...rest,
    resumeWaits: false,
    attempts: both((c) => (back.includes(c) ? Math.max(track.attempts[c], 1) : track.attempts[c])),
    pending: both((c) => back.includes(c)),
    reacquireOnResume: both(() => false),
  };
  const effects: SessionEffect[] = [
    { type: 'resumeCapture' },
    ...back.map(
      (channel): SessionEffect => ({ type: 'reacquire', channel, attempt: next.attempts[channel] }),
    ),
  ];
  if (state.tag !== 'paused') return go({ ...state, track: next }, ...effects);
  const pausedMs = state.pausedMs + elapsed(state.since, at);
  return go(
    { tag: 'recording', id: state.id, startedAt: track.startedAt, pausedMs, track: next },
    ...effects,
  );
}

function wake(state: Live, track: Track, at: string): Step {
  const { suspendedAt: _awake, ...rest } = track;
  const toldForGood = (c: Channel) => track.lost[c] && track.total[c] >= MAX_TOTAL;
  if (state.tag === 'recording') {
    const fresh = { ...rest, attempts: both(() => 1), pending: both(() => true), lost: both(toldForGood) };
    return go(
      { ...state, track: fresh },
      ...CHANNELS.map((channel): SessionEffect => ({ type: 'reacquire', channel, attempt: 1 })),
    );
  }
  // Paused: opening the microphone now would record what the owner paused, so both wait for RESUME.
  const awake: Track =
    state.tag === 'paused'
      ? { ...rest, attempts: both(() => 0), lost: both(toldForGood), reacquireOnResume: both(() => true) }
      : rest;
  const next: Live = { ...state, track: awake };
  return awake.resumeWaits ? resume(next, awake, at) : go(next);
}

function channelEnded(state: Live, track: Track, c: Channel): Step {
  if (track.lost[c]) return stay(state);
  if (isPausing(state, track)) {
    if (track.reacquireOnResume[c]) return stay(state);
    return go({
      ...state,
      track: { ...track, reacquireOnResume: { ...track.reacquireOnResume, [c]: true } },
    });
  }
  // Tracks may end in sleep, and WAKE reacquires both anyway.
  if (state.tag === 'recording' && track.suspendedAt !== undefined) return stay(state);
  const attempt = track.attempts[c] + 1;
  if (attempt > MAX_ATTEMPTS || track.total[c] >= MAX_TOTAL) {
    const gone = { ...track, pending: { ...track.pending, [c]: false }, lost: { ...track.lost, [c]: true } };
    return go({ ...state, track: gone }, { type: 'warn', code: 'channelLost' });
  }
  const next = {
    ...track,
    attempts: { ...track.attempts, [c]: attempt },
    total: { ...track.total, [c]: track.total[c] + 1 },
    pending: { ...track.pending, [c]: true },
  };
  return go({ ...state, track: next }, { type: 'reacquire', channel: c, attempt });
}

function channelRestored(state: Live, track: Track, c: Channel): Step {
  const next: Track = {
    ...track,
    attempts: { ...track.attempts, [c]: 0 },
    pending: { ...track.pending, [c]: false },
    // Once the ten are used up the owner has been told; a channel that still comes and goes is not told twice.
    lost: { ...track.lost, [c]: track.lost[c] && track.total[c] >= MAX_TOTAL },
    reacquireOnResume: { ...track.reacquireOnResume, [c]: false },
  };
  // A stream that comes up after PAUSE must be held like the others.
  if (isPausing(state, track)) return go({ ...state, track: next }, { type: 'pauseCapture' });
  const news = track.attempts[c] > 0 || track.lost[c] !== next.lost[c] || track.reacquireOnResume[c];
  return news ? go({ ...state, track: next }) : stay(state);
}

function finalizing(state: Extract<TrackedState, { tag: 'finalizing' }>, e: SessionEvent): Step {
  if ('id' in e && e.id !== state.id) return stay(state);
  switch (e.type) {
    case 'STT_DONE':
      return go({ tag: 'idle' });
    case 'STT_FAILED':
      return go({ tag: 'failed', id: state.id, reason: e.reason });
    case 'DISK_ERROR':
      return go({ tag: 'failed', id: state.id, reason: e.code }, ...diskWarning(e.code));
    default:
      return stay(state);
  }
}

function start(e: Extract<SessionEvent, { type: 'START' }>): Step {
  const track = { ...NO_HISTORY, title: e.title, startedAt: e.at };
  return go({ tag: 'starting', id: e.id, track }, { type: 'indicator', on: true }, { type: 'startCapture' });
}

// Nothing is deleted: the audio so far stays for recovery.
function fail(id: string, reason: string, diskCode = ''): Step {
  return go({ tag: 'failed', id, reason }, { type: 'stopCapture' }, ...diskWarning(diskCode), {
    type: 'indicator',
    on: false,
  });
}

function diskWarning(code: string): SessionEffect[] {
  return DISK_FULL.has(code) ? [{ type: 'warn', code: 'diskFull' }] : [];
}

const CHANNELS: readonly Channel[] = ['me', 'others'];
const NO_HISTORY: Track = {
  title: '',
  startedAt: '',
  attempts: { me: 0, others: 0 },
  total: { me: 0, others: 0 },
  pending: { me: false, others: false },
  lost: { me: false, others: false },
  reacquireOnResume: { me: false, others: false },
  resumeWaits: false,
  otherSideWarned: false,
};

function trackOf(state: TrackedState): Track {
  const startedAt = state.tag === 'recording' ? state.startedAt : '';
  return state.track ?? { ...NO_HISTORY, startedAt };
}

function both<T>(value: (c: Channel) => T): Record<Channel, T> {
  return { me: value('me'), others: value('others') };
}

function elapsed(since: string, until: string): number {
  const ms = Date.parse(until) - Date.parse(since);
  return Number.isFinite(ms) ? Math.max(ms, 0) : 0; // a time that cannot be read adds nothing
}

function stay(state: TrackedState): Step {
  return { state, effects: [] };
}

function go(state: TrackedState, ...effects: SessionEffect[]): Step {
  return { state, effects };
}

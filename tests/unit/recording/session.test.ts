import { describe, expect, test } from 'vitest';
import {
  checkSilence,
  type TrackedState,
  toRecordingStatus,
  transition,
} from '../../../src/core/recording/session.ts';
import { SilenceTracker } from '../../../src/core/recording/silence.ts';
import type { SessionEffect, SessionEvent, SessionState } from '../../../src/shared/types.ts';

const AT = '2026-11-24T15:00:00-03:00';
const SLEEP = '2026-11-24T15:10:00-03:00';
const WAKE = '2026-11-24T16:10:00-03:00';
const START: SessionEvent = { type: 'START', id: 's1', title: 'Standup', at: AT };

// One of every event, with every channel.
const EVENTS: SessionEvent[] = [
  { type: 'START', id: 's2', title: 'Other', at: WAKE },
  { type: 'CAPTURE_OK', id: 's1' },
  { type: 'CAPTURE_FAILED', id: 's1', reason: 'no microphone' },
  { type: 'CHANNEL_ENDED', id: 's1', channel: 'me' },
  { type: 'CHANNEL_ENDED', id: 's1', channel: 'others' },
  { type: 'CHANNEL_RESTORED', id: 's1', channel: 'me' },
  { type: 'CHANNEL_RESTORED', id: 's1', channel: 'others' },
  { type: 'PAUSE', at: AT },
  { type: 'RESUME', at: AT },
  { type: 'STOP' },
  { type: 'SUSPEND', at: SLEEP },
  { type: 'WAKE', at: WAKE },
  { type: 'DISK_ERROR', id: 's1', code: 'ENOSPC' },
  { type: 'DISK_ERROR', id: 's1', code: 'EIO' },
  { type: 'STT_DONE', id: 's1' },
  { type: 'STT_FAILED', id: 's1', reason: 'model crashed' },
];

const key = (e: SessionEvent) =>
  [e.type, 'channel' in e ? e.channel : '', 'code' in e ? e.code : ''].filter(Boolean).join(' ');

function run(events: SessionEvent[], from: SessionState = { tag: 'idle' }, ctx = {}) {
  let state: TrackedState = from;
  const effects: SessionEffect[] = [];
  for (const e of events) {
    const r = transition(state, e, ctx);
    state = r.state;
    effects.push(...r.effects);
  }
  return { state, effects };
}

const OK: SessionEvent = { type: 'CAPTURE_OK', id: 's1' };
const STOP: SessionEvent = { type: 'STOP' };
const PAUSE: SessionEvent = { type: 'PAUSE', at: AT };
const RESUME: SessionEvent = { type: 'RESUME', at: AT };
const SUSPEND: SessionEvent = { type: 'SUSPEND', at: SLEEP };
const AWAKE: SessionEvent = { type: 'WAKE', at: WAKE };
const ended = (channel: 'me' | 'others'): SessionEvent => ({ type: 'CHANNEL_ENDED', id: 's1', channel });
const restored = (channel: 'me' | 'others'): SessionEvent => ({
  type: 'CHANNEL_RESTORED',
  id: 's1',
  channel,
});

const STATES: Record<string, TrackedState> = {
  idle: { tag: 'idle' },
  starting: run([START]).state,
  'starting, asleep': run([START, SUSPEND]).state,
  recording: run([START, OK]).state,
  'recording, asleep': run([START, OK, SUSPEND]).state,
  'starting, pausing': run([START, PAUSE]).state,
  'starting, pausing, asleep': run([START, PAUSE, SUSPEND]).state,
  paused: run([START, OK, PAUSE]).state,
  'paused, asleep': run([START, OK, PAUSE, SUSPEND]).state,
  finalizing: run([START, OK, STOP]).state,
  failed: run([START, OK, { type: 'DISK_ERROR', id: 's1', code: 'ENOSPC' }]).state,
};

const on = { type: 'indicator', on: true } as const;
const off = { type: 'indicator', on: false } as const;
const stop = { type: 'stopCapture' } as const;
const again = (channel: 'me' | 'others', attempt = 1) => ({ type: 'reacquire', channel, attempt }) as const;
const both = [again('me'), again('others')];
const hold = { type: 'pauseCapture' } as const;
const release = { type: 'resumeCapture' } as const;
const full = { type: 'warn', code: 'diskFull' } as const;

type Row = Record<string, [SessionState['tag'], SessionEffect[]]>;
const started: Row = { START: ['starting', [on, { type: 'startCapture' }]] };
const ending: Row = {
  CAPTURE_FAILED: ['failed', [stop, off]],
  STOP: ['finalizing', [stop, { type: 'finalizeStt' }, off]],
  'DISK_ERROR ENOSPC': ['failed', [stop, full, off]],
  'DISK_ERROR EIO': ['failed', [stop, off]],
};
const endedRow: Row = {
  'CHANNEL_ENDED me': ['recording', [again('me')]],
  'CHANNEL_ENDED others': ['recording', [again('others')]],
};

// Everything a state reacts to. Whatever is not listed must change nothing.
const TABLE: Record<string, Row> = {
  idle: started,
  starting: {
    ...ending,
    CAPTURE_OK: ['recording', []],
    'CHANNEL_ENDED me': ['starting', [again('me')]],
    'CHANNEL_ENDED others': ['starting', [again('others')]],
    PAUSE: ['starting', [hold]],
    SUSPEND: ['starting', []],
  },
  'starting, pausing': {
    ...ending,
    CAPTURE_OK: ['paused', [hold]],
    'CHANNEL_ENDED me': ['starting', []],
    'CHANNEL_ENDED others': ['starting', []],
    'CHANNEL_RESTORED me': ['starting', [hold]],
    'CHANNEL_RESTORED others': ['starting', [hold]],
    RESUME: ['starting', [release]],
    SUSPEND: ['starting', []],
  },
  'starting, pausing, asleep': {
    ...ending,
    CAPTURE_OK: ['paused', [hold]],
    'CHANNEL_ENDED me': ['starting', []],
    'CHANNEL_ENDED others': ['starting', []],
    'CHANNEL_RESTORED me': ['starting', [hold]],
    'CHANNEL_RESTORED others': ['starting', [hold]],
    RESUME: ['starting', []],
    WAKE: ['starting', []],
  },
  'starting, asleep': {
    ...ending,
    CAPTURE_OK: ['recording', []],
    'CHANNEL_ENDED me': ['starting', [again('me')]],
    'CHANNEL_ENDED others': ['starting', [again('others')]],
    PAUSE: ['starting', [hold]],
    WAKE: ['starting', []],
  },
  recording: {
    ...ending,
    ...endedRow,
    PAUSE: ['paused', [hold]],
    SUSPEND: ['recording', [{ type: 'writeGapMarker', at: SLEEP }]],
  },
  'recording, asleep': { ...ending, PAUSE: ['paused', [hold]], WAKE: ['recording', both] },
  paused: {
    ...ending,
    RESUME: ['recording', [release]],
    'CHANNEL_RESTORED me': ['paused', [hold]],
    'CHANNEL_RESTORED others': ['paused', [hold]],
    'CHANNEL_ENDED me': ['paused', []],
    'CHANNEL_ENDED others': ['paused', []],
    SUSPEND: ['paused', []],
  },
  'paused, asleep': {
    ...ending,
    RESUME: ['paused', []],
    'CHANNEL_RESTORED me': ['paused', [hold]],
    'CHANNEL_RESTORED others': ['paused', [hold]],
    'CHANNEL_ENDED me': ['paused', []],
    'CHANNEL_ENDED others': ['paused', []],
    WAKE: ['paused', []],
  },
  finalizing: {
    ...started,
    STT_DONE: ['idle', []],
    STT_FAILED: ['failed', []],
    'DISK_ERROR ENOSPC': ['failed', [full]],
    'DISK_ERROR EIO': ['failed', []],
  },
  failed: started,
};

describe('the transition table', () => {
  const cells = Object.keys(STATES).flatMap((name) => EVENTS.map((e) => [name, key(e), e] as const));

  test.each(cells)('%s, %s', (name, k, e) => {
    const s = STATES[name] as TrackedState;
    const before = structuredClone(s);
    const { state, effects } = transition(s, e, { scheduledEnd: WAKE });
    const expected = TABLE[name]?.[k];
    if (expected) {
      expect([state.tag, effects]).toEqual(expected);
      expect(state).not.toBe(s);
    } else {
      expect(state).toBe(s);
      expect(effects).toEqual([]);
    }
    expect(s).toEqual(before); // never changed in place
  });

  test('illegal transitions change nothing', () => {
    let count = 0;
    for (const [name, k, e] of cells) {
      if (TABLE[name]?.[k]) continue;
      count++;
      expect(transition(STATES[name] as TrackedState, e, {})).toEqual({ state: STATES[name], effects: [] });
    }
    expect(count).toBeGreaterThan(50);
  });

  test('states without tracking, as types.ts has them, are accepted', () => {
    const recording: SessionState = { tag: 'recording', id: 's1', startedAt: AT, pausedMs: 0 };
    expect(transition(recording, ended('me'), {}).effects).toEqual([again('me')]);
    expect(transition({ tag: 'starting', id: 's1' }, OK, {}).state.tag).toBe('recording');
    expect(transition({ tag: 'paused', id: 's1', since: AT, pausedMs: 0 }, RESUME, {}).state.tag).toBe(
      'recording',
    );
    expect(transition(recording, STOP, {}).state).toMatchObject({ tag: 'finalizing', id: 's1' });
  });

  test('failed keeps the id and the reason', () => {
    const failed = (e: SessionEvent) => run([START, OK, e]).state;
    expect(failed({ type: 'DISK_ERROR', id: 's1', code: 'ENOSPC' })).toMatchObject({
      tag: 'failed',
      id: 's1',
      reason: 'ENOSPC',
    });
    expect(failed({ type: 'CAPTURE_FAILED', id: 's1', reason: 'x' })).toMatchObject({
      id: 's1',
      reason: 'x',
    });
    expect(run([START, OK, STOP, { type: 'STT_FAILED', id: 's1', reason: 'y' }]).state).toMatchObject({
      id: 's1',
      reason: 'y',
    });
  });

  test.each(['failed', 'finalizing'])('a %s session cannot be started again under its own id', (name) => {
    const s = STATES[name] as TrackedState;
    expect(transition(s, START, {}).state).toBe(s);
  });
});

describe('pause and stop', () => {
  const pauseAt = (t: string): SessionEvent => ({ type: 'PAUSE', at: `2026-11-24T${t}-03:00` });
  const resumeAt = (t: string): SessionEvent => ({ type: 'RESUME', at: `2026-11-24T${t}-03:00` });

  test('PAUSE then RESUME returns to recording', () => {
    const a = run([pauseAt('15:05:00')], STATES.recording);
    expect(a.state).toMatchObject({ tag: 'paused', since: '2026-11-24T15:05:00-03:00', pausedMs: 0 });
    const b = run([resumeAt('15:05:30')], a.state);
    expect(b.state).toMatchObject({ tag: 'recording', id: 's1', startedAt: AT, pausedMs: 30_000 });
    const c = run([pauseAt('15:06:00'), resumeAt('15:06:10')], b.state);
    expect(c.state).toMatchObject({ tag: 'recording', startedAt: AT, pausedMs: 40_000 });
  });

  test('a pause spanning SUSPEND and WAKE counts from PAUSE to RESUME', () => {
    const r = run([pauseAt('15:05:00'), SUSPEND, AWAKE, resumeAt('16:15:00')], STATES.recording);
    expect(r.state).toMatchObject({ tag: 'recording', startedAt: AT, pausedMs: 70 * 60_000 });
  });

  test('pausedMs is the same whatever zone the times are written in', () => {
    const r = run([pauseAt('15:05:00'), { type: 'RESUME', at: '2026-11-24T18:05:30Z' }], STATES.recording);
    expect(r.state).toMatchObject({ pausedMs: 30_000 });
  });

  test('a clock that went back never makes the paused time shrink', () => {
    const r = run(
      [pauseAt('15:05:00'), resumeAt('15:05:30'), pauseAt('15:06:00'), resumeAt('15:04:00')],
      STATES.recording,
    );
    expect(r.state).toMatchObject({ tag: 'recording', pausedMs: 30_000 });
    const unreadable = run([pauseAt('15:05:00'), { type: 'RESUME', at: 'later' }], STATES.recording);
    expect(unreadable.state).toMatchObject({ tag: 'recording', pausedMs: 0 });
  });

  test('RESUME without PAUSE changes nothing', () => {
    const s = STATES.recording as TrackedState;
    expect(transition(s, resumeAt('15:05:00'), {})).toEqual({ state: s, effects: [] });
    expect(transition(s, resumeAt('15:05:00'), {}).state).toBe(s);
  });

  test('STOP from paused goes to finalizing', () => {
    const r = transition(STATES.paused as TrackedState, STOP, {});
    expect(r.state).toMatchObject({ tag: 'finalizing', id: 's1' });
    expect(r.effects).toEqual([stop, { type: 'finalizeStt' }, off]);
  });

  test('STOP while starting stops the capture, and a late answer does not bring it back', () => {
    const r = run([START, STOP, OK, { type: 'CAPTURE_FAILED', id: 's1', reason: 'late' }]);
    expect(r.state).toMatchObject({ tag: 'finalizing' });
    expect(r.effects).toEqual([on, { type: 'startCapture' }, stop, { type: 'finalizeStt' }, off]);
  });

  test('a whole session ends idle with the indicator off', () => {
    const r = run([START, OK, PAUSE, RESUME, STOP, { type: 'STT_DONE', id: 's1' }]);
    expect(r.state).toEqual({ tag: 'idle' });
    expect(r.effects.filter((e) => e.type === 'indicator')).toEqual([on, off]);
  });
});

describe('sleep', () => {
  test('SUSPEND while recording emits writeGapMarker and WAKE emits reacquire for both channels', () => {
    const asleep = transition(STATES.recording as TrackedState, SUSPEND, {});
    expect(asleep.state).toMatchObject({ tag: 'recording', id: 's1', startedAt: AT });
    expect(asleep.effects).toEqual([{ type: 'writeGapMarker', at: SLEEP }]);
    const awake = transition(asleep.state, AWAKE, {});
    expect(awake.state).toMatchObject({ tag: 'recording', id: 's1', startedAt: AT });
    expect(awake.effects).toEqual([again('me'), again('others')]);
  });

  test('two SUSPENDs in a row write one gap marker, two WAKEs reacquire once', () => {
    const r = run([SUSPEND, SUSPEND, AWAKE, AWAKE], STATES.recording);
    expect(r.effects).toEqual([{ type: 'writeGapMarker', at: SLEEP }, ...both]);
  });

  test('tracks that end during sleep use up no attempts', () => {
    const r = run([SUSPEND, ended('me'), ended('others'), AWAKE, ended('me')], STATES.recording);
    expect(r.effects.slice(1)).toEqual([...both, again('me', 2)]);
  });

  test('waking while paused does not open the microphone, resuming does', () => {
    const r = run([PAUSE, SUSPEND, AWAKE], STATES.recording);
    expect(r.effects).toEqual([{ type: 'pauseCapture' }]);
    const resumed = transition(r.state, RESUME, {});
    expect(resumed.effects).toEqual([{ type: 'resumeCapture' }, ...both]);
    expect(transition(resumed.state, PAUSE, {}).state.tag).toBe('paused');
    const back = run([restored('me'), restored('others'), PAUSE, RESUME], resumed.state);
    expect(back.effects).toEqual([hold, release]);
  });

  test('sleep during start reacquires on WAKE when the capture came up meanwhile', () => {
    expect(run([START, SUSPEND, OK, AWAKE]).effects.slice(2)).toEqual(both);
    expect(run([START, SUSPEND, AWAKE, OK]).effects.slice(2)).toEqual([]);
  });

  test('WAKE gives a lost channel a fresh set of attempts', () => {
    const lost = run(
      [1, 2, 3, 4].map(() => ended('me')),
      STATES.recording,
    ).state;
    const r = run([SUSPEND, AWAKE, ended('me')], lost);
    expect(r.effects.slice(1)).toEqual([...both, again('me', 2)]);
  });
});

describe('channels', () => {
  test('CHANNEL_ENDED reacquires three times, then warns channelLost and keeps the other channel', () => {
    const r = run(
      [1, 2, 3, 4].map(() => ended('others')),
      STATES.recording,
    );
    expect(r.effects).toEqual([
      again('others', 1),
      again('others', 2),
      again('others', 3),
      { type: 'warn', code: 'channelLost' },
    ]);
    expect(r.state).toMatchObject({ tag: 'recording', id: 's1' });
    // Warned once, and the other channel still has its own three attempts.
    const more = run([ended('others'), ended('me')], r.state);
    expect(more.effects).toEqual([again('me', 1)]);
    expect(more.state.tag).toBe('recording');
  });

  test('CHANNEL_RESTORED resets the count of that channel only', () => {
    const r = run(
      [ended('me'), ended('me'), ended('others'), restored('me'), ended('me'), ended('others')],
      STATES.recording,
    );
    expect(r.effects).toEqual([
      again('me', 1),
      again('me', 2),
      again('others', 1),
      again('me', 1),
      again('others', 2),
    ]);
  });

  test('a channel that ends while paused is reacquired on RESUME, unless it came back', () => {
    const r = run([ended('me'), ended('others'), restored('others'), RESUME], STATES.paused);
    expect(r.effects).toEqual([hold, { type: 'resumeCapture' }, again('me')]);
  });

  test('a channel that keeps flapping gets ten reacquires in a session, then one warning', () => {
    const pairs = Array.from({ length: 50 }, () => [ended('me'), restored('me')]).flat();
    const r = run(pairs, STATES.recording);
    expect(r.effects.filter((e) => e.type === 'reacquire')).toHaveLength(10);
    expect(r.effects.filter((e) => e.type === 'warn')).toEqual([{ type: 'warn', code: 'channelLost' }]);
    expect(r.effects.at(-1)).toEqual({ type: 'warn', code: 'channelLost' });
    expect(r.state.tag).toBe('recording');
    // The other channel has its own ten.
    expect(run([ended('others')], r.state).effects).toEqual([again('others')]);
  });

  test('exactly ten, and waking does not need the allowance', () => {
    const pairs = (n: number) => Array.from({ length: n }, () => [ended('me'), restored('me')]).flat();
    expect(run(pairs(10), STATES.recording).effects).toHaveLength(10);
    expect(run(pairs(11), STATES.recording).effects).toHaveLength(11);
    const spent = run(pairs(11), STATES.recording).state;
    expect(run([SUSPEND, AWAKE, ended('me')], spent).effects.slice(1)).toEqual(both);
  });

  test('after ten reacquires the warning comes once per recording, not at every WAKE', () => {
    const pairs = (n: number) => Array.from({ length: n }, () => [ended('me'), restored('me')]).flat();
    const warnings = (events: SessionEvent[]) =>
      run(events, STATES.recording).effects.filter((e) => e.type === 'warn').length;
    const night = [SUSPEND, AWAKE, ended('me'), restored('me'), ended('me')];
    expect(warnings([...pairs(10), ...night, ...night, ...night])).toBe(1);
    expect(warnings([...pairs(11), ...night, ...night, ...night])).toBe(1);
    expect(warnings([...pairs(11), PAUSE, ...night, RESUME, ended('me')])).toBe(1);
    // The other channel still gets its own.
    const four = [1, 2, 3, 4].map(() => ended('others'));
    expect(warnings([...pairs(11), ...night, ...four])).toBe(2);
  });
});

describe('pausing is a promise', () => {
  // Plays the effects against a pretend shell and fails if audio could flow after a pause was accepted.
  const opens = (effects: SessionEffect[]) =>
    effects.filter((e) => e.type === 'reacquire' || e.type === 'resumeCapture' || e.type === 'startCapture');

  test.each([
    ['ended, paused, restored', [ended('me'), PAUSE, restored('me')]],
    ['paused, ended, restored', [PAUSE, ended('me'), restored('me')]],
    ['asleep, paused, awake', [SUSPEND, PAUSE, AWAKE]],
    ['asleep, paused, resumed', [SUSPEND, PAUSE, RESUME]],
    ['paused, asleep, resumed, paused, awake', [PAUSE, SUSPEND, RESUME, PAUSE, AWAKE]],
    ['ended, asleep, paused, awake, restored', [ended('me'), SUSPEND, PAUSE, AWAKE, restored('me')]],
  ])('nothing is opened after PAUSE: %s', (_name, events) => {
    const at = events.indexOf(PAUSE);
    const before = run(events.slice(0, at), STATES.recording);
    const after = run(events.slice(at), before.state);
    expect(after.state.tag).toBe('paused');
    expect(after.effects[0]).toEqual(hold);
    expect(opens(after.effects)).toEqual([]);
  });

  test('in every state reachable in five events, a paused session opens nothing', () => {
    const seen = new Set<string>();
    let layer: TrackedState[] = [{ tag: 'idle' }];
    let checked = 0;
    for (let depth = 0; depth < 5; depth++) {
      const next: TrackedState[] = [];
      for (const s of layer)
        for (const e of [START, ...EVENTS]) {
          const r = transition(s, e, {});
          if (toRecordingStatus(r.state).state === 'paused') {
            checked++;
            expect(opens(r.effects), `${s.tag} ${key(e)}`).toEqual([]);
          }
          const id = JSON.stringify(r.state);
          if (!seen.has(id)) {
            seen.add(id);
            next.push(r.state);
          }
        }
      layer = next;
    }
    expect(checked).toBeGreaterThan(100);
  });

  test('STOP after an early PAUSE shows as stopping', () => {
    expect(toRecordingStatus(run([START, PAUSE, STOP]).state).state).toBe('stopping');
  });

  test('a stream that comes up after PAUSE is held', () => {
    const r = run([ended('me'), PAUSE, restored('me')], STATES.recording);
    expect(r.effects).toEqual([again('me'), hold, hold]);
    expect(run([RESUME], r.state).effects).toEqual([release]); // it is there, only held
  });

  test('a reacquire that PAUSE cancelled is made again on RESUME', () => {
    const r = run([ended('me'), ended('me'), PAUSE, RESUME], STATES.recording);
    expect(r.effects).toEqual([again('me', 1), again('me', 2), hold, release, again('me', 2)]);
    // and it still counts towards the three
    expect(run([ended('me'), ended('me')], r.state).effects).toEqual([
      again('me', 3),
      { type: 'warn', code: 'channelLost' },
    ]);
  });

  test('PAUSE while starting is kept: CAPTURE_OK goes to paused, and RESUME records', () => {
    const r = run([START, PAUSE, OK]);
    expect(r.state).toMatchObject({ tag: 'paused', id: 's1', since: AT, pausedMs: 0 });
    expect(r.effects).toEqual([on, { type: 'startCapture' }, hold, hold]);
    const resumed = run([{ type: 'RESUME', at: '2026-11-24T15:00:20-03:00' }], r.state);
    expect(resumed.state).toMatchObject({ tag: 'recording', startedAt: AT, pausedMs: 20_000 });
    expect(resumed.effects).toEqual([release]);
  });

  test('PAUSE and RESUME before the capture is up leave a plain start', () => {
    const r = run([START, PAUSE, RESUME, OK]);
    expect(r.state).toMatchObject({ tag: 'recording', pausedMs: 0 });
  });

  test('a reacquire cancelled by PAUSE while starting is made again on RESUME', () => {
    expect(run([START, ended('me'), PAUSE, RESUME]).effects.slice(2)).toEqual([
      again('me'),
      hold,
      release,
      again('me'),
    ]);
    expect(run([START, ended('me'), PAUSE, OK, RESUME]).effects.slice(2)).toEqual([
      again('me'),
      hold,
      hold,
      release,
      again('me'),
    ]);
  });

  test('PAUSE while asleep is accepted, and WAKE opens nothing', () => {
    const r = run([SUSPEND, PAUSE, AWAKE], STATES.recording);
    expect(r.state.tag).toBe('paused');
    expect(r.effects).toEqual([{ type: 'writeGapMarker', at: SLEEP }, hold]);
    expect(run([RESUME], r.state).effects).toEqual([release, ...both]);
  });

  test('RESUME while asleep waits for WAKE, and the pause counts until then', () => {
    const paused = run([PAUSE, SUSPEND, RESUME, RESUME], STATES.recording);
    expect(paused.state.tag).toBe('paused');
    expect(paused.effects).toEqual([hold]);
    const awake = run([AWAKE], paused.state);
    expect(awake.state).toMatchObject({ tag: 'recording', pausedMs: 70 * 60_000 });
    expect(awake.effects).toEqual([release, ...both]);
  });

  test('PAUSE takes back a RESUME that was waiting for WAKE', () => {
    const r = run([PAUSE, SUSPEND, RESUME, PAUSE, AWAKE], STATES.recording);
    expect(r.state.tag).toBe('paused');
    expect(r.effects).toEqual([hold]);
    const s = run([START, PAUSE, SUSPEND, RESUME, PAUSE, AWAKE, OK]);
    expect(s.state.tag).toBe('paused');
  });

  test('RESUME while starting and asleep waits for WAKE too', () => {
    const r = run([START, PAUSE, SUSPEND, RESUME]);
    expect(r.state.tag).toBe('starting');
    expect(r.effects.slice(2)).toEqual([hold]);
    expect(run([AWAKE], r.state).effects).toEqual([release]);
    expect(run([AWAKE, OK], r.state).state.tag).toBe('recording');
    const up = run([OK], r.state); // came up before WAKE
    expect(up.state.tag).toBe('paused');
    expect(run([AWAKE], up.state).effects).toEqual([release, ...both]);
  });

  test('a channel given up before the pause stays given up', () => {
    const lost = run(
      [1, 2, 3, 4].map(() => ended('me')),
      STATES.recording,
    ).state;
    expect(run([PAUSE, ended('me'), RESUME], lost).effects).toEqual([hold, release]);
  });
});

describe('events carry the session they are about', () => {
  const other: SessionEvent[] = [
    { type: 'CAPTURE_OK', id: 's9' },
    { type: 'CAPTURE_FAILED', id: 's9', reason: 'x' },
    { type: 'CHANNEL_ENDED', id: 's9', channel: 'me' },
    { type: 'CHANNEL_RESTORED', id: 's9', channel: 'me' },
    { type: 'DISK_ERROR', id: 's9', code: 'ENOSPC' },
    { type: 'STT_DONE', id: 's9' },
    { type: 'STT_FAILED', id: 's9', reason: 'x' },
  ];
  const cells = Object.keys(STATES).flatMap((name) => other.map((e) => [name, e.type, e] as const));

  test.each(cells)('%s ignores %s of another session', (name, _type, e) => {
    const s = STATES[name] as TrackedState;
    const r = transition(s, e, {});
    expect(r.state).toBe(s);
    expect(r.effects).toEqual([]);
  });

  test('START during finalizing begins a new session, and the old one ends on its own', () => {
    const r = run([{ type: 'START', id: 's2', title: 'Other', at: WAKE }], STATES.finalizing);
    expect(r.state).toMatchObject({ tag: 'starting', id: 's2' });
    expect(r.effects).toEqual([on, { type: 'startCapture' }]);
    const late = run(
      [
        { type: 'STT_DONE', id: 's1' },
        { type: 'DISK_ERROR', id: 's1', code: 'EIO' },
      ],
      r.state,
    );
    expect(late.state).toBe(r.state);
    expect(late.effects).toEqual([]);
    expect(run([{ type: 'CAPTURE_OK', id: 's2' }], late.state).state).toMatchObject({
      tag: 'recording',
      id: 's2',
      startedAt: WAKE,
    });
  });

  test('a late CAPTURE_OK of the session before does not start the new one', () => {
    const r = run([START, STOP, { type: 'START', id: 's2', title: 'Other', at: WAKE }, OK]);
    expect(r.state).toMatchObject({ tag: 'starting', id: 's2' });
  });
});

describe('disk', () => {
  test('DISK_ERROR goes to failed and never emits a delete', () => {
    for (const name of ['starting', 'recording', 'recording, asleep', 'paused', 'finalizing']) {
      const r = transition(
        STATES[name] as TrackedState,
        { type: 'DISK_ERROR', id: 's1', code: 'ENOSPC' },
        {},
      );
      expect(r.state).toMatchObject({ tag: 'failed', id: 's1', reason: 'ENOSPC' });
    }
    const allowed = new Set([
      'startCapture',
      'stopCapture',
      'pauseCapture',
      'resumeCapture',
      'finalizeStt',
      'reacquire',
      'writeGapMarker',
      'warn',
      'indicator',
    ]);
    for (const s of Object.values(STATES))
      for (const e of EVENTS)
        for (const effect of transition(s, e, {}).effects) expect(allowed).toContain(effect.type);
  });

  test.each(['ENOSPC', 'EDQUOT'])('%s warns diskFull', (code) => {
    expect(
      transition(STATES.recording as TrackedState, { type: 'DISK_ERROR', id: 's1', code }, {}).effects,
    ).toContainEqual(full);
  });
});

describe('what the tray sees', () => {
  test.each([
    ['idle', { state: 'idle' }],
    ['starting', { state: 'recording', sessionId: 's1', startedAt: AT, title: 'Standup' }],
    ['recording', { state: 'recording', sessionId: 's1', startedAt: AT, title: 'Standup' }],
    ['recording, asleep', { state: 'recording', sessionId: 's1', startedAt: AT, title: 'Standup' }],
    ['starting, pausing', { state: 'paused', sessionId: 's1', startedAt: AT, title: 'Standup' }],
    ['paused', { state: 'paused', sessionId: 's1', startedAt: AT, title: 'Standup' }],
    ['finalizing', { state: 'stopping', sessionId: 's1', startedAt: AT, title: 'Standup' }],
    ['failed', { state: 'idle' }],
  ] as const)('%s', (name, status) => {
    expect(toRecordingStatus(STATES[name] as TrackedState)).toStrictEqual(status);
  });

  test('a state without tracking shows what it has', () => {
    expect(toRecordingStatus({ tag: 'recording', id: 's1', startedAt: AT, pausedMs: 0 })).toStrictEqual({
      state: 'recording',
      sessionId: 's1',
      startedAt: AT,
    });
    expect(toRecordingStatus({ tag: 'finalizing', id: 's1' })).toStrictEqual({
      state: 'stopping',
      sessionId: 's1',
    });
  });
});

describe('silence', () => {
  const recording = STATES.recording as TrackedState;
  function levels(t: SilenceTracker, from: number, to: number, me: number, others: number) {
    for (let at = from; at <= to; at++) {
      t.push('me', me, at);
      t.push('others', others, at);
    }
    return t;
  }

  test('warns noOtherSide when Others is silent 20 s while Me is active', () => {
    const t = levels(new SilenceTracker(), 0, 19, 0.05, 0);
    expect(checkSilence(recording, t, {}).effects).toEqual([]);
    levels(t, 20, 20, 0.05, 0);
    const first = checkSilence(recording, t, {});
    expect(first.effects).toEqual([{ type: 'warn', code: 'noOtherSide' }]);
    expect(first.state).toMatchObject({ tag: 'recording', id: 's1' });

    levels(t, 21, 60, 0.05, 0);
    const second = checkSilence(first.state, t, {});
    expect(second.effects).toEqual([]); // once per loss

    levels(t, 61, 61, 0.05, 0.05);
    const heard = checkSilence(second.state, t, {});
    levels(t, 62, 82, 0.05, 0);
    expect(checkSilence(heard.state, t, {}).effects).toHaveLength(1);
  });

  // Before, only after the scheduled end of a meeting of the calendar, and by how loud both sides were. Now by
  // who speaks, as the transcription heard it, at any time and for any recording.
  test('suggests stop once nobody has spoken for 60 s, whatever the recording and whenever', () => {
    const t = new SilenceTracker();
    const at = (speechQuietSec?: number) => checkSilence(recording, t, { speechQuietSec }).suggestStop;
    expect(at(59.9)).toBe(false);
    expect(at(60)).toBe(true);
    expect(at(600)).toBe(true);
    expect(at(0)).toBe(false);
  });

  test('how loud the room is does not count: a noisy room in which nobody speaks is suggested, a quiet voice is not', () => {
    const noisy = levels(new SilenceTracker(), 0, 300, 0.05, 0.05);
    expect(checkSilence(recording, noisy, { speechQuietSec: 90 }).suggestStop).toBe(true);
    const still = levels(new SilenceTracker(), 0, 300, 0, 0);
    expect(checkSilence(recording, still, { speechQuietSec: 5 }).suggestStop).toBe(false);
  });

  test('nothing is suggested while it is not known who speaks (no model, a transcription that is behind)', () => {
    const still = levels(new SilenceTracker(), 0, 300, 0, 0);
    expect(checkSilence(recording, still, {}).suggestStop).toBe(false);
    expect(checkSilence(recording, still, { speechQuietSec: undefined }).suggestStop).toBe(false);
  });

  test("the owner's time is the one that counts", () => {
    const t = new SilenceTracker();
    const at = (speechQuietSec: number, stopAfterSilenceSec: number) =>
      checkSilence(recording, t, { speechQuietSec, stopAfterSilenceSec }).suggestStop;
    expect(at(60, 120)).toBe(false);
    expect(at(120, 120)).toBe(true);
    expect(at(30, 30)).toBe(true);
  });

  test('suggests stop also after the other side was warned about', () => {
    const t = levels(new SilenceTracker(), 0, 20, 0.05, 0);
    const warned = checkSilence(recording, t, {});
    expect(warned.effects).toHaveLength(1);
    expect(checkSilence(warned.state, t, { speechQuietSec: 300 }).suggestStop).toBe(true);
    expect(checkSilence(warned.state, t, { speechQuietSec: 10 }).suggestStop).toBe(false);
  });

  test.each(['idle', 'starting', 'recording, asleep', 'paused', 'finalizing', 'failed'])(
    'says nothing while %s',
    (name) => {
      const s = STATES[name] as TrackedState;
      const t = levels(new SilenceTracker(), 0, 300, 0.05, 0);
      expect(checkSilence(s, t, { speechQuietSec: 3600 })).toEqual({
        state: s,
        effects: [],
        suggestStop: false,
      });
    },
  );
});

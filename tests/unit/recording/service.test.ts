import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { CaptureFailed } from '../../../src/core/recording/captureProtocol.ts';
import { DiskWriteError } from '../../../src/core/recording/disk.ts';
import { appendGaps, readGaps } from '../../../src/core/recording/gaps.ts';
import { CHANNEL_FILES } from '../../../src/core/recording/manifest.ts';
import { PcmSink } from '../../../src/core/recording/pcmSink.ts';
import type { StartRequest, StartResult } from '../../../src/core/recording/service.ts';
import {
  createSessionDir,
  findHeldSessions,
  findUnfinishedSessions,
  holdSession,
  markSession,
} from '../../../src/core/recording/sessionDir.ts';
import type { Channel, RuleDecision } from '../../../src/shared/types.ts';
import {
  CHANNELS,
  decision,
  type FakeSink,
  REQUEST,
  type Session,
  sampleAt,
  settled,
  World,
} from './fakes.ts';

vi.setConfig({ testTimeout: 120_000 });

const SEC = 16_000;

async function recording(over: ConstructorParameters<typeof World>[0] = {}): Promise<World> {
  const w = new World(over);
  expect(await w.service.start(REQUEST)).toEqual({ ok: true, sessionId: 's1' });
  await settled();
  return w;
}

const pcm = (s: Session, c: Channel) => s.sinks[c]?.all() ?? new Int16Array();
const counts = (s: Session) => CHANNELS.map((c) => s.sinks[c]?.samplesWritten());
const endings = (w: World) => w.events.flatMap((e) => (e.type === 'ended' ? [e] : []));
const kinds = (w: World) =>
  w.events.flatMap((e) =>
    e.type === 'gap' && e.mark.channel === 'both'
      ? [`${e.mark.reason}${e.mark.end === undefined ? '' : ' over'} ${e.mark.offset}`]
      : [],
  );
// The gaps of a session as they would be read back.
const gapsOf = (s: Session) => [...new Map(s.gaps.map((g) => [g.gap, g])).values()];

// Where a channel holds audio, as [from, to) in samples; everything else must be silence.
function audio(s: Session, c: Channel, serial = 0): [number, number][] {
  const ranges: [number, number][] = [];
  for (const [i, x] of pcm(s, c).entries()) {
    if (x === 0) continue;
    if (x !== sampleAt(serial, c, i)) throw new Error(`${c} holds ${x} at ${i}`);
    const last = ranges.at(-1);
    if (last?.[1] === i) last[1] = i + 1;
    else ranges.push([i, i + 1]);
  }
  return ranges;
}

describe('a whole recording', () => {
  test('writes both channels and finalizes on stop', async () => {
    const w = await recording();
    expect(w.service.status().suggestStop).toBe(false);
    await w.record(3000);
    expect(w.service.status()).toMatchObject({
      state: 'recording',
      sessionId: 's1',
      title: 'Planning',
      recordedMs: 3000,
      indicator: true,
      suggestStop: false,
      refusedSamples: 0,
    });
    expect(w.service.stop()).toBe(true);
    expect(w.service.status().state).toBe('stopping');
    await w.quiet();
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, 3 * SEC]]);
    expect(w.openSinks()).toBe(0);
    expect(w.captures()).toBe(0);
    expect(w.indicator).toBe(false);
    expect(w.last.marks).toEqual([{ finished: true }]);
    expect(w.stt.map((s) => s.meta)).toEqual([
      {
        sessionId: 's1',
        dir: '/audio/s1',
        startedAt: '2026-11-24T15:00:00-03:00',
        title: 'Planning',
        source: 'calendar',
        eventId: 'e1',
        finished: true,
        transcribed: false,
      },
    ]);
    w.stt[0]?.answer.resolve();
    await settled();
    expect(w.last.marks).toEqual([{ finished: true }, { transcribed: true }]);
    expect(w.service.status()).toMatchObject({ state: 'idle', recordedMs: 0 });
    expect(endings(w)).toMatchObject([{ meta: { finished: true, transcribed: true } }]);
    expect(w.service.openSessions()).toEqual([]);
    expect(w.timers()).toBe(0);
    expect(w.warnings).toEqual([]);
  });

  test('the session, the files and the indicator come before the capture', async () => {
    const w = new World({ createSource: () => fail() });
    const fail = (): never => {
      expect(w.indicator).toBe(true);
      expect(w.openSinks()).toBe(2);
      throw new Error('no window');
    };
    expect(await w.service.start(REQUEST)).toMatchObject({
      ok: false,
      reason: 'failed',
      detail: 'source-failed',
    });
    expect(w.indicator).toBe(false);
    expect(w.openSinks()).toBe(0);
  });

  test('audio reaches the disk about a second after it was captured, both channels equally', async () => {
    const w = await recording();
    for (let i = 0; i < 60; i++) {
      await w.record(100);
      const [me, others] = counts(w.last);
      expect(me).toBe(others);
      expect((i + 1) * 1600 - (me ?? 0)).toBeLessThan(SEC);
    }
    expect(CHANNELS.map((c) => w.last.sinks[c]?.parts.length)).toEqual([6, 6]); // not one write a chunk
  });

  test('with a real disk', async () => {
    const root = mkdtempSync(join(tmpdir(), 'anotacai-service-'));
    const w = new World({
      openSink: (dir, c) => new PcmSink(join(dir, CHANNEL_FILES[c])),
      sessions: {
        create: (meta) => createSessionDir(root, meta),
        mark: markSession,
        gaps: appendGaps,
        hold: holdSession,
      },
    });
    await w.service.start(REQUEST);
    await settled();
    await w.record(1500);
    expect(findUnfinishedSessions(root)).toHaveLength(1);
    await w.stop();
    await settled();
    const dir = join(root, 's1');
    expect(readdirSync(dir).sort()).toEqual(['me.pcm', 'others.pcm', 'session.json']);
    for (const c of CHANNELS) {
      const bytes = readFileSync(join(dir, CHANNEL_FILES[c]));
      expect(bytes.length).toBe(1.5 * SEC * 2);
      for (let i = 0; i < 1.5 * SEC; i += 97) expect(bytes.readInt16LE(i * 2)).toBe(sampleAt(0, c, i));
    }
    expect(findUnfinishedSessions(root)).toEqual([]);
    w.stt[0]?.answer.resolve();
    await settled();
    expect(JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))).toMatchObject({
      finished: true,
      transcribed: true,
      samples: { me: 1.5 * SEC, others: 1.5 * SEC },
    });
  });

  test('with a real disk, a pause and a rule that comes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'anotacai-service-'));
    const w = new World({
      openSink: (dir, c) => new PcmSink(join(dir, CHANNEL_FILES[c])),
      sessions: {
        create: (meta) => createSessionDir(root, meta),
        mark: markSession,
        gaps: appendGaps,
        hold: holdSession,
      },
    });
    await w.service.start(REQUEST);
    await settled();
    await w.record(1000);
    w.service.pause();
    await w.pass(5000);
    const dir = join(root, 's1');
    expect(readGaps(dir)).toMatchObject([{ channel: 'both', reason: 'pause', offset: SEC }]);
    w.service.resume();
    w.decision = decision('never');
    w.service.rulesChanged();
    await w.quiet();
    expect(readGaps(dir)).toMatchObject([{ reason: 'pause', realMs: 5000, written: 0 }]);
    expect(findUnfinishedSessions(root)).toEqual([]);
    expect(findHeldSessions(root)).toMatchObject([{ sessionId: 's1', finished: true, transcribed: false }]);
    expect(readFileSync(join(dir, CHANNEL_FILES.me)).length).toBe(2 * SEC);
    expect(w.stt).toEqual([]);
  });

  test('the time the capture takes to come up is silence at the start', async () => {
    const w = new World();
    w.startAnswers = 'wait';
    await w.service.start(REQUEST);
    await w.pass(700);
    w.source.startOk();
    await settled();
    await w.record(1000);
    await w.stop();
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[700 * 16, 1700 * 16]]);
  });

  test('listeners hear about changes and can leave; one that throws does no harm', async () => {
    const w = new World();
    const states: string[] = [];
    w.service.on(() => {
      throw new Error('listener');
    });
    const off = w.service.on((e) => {
      if (e.type === 'change') states.push(e.status.state);
    });
    await w.service.start(REQUEST);
    await settled();
    w.service.pause();
    w.service.resume();
    off();
    await w.stop();
    expect(states.filter((s, i) => s !== states[i - 1])).toEqual([
      'idle',
      'recording',
      'paused',
      'recording',
    ]);
  });
});

describe('rules', () => {
  test('a never-record decision refuses start, whatever asks for it', async () => {
    const w = new World();
    w.decision = decision('never');
    for (const ask of [w.service.start, w.service.autoStart])
      expect(await ask(REQUEST)).toEqual({ ok: false, reason: 'never-record' });
    expect(w.sessions).toEqual([]);
    expect(w.sources).toEqual([]);
    expect(w.indicatorLog).toEqual([]);
  });

  test('the decision is asked for with the request', async () => {
    const asked: StartRequest[] = [];
    const w = new World({
      decide: (r) => {
        asked.push(r);
        return decision('never');
      },
    });
    await w.service.start(REQUEST);
    expect(asked).toEqual([REQUEST]);
  });

  test('rules that cannot be read refuse', async () => {
    const w = new World();
    w.decideThrows = true;
    expect(await w.service.start(REQUEST)).toEqual({ ok: false, reason: 'rules-unknown' });
    expect(w.sessions).toEqual([]);
  });

  test('an unknown decision refuses', async () => {
    const w = new World();
    w.decision = {} as never;
    expect(await w.service.start(REQUEST)).toEqual({ ok: false, reason: 'rules-unknown' });
  });

  test('autoStart needs an auto-record rule, start does not', async () => {
    const w = new World();
    expect(await w.service.autoStart(REQUEST)).toEqual({ ok: false, reason: 'not-auto' });
    w.decision = decision('auto');
    expect(await w.service.autoStart(REQUEST)).toEqual({ ok: true, sessionId: 's1' });
    await w.stop();
    expect(await w.service.start(REQUEST)).toMatchObject({ ok: true });
  });

  test('a rule that comes to cover a running recording stops it and keeps the audio', async () => {
    const w = await recording();
    await w.record(1000);
    w.service.rulesChanged();
    expect(w.service.status().state).toBe('recording');
    w.decideThrows = true;
    w.service.rulesChanged();
    expect(w.service.status().state).toBe('recording');
    w.decideThrows = false;
    w.decision = decision('never');
    w.service.rulesChanged();
    expect(w.service.status().state).toBe('stopping');
    await settled();
    expect(w.captures()).toBe(0);
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, SEC]]);
  });

  test('resume under rules that cannot be read is refused and stays paused', async () => {
    const w = await recording();
    w.service.pause();
    w.decideThrows = true;
    expect(w.service.resume()).toEqual({ ok: false, reason: 'rules-unknown' });
    expect(w.service.status().state).toBe('paused');
    expect(w.source.held).toBe(true);
    w.decideThrows = false;
    expect(w.service.resume()).toEqual({ ok: true });
    expect(w.service.resume()).toEqual({ ok: false, reason: 'not-paused' });
  });

  test('resume under a never-record rule is refused, and the recording ends and is held', async () => {
    const w = await recording();
    await w.record(1000);
    w.service.pause();
    w.decision = decision('never');
    expect(w.service.resume()).toEqual({ ok: false, reason: 'never-record' });
    expect(w.source.calls).not.toContain('resume');
    await settled();
    expect(w.captures()).toBe(0);
    expect(w.last.held).toBe(true);
    expect(w.stt).toEqual([]);
  });

  test('a rule that comes in a sleep ends a paused recording at the wake', async () => {
    const w = await recording();
    w.service.suspend();
    w.service.pause();
    w.decision = decision('never');
    w.service.wake();
    expect(w.service.status().state).toBe('stopping');
    expect(w.source.calls).not.toContain('resume');
  });

  test('a rule that comes while the folder is tried again refuses', async () => {
    const w = new World();
    w.fail('create', 'EBUSY');
    const result = w.service.start(REQUEST);
    w.decision = decision('never');
    await w.pass(10_000);
    expect(await result).toEqual({ ok: false, reason: 'never-record' });
    expect(w.sources).toEqual([]);
  });
});

describe('one capture at a time', () => {
  test('start while recording, paused or starting is refused', async () => {
    const w = new World();
    w.startAnswers = 'wait';
    await w.service.start(REQUEST);
    const refused = { ok: false, reason: 'already-recording' };
    expect(await w.service.start(REQUEST)).toEqual(refused);
    w.source.startOk();
    await settled();
    expect(await w.service.start(REQUEST)).toEqual(refused);
    w.service.pause();
    expect(await w.service.autoStart(REQUEST)).toMatchObject({ ok: false });
    expect(w.sources).toHaveLength(1);
    expect(w.sessions).toHaveLength(1);
  });

  test('two starts at once make one session', async () => {
    const w = new World();
    const results = await Promise.all([w.service.start(REQUEST), w.service.start(REQUEST)]);
    expect(results).toEqual([
      { ok: true, sessionId: 's1' },
      { ok: false, reason: 'already-recording' },
    ]);
  });

  test('two starts while the folder is tried again make one session', async () => {
    const w = new World();
    w.fail('create', 'EBUSY');
    const first = w.service.start(REQUEST);
    expect(w.service.status()).toMatchObject({ state: 'idle', preparing: true });
    expect(await w.service.start(REQUEST)).toEqual({ ok: false, reason: 'already-recording' });
    await w.pass(1000);
    expect(await first).toMatchObject({ ok: true });
    expect(w.sessions).toHaveLength(1);
  });

  test('a start from a listener does not begin a second one', async () => {
    const w = new World();
    const results: Promise<StartResult>[] = [];
    w.service.on((e) => {
      if (e.type === 'change' && results.length < 5) results.push(w.service.start(REQUEST));
    });
    await w.service.start(REQUEST);
    await settled();
    expect(w.mostCaptures).toBe(1);
    expect(w.sources).toHaveLength(1);
    expect((await Promise.all(results)).filter((r) => r.ok).length).toBeLessThanOrEqual(1);
  });

  test('starting while another session finalizes works', async () => {
    const w = await recording();
    await w.record(1000);
    await w.stop();
    expect(await w.service.start({ title: 'Next', source: 'adhoc' })).toEqual({ ok: true, sessionId: 's2' });
    await settled();
    await w.record(1000);
    expect(w.service.openSessions().sort()).toEqual(['s1', 's2']);
    w.stt[0]?.answer.resolve();
    await settled();
    expect(w.service.status()).toMatchObject({ state: 'recording', sessionId: 's2' });
    expect(w.sessions[0]?.marks).toEqual([{ finished: true }, { transcribed: true }]);
    expect(w.service.openSessions()).toEqual(['s2']);
    await w.stop();
    await settled();
    for (const c of CHANNELS) {
      expect(audio(w.sessions[0] as Session, c, 0)).toEqual([[0, SEC]]);
      expect(audio(w.sessions[1] as Session, c, 1)).toEqual([[0, SEC]]);
    }
    expect(w.mostCaptures).toBe(1);
  });

  test('an earlier session whose transcription fails leaves the new recording alone', async () => {
    const w = await recording();
    await w.stop();
    await settled();
    await w.service.start(REQUEST);
    await settled();
    w.stt[0]?.answer.reject(new Error('model'));
    await settled();
    expect(w.service.status().state).toBe('recording');
    expect(w.sessions[0]?.marks).toEqual([{ finished: true }]);
  });

  test('a capture that does not stop keeps the indicator on and holds up the next one', async () => {
    const w = await recording();
    w.stopAnswers = 'fail';
    await w.stop();
    await settled();
    expect(w.indicator).toBe(true);
    expect(await w.service.start(REQUEST)).toMatchObject({ ok: true });
    await w.pass(2500);
    expect(w.sources).toHaveLength(1);
    expect(w.service.status()).toMatchObject({ state: 'recording', indicator: true });
    w.stopAnswers = 'ok';
    await w.pass(1500);
    expect(w.sources).toHaveLength(2);
    expect(w.mostCaptures).toBe(1);
    expect(w.indicator).toBe(true);
    await w.stop();
    await settled();
    expect(w.indicator).toBe(false);
  });

  test('when it never stops, the next start fails, the owner is told and the indicator stays', async () => {
    const w = await recording();
    w.stopAnswers = 'never';
    await w.stop();
    await w.service.start(REQUEST);
    await w.pass(60_000);
    expect(w.service.status()).toMatchObject({ state: 'idle', indicator: true });
    expect(w.service.status().failure).toBe('capture-stuck');
    expect(w.sources).toHaveLength(1);
    expect(w.warnings).toEqual([{ code: 'captureStuck', sessionId: 's1' }]);
    expect(w.openSinks()).toBe(0);
    w.stopAnswers = 'ok';
    await w.pass(20_000);
    expect(w.indicator).toBe(false);
    expect(await w.service.start(REQUEST)).toMatchObject({ ok: true });
  });
});

describe('start and stop', () => {
  test('a capture that cannot start fails the session and keeps its folder', async () => {
    const w = new World();
    w.startAnswers = 'fail';
    await w.service.start(REQUEST);
    await settled();
    expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'capture-failed', indicator: false });
    expect(w.source.calls).toEqual(['start', 'stop']);
    expect(w.openSinks()).toBe(0);
    expect(w.last.marks).toEqual([]);
    expect(w.stt).toEqual([]);
    expect(endings(w)).toMatchObject([{ failure: 'capture-failed' }]);
    expect(w.timers()).toBe(0);
  });

  test('stop cancels a start that has not answered', async () => {
    const w = new World();
    w.startAnswers = 'wait';
    await w.service.start(REQUEST);
    expect(w.indicator).toBe(true);
    expect(w.service.stop()).toBe(true);
    await settled();
    expect(w.source.calls).toEqual(['start', 'stop']);
    expect(w.captures()).toBe(0);
    expect(w.indicator).toBe(false);
  });

  test('a late CAPTURE_OK after stop never leaves the capture running', async () => {
    const w = new World();
    w.startAnswers = 'wait';
    await w.service.start(REQUEST);
    w.source.ignoresStop = true;
    await w.stop();
    await w.pass(1000);
    expect(w.indicator).toBe(true); // nobody knows yet
    expect(await w.service.start(REQUEST)).toMatchObject({ ok: true });
    await settled();
    expect(w.sources).toHaveLength(1); // the next one waits
    w.sources[0]?.startOk();
    await settled();
    expect(w.sources[0]?.calls).toEqual(['start', 'stop', 'stop']);
    expect(w.sources).toHaveLength(2);
    expect(w.mostCaptures).toBe(1);
  });

  test('also when it comes long after, with the indicator on until it is down again', async () => {
    const w = new World();
    w.startAnswers = 'wait';
    await w.service.start(REQUEST);
    w.source.ignoresStop = true;
    await w.stop();
    await w.pass(60_000);
    expect(w.indicator).toBe(false);
    w.indicatorLog = [];
    w.source.startOk();
    await settled();
    expect(w.captures()).toBe(0);
    expect(w.indicatorLog).toEqual([true, false]);
    expect(w.service.status().state).toBe('stopping');
  });

  test('a capture that comes up late while its first stop has no answer is stopped again', async () => {
    const w = new World();
    w.startAnswers = 'wait';
    await w.service.start(REQUEST);
    w.source.ignoresStop = true;
    w.stopAnswers = 'never';
    await w.stop();
    await settled();
    w.source.startOk();
    w.stopAnswers = 'ok';
    await settled();
    expect(w.captures()).toBe(0);
    expect(w.indicator).toBe(false);
  });

  test('a stop from before the capture came up does not count for it', async () => {
    const w = new World();
    w.startAnswers = 'wait';
    await w.service.start(REQUEST);
    const { source } = w;
    source.ignoresStop = true;
    const answers: (() => void)[] = [];
    source.stop = () => new Promise((resolve) => answers.push(resolve));
    await w.stop();
    source.startOk();
    await settled();
    expect(answers).toHaveLength(2);
    answers[0]?.();
    await settled();
    expect(w.indicator).toBe(true);
    answers[1]?.();
    await settled();
    expect(w.indicator).toBe(false);
  });

  test('a reacquire that comes up after stop is stopped', async () => {
    const w = await recording();
    w.reacquireAnswers = 'wait';
    w.source.lose('me');
    await settled();
    const pending = w.source.reacquiring.me;
    delete w.source.reacquiring.me; // stop does not know it
    await w.stop();
    await settled();
    expect(w.indicator).toBe(false);
    w.source.capturing = true;
    pending?.resolve();
    await settled();
    expect(w.captures()).toBe(0);
    expect(w.source.calls.filter((c) => c === 'stop')).toHaveLength(2);
  });

  test('stop and pause with nothing running do nothing', async () => {
    const w = new World();
    expect(w.service.stop()).toBe(false);
    expect(w.service.pause()).toBe(false);
    expect(w.service.resume()).toEqual({ ok: false, reason: 'not-paused' });
    w.service.suspend();
    w.service.wake();
    w.service.rulesChanged();
    expect(w.service.status().state).toBe('idle');
    await recording().then((r) => {
      r.service.stop();
      expect(r.service.stop()).toBe(false);
      expect(r.service.pause()).toBe(false);
    });
  });

  test('stop while the folder is tried again cancels', async () => {
    const w = new World();
    w.fail('create', 'EBUSY');
    const result = w.service.start(REQUEST);
    expect(w.service.stop()).toBe(true);
    expect(w.service.status().preparing).toBe(false);
    expect(w.events.at(-1)).toMatchObject({ type: 'change', status: { preparing: false } });
    expect(w.timers()).toBe(0);
    expect(await result).toEqual({ ok: false, reason: 'cancelled' });
    expect(await w.service.start({ ...REQUEST, title: 'Again' })).toMatchObject({ ok: true });
    await w.pass(10_000);
    expect(w.sources).toHaveLength(1);
    expect(w.service.status()).toMatchObject({ state: 'recording', title: 'Again' });
  });

  test('no recording without an indicator', async () => {
    const w = new World();
    w.indicatorThrows = true;
    expect(await w.service.start(REQUEST)).toMatchObject({ ok: false, reason: 'failed' });
    expect(w.sources).toEqual([]);
    expect(w.openSinks()).toBe(0);
  });

  test('chunks after stop go nowhere', async () => {
    const w = await recording();
    await w.record(1000);
    await w.stop();
    w.source.send('me', SEC, 1600);
    await settled();
    expect(counts(w.last)).toEqual([SEC, SEC]);
  });
});

test('a listener that stops as a waiting capture begins leaves nothing running', async () => {
  const w = await recording();
  w.stopAnswers = 'fail';
  await w.stop();
  await settled();
  await w.service.start(REQUEST);
  w.stopAnswers = 'ok';
  w.startAnswers = 'wait';
  w.service.on((e) => {
    if (e.type === 'change' && w.sources.length === 2) w.service.stop();
  });
  await w.pass(2000);
  expect(w.sources).toHaveLength(2);
  expect(w.service.status().state).toBe('stopping');
  expect(w.source.calls.at(-1)).toBe('stop');
  expect(w.indicator).toBe(false);
});

test('every listener hears everything in the order it happened', async () => {
  const w = new World();
  const heard: string[] = [];
  w.service.on((e) => {
    if (e.type === 'change' && e.status.state === 'recording') w.service.stop();
  });
  w.service.on((e) => {
    if (e.type === 'change') heard.push(e.status.state);
  });
  await w.service.start(REQUEST);
  await settled();
  expect(heard.indexOf('recording')).toBeLessThan(heard.indexOf('stopping'));
  expect(heard.lastIndexOf('recording')).toBeLessThan(heard.indexOf('stopping'));
});

test('a service that never recorded', () => {
  expect(new World().service.status()).toEqual({
    state: 'idle',
    recordedMs: 0,
    preparing: false,
    indicator: false,
    suggestStop: false,
    noOtherSide: false,
    callQuiet: false,
    otherSideRefused: false,
    lost: [],
    refusedSamples: 0,
    writing: [],
    held: [],
  });
});

test('a listener that stops in the middle of a resume leaves nothing open', async () => {
  const w = await recording();
  w.service.pause();
  w.source.lose('me'); // to be opened again on resume
  w.service.on((e) => {
    if (e.type === 'gap' && e.mark.reason === 'pause' && e.mark.end !== undefined) w.service.stop();
  });
  w.service.resume();
  await w.quiet();
  expect(w.service.status().state).toBe('stopping');
  expect(w.source.calls.slice(w.source.calls.indexOf('stop')).filter((c) => c !== 'stop')).toEqual([]);
  expect(w.captures()).toBe(0);
  expect(w.indicator).toBe(false);
  expect(w.openSinks()).toBe(0);
});

test('listeners hear when the capture is down', async () => {
  const w = await recording();
  w.stopAnswers = 'fail';
  await w.stop();
  await settled();
  const last = () => w.events.flatMap((e) => (e.type === 'change' ? [e.status.indicator] : [])).at(-1);
  expect(last()).toBe(true);
  w.stopAnswers = 'ok';
  await w.pass(2000);
  expect(last()).toBe(false);
});

test('a listener that stops when a stop is suggested closes everything once', async () => {
  const w = new World();
  w.settings = { stopAfterSilenceSec: 2 };
  w.service.on((e) => {
    if (e.type === 'stopSuggested') w.service.stop();
  });
  await w.service.start(REQUEST);
  await settled();
  for (let i = 0; i < 10; i++) {
    await w.pass(1000);
    for (const c of CHANNELS)
      w.source.raw(c, new Int16Array(SEC), { run: w.source.run(), offset: w.source.place() - SEC });
    // The transcription heard up to here, and nobody has spoken since the start.
    w.service.speech('s1', { quietSec: i + 1, placeSec: i + 1, spokeAtSec: 0 });
  }
  await settled();
  expect(w.service.status().state).toBe('stopping');
  expect(w.openSinks()).toBe(0);
  expect(w.captures()).toBe(0);
  expect(counts(w.last)[0]).toBe(counts(w.last)[1]);
});

describe('pause', () => {
  test('no captured sample reaches a file until resume, and the clock stands still', async () => {
    const w = await recording();
    await w.record(1250, 50);
    await w.pass(50); // captured and not delivered
    expect(w.service.pause()).toBe(true);
    expect(w.service.pause()).toBe(false);
    await w.quiet();
    expect(counts(w.last)).toEqual([1300 * 16, 1300 * 16]); // what came before is on disk
    w.source.send('me', 1250 * 16, 800);
    w.source.send('others', 1250 * 16, 800);
    await w.pass(60_000);
    w.source.send('me', 1300 * 16, 1600);
    expect(counts(w.last)).toEqual([1300 * 16, 1300 * 16]);
    expect(w.service.status()).toMatchObject({ state: 'paused', recordedMs: 1300, indicator: true });
    expect(w.service.resume()).toEqual({ ok: true });
    await w.record(700);
    await w.stop();
    for (const c of CHANNELS)
      expect(audio(w.last, c)).toEqual([
        [0, 1250 * 16],
        [1300 * 16, 2000 * 16],
      ]);
    expect(kinds(w)).toEqual([`pause ${1300 * 16}`, `pause over ${1300 * 16}`]);
  });

  test('audio captured in the pause and delivered after resume is refused', async () => {
    const w = await recording();
    await w.record(1000);
    const run = w.source.run();
    w.service.pause();
    w.service.resume();
    w.source.send('me', SEC, 1600, run);
    expect(w.source.run()).not.toBe(run);
    await w.record(1000);
    await w.stop();
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, 2 * SEC]]);
  });

  test('pausing before the capture is up holds it, and resuming records', async () => {
    const w = new World();
    w.startAnswers = 'wait';
    await w.service.start(REQUEST);
    await w.pass(500);
    expect(w.service.pause()).toBe(true);
    await w.pass(5000);
    w.source.startOk();
    await settled();
    expect(w.source.held).toBe(true);
    expect(w.source.calls.filter((c) => c === 'pause').length).toBeGreaterThanOrEqual(2);
    await w.pass(5000);
    expect(w.service.resume()).toEqual({ ok: true });
    await w.record(1000);
    await w.stop();
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[500 * 16, 1500 * 16]]);
  });

  test('a capture that waits for the one before starts held when paused meanwhile', async () => {
    const w = await recording();
    w.stopAnswers = 'fail';
    await w.stop();
    await settled();
    await w.service.start(REQUEST);
    expect(w.service.pause()).toBe(true);
    w.stopAnswers = 'ok';
    await w.pass(2000);
    expect(w.sources).toHaveLength(2);
    expect(w.source.held).toBe(true);
    expect(w.service.status().state).toBe('paused');
    w.service.resume();
    await w.record(1000);
    await w.stop();
    expect(audio(w.last, 'me', 1)).toEqual([[0, SEC]]);
  });

  test('pause cancels a reacquire, which is made again on resume', async () => {
    const w = await recording();
    await w.record(1000);
    w.reacquireAnswers = 'wait';
    w.source.lose('me');
    await settled();
    expect(w.source.calls).toContain('reacquire me');
    w.service.pause();
    const before = w.source.calls.length;
    w.source.reacquireFails('me');
    await w.pass(30_000);
    expect(w.source.calls.slice(before)).toEqual([]);
    w.reacquireAnswers = 'ok';
    w.service.resume();
    await settled();
    expect(w.source.calls.slice(before)).toEqual(['resume', 'reacquire me']);
    await w.record(1000);
    await w.stop();
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, 2 * SEC]]);
  });

  test('system audio refused by the window is in the status at once, until it comes back', async () => {
    const w = await recording();
    w.reacquireAnswers = 'wait';
    w.source.lose('others');
    await settled();
    expect(w.service.status().otherSideRefused).toBe(false);
    const told = w.events.length;
    w.source.reacquireFails('others', new CaptureFailed('denied'));
    await settled();
    expect(w.service.status().otherSideRefused).toBe(true);
    expect(w.events.slice(told)).toContainEqual({
      type: 'change',
      status: expect.objectContaining({ otherSideRefused: true }),
    });
    // The next try is made as before, and the refusal holds while it waits.
    await w.pass(1000);
    expect(w.source.calls.filter((c) => c === 'reacquire others')).toHaveLength(2);
    expect(w.service.status().otherSideRefused).toBe(true);
    w.source.reacquireOk('others');
    await settled();
    expect(w.service.status().otherSideRefused).toBe(false);
  });

  test('a refused microphone, or system audio lost for another reason, is not a refused other side', async () => {
    const w = await recording();
    w.reacquireAnswers = 'wait';
    w.source.lose('me');
    await settled();
    w.source.reacquireFails('me', new CaptureFailed('denied'));
    await settled();
    expect(w.service.status().otherSideRefused).toBe(false);
    w.source.lose('others');
    await settled();
    w.source.reacquireFails('others', new CaptureFailed('no-device'));
    await settled();
    w.source.reacquireFails('others');
    await settled();
    expect(w.service.status().otherSideRefused).toBe(false);
  });

  test('a refused other side is not carried into the next recording', async () => {
    const w = await recording();
    w.reacquireAnswers = 'wait';
    w.source.lose('others');
    await settled();
    w.source.reacquireFails('others', new CaptureFailed('denied'));
    await settled();
    expect(w.service.status().otherSideRefused).toBe(true);
    await w.stop();
    expect(w.service.status().otherSideRefused).toBe(false);
    w.reacquireAnswers = 'ok';
    expect(await w.service.start(REQUEST)).toMatchObject({ ok: true });
    await settled();
    expect(w.service.status().otherSideRefused).toBe(false);
  });

  test('a reacquire that waits for its turn is not made while paused', async () => {
    const w = await recording();
    w.reacquireAnswers = 'fail';
    w.source.lose('me');
    await settled();
    const made = () => w.source.calls.filter((c) => c === 'reacquire me').length;
    expect(made()).toBe(1);
    w.service.pause();
    await w.pass(60_000);
    expect(made()).toBe(1);
  });

  test('a reacquire that answers after all while paused is held', async () => {
    const w = await recording();
    w.reacquireAnswers = 'wait';
    w.source.lose('me');
    await settled();
    w.service.pause();
    const holds = () => w.source.calls.filter((c) => c === 'pause').length;
    const before = holds();
    w.source.reacquireOk('me');
    await settled();
    expect(holds()).toBe(before + 1);
  });

  test('a pause that cannot be carried out ends the recording', async () => {
    const w = await recording();
    await w.record(1000);
    w.pauseThrows = true;
    expect(w.service.pause()).toBe(false);
    expect(kinds(w)).toEqual([]);
    await settled();
    expect(w.captures()).toBe(0);
    expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'pause-failed', indicator: false });
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, SEC]]);
  });

  test('the time shown leaves out pauses and does not depend on the wall clock', async () => {
    const w = await recording();
    await w.record(2000);
    w.service.pause();
    await w.pass(60_000);
    w.service.resume();
    await w.record(1000);
    w.wall += 400 * 86_400_000;
    expect(w.service.status()).toMatchObject({ recordedMs: 3000, startedAt: '2026-11-24T15:00:00-03:00' });
    const shown = w.service.shown();
    expect(shown).toMatchObject({ state: 'recording', sessionId: 's1', title: 'Planning' });
    expect(Object.keys(shown).sort()).toEqual(['sessionId', 'startedAt', 'state', 'title']);
    expect(w.wall - Date.parse(shown.startedAt ?? '')).toBe(3000);
  });

  test('a stop while paused adds nothing', async () => {
    const w = await recording();
    await w.record(1000);
    w.service.pause();
    await w.pass(60_000);
    await w.stop();
    expect(counts(w.last)).toEqual([SEC, SEC]);
  });
});

describe('gaps', () => {
  test('an ended track restarts capture and appends to the same file at the right offset', async () => {
    const w = await recording();
    await w.record(2000);
    w.reacquireAnswers = 'fail';
    w.source.lose('me');
    await settled();
    w.reacquireAnswers = 'ok'; // the second try, 1 s later
    await w.record(4000);
    await w.stop();
    await settled();
    expect(w.sessions).toHaveLength(1);
    expect(audio(w.last, 'others')).toEqual([[0, 6 * SEC]]);
    expect(audio(w.last, 'me')).toEqual([
      [0, 2 * SEC],
      [3 * SEC, 6 * SEC],
    ]);
  });

  test('a track that is back at once leaves no gap', async () => {
    const w = await recording();
    await w.record(2000);
    w.source.lose('me');
    await settled();
    await w.record(2000);
    await w.stop();
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, 4 * SEC]]);
  });

  test('the time a track was away is silence in it, and the other channel goes on', async () => {
    const w = await recording();
    await w.record(2000);
    w.reacquireAnswers = 'wait';
    w.source.lose('me');
    await w.record(1500);
    w.source.reacquireOk('me');
    await settled();
    await w.record(2000);
    await w.stop();
    await settled();
    expect(audio(w.last, 'others')).toEqual([[0, 5500 * 16]]);
    expect(audio(w.last, 'me')).toEqual([
      [0, 2000 * 16],
      [3500 * 16, 5500 * 16],
    ]);
    expect(w.warnings).toEqual([]);
  });

  test('a lost channel is padded while the other continues, after three tries and a warning', async () => {
    const w = await recording();
    await w.record(1000);
    w.reacquireAnswers = 'fail';
    w.source.lose('others');
    await w.record(30_000);
    expect(w.source.calls.filter((c) => c === 'reacquire others')).toHaveLength(3);
    expect(w.warnings).toEqual([{ code: 'channelLost', sessionId: 's1' }]);
    expect(w.service.status().lost).toEqual(['others']);
    const [me, others] = counts(w.last);
    expect(me).toBe(others);
    expect(31 * SEC - (me ?? 0)).toBeLessThan(SEC);
    await w.stop();
    expect(audio(w.last, 'me')).toEqual([[0, 31 * SEC]]);
    expect(audio(w.last, 'others')).toEqual([[0, SEC]]);
    expect(counts(w.last)).toEqual([31 * SEC, 31 * SEC]);
  });

  test('tries come at once, then 1 s and 3 s later', async () => {
    const w = await recording();
    w.reacquireAnswers = 'fail';
    w.source.lose('me');
    await settled();
    const made: number[] = [];
    for (let t = 0; t <= 6000; t += 100) {
      const n = w.source.calls.filter((c) => c === 'reacquire me').length;
      while (made.length < n) made.push(t);
      await w.pass(100);
    }
    expect(made).toEqual([0, 1000, 4000]);
  });

  test('a try that never answers counts as failed after 10 s', async () => {
    const w = await recording();
    w.reacquireAnswers = 'wait';
    w.source.lose('me');
    await w.record(45_000);
    expect(w.warnings).toEqual([{ code: 'channelLost', sessionId: 's1' }]);
    w.source.reacquireOk('me'); // after all
    await settled();
    expect(w.service.status().lost).toEqual([]);
    await w.record(1000);
    await w.stop();
    expect(audio(w.last, 'me')).toEqual([[45 * SEC, 46 * SEC]]);
  });

  test('a try that waits is not made after stop', async () => {
    const w = await recording();
    w.reacquireAnswers = 'fail';
    w.source.lose('me');
    await settled();
    await w.stop();
    w.stt[0]?.answer.resolve();
    await w.quiet();
    expect(w.timers()).toBe(0);
    await w.pass(30_000);
    expect(w.source.calls.filter((c) => c === 'reacquire me')).toHaveLength(1);
  });

  test('a channel that is being opened is waited for', async () => {
    const w = await recording();
    await w.record(1000);
    w.source.lose('me'); // and it is open again, which nobody has heard yet
    w.jump(1500);
    w.source.deliver('others');
    w.source.deliver('me');
    await w.stop();
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, 2500 * 16]]);
  });

  test('an answer to a try that was replaced is no news', async () => {
    const w = await recording();
    w.reacquireAnswers = 'wait';
    w.source.lose('me');
    await settled();
    const old = w.source.reacquiring.me;
    delete w.source.reacquiring.me; // the source forgets to reject it
    w.service.suspend();
    w.service.wake();
    old?.resolve();
    await settled();
    w.reacquireAnswers = 'fail';
    w.source.reacquireFails('me');
    await w.pass(30_000);
    expect(w.source.calls.filter((c) => c === 'reacquire me')).toHaveLength(4);
  });

  test('waking replaces a try that waits', async () => {
    const w = await recording();
    w.reacquireAnswers = 'fail';
    w.source.lose('me');
    await settled();
    w.reacquireAnswers = 'ok';
    w.service.suspend();
    w.service.wake();
    await w.pass(30_000);
    expect(w.source.calls.filter((c) => c === 'reacquire me')).toHaveLength(2);
  });

  test('a try that works after it counted as failed makes the next one unnecessary', async () => {
    const w = await recording();
    await w.record(1000);
    w.reacquireAnswers = 'wait';
    w.source.lose('me');
    await w.record(10_500); // the second one comes at 11 s
    w.source.reacquireOk('me');
    await settled();
    w.jump(1500);
    w.source.deliver('others');
    w.source.deliver('me');
    await w.record(1500);
    await w.stop();
    expect(w.source.calls.filter((c) => c === 'reacquire me')).toHaveLength(1);
    expect(audio(w.last, 'me')).toEqual([
      [0, SEC],
      [11.5 * SEC, 14.5 * SEC],
    ]);
  });

  test('both channels lost: the files follow the clock', async () => {
    const w = await recording();
    await w.record(1000);
    w.reacquireAnswers = 'fail';
    for (const c of CHANNELS) w.source.lose(c);
    await w.pass(20_000);
    const [me, others] = counts(w.last);
    expect(me).toBe(others);
    expect(21 * SEC - (me ?? 0)).toBeLessThanOrEqual(SEC);
    await w.stop();
    expect(counts(w.last)).toEqual([21 * SEC, 21 * SEC]);
  });

  test('a channel that is late for less than 5 s loses nothing', async () => {
    const w = await recording();
    for (let t = 0; t < 4800; t += 100) {
      await w.pass(100);
      w.source.deliver('me');
    }
    expect(counts(w.last)).toEqual([0, 0]);
    w.source.deliver('others');
    await settled();
    await w.record(1000);
    await w.stop();
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, 5800 * 16]]);
  });

  test('a channel that never says anything does not hold up the other for more than 5 s', async () => {
    const w = await recording();
    for (let t = 0; t < 20_000; t += 100) {
      await w.pass(100);
      w.source.deliver('me');
    }
    await w.quiet();
    const [me, others] = counts(w.last);
    expect(me).toBe(others);
    expect(20 * SEC - (me ?? 0)).toBeLessThanOrEqual(7 * SEC);
    w.source.deliver('others'); // all 20 s at once
    expect(w.service.status().refusedSamples).toBe(me);
    await w.stop();
    expect(audio(w.last, 'me')).toEqual([[0, 20 * SEC]]);
    expect(audio(w.last, 'others')).toEqual([[me, 20 * SEC]]);
  });

  test('sleep is written as silence and both channels are opened again', async () => {
    const w = await recording();
    await w.record(1500);
    w.service.suspend();
    await w.quiet();
    expect(counts(w.last)).toEqual([1500 * 16, 1500 * 16]); // safe before the machine goes
    w.jump(60_000);
    w.source.skip();
    w.service.wake();
    await settled();
    expect(w.source.calls.slice(1)).toEqual(['reacquire me', 'reacquire others']);
    await w.record(1000);
    await w.pass(500);
    await w.stop();
    for (const c of CHANNELS)
      expect(audio(w.last, c)).toEqual([
        [0, 1500 * 16],
        [61_500 * 16, 62_500 * 16],
      ]);
    expect(counts(w.last)).toEqual([63 * SEC, 63 * SEC]);
    expect(kinds(w)).toEqual([`sleep ${1500 * 16}`, `sleep over ${1500 * 16}`]);
  });

  test('a night of sleep is ten minutes of silence, in pieces', async () => {
    const w = await recording();
    await w.record(1000);
    w.service.suspend();
    w.jump(8 * 3_600_000);
    w.source.skip();
    w.service.wake();
    await settled();
    await w.pass(100);
    w.source.deliver('me');
    for (let i = 0; i < 50; i++) await w.record(100);
    await w.stop();
    w.stt[0]?.answer.resolve();
    await w.quiet();
    expect(w.timers()).toBe(0);
    for (const c of CHANNELS) {
      expect(audio(w.last, c).map(([from, to]) => [from / 16, to / 16])).toEqual([
        [0, 1000],
        [601_000, 606_100],
      ]);
      const longest = Math.max(...(w.last.sinks[c]?.parts.map((p) => p.length) ?? []));
      expect(longest).toBeLessThanOrEqual(5 * SEC);
    }
    expect(w.service.status().refusedSamples).toBe(0);
  });

  test('sleep while paused adds nothing, and waking opens nothing', async () => {
    const w = await recording();
    await w.record(1000);
    w.service.pause();
    w.service.suspend();
    w.jump(3_600_000);
    w.service.wake();
    await w.pass(1000);
    expect(w.source.calls).toEqual(['start', 'pause']);
    w.service.resume();
    await settled();
    await w.record(1000);
    await w.stop();
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, 2 * SEC]]);
  });

  test('a wake without a sleep is no news', async () => {
    const w = await recording();
    w.service.wake();
    w.service.suspend();
    w.service.wake();
    w.service.wake();
    expect(kinds(w)).toEqual(['sleep 0', 'sleep over 0']);
  });

  test('a stop of the whole process is silence too, and no more than ten minutes', async () => {
    const w = await recording();
    await w.record(1000);
    w.jump(3_600_000);
    w.source.skip();
    w.source.lose('me');
    w.source.lose('others');
    await settled();
    await w.record(1000);
    await w.stop();
    const [me] = counts(w.last);
    expect(me).toBe(602 * SEC);
  });

  test('a device clock that runs fast loses nothing at a pause', async () => {
    const w = await recording();
    for (let i = 0; i < 100; i++) {
      await w.pass(99);
      for (const c of CHANNELS) w.source.send(c, i * 1600, 1600);
    }
    w.service.pause();
    expect(counts(w.last)).toEqual([10 * SEC, 10 * SEC]);
    w.service.resume();
    await w.record(500);
    await w.stop();
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, 10.5 * SEC]]);
  });
});

describe('disk', () => {
  test.each(['ENOSPC', 'EDQUOT', 'EIO', 'ERR_SINK_BUSY'])(
    '%s while recording ends it and keeps the audio',
    async (code) => {
      const w = await recording();
      await w.record(3000);
      w.fail('append', code, 99);
      await w.record(1000);
      expect(w.service.status()).toMatchObject({ state: 'idle', failure: code, indicator: false });
      expect(w.captures()).toBe(0);
      expect(w.openSinks()).toBe(0);
      for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, 3 * SEC]]);
      expect(w.last.marks).toEqual([]); // found again at the next launch
      expect(w.stt).toEqual([]);
      const full = code === 'ENOSPC' || code === 'EDQUOT';
      expect(w.warnings).toEqual(full ? [{ code: 'diskFull', sessionId: 's1' }] : []);
      expect(endings(w)).toMatchObject([{ failure: code, meta: { finished: false } }]);
      expect(await w.service.start(REQUEST)).toMatchObject({ ok: true });
    },
  );

  test('an append that fails once loses nothing of what was accepted', async () => {
    const w = await recording();
    await w.record(1500);
    w.fail('append', 'EIO');
    await w.record(500);
    expect(w.service.status().failure).toBe('EIO');
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, 2 * SEC]]);
  });

  test('a second file that fails once gets its block, and the first does not get it twice', async () => {
    const w = await recording();
    await w.record(1900);
    w.fail('append others', 'EIO');
    await w.record(100);
    expect(w.service.status().failure).toBe('EIO');
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, 2 * SEC]]);
    expect(counts(w.last)).toEqual([2 * SEC, 2 * SEC]);
  });

  test('when only the second file fails, the files differ by one append at most', async () => {
    const w = await recording();
    await w.record(1900);
    const others = w.last.sinks.others as FakeSink;
    others.append = () => {
      throw new DiskWriteError('recording', 'EIO');
    };
    await w.record(200);
    expect(w.service.status().failure).toBe('EIO');
    const [me = 0, other = 0] = counts(w.last);
    expect(other).toBe(SEC);
    expect(me - other).toBeGreaterThan(0);
    expect(me - other).toBeLessThanOrEqual(5 * SEC);
  });

  test('a full disk at stop fails the session instead of finishing it', async () => {
    const w = await recording();
    await w.record(1500);
    w.fail('append', 'ENOSPC', 99);
    await w.stop();
    await settled();
    expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'ENOSPC', indicator: false });
    expect(w.captures()).toBe(0);
    expect(w.openSinks()).toBe(0);
    expect(w.last.marks).toEqual([]);
    expect(w.stt).toEqual([]);
  });

  test('a full disk at pause ends the recording', async () => {
    const w = await recording();
    await w.record(1500);
    w.fail('append', 'ENOSPC', 99);
    expect(w.service.pause()).toBe(false);
    await settled();
    expect(w.captures()).toBe(0);
    expect(w.openSinks()).toBe(0);
  });

  test.each(['stop', 'pause', 'suspend'] as const)(
    'a %s that meets a disk error leaves the recording a listener begins then alone',
    async (action) => {
      const w = await recording();
      await w.record(1500);
      w.fail('append', 'EIO', 2);
      w.service.on((e) => {
        if (e.type === 'ended') void w.service.start({ ...REQUEST, title: 'Next' });
      });
      w.service[action]();
      await w.quiet();
      const before = kinds(w).length;
      expect(w.service.status()).toMatchObject({ state: 'recording', sessionId: 's2' });
      await w.record(1000);
      expect(kinds(w)).toHaveLength(before);
      await w.stop();
      expect(audio(w.last, 'me', 1)).toEqual([[0, SEC]]);
    },
  );

  test('a full disk as the machine goes to sleep ends the recording', async () => {
    const w = await recording();
    await w.record(1500);
    w.fail('append', 'ENOSPC', 99);
    w.service.suspend();
    await w.quiet();
    await settled();
    expect(w.captures()).toBe(0);
  });

  test('a file that does not close fails the session; both are closed', async () => {
    const w = await recording();
    await w.record(1000);
    w.fail('close', 'EIO');
    await w.stop();
    await settled();
    expect(w.service.status().failure).toBe('EIO');
    expect(w.openSinks()).toBe(0);
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, SEC]]);
  });

  test.each(['ERR_SINK_BUSY', 'ENOSPC', 'EACCES'])(
    '%s when a file is opened fails the start',
    async (code) => {
      const w = new World();
      w.fail('open', code);
      expect(await w.service.start(REQUEST)).toEqual({
        ok: false,
        reason: code === 'ENOSPC' ? 'disk-full' : 'disk-error',
        detail: code,
      });
      expect(w.sources).toEqual([]);
      expect(w.openSinks()).toBe(0);
      expect(w.indicator).toBe(false);
    },
  );

  test('the second file that cannot be opened closes the first', async () => {
    let opened = 0;
    let closed = 0;
    const w = new World({
      openSink: () => {
        if (++opened === 2) throw new DiskWriteError('opening the recording', 'EIO');
        return { append: () => {}, samplesWritten: () => 0, close: () => void closed++ };
      },
    });
    expect(await w.service.start(REQUEST)).toMatchObject({ ok: false, detail: 'EIO' });
    expect(closed).toBe(1);
  });

  test('a folder name that is taken gives a new session id at once', async () => {
    const w = new World();
    w.taken.add('s1').add('s2');
    expect(await w.service.start(REQUEST)).toEqual({ ok: true, sessionId: 's3' });
    expect(w.service.status().sessionId).toBe('s3');
  });

  test.each(['EBUSY', 'ENOSPC'])(
    'creating the folder is tried again for a few seconds on %s',
    async (code) => {
      const w = new World();
      w.fail('create', code, 3);
      const result = w.service.start(REQUEST);
      await w.pass(4000);
      expect(await result).toMatchObject({ ok: true });
      expect(w.sessions).toHaveLength(1);
    },
  );

  test('a start time is the one of the try that worked', async () => {
    const w = new World();
    w.fail('create', 'EBUSY', 1);
    const result = w.service.start(REQUEST);
    await w.pass(1000);
    await result;
    await w.record(1000);
    await w.stop();
    expect(w.last.meta.startedAt >= '2026-11-24T15:00:00-03:00').toBe(true);
    expect(audio(w.last, 'me')[0]?.[0]).toBeLessThan(SEC);
  });

  test.each([
    ['EBUSY', 'disk-error'],
    ['ENOSPC', 'disk-full'],
  ])('%s that stays is a refusal', async (code, reason) => {
    const w = new World();
    w.fail('create', code, 99);
    let answered = false;
    const result = w.service.start(REQUEST).finally(() => {
      answered = true;
    });
    await w.pass(3700);
    expect(answered).toBe(false);
    await w.pass(100);
    expect(await result).toEqual({ ok: false, reason, detail: code });
    expect(w.events.at(-1)).toMatchObject({ type: 'change', status: { preparing: false } });
    expect(w.ids).toBe(5); // at once, then after 250 ms, 500 ms, 1 s and 2 s, each with a new id
    expect(w.service.status()).toMatchObject({ state: 'idle', preparing: false });
    expect(w.timers()).toBe(0);
  });

  test('every name taken is a refusal', async () => {
    const w = new World({ newSessionId: () => 'same' });
    w.taken.add('same');
    const result = w.service.start(REQUEST);
    await w.pass(10_000);
    expect(await result).toEqual({ ok: false, reason: 'disk-error', detail: 'EEXIST' });
  });

  test('an error of another kind is a refusal at once', async () => {
    const w = new World({
      sessions: {
        create: () => {
          throw new RangeError('The session id is not a safe folder name.');
        },
        mark: () => {},
        gaps: () => {},
        hold: () => {},
      },
    });
    expect(await w.service.start(REQUEST)).toEqual({
      ok: false,
      reason: 'failed',
      detail: 'UNKNOWN',
    });
    expect(w.service.status().preparing).toBe(false);
  });

  test('marking is tried again, before the transcription starts', async () => {
    const w = await recording();
    w.fail('mark', 'EPERM', 2);
    await w.stop();
    await settled();
    expect(w.stt).toHaveLength(0);
    await w.pass(4000);
    expect(w.last.marks).toEqual([{ finished: true }]);
    expect(w.stt).toHaveLength(1);
    w.fail('mark', 'EPERM', 2);
    w.stt[0]?.answer.resolve();
    await w.pass(4000);
    expect(w.last.marks).toEqual([{ finished: true }, { transcribed: true }]);
    expect(w.service.status().state).toBe('idle');
    expect(w.warnings).toEqual([]);
  });

  test('a mark that cannot be made is told, and the transcription goes on', async () => {
    const w = await recording();
    w.fail('mark', 'EPERM', 99);
    await w.stop();
    await w.pass(10_000);
    expect(w.stt).toHaveLength(1);
    expect(w.stt[0]?.meta.finished).toBe(false);
    expect(w.failing[0]?.times).toBe(99 - 5);
    expect(w.warnings).toEqual([{ code: 'notMarked', sessionId: 's1' }]);
    w.stt[0]?.answer.resolve();
    await w.pass(10_000);
    expect(w.service.status().state).toBe('idle');
    expect(w.warnings).toHaveLength(1);
  });

  test('a transcription that fails leaves the session finished and not transcribed', async () => {
    const w = await recording();
    await w.stop();
    await settled();
    w.stt[0]?.answer.reject(new Error('model crashed'));
    await settled();
    expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'transcription-failed' });
    expect(w.last.marks).toEqual([{ finished: true }]);
    expect(w.service.openSessions()).toEqual([]);
  });
});

describe('silence', () => {
  const TALK = 3000;
  // One second of both channels at a level each.
  async function hear(w: World, seconds: number, me: number, others: number) {
    for (let i = 0; i < seconds; i++) {
      await w.pass(1000);
      const at = { run: w.source.run(), offset: w.source.place() - SEC };
      const level = (v: number) => new Int16Array(SEC).fill(v);
      w.source.raw('me', level(me), at);
      w.source.raw('others', level(others), at);
    }
    await settled();
  }

  test('not hearing the other side is told once in a session', async () => {
    const w = await recording();
    await hear(w, 19, TALK, 0);
    expect(w.warnings).toEqual([]);
    await hear(w, 5, TALK, 0);
    expect(w.warnings).toEqual([{ code: 'noOtherSide', sessionId: 's1' }]);
    await hear(w, 5, TALK, TALK);
    await hear(w, 60, TALK, 0);
    expect(w.warnings).toHaveLength(1);
    await w.stop();
    await w.service.start(REQUEST);
    await settled();
    await hear(w, 30, TALK, 0);
    expect(w.warnings.map((x) => x.sessionId)).toEqual(['s1', 's2']);
    expect(w.service.status().state).toBe('recording'); // a warning never stops it
  });

  // What the end of a call is judged by (callEnd.ts): nobody has made a sound for 15 s, on either side, and the
  // other side was heard before in this recording.
  test('the status says while the call is quiet, and is told when that turns', async () => {
    const w = await recording();
    await hear(w, 5, TALK, TALK);
    await hear(w, 13, 0, 0);
    expect(w.service.status().callQuiet).toBe(false);
    await hear(w, 4, 0, 0);
    expect(w.service.status().callQuiet).toBe(true);
    expect(w.events.some((e) => e.type === 'change' && e.status.callQuiet)).toBe(true);
    // The level of a second is known once the next one has come.
    await hear(w, 2, 0, TALK);
    expect(w.service.status().callQuiet).toBe(false);
    expect(w.events.at(-1)).toMatchObject({ type: 'change', status: { callQuiet: false } });
  });

  // A meeting in a room, or the owner talking after the others left: the recording goes on being of something.
  test("while the owner's side is heard the call is not quiet, however silent the other side", async () => {
    const w = await recording();
    await hear(w, 5, TALK, TALK);
    await hear(w, 120, TALK, 0);
    expect(w.service.status().callQuiet).toBe(false);
  });

  // The system's sound refused, or given as zeros: its silence says nothing about the call.
  test('an other side that was never heard in this recording is not quiet, whatever its levels say', async () => {
    const w = await recording();
    await hear(w, 5, TALK, 0);
    await hear(w, 120, 0, 0);
    expect(w.service.status().callQuiet).toBe(false);
    // Heard once, its silence counts from then on.
    await hear(w, 2, 0, TALK);
    await hear(w, 20, 0, 0);
    expect(w.service.status().callQuiet).toBe(true);
  });

  test('paused or stopped, the call is not said to be quiet', async () => {
    const w = await recording();
    await hear(w, 5, TALK, TALK);
    await hear(w, 20, 0, 0);
    expect(w.service.status().callQuiet).toBe(true);
    w.service.pause();
    await settled();
    expect(w.service.status().callQuiet).toBe(false);
    await w.stop();
    expect(w.service.status().callQuiet).toBe(false);
  });

  test('the status says while the other side is not heard, and is told when that changes', async () => {
    const w = await recording();
    await hear(w, 19, TALK, 0);
    expect(w.service.status().noOtherSide).toBe(false);
    await hear(w, 5, TALK, 0);
    expect(w.service.status().noOtherSide).toBe(true);
    expect(w.events.at(-1)).toMatchObject({ type: 'change', status: { noOtherSide: true } });
    await hear(w, 2, TALK, TALK);
    expect(w.service.status().noOtherSide).toBe(false);
    expect(w.events.at(-1)).toMatchObject({ type: 'change', status: { noOtherSide: false } });
    // Again, for as long as it lasts, though the warning was told once.
    await hear(w, 30, TALK, 0);
    expect(w.service.status().noOtherSide).toBe(true);
    w.service.pause();
    expect(w.service.status().noOtherSide).toBe(false);
    w.service.resume();
    await w.stop();
    expect(w.service.status().noOtherSide).toBe(false);
  });

  test('a lost channel is not silence of the other side', async () => {
    const w = await recording();
    w.reacquireAnswers = 'fail';
    w.source.lose('others');
    await w.pass(10_000);
    for (let i = 0; i < 60; i++) {
      await w.pass(1000);
      w.source.raw('me', new Int16Array(SEC).fill(TALK), {
        run: w.source.run(),
        offset: w.source.place() - SEC,
      });
    }
    expect(w.warnings.map((x) => x.code)).toEqual(['channelLost']);
    expect(w.service.status().suggestStop).toBe(false);
  });

  const suggestions = (w: World) => w.events.filter((e) => e.type === 'stopSuggested').length;
  /** The transcription has heard the recording up to where it is, and nobody has spoken for `quietSec`. */
  const quietFor = (w: World, quietSec: number, behindSec = 0) => {
    const { sessionId, recordedMs } = w.service.status();
    const placeSec = recordedMs / 1000 - behindSec;
    w.service.speech(sessionId ?? '', { quietSec, placeSec, spokeAtSec: Math.max(0, placeSec - quietSec) });
  };

  // Before: only after the scheduled end of a meeting of the calendar, and by how loud both sides were.
  test('a stop is suggested once nobody has spoken for 60 s, and no longer when someone speaks', async () => {
    const w = await recording();
    await hear(w, 100, TALK, TALK);
    quietFor(w, 59);
    expect(suggestions(w)).toBe(0);
    quietFor(w, 60);
    expect(suggestions(w)).toBe(1);
    expect(w.service.status().suggestStop).toBe(true);
    expect(w.events.at(-1)).toMatchObject({ type: 'change', status: { suggestStop: true } });
    quietFor(w, 90);
    expect(suggestions(w)).toBe(1); // told once while it holds
    quietFor(w, 0);
    expect(w.service.status().suggestStop).toBe(false);
    expect(w.events.at(-1)).toMatchObject({ type: 'change', status: { suggestStop: false } });
    quietFor(w, 61);
    expect(suggestions(w)).toBe(2);
    expect(w.service.status().state).toBe('recording'); // a suggestion never stops it
  });

  test('how loud it is does not count: a room that is never silent is suggested when nobody speaks in it', async () => {
    const w = await recording();
    await hear(w, 100, TALK, TALK);
    quietFor(w, 70);
    expect(w.service.status().suggestStop).toBe(true);
    const still = await recording();
    await hear(still, 400, 0, 0);
    expect(suggestions(still)).toBe(0); // silent levels alone say nothing: nobody said who speaks
  });

  test('the length of the silence comes from the settings', async () => {
    const w = await recording();
    w.settings = { stopAfterSilenceSec: 30 };
    await hear(w, 40, TALK, TALK);
    quietFor(w, 29);
    expect(suggestions(w)).toBe(0);
    quietFor(w, 30);
    expect(suggestions(w)).toBe(1);
  });

  // A model that loaded late, a busy computer: what it says is of some time ago.
  test('a transcription that is more than 30 s behind the recording says nothing of who speaks now', async () => {
    const w = await recording();
    await hear(w, 200, TALK, TALK);
    quietFor(w, 120, 31);
    expect(w.service.status().suggestStop).toBe(false);
    quietFor(w, 120, 29);
    expect(w.service.status().suggestStop).toBe(true);
    // It fell behind again while the recording went on.
    await hear(w, 40, TALK, TALK);
    expect(w.service.status().suggestStop).toBe(false);
  });

  test('what is said of another recording, or with times that cannot be used, is not taken', async () => {
    const w = await recording();
    await hear(w, 100, TALK, TALK);
    w.service.speech('another', { quietSec: 600, placeSec: 100, spokeAtSec: 0 });
    w.service.speech('s1', { quietSec: Number.NaN, placeSec: 100, spokeAtSec: 0 });
    w.service.speech('s1', { quietSec: 600, placeSec: Number.NaN, spokeAtSec: 0 });
    w.service.speech('s1', { quietSec: 600, placeSec: 100, spokeAtSec: Number.NaN });
    expect(w.service.status().suggestStop).toBe(false);
    expect(suggestions(w)).toBe(0);
  });

  test('a pause is not silence', async () => {
    const w = await recording();
    await hear(w, 100, TALK, TALK);
    quietFor(w, 70);
    expect(w.service.status().suggestStop).toBe(true);
    w.service.pause();
    await w.pass(120_000);
    expect(w.service.status().suggestStop).toBe(false);
    w.service.resume();
    await settled();
    // Resumed: the owner has just said that it goes on. The silence before it does not count any more: before,
    // the question came the moment the recording was resumed.
    quietFor(w, 75);
    expect(w.service.status().suggestStop).toBe(false);
    await hear(w, 59, 0, 0);
    quietFor(w, 134);
    expect(w.service.status().suggestStop).toBe(false);
    await hear(w, 2, 0, 0);
    quietFor(w, 136);
    expect(w.service.status().suggestStop).toBe(true);
    expect(suggestions(w)).toBe(2);
  });

  test('a silence is never longer than the recording: what is said of before its start does not count', async () => {
    const w = await recording();
    await hear(w, 20, TALK, TALK);
    quietFor(w, 600);
    expect(w.service.status().suggestStop).toBe(false);
  });

  // A muted owner who listens to a call whose sound is not recorded: nobody knows whether anyone speaks.
  test('nothing is suggested while the other side is lost', async () => {
    const w = await recording();
    await hear(w, 100, TALK, TALK);
    quietFor(w, 90);
    expect(w.service.status().suggestStop).toBe(true);
    w.reacquireAnswers = 'fail';
    w.source.lose('others');
    await w.pass(60_000);
    expect(w.service.status().lost).toContain('others');
    quietFor(w, 90);
    expect(w.service.status().suggestStop).toBe(false);
  });

  test('the status says when someone last spoke, as the transcription said it', async () => {
    const w = await recording();
    expect(w.service.status().spokeAtSec).toBeUndefined();
    await hear(w, 100, TALK, TALK);
    quietFor(w, 30);
    expect(w.service.status().spokeAtSec).toBe(w.service.status().recordedMs / 1000 - 30);
  });

  test('a suggestion does not outlive its recording', async () => {
    const w = await recording();
    await hear(w, 100, TALK, TALK);
    quietFor(w, 200);
    expect(w.service.status().suggestStop).toBe(true);
    const other = await recording();
    await hear(other, 100, TALK, TALK);
    quietFor(other, 200);
    other.service.stop();
    expect(other.service.status()).toMatchObject({ state: 'stopping', suggestStop: false });
    w.service.pause();
    expect(w.service.status().suggestStop).toBe(false);
    w.service.resume();
    await w.stop();
    expect(w.service.status().suggestStop).toBe(false);
    // The next recording knows nothing of who spoke in this one.
    await w.service.start(REQUEST);
    await settled();
    await hear(w, 5, TALK, TALK);
    expect(w.service.status().suggestStop).toBe(false);
  });
});

describe('held', () => {
  const answers: RuleDecision[] = [];
  // A recording that a rule came to forbid.
  async function forbidden(over: Parameters<typeof recording>[0] = {}, spoil: (w: World) => void = () => {}) {
    const w = await recording(over);
    await w.record(1000);
    spoil(w);
    w.decision = decision('never');
    w.service.rulesChanged();
    return w;
  }

  test('a rule that comes during a recording stops and holds it: no transcription, the audio kept', async () => {
    const w = await forbidden();
    await w.pass(60_000);
    expect(w.last.held).toBe(true);
    expect(w.stt).toEqual([]);
    expect(w.last.marks).toEqual([{ finished: true }]);
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, SEC]]);
    expect(w.openSinks()).toBe(0);
    expect(w.indicator).toBe(false);
    expect(w.service.status()).toMatchObject({ state: 'idle', held: ['s1'] });
    expect(endings(w)).toMatchObject([
      { held: true, meta: { sessionId: 's1', finished: true, transcribed: false } },
    ]);
    expect(w.service.openSessions()).toEqual([]);
    expect(w.warnings).toEqual([]);
    expect(w.timers()).toBe(0);
  });

  test('the rule that stopped it holds it, whatever the rules say a moment later', async () => {
    const w = await recording({ decide: () => answers.shift() ?? decision('ask') });
    answers.push(decision('never'));
    w.service.rulesChanged();
    await settled();
    expect(w.last.held).toBe(true);
    expect(w.stt).toEqual([]);
  });

  test('the hold is on disk before the session counts as finished', async () => {
    const order: string[] = [];
    const w = await recording();
    w.onDisk = (on) => order.push(on);
    w.decision = decision('never');
    w.service.rulesChanged();
    expect(order).toContain('hold'); // at once, not after the capture is down
    await w.quiet();
    expect(order.indexOf('hold')).toBeLessThan(order.indexOf('mark'));
  });

  test('a hold that cannot be written is tried until it can, and nothing is transcribed meanwhile', async () => {
    const w = await forbidden({}, (x) => x.fail('hold', 'ENOSPC', 30));
    await w.pass(3700);
    expect(w.warnings).toEqual([]);
    await w.pass(56_300);
    expect(w.failing[0]?.times).toBe(30 - 10); // at once, four times in 4 s, then every 10 s
    expect(w.last.held).toBe(false);
    expect(w.last.marks).toEqual([]);
    expect(w.stt).toEqual([]);
    expect(w.service.openSessions()).toEqual([]); // a minute is enough to keep the app open for it
    expect(w.service.status().held).toEqual(['s1']);
    expect(w.warnings).toEqual([{ code: 'notHeld', sessionId: 's1' }]);
    await w.pass(600_000);
    expect(w.last.held).toBe(true);
    expect(w.last.marks).toEqual([{ finished: true }]);
    expect(w.stt).toEqual([]);
    expect(w.service.openSessions()).toEqual([]);
    expect(w.timers()).toBe(0);
  });

  test('an untyped error of the hold is tried again too', async () => {
    const w = await forbidden({}, (x) => x.fail('hold', 'UNTYPED', 2));
    await w.pass(10_000);
    expect(w.last.held).toBe(true);
  });

  test('a stop by the owner under a rule nobody told of holds as well', async () => {
    const w = await recording();
    await w.record(1000);
    w.decision = decision('never');
    await w.stop();
    await settled();
    expect(w.last.held).toBe(true);
    expect(w.stt).toEqual([]);
  });

  test('so does a recording that fails under one, which recovery would transcribe otherwise', async () => {
    const w = await recording();
    await w.record(1500);
    w.decision = decision('never');
    w.fail('append', 'ENOSPC', 99);
    await w.record(1000);
    expect(w.service.status().failure).toBe('ENOSPC');
    expect(w.last.held).toBe(true);
    expect(endings(w)).toMatchObject([{ failure: 'ENOSPC', held: true }]);
    expect(w.service.openSessions()).toEqual([]);
  });

  test('rules that cannot be read at the stop hold nothing', async () => {
    const w = await recording();
    w.decideThrows = true;
    await w.stop();
    await settled();
    expect(w.last.held).toBe(false);
    expect(w.stt).toHaveLength(1);
    expect(w.service.status().held).toEqual([]);
  });

  test('a rule that comes after the stop changes nothing', async () => {
    const w = await recording();
    await w.stop();
    w.decision = decision('never');
    w.service.rulesChanged();
    await settled();
    expect(w.last.held).toBe(false);
    expect(w.stt).toHaveLength(1);
  });

  test('a paused recording and one that is starting are held too', async () => {
    const paused = await recording();
    paused.service.pause();
    paused.decision = decision('never');
    paused.service.rulesChanged();
    await settled();
    expect(paused.last.held).toBe(true);
    const w = new World();
    w.startAnswers = 'wait';
    await w.service.start(REQUEST);
    w.decision = decision('never');
    w.service.rulesChanged();
    await settled();
    expect(w.last.held).toBe(true);
    expect(w.captures()).toBe(0);
  });

  test('the next recording goes its own way', async () => {
    const w = await forbidden();
    await settled();
    w.decision = decision('ask');
    expect(await w.service.start(REQUEST)).toMatchObject({ ok: true, sessionId: 's2' });
    await settled();
    await w.stop();
    await settled();
    expect(w.last.held).toBe(false);
    expect(w.stt.map((s) => s.meta.sessionId)).toEqual(['s2']);
    expect(w.service.status().held).toEqual(['s1']);
  });

  test('what the owner decided on is not reported any more', async () => {
    const w = await forbidden();
    await w.quiet();
    expect(w.service.heldDecided('s2', 'keep')).toBe(false);
    expect(w.service.status().held).toEqual(['s1']);
    expect(w.service.heldDecided('s1', 'keep')).toBe(true);
    expect(w.service.status().held).toEqual([]);
    expect(w.events.at(-1)).toMatchObject({ type: 'change', status: { held: [] } });
  });

  test('a hold that is not on disk yet cannot be decided on', async () => {
    const w = await forbidden({}, (x) => x.fail('hold', 'EIO', 5));
    expect(w.service.heldDecided('s1', 'keep')).toBe(false);
    expect(w.service.status().held).toEqual(['s1']);
    await w.pass(60_000);
    expect(w.last.held).toBe(true);
    expect(w.stt).toEqual([]);
  });
});

describe('gap marks', () => {
  const wall = (ms: number) => new Date(Date.parse('2026-11-24T18:00:00Z') + ms).toISOString();

  test('a sleep: how long it was and how much was written', async () => {
    const w = await recording();
    await w.record(1500);
    w.service.suspend();
    expect(w.last.gaps).toEqual([
      { gap: 1, channel: 'both', reason: 'sleep', offset: 24_000, start: wall(1500) },
    ]);
    w.jump(60_000);
    w.source.skip();
    w.service.wake();
    expect(gapsOf(w.last)).toEqual([
      {
        gap: 1,
        channel: 'both',
        reason: 'sleep',
        offset: 24_000,
        start: wall(1500),
        end: wall(61_500),
        realMs: 60_000,
        written: 960_000,
      },
    ]);
    expect(w.events.flatMap((e) => (e.type === 'gap' ? [e.mark] : []))).toEqual(w.last.gaps);
  });

  test('a night says eight hours and ten minutes', async () => {
    const w = await recording();
    await w.record(1000);
    w.service.suspend();
    w.jump(8 * 3_600_000);
    w.service.wake();
    expect(gapsOf(w.last)[0]).toMatchObject({ realMs: 28_800_000, written: 9_600_000 });
  });

  test('a pause: nothing is written of it, and a crash in it leaves its beginning', async () => {
    const w = await recording();
    await w.record(1000);
    w.service.pause();
    expect(gapsOf(w.last)).toEqual([
      { gap: 1, channel: 'both', reason: 'pause', offset: SEC, start: wall(1000) },
    ]);
    await w.pass(60_000);
    w.service.resume();
    expect(gapsOf(w.last)).toMatchObject([{ reason: 'pause', offset: SEC, realMs: 60_000, written: 0 }]);
  });

  test('a pause that begins in a sleep ends the sleep', async () => {
    const w = await recording();
    await w.record(1000);
    w.service.suspend();
    w.jump(5000);
    w.service.pause();
    w.jump(20_000);
    w.service.wake();
    w.service.resume();
    expect(gapsOf(w.last)).toMatchObject([
      { reason: 'sleep', realMs: 5000, written: 80_000 },
      { reason: 'pause', offset: 96_000, realMs: 20_000, written: 0 },
    ]);
  });

  test('a sleep in a pause is part of the pause', async () => {
    const w = await recording();
    w.service.pause();
    w.service.suspend();
    w.jump(5000);
    w.service.wake();
    w.service.resume();
    expect(gapsOf(w.last)).toMatchObject([{ reason: 'pause', realMs: 5000, written: 0 }]);
  });

  test('a stop ends what is open', async () => {
    const w = await recording();
    await w.record(1000);
    w.service.pause();
    await w.pass(7000);
    await w.stop();
    expect(gapsOf(w.last)).toMatchObject([{ reason: 'pause', realMs: 7000, written: 0, end: wall(8000) }]);
  });

  test('a lost channel: from its last sample to its first new one', async () => {
    const w = await recording();
    await w.record(2000);
    w.reacquireAnswers = 'wait';
    w.source.lose('me');
    await settled();
    expect(gapsOf(w.last)).toEqual([
      { gap: 1, channel: 'me', reason: 'lost', offset: 32_000, start: wall(2000) },
    ]);
    await w.record(1500);
    w.source.reacquireOk('me');
    await settled();
    await w.record(1000);
    expect(gapsOf(w.last)).toEqual([
      {
        gap: 1,
        channel: 'me',
        reason: 'lost',
        offset: 32_000,
        start: wall(2000),
        end: wall(3500),
        realMs: 1500,
        written: 24_000,
      },
    ]);
  });

  test('one that stays lost is closed at the stop', async () => {
    const w = await recording();
    await w.record(1000);
    w.reacquireAnswers = 'fail';
    w.source.lose('others');
    await w.record(30_000);
    await w.stop();
    expect(gapsOf(w.last)).toMatchObject([
      { channel: 'others', reason: 'lost', offset: SEC, realMs: 30_000, written: 30 * SEC },
    ]);
  });

  test('a channel that says nothing is marked while that lasts', async () => {
    const w = await recording();
    await w.record(1000);
    for (let t = 0; t < 10_000; t += 100) {
      await w.pass(100);
      w.source.deliver('me');
    }
    expect(gapsOf(w.last)).toMatchObject([
      { channel: 'others', reason: 'late', offset: SEC, start: wall(1000) },
    ]);
    expect(gapsOf(w.last)[0]).not.toHaveProperty('end');
    w.source.skip();
    await w.record(1000);
    expect(gapsOf(w.last)).toMatchObject([
      { channel: 'others', reason: 'late', realMs: 10_000, written: 10 * SEC },
    ]);
  });

  test('it is marked after more than six seconds', async () => {
    const w = await recording();
    await w.record(1000);
    await w.pass(6000);
    expect(w.last.gaps).toEqual([]);
    await w.pass(1000);
    expect(w.last.gaps).toHaveLength(2);
  });

  test('half a second without audio in the middle is marked once it is over, less is not', async () => {
    const w = await recording();
    await w.record(1000);
    w.jump(499);
    w.source.skip();
    await w.record(1000);
    expect(w.last.gaps).toEqual([]);
    w.jump(500);
    w.source.skip();
    await w.record(1000);
    expect(w.last.gaps).toMatchObject(
      CHANNELS.map((channel) => ({ channel, reason: 'late', realMs: 500, written: 8000 })),
    );
  });

  test('a capture that takes a while to come up', async () => {
    const w = new World();
    w.startAnswers = 'wait';
    await w.service.start(REQUEST);
    await w.pass(700);
    w.source.startOk();
    await settled();
    await w.record(1000);
    expect(w.last.gaps).toMatchObject(
      CHANNELS.map((channel) => ({
        channel,
        reason: 'start',
        offset: 0,
        start: wall(0),
        realMs: 700,
        written: 11_200,
      })),
    );
  });

  test('half a second without audio before a pause, a sleep and a stop is marked too, less is not', async () => {
    for (const [ms, count] of [
      [499, 0],
      [500, 2],
    ] as const)
      for (const action of ['pause', 'suspend', 'stop'] as const) {
        const w = await recording();
        await w.record(1000);
        w.jump(ms);
        w.service[action]();
        await w.quiet();
        const late = w.last.gaps.filter((g) => g.reason === 'late');
        expect(late).toHaveLength(count);
        for (const g of late) expect(g).toMatchObject({ offset: SEC, realMs: 500, written: 8000 });
      }
  });

  test('a wake without a sleep does not hide that a channel said nothing', async () => {
    const w = await recording();
    await w.record(1000);
    w.jump(2000);
    w.source.skip();
    w.service.wake();
    await settled();
    await w.record(1000);
    expect(gapsOf(w.last)).toMatchObject(
      CHANNELS.map((channel) => ({ channel, reason: 'late', offset: SEC, realMs: 2000 })),
    );
  });

  test('a channel that is marked already is not marked again at a stop', async () => {
    const w = await recording();
    await w.record(1000);
    w.reacquireAnswers = 'fail';
    w.source.lose('me');
    w.jump(2000);
    w.source.deliver('others');
    await w.stop();
    expect(gapsOf(w.last).map((g) => [g.channel, g.reason])).toEqual([['me', 'lost']]);
  });

  test('the time after a resume and a wake is measured from there', async () => {
    const w = await recording();
    await w.record(1000);
    w.service.pause();
    await w.pass(60_000);
    w.service.resume();
    await w.record(1000);
    w.service.suspend();
    w.jump(60_000);
    w.source.skip();
    w.service.wake();
    await settled();
    await w.record(1000);
    expect(gapsOf(w.last).map((g) => g.reason)).toEqual(['pause', 'sleep']);
  });

  test('what a channel did not say before a pause is not added to what it does not say after it', async () => {
    const w = await recording();
    await w.record(1000);
    w.jump(400);
    w.service.pause();
    await w.pass(5000);
    w.service.resume();
    w.jump(200);
    w.source.skip();
    await w.record(1000);
    expect(gapsOf(w.last).map((g) => g.reason)).toEqual(['pause']);
  });

  test('a stall of the whole app, longer than what is written of it', async () => {
    const w = await recording();
    await w.record(1000);
    w.jump(3_600_000);
    w.source.skip();
    await w.record(1000);
    const [stall] = gapsOf(w.last).filter((g) => g.channel === 'both');
    expect(stall).toMatchObject({
      reason: 'stall',
      written: 9_600_000 + (stall?.realMs ?? 0) * 16 - 57_600_000,
    });
    expect(stall?.realMs).toBeGreaterThanOrEqual(3_600_000);
    expect(stall?.realMs).toBeLessThanOrEqual(3_602_000);
  });

  test('a stall just longer than what is written of it, late in a recording', async () => {
    const w = await recording();
    await w.record(1000);
    await w.pass(60_000);
    w.jump(605_000);
    await w.pass(1000);
    const stalls = gapsOf(w.last).filter((g) => g.channel === 'both');
    expect(stalls).toMatchObject([{ reason: 'stall' }]);
    const [stall] = stalls;
    expect((stall?.realMs ?? 0) - (stall?.written ?? 0) / 16).toBe(5000);
    expect(stall?.realMs).toBeLessThanOrEqual(607_000);
    expect(stall?.offset).toBeGreaterThan(59 * SEC);
    expect(Date.parse(stall?.end ?? '') - Date.parse(stall?.start ?? '')).toBe(stall?.realMs);
  });

  test('an announced sleep and a pause are no stall', async () => {
    const w = await recording();
    w.service.suspend();
    w.jump(3_600_000);
    w.service.wake();
    await w.pass(2000);
    w.service.pause();
    w.jump(3_600_000);
    await w.pass(2000);
    w.service.resume();
    await w.pass(2000);
    expect(gapsOf(w.last).flatMap((g) => (g.channel === 'both' ? [g.reason] : []))).toEqual([
      'sleep',
      'pause',
    ]);
  });

  test('the wall clock going astray does not change the length', async () => {
    const w = await recording();
    w.service.pause();
    await w.pass(5000);
    w.wall -= 86_400_000;
    w.service.resume();
    expect(gapsOf(w.last)).toMatchObject([{ realMs: 5000, end: wall(5000 - 86_400_000) }]);
  });

  test('marks that cannot be written are told once, are written later, and stop nothing', async () => {
    const w = await recording();
    await w.record(1000);
    w.fail('gaps', 'ENOSPC', 3);
    w.service.pause();
    w.service.resume();
    expect(w.service.pause()).toBe(true);
    expect(w.last.gaps).toEqual([]);
    expect(w.warnings).toEqual([{ code: 'gapsNotSaved', sessionId: 's1' }]);
    expect(w.service.status().state).toBe('paused');
    w.service.resume();
    expect(gapsOf(w.last).map((g) => [g.gap, g.reason, g.written])).toEqual([
      [1, 'pause', 0],
      [2, 'pause', 0],
    ]);
    await w.record(1000);
    await w.stop();
    await settled();
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, 2 * SEC]]);
    expect(w.last.marks).toEqual([{ finished: true }]);
  });

  test('an error of another kind is no different', async () => {
    const w = await recording();
    w.fail('gaps', 'UNTYPED', 99);
    expect(w.service.pause()).toBe(true);
    w.service.resume();
    await w.stop();
    await settled();
    expect(w.warnings).toEqual([{ code: 'gapsNotSaved', sessionId: 's1' }]);
    expect(w.last.marks).toEqual([{ finished: true }]);
  });

  test('marks left over are written at the stop', async () => {
    const w = await recording();
    w.fail('gaps', 'EIO', 2);
    w.service.pause();
    w.service.resume();
    expect(w.last.gaps).toEqual([]);
    await w.stop();
    expect(gapsOf(w.last)).toHaveLength(1);
  });
});

describe('a long silence is written in pieces', () => {
  // Ten minutes asleep, then a second of audio that has arrived.
  async function slept(): Promise<World> {
    const w = await recording();
    await w.record(1000);
    w.service.suspend();
    w.jump(600_000);
    w.source.skip();
    w.service.wake();
    await settled();
    w.jump(1000);
    for (const c of CHANNELS) w.source.deliver(c);
    return w;
  }
  const appends = (s: Session) => CHANNELS.reduce((n, c) => n + (s.sinks[c]?.parts.length ?? 0), 0);
  const ranges = (to = 602) => [
    [0, SEC],
    [601 * SEC, to * SEC],
  ];
  // Lets the event loop turn, and sees how much each turn writes.
  async function turns(w: World, s: Session): Promise<number[]> {
    const each: number[] = [];
    for (let i = 0; i < 2000 && w.service.status().writing.includes(s.meta.sessionId); i++) {
      const before = appends(s);
      await w.turn();
      each.push(appends(s) - before);
    }
    return each;
  }

  test('stop writes one append and leaves the rest to later turns, one each', async () => {
    const w = await slept();
    const before = appends(w.last);
    w.service.stop();
    await settled();
    expect(appends(w.last) - before).toBeLessThanOrEqual(1);
    expect(w.captures()).toBe(0);
    expect(w.service.status()).toMatchObject({ state: 'stopping', writing: ['s1'] });
    await settled();
    expect(w.indicator).toBe(false);
    expect(w.last.marks).toEqual([]);
    expect(w.stt).toEqual([]);
    const each = await turns(w, w.last);
    expect(Math.max(...each)).toBe(1);
    expect(each.length).toBeGreaterThan(200);
    expect(w.events.filter((e) => e.type === 'change').at(-1)).toMatchObject({ status: { writing: [] } });
    expect(w.openSinks()).toBe(0);
    expect(w.last.marks).toEqual([{ finished: true }]);
    expect(w.stt).toHaveLength(1);
    expect(w.service.status().writing).toEqual([]);
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual(ranges());
    expect(counts(w.last)).toEqual([602 * SEC, 602 * SEC]);
  });

  test('so does a pause, and nothing captured after it is written', async () => {
    const w = await slept();
    const before = appends(w.last);
    expect(w.service.pause()).toBe(true);
    expect(appends(w.last) - before).toBeLessThanOrEqual(1);
    expect(w.source.held).toBe(true);
    w.source.send('me', 602 * SEC, 1600);
    expect(Math.max(...(await turns(w, w.last)))).toBe(1);
    expect(w.service.status().state).toBe('paused');
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual(ranges());
    expect(counts(w.last)).toEqual([602 * SEC, 602 * SEC]);
  });

  test('audio captured after a resume stays behind what is still to be written', async () => {
    const w = await slept();
    w.service.pause();
    w.service.resume();
    for (let i = 0; i < 10; i++) {
      w.jump(100);
      for (const c of CHANNELS) w.source.deliver(c);
    }
    w.service.stop();
    await settled();
    expect(w.service.status().writing).toEqual(['s1']);
    await turns(w, w.last);
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual(ranges(603));
  });

  test('a late sample from before a pause does not get in while the silence is written', async () => {
    const w = await slept();
    const run = w.source.run();
    w.service.pause();
    w.service.resume();
    w.source.send('me', 100 * SEC, 1600, run);
    w.source.send('me', 100 * SEC, 1600);
    w.service.stop();
    await settled();
    await turns(w, w.last);
    expect(audio(w.last, 'me')).toEqual(ranges());
  });

  test('the recording that goes on writes it in turns as well', async () => {
    const w = await slept();
    const before = appends(w.last);
    for (let i = 0; i < 10; i++) {
      w.jump(100);
      for (const c of CHANNELS) w.source.deliver(c);
    }
    expect(appends(w.last) - before).toBeLessThanOrEqual(1);
    const each: number[] = [];
    for (let i = 0; i < 300; i++) {
      const n = appends(w.last);
      await w.turn();
      each.push(appends(w.last) - n);
    }
    expect(Math.max(...each)).toBe(1);
    w.service.stop();
    await settled();
    await turns(w, w.last);
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual(ranges(603));
  });

  test('the machine going to sleep again is not held up either', async () => {
    const w = await slept();
    const before = appends(w.last);
    w.service.suspend();
    expect(appends(w.last) - before).toBeLessThanOrEqual(1);
  });

  test('the next recording starts while the last one is still written', async () => {
    const w = await slept();
    const first = w.last;
    w.service.stop();
    await settled();
    expect(await w.service.start(REQUEST)).toMatchObject({ ok: true, sessionId: 's2' });
    await settled();
    expect(w.service.openSessions()).toEqual(['s1', 's2']);
    for (let i = 0; i < 20; i++) {
      w.jump(100);
      for (const c of CHANNELS) w.source.deliver(c);
      await w.turn();
    }
    await turns(w, first);
    w.service.stop();
    await settled();
    await w.quiet();
    for (const c of CHANNELS) {
      expect(audio(first, c)).toEqual(ranges());
      expect(audio(w.last, c, 1)).toEqual([[0, 2 * SEC]]);
    }
    expect(w.stt.map((s) => s.meta.sessionId).sort()).toEqual(['s1', 's2']);
  });

  test('a held recording is held at once and finished when all is written', async () => {
    const w = await slept();
    w.decision = decision('never');
    w.service.rulesChanged();
    expect(w.last.held).toBe(true);
    expect(w.last.marks).toEqual([]);
    await turns(w, w.last);
    expect(w.last.marks).toEqual([{ finished: true }]);
    expect(w.stt).toEqual([]);
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual(ranges());
  });

  test('a disk that fails once meanwhile loses nothing', async () => {
    const w = await slept();
    w.service.stop();
    await settled();
    await w.turn();
    w.fail('append others', 'EIO');
    await turns(w, w.last);
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual(ranges());
    expect(w.last.marks).toEqual([{ finished: true }]);
  });

  test.each(['ENOSPC', 'EIO'])(
    'a disk that fails meanwhile (%s) fails the session and keeps what is there',
    async (code) => {
      const w = await slept();
      w.service.stop();
      await settled();
      await w.turn();
      w.fail('append', code, 999);
      await turns(w, w.last);
      expect(w.service.status()).toMatchObject({ state: 'idle', failure: code, writing: [] });
      expect(w.openSinks()).toBe(0);
      expect(w.last.marks).toEqual([]);
      expect(w.stt).toEqual([]);
      expect(endings(w)).toMatchObject([{ failure: code }]);
      expect(w.warnings.map((x) => x.code)).toEqual(code === 'ENOSPC' ? ['diskFull'] : []);
      expect(w.service.openSessions()).toEqual([]);
      const [me = 0, others = 0] = counts(w.last);
      expect(Math.abs(me - others)).toBeLessThanOrEqual(5 * SEC);
      expect(w.timers()).toBe(0);
    },
  );

  test('the same, told, while the next recording runs, which goes on', async () => {
    const w = await slept();
    const first = w.last;
    w.service.stop();
    await settled();
    await w.service.start(REQUEST);
    await settled();
    w.fail('append', 'ENOSPC', 2);
    await turns(w, first);
    expect(w.service.status()).toMatchObject({ state: 'recording', sessionId: 's2' });
    expect(w.warnings).toEqual([{ code: 'diskFull', sessionId: 's1' }]);
    expect(first.marks).toEqual([]);
    expect(endings(w)).toMatchObject([{ failure: 'ENOSPC', meta: { sessionId: 's1' } }]);
  });

  test('and while the next one is being finished', async () => {
    const w = await slept();
    const first = w.last;
    w.service.stop();
    await settled();
    await w.service.start(REQUEST);
    await settled();
    w.service.stop();
    await settled();
    await settled();
    expect(w.service.status()).toMatchObject({ state: 'stopping', sessionId: 's2' });
    w.fail('append', 'ENOSPC', 2);
    await turns(w, first);
    expect(w.service.status()).toMatchObject({ state: 'stopping', sessionId: 's2' });
    expect(w.warnings).toEqual([{ code: 'diskFull', sessionId: 's1' }]);
  });

  test('a disk that fails in a pause ends the recording', async () => {
    const w = await slept();
    w.service.pause();
    w.fail('append', 'ENOSPC', 999);
    await w.turn();
    expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'ENOSPC' });
    expect(w.openSinks()).toBe(0);
    expect(w.captures()).toBe(0);
  });

  test('a capture that fails then leaves nothing unwritten', async () => {
    const w = await slept();
    w.pauseThrows = true;
    w.service.pause();
    expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'pause-failed', writing: ['s1'] });
    expect(w.service.openSessions()).toEqual(['s1']);
    await turns(w, w.last);
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual(ranges());
    expect(w.openSinks()).toBe(0);
    expect(endings(w)).toMatchObject([{ failure: 'pause-failed', meta: { finished: false } }]);
    expect(w.service.openSessions()).toEqual([]);
  });
});

describe('what it depends on', () => {
  test('a source and a transcription that throw at once fail like ones that reject', async () => {
    const w = new World();
    w.onSource = (source) => {
      source.start = () => {
        throw new Error('no window');
      };
    };
    await w.service.start(REQUEST);
    await settled();
    expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'capture-failed' });
    const x = await recording({
      finalizeStt: () => {
        throw new Error('no model');
      },
    });
    x.service.stop();
    await x.quiet();
    expect(x.service.status()).toMatchObject({ state: 'idle', failure: 'transcription-failed' });
  });

  test('a capture that comes up long after its stop and does not go down is told', async () => {
    const w = new World();
    w.startAnswers = 'wait';
    await w.service.start(REQUEST);
    w.source.ignoresStop = true;
    await w.stop();
    await w.pass(60_000);
    w.stopAnswers = 'never';
    w.source.startOk();
    await w.pass(60_000);
    expect(w.warnings).toEqual([{ code: 'captureStuck', sessionId: 's1' }]);
    expect(w.indicator).toBe(true);
  });

  test('settings that cannot be read give the defaults', async () => {
    const w = await recording({
      settings: () => {
        throw new Error('settings file');
      },
    });
    await w.record(3000);
    await w.stop();
    for (const c of CHANNELS) expect(audio(w.last, c)).toEqual([[0, 3 * SEC]]);
  });

  test('warnings and the indicator going off may throw', async () => {
    const w = await recording({
      warn: () => {
        throw new Error('no notification');
      },
    });
    w.fail('append', 'ENOSPC', 99);
    await w.record(2000);
    await settled();
    expect(w.captures()).toBe(0);
    expect(w.openSinks()).toBe(0);
    expect(w.service.status().state).toBe('idle');
  });

  test('a resume that cannot be carried out opens both channels again', async () => {
    const w = await recording();
    w.service.pause();
    w.source.resume = () => {
      throw new Error('no window');
    };
    w.service.resume();
    await settled();
    expect(w.source.calls.slice(-2)).toEqual(['reacquire me', 'reacquire others']);
  });
});

describe("a video's sound: the system audio alone, never the microphone", () => {
  const VIDEO: StartRequest = {
    title: 'Keynote 2026 - YouTube',
    source: 'adhoc',
    channels: ['others'],
    link: 'https://www.example.com/watch?v=1',
    app: 'Google Chrome',
  };
  async function video(over: ConstructorParameters<typeof World>[0] = {}): Promise<World> {
    const w = new World(over);
    expect(await w.service.start(VIDEO)).toEqual({ ok: true, sessionId: 's1' });
    await settled();
    return w;
  }

  test('the source is asked for the others alone; Me is silence as long as Others, with no gap and no warning', async () => {
    const w = await video();
    expect(w.source.calls[0]).toBe('start others');
    expect(w.source.up).toEqual({ me: false, others: true });
    await w.record(30_000);
    await w.stop();
    const [me, others] = counts(w.last);
    expect(me).toBe(others);
    expect(audio(w.last, 'me')).toEqual([]);
    expect(audio(w.last, 'others')).toEqual([[0, others ?? 0]]);
    expect(w.warnings).toEqual([]);
    expect(w.service.status().lost).toEqual([]);
    expect(gapsOf(w.last).filter((g) => g.channel === 'me')).toEqual([]);
    expect(w.source.calls.filter((c) => c.startsWith('reacquire'))).toEqual([]);
  });

  test('a sleep and a wake, and a pause and a resume, never ask for the microphone', async () => {
    const w = await video();
    await w.record(2000);
    w.service.suspend();
    w.service.wake();
    await w.pass(30_000);
    w.service.pause();
    await settled();
    w.service.resume();
    await w.record(2000);
    expect(w.source.calls.filter((c) => c === 'reacquire me')).toEqual([]);
    expect(w.warnings.map((x) => x.code)).not.toContain('channelLost');
  });

  test('an ended microphone a source tells of anyway is no loss', async () => {
    const w = await video();
    await w.record(1000);
    w.source.up.me = true; // a source that says so wrongly
    w.source.lose('me');
    await w.record(30_000);
    expect(w.source.calls.filter((c) => c === 'reacquire me')).toEqual([]);
    expect(w.warnings).toEqual([]);
  });

  test('a chunk of the microphone that comes anyway is never written', async () => {
    const w = await video();
    await w.record(1000);
    w.source.send('me', w.source.place(), 1600);
    await w.record(1000);
    await w.stop();
    expect(audio(w.last, 'me')).toEqual([]);
  });

  test('the lost system audio is tried again as in any recording', async () => {
    const w = await video();
    await w.record(1000);
    w.reacquireAnswers = 'fail';
    w.source.lose('others');
    await w.record(30_000);
    expect(w.source.calls.filter((c) => c === 'reacquire others')).toHaveLength(3);
    expect(w.warnings).toEqual([{ code: 'channelLost', sessionId: 's1' }]);
  });

  test('the page and the app are facts of the session, and a request without them has none', async () => {
    const w = await video();
    expect(w.last.meta).toMatchObject({
      title: 'Keynote 2026 - YouTube',
      source: 'adhoc',
      link: 'https://www.example.com/watch?v=1',
      app: 'Google Chrome',
    });
    const plain = await recording();
    expect(plain.last.meta.link).toBeUndefined();
    expect(plain.last.meta.app).toBeUndefined();
    expect(plain.source.calls[0]).toBe('start');
  });
});

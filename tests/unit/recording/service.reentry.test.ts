import { expect, test, vi } from 'vitest';
import { CALL_END_QUIET_SEC } from '../../../src/core/recording/callEnd.ts';
import { DiskWriteError } from '../../../src/core/recording/disk.ts';
import type { Channel } from '../../../src/shared/types.ts';
import { CHANNELS, type FakeSink, REQUEST, type Session, sampleAt, settled, World } from './fakes.ts';

// A call into the service from inside its own pump. Two ways were found (2026-11-27): a listener that stops the
// recording at a change the levels of a block made (the end of a call does that, src/main/recording.ts), and the
// test driver's inspector, which ran a pause in the middle of an append (tests/e2e/recording.spec.ts).

vi.setConfig({ testTimeout: 120_000 });

const SEC = 16_000;

const counts = (s: Session) => CHANNELS.map((c) => s.sinks[c]?.samplesWritten());

// Seconds of levels the recording ended with, per side: one for each second of a block that had audio in it.
function levelSec(w: World): Record<Channel, number> {
  const ended = w.events.flatMap((e) => (e.type === 'ended' ? [e] : []));
  expect(ended).toHaveLength(1);
  const sum = (c: Channel) => Object.values(ended[0]?.levels?.[c] ?? {}).reduce((a, b) => a + b, 0);
  return { me: sum('me'), others: sum('others') };
}

// Every append of both sinks, and when a sink was closed, in order.
function journal(w: World): string[] {
  const log: string[] = [];
  w.onSink = (sink: FakeSink) => {
    sink.onAppend = (pcm) => log.push(`append ${sink.c} ${sink.samplesWritten()}+${pcm.length}`);
    const close = sink.close.bind(sink);
    sink.close = () => {
      log.push(`close ${sink.c}`);
      close();
    };
  };
  return log;
}

test('a listener that stops the recording at a change a block made runs after the pump, not inside it', async () => {
  const w = new World();
  const log = journal(w);
  const inPump: boolean[] = [];
  let armed = false;
  // As the end of a call does (src/main/recording.ts, callEnd.ts): once its countdown is over, the next change
  // stops the recording. Here the change is the one the levels of a block make when both sides fall quiet.
  w.service.on((e) => {
    if (!armed || e.type !== 'change' || inPump.length > 0) return;
    inPump.push((new Error().stack ?? '').includes('SessionAudio.pump'));
    log.push('stop');
    w.service.stop();
  });
  await w.service.start(REQUEST);
  await settled();
  await w.record(3000); // the fake source is loud on both sides: the other side was heard
  armed = true;
  for (let i = 0; i < CALL_END_QUIET_SEC + 5 && inPump.length === 0; i++) {
    await w.pass(1000);
    w.source.skip();
    for (const c of CHANNELS)
      w.source.raw(c, new Int16Array(SEC), { run: w.source.run(), offset: w.source.place() - SEC });
  }
  expect(inPump).toHaveLength(1);
  await w.quiet();
  await w.pass(10_000);
  w.stt[0]?.answer.resolve();
  await settled();
  expect(inPump).toEqual([false]);
  expect(w.openSinks()).toBe(0);
  const [me, others] = counts(w.last);
  expect(me).toBe(others);
  // Nothing is appended after a file is closed, and no block is heard twice or written to no file.
  expect(log).toContain('close me');
  expect(log.slice(log.indexOf('close me')).filter((l) => l.startsWith('append'))).toEqual([]);
  const sec = levelSec(w);
  for (const c of CHANNELS) expect(sec[c]).toBeLessThanOrEqual((me ?? 0) / SEC + 1e-9);
});

// The same after the app was blocked for a while, as on a loaded Mac: many seconds wait to be written, and the
// pump whose block turns the change has more to write. The stop must still close both files and end the session.
test('with blocks waiting behind it, a stop at a change a block made still ends the recording', async () => {
  const w = new World();
  const log = journal(w);
  let stops = 0;
  let armed = false;
  w.service.on((e) => {
    if (!armed || e.type !== 'change' || stops > 0) return;
    stops++;
    log.push('stop');
    w.service.stop();
  });
  await w.service.start(REQUEST);
  await settled();
  await w.record(3000); // loud on both sides: the other side was heard
  armed = true;
  w.source.skip();
  let at = w.source.place();
  const quiet = (sec: number) => {
    for (let i = 0; i < sec; i++) {
      for (const c of CHANNELS) w.source.raw(c, new Int16Array(SEC), { run: w.source.run(), offset: at });
      at += SEC;
    }
  };
  // Blocked: no timer runs for 30 s, and then the capture gives all of it at once, silence on both sides.
  w.jump(30_000);
  quiet(30);
  await w.pass(10_000);
  w.stt[0]?.answer.resolve();
  await settled();
  expect(stops).toBe(1);
  expect(w.openSinks()).toBe(0);
  expect(w.events.filter((e) => e.type === 'ended')).toHaveLength(1);
  const [me, others] = counts(w.last);
  expect(others).toBe(me);
  // All that was captured before the stop is there, each sample where it belongs.
  expect(me).toBeGreaterThanOrEqual(33 * SEC);
  for (const c of CHANNELS)
    for (const [i, x] of (w.last.sinks[c]?.all() ?? new Int16Array()).entries())
      if (x !== 0) expect(x).toBe(sampleAt(0, c, i));
  expect(log.slice(log.indexOf('close me')).filter((l) => l.startsWith('append'))).toEqual([]);
});

// The same with the stop made from inside an append, as the test driver's inspector can: no listener is in
// between, so only the owner of the writing timer decides that the files are closed.
test('with blocks waiting behind it, a stop from inside an append still ends the recording', async () => {
  const w = new World();
  let stopped = false;
  w.onSink = (sink) => {
    sink.onAppend = () => {
      if (!armed || stopped || sink.c !== 'me') return;
      stopped = true;
      w.service.stop();
    };
  };
  let armed = false;
  await w.service.start(REQUEST);
  await settled();
  await w.record(3000);
  w.source.skip();
  let at = w.source.place();
  w.jump(30_000);
  for (let i = 0; i < 30; i++) {
    for (const c of CHANNELS) w.source.raw(c, new Int16Array(SEC), { run: w.source.run(), offset: at });
    at += SEC;
    armed = i === 29; // the stop comes with the first append after all of it was given
  }
  await w.pass(10_000);
  w.stt[0]?.answer.resolve();
  await settled();
  expect(stopped).toBe(true);
  expect(w.openSinks()).toBe(0);
  expect(w.events.filter((e) => e.type === 'ended')).toHaveLength(1);
  const [me, others] = counts(w.last);
  expect(others).toBe(me);
});

// With one append a turn, a block's levels are heard after the last append of its turn, so a change and a failed
// append do not meet in one pump of the app. A call from inside an append (the test driver's inspector) can
// make them meet: it turns the suggestion to stop, and then the disk fails.
test('a disk that fails in a pump that told a change is handled before a listener stops the recording', async () => {
  const w = new World();
  w.settings = { stopAfterSilenceSec: 2 };
  const seen: string[] = [];
  w.service.on((e) => {
    if (e.type !== 'stopSuggested' || seen.length > 0) return;
    const now = w.service.status();
    seen.push(`${now.state} ${now.failure ?? '-'}`);
    w.service.stop();
  });
  await w.service.start(REQUEST);
  await settled();
  await w.record(3000);
  const me = w.last.sinks.me as FakeSink;
  me.append = () => {
    // Nobody has spoken for 3 s, the transcription says, and then the disk fails.
    w.service.speech('s1', { quietSec: 3, placeSec: 3, spokeAtSec: 0 });
    throw new DiskWriteError('recording', 'EIO');
  };
  await w.record(1000);
  await w.pass(10_000);
  // The listener hears of the suggestion only after the disk error has ended the recording.
  expect(seen).toEqual(['idle EIO']);
  expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'EIO', indicator: false });
  expect(w.openSinks()).toBe(0);
  expect(w.captures()).toBe(0);
  expect(w.stt).toEqual([]);
  expect(w.events.flatMap((e) => (e.type === 'ended' ? [e] : []))).toMatchObject([
    { failure: 'EIO', meta: { finished: false } },
  ]);
});

test('a pause that comes inside an append of the second side writes no block twice', async () => {
  const w = new World();
  const log = journal(w);
  let paused: boolean | undefined;
  // The shape of the trace of 2026-11-27: the pause runs while the others half of the first block is appended.
  const sinkOpened = w.onSink;
  w.onSink = (sink) => {
    sinkOpened(sink);
    const append = sink.onAppend;
    sink.onAppend = (pcm) => {
      append(pcm);
      if (sink.c === 'others' && paused === undefined) {
        log.push('pause');
        paused = w.service.pause();
      }
    };
  };
  await w.service.start(REQUEST);
  await settled();
  await w.record(3000);
  expect(paused).toBe(true);
  expect(w.service.resume()).toEqual({ ok: true });
  await w.record(2000);
  await w.stop();
  await w.pass(10_000);
  w.stt[0]?.answer.resolve();
  await settled();
  const [me, others] = counts(w.last);
  expect(others).toBe(me);
  // Both files hold each captured sample once, where it belongs, and silence elsewhere.
  for (const c of CHANNELS) {
    const all = w.last.sinks[c]?.all() ?? new Int16Array();
    for (const [i, x] of all.entries()) if (x !== 0) expect(x).toBe(sampleAt(0, c, i));
  }
  const sec = levelSec(w);
  for (const c of CHANNELS) expect(sec[c]).toBeLessThanOrEqual((me ?? 0) / SEC + 1e-9);
});

test.each([
  ['the pause timer', false],
  ['the answer of the source', true],
])(
  'a resume that comes inside the end of the tail, after %s, leaves the clock running',
  async (_, answers) => {
    // The test driver's inspector ran a resume at the read of the clock inside the end of a pause's tail (measured
    // 2026-11-29 in the test build: endTail, SessionAudio.seal, place, monotonic). The clock is read here, and the
    // resume runs at the first read from inside endTail, as it did there.
    const box: { w?: World; armed: boolean; resumed?: unknown } = { armed: false };
    const w = new World({
      clock: {
        now: () => new Date(box.w?.wall ?? 0),
        monotonic: () => {
          if (box.armed && (new Error().stack ?? '').includes('endTail')) {
            box.armed = false;
            box.resumed = box.w?.service.resume();
          }
          return box.w?.mono ?? 0;
        },
      },
    });
    box.w = w;
    w.tail = answers; // a source that still had audio answers the pause, and that ends the tail at once
    await w.service.start(REQUEST);
    await settled();
    await w.record(1000);
    box.armed = true;
    expect(w.service.pause()).toBe(true);
    await w.pass(2500);
    expect(box.resumed).toEqual({ ok: true });
    const { state, recordedMs } = w.service.status();
    expect(state).toBe('recording');
    await w.record(1000);
    // Recording, and the clock, the source and the files say so.
    expect(w.service.status()).toMatchObject({ state: 'recording', recordedMs: recordedMs + 1000 });
    expect(w.source.held).toBe(false);
    await w.stop();
    expect(counts(w.last)).toEqual([((recordedMs + 1000) * SEC) / 1000, ((recordedMs + 1000) * SEC) / 1000]);
    // The second after the resume is audio of the source on both sides, not silence.
    for (const c of CHANNELS)
      expect(
        w.last.sinks[c]
          ?.all()
          .subarray(-SEC)
          .every((x) => x !== 0),
      ).toBe(true);
  },
);

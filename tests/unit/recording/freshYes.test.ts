import { describe, expect, test } from 'vitest';
import type { RuleDecision } from '../../../src/shared/types.ts';
import { CHANNELS, decision, REQUEST, settled, World } from './fakes.ts';

const SEC = 16_000;

async function recording(over: ConstructorParameters<typeof World>[0] = {}): Promise<World> {
  const w = new World(over);
  await w.service.start(REQUEST);
  await settled();
  await w.record(1000);
  return w;
}
const codes = (w: World) => w.warnings.map((x) => x.code);

describe('after a sleep the microphone needs a fresh yes', () => {
  test('a start that is being prepared is cancelled, and the owner is told on the wake', async () => {
    const w = new World();
    w.fail('create', 'EBUSY');
    const result = w.service.start(REQUEST);
    w.service.suspend();
    expect(await result).toEqual({ ok: false, reason: 'asleep' });
    expect(w.service.status().preparing).toBe(false);
    expect(codes(w)).toEqual([]);
    w.jump(3_600_000);
    w.service.wake();
    expect(codes(w)).toEqual(['startCancelled']);
    await w.pass(10_000);
    expect(w.sources).toEqual([]);
    expect(w.indicatorLog).toEqual([]);
    w.service.suspend();
    w.service.wake();
    expect(codes(w)).toEqual(['startCancelled']); // once
    expect(await w.service.start(REQUEST)).toMatchObject({ ok: true });
  });

  test('so is one that waits for the capture before it to go down', async () => {
    const w = await recording();
    w.stopAnswers = 'fail';
    w.service.stop();
    await settled();
    await w.service.start(REQUEST);
    w.service.suspend();
    expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'asleep' });
    w.stopAnswers = 'ok';
    w.service.wake();
    await w.pass(20_000);
    expect(w.sources).toHaveLength(1);
    expect(codes(w)).toEqual(['startCancelled']);
    expect(w.last.held).toBe(false);
  });

  test('an auto start while asleep is refused; a click is a yes', async () => {
    const w = new World();
    w.decision = decision('auto');
    w.service.suspend();
    expect(await w.service.autoStart(REQUEST)).toEqual({ ok: false, reason: 'asleep' });
    expect(await w.service.start(REQUEST)).toMatchObject({ ok: true });
    await w.stop();
    expect(await w.service.autoStart(REQUEST)).toMatchObject({ ok: true });
  });

  test('rules that cannot be read keep it paused, with a warning, and a later yes goes on', async () => {
    const w = await recording();
    w.service.suspend();
    w.jump(5000);
    w.decideThrows = true;
    w.service.wake();
    await w.quiet();
    expect(w.service.status().state).toBe('paused');
    expect(w.source.held).toBe(true);
    expect(w.source.calls.filter((c) => c.startsWith('reacquire'))).toEqual([]);
    expect(codes(w)).toEqual(['rulesUnknown']);
    expect(w.service.resume()).toEqual({ ok: false, reason: 'rules-unknown' });
    expect(codes(w)).toEqual(['rulesUnknown', 'rulesUnknown']);
    w.decideThrows = false;
    expect(w.service.resume()).toEqual({ ok: true });
    await w.record(1000);
    await w.stop();
    expect(w.last.gaps.filter((g) => g.end !== undefined).map((g) => g.reason)).toEqual(['sleep', 'pause']);
    for (const c of CHANNELS) expect(w.last.sinks[c]?.samplesWritten()).toBe(7 * SEC);
  });

  test('an answer that is none counts as unreadable', async () => {
    const w = await recording();
    w.service.suspend();
    w.decision = {} as RuleDecision;
    w.service.wake();
    expect(w.service.status().state).toBe('paused');
  });

  test('a wake without a sleep asks the rules as well', async () => {
    const w = await recording();
    w.decideThrows = true;
    w.service.wake();
    expect(w.service.status().state).toBe('paused');
  });
});

describe('a click in an announced sleep', () => {
  const heard = (w: World, from: number) =>
    CHANNELS.map(
      (c) => (w.last.sinks[c]?.all() ?? new Int16Array()).subarray(from).filter((x) => x !== 0).length,
    );

  test('on record is a wake for the recording that sleeps, and says so', async () => {
    const w = await recording();
    w.service.suspend();
    w.jump(5000);
    w.source.skip();
    expect(await w.service.start(REQUEST)).toEqual({
      ok: false,
      reason: 'already-recording',
      woke: 'recording',
    });
    await settled();
    expect(w.source.calls.slice(1)).toEqual(['reacquire me', 'reacquire others']);
    expect(w.service.status().state).toBe('recording');
    await w.record(600_000, 1000);
    await w.stop();
    expect(heard(w, 6 * SEC)).toEqual([600 * SEC, 600 * SEC]);
    expect(codes(w)).toEqual([]);
  });

  test('on record leaves a paused recording paused, and says so; resume then records', async () => {
    const w = await recording();
    w.service.pause();
    w.service.suspend();
    expect(await w.service.start(REQUEST)).toEqual({
      ok: false,
      reason: 'already-recording',
      woke: 'paused',
    });
    expect(w.service.status().state).toBe('paused');
    expect(w.service.resume()).toEqual({ ok: true });
    await settled();
    expect(w.service.status().state).toBe('recording');
    expect(w.source.held).toBe(false);
  });

  test('on resume is a wake and a resume, for a recording that sleeps and for a paused one', async () => {
    for (const paused of [false, true]) {
      const w = await recording();
      if (paused) w.service.pause();
      w.service.suspend();
      w.jump(5000);
      w.source.skip();
      expect(w.service.resume()).toEqual({ ok: true });
      await settled();
      expect(w.service.status().state).toBe('recording');
      await w.record(1000);
      await w.stop();
      expect(heard(w, SEC)).toEqual([SEC, SEC]);
    }
  });

  test('asks the rules: never ends and holds it, no answer keeps it paused', async () => {
    const never = await recording();
    never.service.suspend();
    never.decision = decision('never');
    expect(never.service.resume()).toEqual({ ok: false, reason: 'never-record' });
    await never.quiet();
    expect(never.last.held).toBe(true);
    const w = await recording();
    w.service.suspend();
    w.decideThrows = true;
    expect(w.service.resume()).toEqual({ ok: false, reason: 'rules-unknown' });
    expect(w.service.status().state).toBe('paused');
    expect(w.source.held).toBe(true);
    expect(codes(w)).toEqual(['rulesUnknown']);
    const v = await recording();
    v.service.suspend();
    v.decideThrows = true;
    expect(await v.service.start(REQUEST)).toEqual({
      ok: false,
      reason: 'already-recording',
      woke: 'paused',
    });
    expect(v.source.held).toBe(true);
  });

  test('a recording that the click ended does not stand in the way of the start', async () => {
    let answers: RuleDecision[] = [];
    const w = await recording({ decide: () => answers.shift() ?? decision('ask') });
    w.service.suspend();
    answers = [decision('never')];
    expect(await w.service.start(REQUEST)).toEqual({ ok: true, sessionId: 's2' });
    await w.quiet();
    expect(w.sessions[0]?.held).toBe(true);
    expect(w.service.status()).toMatchObject({ state: 'recording', sessionId: 's2' });
  });

  test('after it, a second sleep and a wake do not open the microphone for a forbidden call', async () => {
    const w = await recording();
    w.service.pause();
    w.service.suspend();
    await w.service.start(REQUEST);
    w.service.resume();
    await settled();
    w.service.suspend();
    const before = w.source.calls.length;
    w.forbidden = true;
    w.service.wake();
    await settled();
    expect(w.service.status().state).toBe('paused');
    expect(w.source.held).toBe(true);
    expect(w.source.calls.slice(before).filter((c) => c !== 'pause')).toEqual([]);
    expect(codes(w)).toEqual(['callForbidden']);
  });

  test('a forbidden call keeps a click from going on as well', async () => {
    const w = await recording();
    w.service.suspend();
    w.forbidden = true;
    expect(w.service.resume()).toEqual({ ok: false, reason: 'never-record' });
    expect(w.service.status().state).toBe('paused');
    expect(w.last.held).toBe(false);
    expect(codes(w)).toEqual(['callForbidden']);
  });

  test('the second wake, of the system, changes nothing more', async () => {
    const w = await recording();
    w.service.suspend();
    w.service.resume();
    await settled();
    await w.record(1000);
    w.service.wake();
    await settled();
    await w.record(1000);
    await w.stop();
    expect(heard(w, 0)).toEqual([3 * SEC, 3 * SEC]);
  });
});

describe('audio from before a wake that is delivered after it', () => {
  const real = (w: World) =>
    CHANNELS.map((c) =>
      (w.last.sinks[c]?.all() ?? new Int16Array()).reduce((n, x) => n + (x === 0 ? 0 : 1), 0),
    );
  const wakes: Record<string, (w: World) => unknown> = {
    wake: (w) => w.service.wake(),
    resume: (w) => w.service.resume(),
    record: (w) => w.service.start(REQUEST),
  };

  test.each(Object.keys(wakes).flatMap((how) => [0.2, 5, 60].map((sec) => [how, sec] as const)))(
    'by %s, %d s captured in the sleep are not recorded',
    async (how, sec) => {
      const w = await recording();
      const run = w.source.run();
      w.service.suspend();
      w.jump(120_000);
      w.source.skip();
      await wakes[how]?.(w);
      await settled();
      const from = 31 * SEC; // half a minute into it
      for (const c of CHANNELS)
        for (let t = 0; t < sec; t++) w.source.send(c, from + t * SEC, Math.min(SEC, (sec - t) * SEC), run);
      await w.record(1000);
      await w.stop();
      expect(real(w)).toEqual([2 * SEC, 2 * SEC]);
    },
  );

  test('a pause at the wake, for want of an answer, takes none of it either', async () => {
    const w = await recording();
    const run = w.source.run();
    w.service.suspend();
    w.jump(120_000);
    w.source.skip();
    w.decideThrows = true;
    w.service.wake();
    for (const c of CHANNELS) w.source.send(c, 31 * SEC, SEC, run);
    w.decideThrows = false;
    w.service.resume();
    await settled();
    for (const c of CHANNELS) w.source.send(c, 32 * SEC, SEC, run);
    await w.record(1000);
    await w.stop();
    expect(real(w)).toEqual([2 * SEC, 2 * SEC]);
  });

  test('what was captured before the sleep is taken, up to its beginning', async () => {
    const w = await recording();
    const run = w.source.run();
    w.jump(500);
    w.service.suspend();
    w.jump(5000);
    w.service.wake();
    w.source.skip();
    for (const c of CHANNELS) w.source.send(c, SEC, SEC, run); // half of it lies in the sleep
    await w.record(1000);
    await w.stop();
    expect(real(w)).toEqual([2.5 * SEC, 2.5 * SEC]);
  });

  test('a chunk that begins just after the sleep did is not taken in part', async () => {
    const w = await recording();
    const run = w.source.run();
    w.service.suspend();
    w.jump(5000);
    w.service.wake();
    w.source.skip();
    for (const c of CHANNELS) w.source.send(c, SEC + 100, 1600, run);
    await w.record(1000);
    await w.stop();
    expect(real(w)).toEqual([2 * SEC, 2 * SEC]);
  });

  test('a suspend without a sleep and several in a row are the same', async () => {
    const w = await recording();
    for (let i = 0; i < 3; i++) {
      const run = w.source.run();
      const at = w.source.place();
      w.jump(300);
      w.service.suspend();
      w.service.suspend();
      w.jump(i === 0 ? 0 : 2000);
      w.service.wake();
      await settled();
      w.source.skip();
      for (const c of CHANNELS) w.source.send(c, at, 4800 + (i === 0 ? 0 : SEC), run);
    }
    await w.record(1000);
    await w.stop();
    expect(real(w)).toEqual([2 * SEC + 3 * 4800, 2 * SEC + 3 * 4800]);
  });

  test('a run from two wakes ago keeps its own limit', async () => {
    const w = await recording();
    const run = w.source.run();
    w.jump(500);
    w.service.suspend();
    w.jump(2000);
    w.service.wake();
    await settled();
    w.source.skip();
    w.service.suspend();
    w.jump(2000);
    w.service.wake();
    await settled();
    w.source.skip();
    for (const c of CHANNELS) w.source.send(c, SEC, 3 * SEC, run);
    await w.record(1000);
    await w.stop();
    expect(real(w)).toEqual([2.5 * SEC, 2.5 * SEC]);
  });

  test('a wake without a suspend opens nothing and begins no run', async () => {
    const w = await recording();
    w.service.wake();
    await w.record(1000);
    await w.stop();
    expect(real(w)).toEqual([2 * SEC, 2 * SEC]);
  });
});

describe('a dark wake', () => {
  // The machine runs for a while in its sleep: timers on time, and sources that go on giving audio.
  async function darkWake(w: World, sec: number): Promise<void> {
    for (let t = 0; t < sec; t++) {
      await w.pass(1000);
      for (const c of CHANNELS) w.source.deliver(c);
    }
    await w.quiet();
  }
  const opens = (w: World) => w.sources.flatMap((x) => x.calls).filter((c) => !['stop', 'pause'].includes(c));

  test.each([45, 120, 1200])('of %d s records nothing and opens nothing', async (sec) => {
    const w = await recording();
    w.service.suspend();
    w.jump(300_000);
    const before = opens(w);
    await darkWake(w, sec);
    expect(opens(w)).toEqual(before);
    expect(w.service.status()).toMatchObject({ state: 'paused', indicator: true });
    expect(w.service.shown().state).toBe('paused');
    expect(codes(w)).toEqual(sec > 60 ? ['stillPaused'] : []);
    w.source.skip();
    w.service.wake();
    await settled();
    expect(w.service.status().state).toBe('recording');
    const from = w.last.gaps.find((g) => g.reason === 'sleep')?.offset;
    const gap = w.last.gaps.filter((g) => g.reason === 'sleep').at(-1);
    await w.record(1000);
    await w.stop();
    expect(from).toBe(SEC);
    for (const c of CHANNELS) {
      const all = w.last.sinks[c]?.all() ?? new Int16Array();
      expect(all.subarray(SEC, SEC + (gap?.written ?? 0)).every((x) => x === 0)).toBe(true);
      expect(all.subarray(SEC + (gap?.written ?? 0)).filter((x) => x !== 0).length).toBe(SEC);
    }
  });

  test('warns once in a sleep, and again in the next', async () => {
    const w = await recording();
    for (let i = 1; i <= 2; i++) {
      w.service.suspend();
      await darkWake(w, 70);
      w.jump(300_000);
      await darkWake(w, 70);
      expect(codes(w)).toEqual(Array.from({ length: i }, () => 'stillPaused'));
      w.source.skip();
      w.service.wake();
      await settled();
    }
  });

  test('also of a paused recording, which is paused anyway: nothing is opened', async () => {
    const w = await recording();
    w.service.pause();
    w.service.suspend();
    const before = opens(w);
    await darkWake(w, 120);
    expect(opens(w)).toEqual(before);
  });

  test('a try to open a channel again that waits is not made in it', async () => {
    const w = await recording();
    w.reacquireAnswers = 'fail';
    w.source.lose('me');
    await settled();
    w.service.suspend();
    const before = opens(w);
    w.reacquireAnswers = 'ok';
    await darkWake(w, 120);
    expect(opens(w)).toEqual(before);
  });

  test.each(['ok', 'ends', 'throws'] as const)(
    'a try that was under way when it began comes up held (%s)',
    async (how) => {
      const w = await recording();
      w.reacquireAnswers = 'wait';
      w.source.lose('me');
      await settled();
      w.pauseThrows = how === 'throws';
      w.service.suspend();
      if (how === 'throws') {
        expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'pause-failed' });
        return;
      }
      expect(w.source.held).toBe(true);
      w.source.reacquireOk('me');
      await darkWake(w, 5);
      expect(w.source.held).toBe(true);
      w.reacquireAnswers = 'ok';
      if (how === 'ends') {
        await w.stop();
        expect(w.captures()).toBe(0);
        return;
      }
      w.source.skip();
      w.service.wake();
      await settled();
      expect(w.source.held).toBe(false);
      await w.record(1000);
      await w.stop();
      for (const c of CHANNELS) expect(w.last.sinks[c]?.all().slice(-SEC).includes(0)).toBe(false);
      expect(w.service.status().refusedSamples).toBe(0);
    },
  );

  test('one that counted as failed and whose successor waits comes up held as well', async () => {
    const w = await recording();
    w.reacquireAnswers = 'wait';
    w.source.lose('me');
    await w.pass(10_500); // it took too long, and the next one comes at 11 s
    w.service.suspend();
    w.source.reacquireOk('me');
    await settled();
    expect(w.source.held).toBe(true);
  });

  test('a source with nothing under way is not held, and one is held in every sleep that has something', async () => {
    const w = await recording();
    for (const answer of ['ok', 'fail'] as const) {
      w.reacquireAnswers = answer;
      w.source.lose('me');
      await settled();
    }
    w.service.suspend();
    expect(w.source.held).toBe(false);
    w.reacquireAnswers = 'ok';
    w.service.wake();
    await settled();
    for (let i = 0; i < 2; i++) {
      w.reacquireAnswers = 'wait';
      w.source.lose('others');
      await settled();
      w.service.suspend();
      expect(w.source.held).toBe(true);
      w.reacquireAnswers = 'ok';
      w.service.wake();
      await settled();
      expect(w.source.held).toBe(false);
    }
  });

  test('over a minute is told, a minute is not', async () => {
    const w = await recording();
    w.service.suspend();
    await darkWake(w, 60);
    expect(codes(w)).toEqual([]);
    await darkWake(w, 1);
    expect(codes(w)).toEqual(['stillPaused']);
  });

  test('a source that is held so stays held when the rules do not let it go on', async () => {
    const w = await recording();
    w.reacquireAnswers = 'wait';
    w.source.lose('me');
    await settled();
    w.service.suspend();
    w.decideThrows = true;
    w.service.wake();
    await settled();
    expect(w.source.held).toBe(true);
    expect(opens(w)).not.toContain('resume');
    w.decideThrows = false;
    expect(w.service.resume()).toEqual({ ok: true });
    expect(w.source.held).toBe(false);
  });

  test('a channel that ends in it is not opened', async () => {
    const w = await recording();
    w.service.suspend();
    const before = opens(w);
    w.source.lose('me');
    await darkWake(w, 120);
    expect(opens(w)).toEqual(before);
    w.service.wake();
    await settled();
    expect(opens(w).slice(before.length)).toEqual(['reacquire me', 'reacquire others']);
  });

  test('a capture that was still starting is cancelled by the sleep', async () => {
    const w = new World();
    w.startAnswers = 'wait';
    await w.service.start(REQUEST);
    w.source.ignoresStop = true;
    w.service.suspend();
    expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'asleep' });
    await w.pass(60_000);
    w.source.startOk(); // the answer to the permission question
    await settled();
    expect(w.captures()).toBe(0);
    w.service.wake();
    expect(codes(w)).toEqual(['startCancelled']);
  });

  test('an auto start stays closed in it, also after a stop', async () => {
    const w = await recording();
    w.decision = decision('auto');
    w.service.suspend();
    await darkWake(w, 120);
    expect(await w.service.autoStart(REQUEST)).toEqual({ ok: false, reason: 'asleep' });
    await w.stop();
    expect(await w.service.autoStart(REQUEST)).toEqual({ ok: false, reason: 'asleep' });
    w.service.wake();
    expect(await w.service.autoStart(REQUEST)).toMatchObject({ ok: true });
  });

  test('a click that is refused opens it for auto starts all the same', async () => {
    const w = new World();
    w.service.suspend();
    w.decision = decision('never');
    expect(await w.service.start(REQUEST)).toEqual({ ok: false, reason: 'never-record' });
    w.decision = decision('auto');
    expect(await w.service.autoStart(REQUEST)).toMatchObject({ ok: true });
  });

  test("a pause in it is the owner's, and the wake keeps it", async () => {
    const w = await recording();
    w.service.suspend();
    expect(w.service.pause()).toBe(true);
    w.service.wake();
    await settled();
    expect(w.service.status().state).toBe('paused');
    expect(opens(w)).toEqual(['start']);
  });
});

describe('audio and the gap of a sleep', () => {
  test('what was captured after the sleep began is dropped and inside the gap, what came before is written', async () => {
    const w = await recording();
    w.jump(500);
    w.service.suspend();
    const at = 1.5 * SEC;
    w.source.send('me', SEC, 8000 + 1600); // the last 100 ms were captured after it
    w.source.send('others', SEC, 8000);
    w.source.send('others', at, 1600);
    w.jump(10_000);
    w.source.skip();
    w.service.wake();
    await settled();
    await w.record(1000);
    await w.stop();
    const [gap] = w.last.gaps.filter((g) => g.reason === 'sleep' && g.end !== undefined);
    expect(gap).toMatchObject({ offset: at, written: 10 * SEC });
    for (const c of CHANNELS) {
      const all = w.last.sinks[c]?.all() ?? new Int16Array();
      expect(all.subarray(0, at).includes(0)).toBe(false);
      expect(all.subarray(at, at + 10 * SEC).every((x) => x === 0)).toBe(true);
      expect(all.subarray(at + 10 * SEC, at + 11 * SEC).includes(0)).toBe(false);
    }
  });

  test('a sleep that is announced twice begins once', async () => {
    const w = await recording();
    w.service.suspend();
    w.jump(1000);
    w.service.suspend();
    w.source.send('me', SEC, 8000);
    w.service.wake();
    await w.stop();
    expect(
      w.last.sinks.me
        ?.all()
        .subarray(SEC)
        .every((x) => x === 0),
    ).toBe(true);
    expect(w.last.gaps.filter((g) => g.reason === 'sleep').map((g) => g.offset)).toEqual([SEC, SEC]);
  });

  test.each(['stop', 'pause'] as const)(
    'a %s in the sleep takes nothing from inside it either',
    async (how) => {
      const w = await recording();
      w.tail = true;
      w.service.suspend();
      w.jump(2000);
      w.service[how](); // the source gives what it captured in the sleep
      await w.quiet();
      for (const c of CHANNELS) {
        const all = w.last.sinks[c]?.all() ?? new Int16Array();
        expect(all.length).toBe(3 * SEC);
        expect(all.subarray(SEC).every((x) => x === 0)).toBe(true);
      }
    },
  );

  test('short wakes in a sleep are none', async () => {
    const w = await recording();
    w.service.suspend();
    for (let i = 0; i < 10; i++) {
      w.jump(300_000);
      await w.pass(20_000);
    }
    expect(w.source.calls).toEqual(['start']);
  });
});

describe('a call that went live under a never-record rule', () => {
  test('is not recorded as an ad hoc one', async () => {
    const w = new World();
    w.forbidden = true;
    expect(await w.service.start(REQUEST)).toEqual({ ok: false, reason: 'never-record' });
    w.decision = decision('auto');
    expect(await w.service.autoStart(REQUEST)).toEqual({ ok: false, reason: 'never-record' });
    expect(w.sessions).toEqual([]);
    w.forbidden = false;
    expect(await w.service.start(REQUEST)).toMatchObject({ ok: true });
  });

  test('nor when it goes live while the start is tried, or resumed into', async () => {
    const w = new World();
    w.fail('create', 'EBUSY');
    const result = w.service.start(REQUEST);
    w.forbidden = true;
    await w.pass(1000);
    expect(await result).toEqual({ ok: false, reason: 'never-record' });
    const v = await recording();
    v.service.pause();
    v.forbidden = true;
    expect(v.service.resume()).toEqual({ ok: false, reason: 'never-record' });
    expect(v.service.status().state).toBe('paused');
    expect(v.last.held).toBe(false);
  });

  test('when that cannot be told, a start is refused', async () => {
    const w = new World({
      callForbidden: () => {
        throw new Error('no state');
      },
    });
    expect(await w.service.start(REQUEST)).toEqual({ ok: false, reason: 'rules-unknown' });
  });
});

describe('a start that waits', () => {
  async function waiting(auto: boolean): Promise<World> {
    const w = await recording();
    w.stopAnswers = 'fail';
    w.service.stop();
    await settled();
    w.decision = decision('auto');
    expect(await (auto ? w.service.autoStart : w.service.start)(REQUEST)).toMatchObject({ ok: true });
    return w;
  }

  test.each([
    [true, 'ask', 'not-auto', 1],
    [true, 'auto', undefined, 2],
    [false, 'ask', undefined, 2],
    [false, 'never', 'never-record', 1],
  ] as const)('auto %s, then %s: %s', async (auto, record, failure, sources) => {
    const w = await waiting(auto);
    w.decision = decision(record);
    w.stopAnswers = 'ok';
    await w.pass(3000);
    expect(w.sources).toHaveLength(sources);
    expect(w.service.status().failure).toBe(failure);
    expect(w.last.held).toBe(false); // nothing was recorded
  });

  test('a forbidden call that is live when its turn comes ends it', async () => {
    const w = await waiting(false);
    w.forbidden = true;
    w.stopAnswers = 'ok';
    await w.pass(3000);
    expect(w.sources).toHaveLength(1);
    expect(w.service.status().failure).toBe('never-record');
  });

  test('rules that cannot be read when its turn comes end it', async () => {
    const w = await waiting(false);
    w.decideThrows = true;
    w.stopAnswers = 'ok';
    await w.pass(3000);
    expect(w.sources).toHaveLength(1);
    expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'rules-unknown', indicator: false });
  });
});

describe('a never-record rule after the stop', () => {
  test('before the transcription starts, it holds', async () => {
    const w = await recording();
    w.fail('mark', 'EBUSY', 2);
    await w.stop();
    expect(w.transcribed).toEqual([]);
    w.decision = decision('never');
    await w.pass(4000);
    expect(w.transcribed).toEqual([]);
    expect(w.last.held).toBe(true);
    expect(w.service.status()).toMatchObject({ state: 'idle', held: ['s1'] });
    expect(w.service.openSessions()).toEqual([]);
  });

  test('also when it comes while the audio is written, and the hold fails at first', async () => {
    const w = await recording();
    w.service.suspend();
    w.jump(600_000);
    w.service.wake();
    w.source.skip();
    w.jump(100);
    for (const c of CHANNELS) w.source.deliver(c);
    w.service.stop();
    await settled();
    w.decision = decision('never');
    w.fail('hold', 'EIO', 2);
    await w.quiet();
    await w.pass(5000);
    expect(w.transcribed).toEqual([]);
    expect(w.last.held).toBe(true);
    expect(w.last.marks).toEqual([{ finished: true }]);
    expect(w.events.filter((e) => e.type === 'ended')).toHaveLength(1);
  });

  test('once it has started, it goes on', async () => {
    const w = await recording();
    await w.stop();
    w.decision = decision('never');
    w.stt[0]?.answer.resolve();
    await w.quiet();
    expect(w.last.held).toBe(false);
    expect(w.last.marks).toEqual([{ finished: true }, { transcribed: true }]);
  });
});

describe('nothing stays open for ever', () => {
  test('a transcription that does not answer ends after ten minutes and the length of the recording', async () => {
    const w = await recording();
    await w.record(119_000, 1000);
    await w.stop();
    await w.pass(719_000);
    expect(w.service.openSessions()).toEqual(['s1']);
    await w.pass(2000);
    expect(w.service.openSessions()).toEqual([]);
    expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'transcription-timeout' });
    expect(w.last.marks).toEqual([{ finished: true }]);
    expect(w.timers()).toBe(0);
    w.stt[0]?.answer.resolve(); // too late to be told
    await w.quiet();
    expect(w.last.marks).toEqual([{ finished: true }]);
    expect(w.events.filter((e) => e.type === 'ended')).toHaveLength(1);
  });

  test('one that answers in time leaves no timer', async () => {
    const w = await recording();
    await w.stop();
    w.stt[0]?.answer.resolve();
    await w.quiet();
    expect(w.timers()).toBe(0);
  });

  test('a hold that cannot be written for a minute does not keep the app open, and stays held and tried', async () => {
    const w = await recording();
    w.fail('hold', 'ENOSPC', 999);
    w.decision = decision('never');
    w.service.rulesChanged();
    await w.quiet();
    await w.pass(50_000);
    expect(w.service.openSessions()).toEqual(['s1']);
    await w.pass(20_000);
    expect(w.service.openSessions()).toEqual([]);
    expect(w.service.status().held).toEqual(['s1']);
    expect(codes(w)).toEqual(['notHeld']);
    expect(w.transcribed).toEqual([]);
    expect(w.last.marks).toEqual([]);
    w.failing = [];
    await w.pass(20_000);
    expect(w.last.held).toBe(true);
    expect(w.last.marks).toEqual([{ finished: true }]);
  });

  test('the hold is the first thing a stop writes, whatever makes it', async () => {
    for (const how of ['rule', 'stop', 'failure'] as const) {
      const w = await recording();
      w.jump(500);
      w.source.deliver('me');
      const order: string[] = [];
      w.onDisk = (on) => order.push(on);
      w.decision = decision('never');
      if (how === 'rule') w.service.rulesChanged();
      else if (how === 'stop') w.service.stop();
      else w.source.lose('me');
      if (how === 'failure') {
        w.pauseThrows = true;
        w.service.pause();
      }
      await w.quiet();
      const stopWrites = order.filter((x) => x !== 'gaps');
      expect(stopWrites[how === 'failure' ? stopWrites.indexOf('hold') : 0]).toBe('hold');
      expect(order.indexOf('hold')).toBeLessThan(order.indexOf('close'));
    }
  });
});

describe('heldDecided', () => {
  test('a decision on a session that is still written is remembered and told when it ends', async () => {
    const w = await recording();
    w.fail('hold', 'EIO', 3);
    w.decision = decision('never');
    w.service.rulesChanged();
    expect(w.service.heldDecided('s1', 'keep')).toBe(false);
    expect(w.service.status().held).toEqual(['s1']);
    await w.quiet();
    await w.pass(5000);
    const ended = w.events.flatMap((e) => (e.type === 'ended' ? [e] : []));
    expect(ended).toMatchObject([{ held: true, decided: 'keep' }]);
    expect(w.service.status().held).toEqual([]);
  });

  test('a decision on one that waits is for the shell to act on at once', async () => {
    const w = await recording();
    w.decision = decision('never');
    w.service.rulesChanged();
    await w.quiet();
    expect(w.service.heldDecided('nobody', 'delete')).toBe(false);
    expect(w.service.heldDecided('s1', 'delete')).toBe(true);
    expect(w.service.status().held).toEqual([]);
    expect(w.service.heldDecided('s1', 'delete')).toBe(false);
  });
});

describe('what leaves the service', () => {
  const SECRET = '/Users/ana/Library/x.pcm: ana said hello';
  const raw = () => Object.assign(new Error(SECRET), { code: SECRET });

  test('is codes, never messages, paths or words', async () => {
    const worlds: World[] = [];
    const started: unknown[] = [];
    const make = async (
      over: ConstructorParameters<typeof World>[0],
      then: (w: World) => unknown = () => {},
    ) => {
      const w = new World(over);
      worlds.push(w);
      started.push(await w.service.start(REQUEST));
      await settled();
      await then(w);
      await w.quiet();
    };
    await make({
      createSource: () => {
        throw raw();
      },
    });
    await make({}, (w) => w.service.pause());
    await make(
      {
        finalizeStt: () => Promise.reject(raw()),
      },
      (w) => w.stop(),
    );
    await make({
      openSink: () => {
        throw raw();
      },
    });
    await make({
      sessions: {
        create: () => {
          throw raw();
        },
        mark: () => {},
        gaps: () => {},
        hold: () => {},
      },
    });
    const w = new World();
    worlds.push(w);
    w.startAnswers = 'wait';
    await w.service.start(REQUEST);
    w.source.startFails(SECRET);
    await settled();
    const said = JSON.stringify([
      started,
      worlds.map((x) => [x.events, x.warnings, x.service.status(), x.service.shown()]),
    ]);
    expect(said).not.toContain('Users');
    expect(said).not.toContain('hello');
    expect(said).not.toContain('/audio/');
    const failures = worlds.map((x) => x.service.status().failure);
    expect(failures).toEqual([
      'source-failed',
      undefined,
      'transcription-failed',
      'UNKNOWN',
      undefined,
      'capture-failed',
    ]);
  });
});

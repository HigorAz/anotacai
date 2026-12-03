import { describe, expect, test } from 'vitest';
import { RATE } from '../../../src/core/recording/timeline.ts';
import type { Channel } from '../../../src/shared/types.ts';
import { CHANNELS, REQUEST, settled, World } from './fakes.ts';

const SEC = RATE;
const value = (c: Channel, sec: number) => 1 + ((sec * 7 + (c === 'me' ? 0 : 3)) % 30_000);

// A disk whose every append holds up the app, and an event loop: chunks of a second wait in the order in which
// they were captured, between the timers. A stop is a click and goes before them. A source that stops gives what
// it captured before it says so.
class Slow {
  readonly w: World;
  readonly heard: Record<Channel, Map<number, number>> = { me: new Map(), others: new Map() };
  appends = 0;
  longest = 0;
  waiting: { at: number; go: () => void }[] = [];
  captured = 0;
  readonly appendMs: number;
  readonly t0: number;

  constructor(appendMs: number) {
    this.appendMs = appendMs;
    this.w = new World({
      openSink: (_dir, c) => {
        let place = 0;
        return {
          append: (pcm) => {
            this.appends++;
            this.longest = Math.max(this.longest, pcm.length);
            this.w.jump(this.appendMs);
            for (let i = 0; i < pcm.length; i += SEC - ((place + i) % SEC)) {
              const sec = Math.floor((place + i) / SEC);
              const to = Math.min(pcm.length, i + SEC - ((place + i) % SEC));
              let n = 0;
              for (let k = i; k < to; k++) if (pcm[k] === value(c, sec)) n++;
              this.heard[c].set(sec, (this.heard[c].get(sec) ?? 0) + n);
            }
            place += pcm.length;
          },
          samplesWritten: () => place,
          close: () => {},
        };
      },
    });
    this.t0 = this.w.mono;
  }

  async start(): Promise<void> {
    await this.w.service.start(REQUEST);
    await settled();
    const { source } = this.w;
    const stop = source.stop.bind(source);
    source.stop = () =>
      new Promise((resolve) => {
        this.waiting.push({ at: this.w.mono, go: () => void stop().then(resolve) });
      });
  }

  #capture(until: number): void {
    const { source } = this.w;
    for (; this.t0 + (this.captured + 1) * 1000 <= until; this.captured++) {
      const sec = this.captured;
      const at = this.t0 + (sec + 1) * 1000;
      for (const c of CHANNELS)
        this.waiting.push({
          at,
          go: () => source.raw(c, new Int16Array(SEC).fill(value(c, sec)), { run: 1, offset: sec * SEC }),
        });
    }
  }

  // Runs on to a moment; what is due then and has not been run waits.
  async until(end: number, capturing = true): Promise<void> {
    const { w } = this;
    while (w.mono < end) {
      if (capturing) this.#capture(Math.min(end, w.mono));
      const first = this.waiting[0];
      const timer = w.next();
      if (first && first.at <= Math.max(w.mono, timer)) {
        this.waiting.shift();
        if (first.at > w.mono) w.jump(first.at - w.mono);
        first.go();
        await settled();
        continue;
      }
      const nextChunk = capturing ? this.t0 + (this.captured + 1) * 1000 : Number.POSITIVE_INFINITY;
      const next = Math.min(timer, nextChunk, end);
      if (next > w.mono) w.jump(next - w.mono);
      if (timer <= w.mono) await w.turn();
    }
  }

  async stop(): Promise<void> {
    this.w.service.stop();
    const end = this.w.mono + 3_600_000;
    while (this.w.service.openSessions().length > 0 && this.w.stt.length === 0 && this.w.mono < end)
      await this.until(this.w.mono + 100, false);
  }

  lost(c: Channel): number[] {
    return Array.from({ length: this.captured }, (_, sec) => sec).filter(
      (sec) => this.heard[c].get(sec) !== SEC,
    );
  }
}

describe('a slow disk', () => {
  test.each([520, 600])('%d ms an append for an hour: nothing is lost at the stop', async (ms) => {
    const slow = new Slow(ms);
    await slow.start();
    await slow.until(slow.t0 + 3_600_000);
    await slow.stop();
    expect(slow.captured).toBeGreaterThanOrEqual(3599);
    for (const c of CHANNELS) expect(slow.lost(c)).toEqual([]);
    expect(slow.w.service.status().refusedSamples).toBe(0);
    expect(slow.w.warnings).toEqual([]);
    expect(slow.w.last.marks).toEqual([{ finished: true }]);
    expect(slow.w.source.calls.filter((x) => x === 'stop').length).toBeGreaterThan(0);
  });

  test('what is behind is written in larger appends, up to 5 s, and the owner is told once a minute', async () => {
    const slow = new Slow(3000); // two of them for 5 s of audio: too slow
    await slow.start();
    await slow.until(slow.t0 + 300_000);
    expect(slow.longest).toBe(5 * SEC);
    const told = slow.w.warnings;
    expect(new Set(told.map((x) => x.code))).toEqual(new Set(['slowDisk']));
    expect(told.length).toBeGreaterThanOrEqual(2);
    expect(told.length).toBeLessThanOrEqual(5);
    expect(slow.w.service.status().state).toBe('recording');
    await slow.stop();
    expect(slow.w.service.status().state).toBe('stopping');
    for (const c of CHANNELS) expect(slow.lost(c)).toEqual([]);
  });

  test('the owner is told while the rest is written after a stop as well', async () => {
    const slow = new Slow(8000);
    await slow.start();
    await slow.until(slow.t0 + 100_000);
    const before = slow.w.warnings.length;
    await slow.stop();
    expect(slow.w.warnings.length).toBeGreaterThan(before);
    for (const c of CHANNELS) expect(slow.lost(c)).toEqual([]);
  });

  test('ten minutes of audio that wait end the recording, and all that was delivered is kept', async () => {
    const slow = new Slow(20_000);
    await slow.start();
    await slow.until(slow.t0 + 900_000);
    expect(slow.w.service.status()).toMatchObject({ state: 'idle', failure: 'ERR_DISK_TOO_SLOW' });
    expect(slow.w.service.status().writing).toEqual(['s1']);
    const until = slow.captured;
    while (slow.w.service.openSessions().length > 0) await slow.until(slow.w.mono + 1000, false);
    expect(slow.w.service.status().writing).toEqual([]);
    expect(slow.w.last.marks).toEqual([]);
    const missing = slow.lost('me');
    expect(missing.every((sec) => sec > until - 320)).toBe(true); // only what came after the end
    expect(missing.length).toBeLessThan(until);
  });

  test('while it waits for the rest after a stop, the status says so and the next recording can start', async () => {
    const slow = new Slow(600);
    await slow.start();
    await slow.until(slow.t0 + 20_000);
    slow.w.service.stop();
    expect(slow.w.service.status()).toMatchObject({ state: 'stopping', writing: ['s1'] });
    expect(slow.w.service.openSessions()).toEqual(['s1']);
  });
});

test('over 10 s in memory is told, 10 s are not, and 10 minutes are too many', async () => {
  const w = new World();
  await w.service.start(REQUEST);
  await settled();
  w.jump(700_000);
  let sent = 0;
  const send = (n: number) => {
    w.source.send('me', sent, n);
    sent += n;
  };
  for (let i = 0; i < 10; i++) send(SEC);
  expect(w.warnings).toEqual([]);
  send(1);
  expect(w.warnings).toEqual([{ code: 'slowDisk', sessionId: 's1' }]);
  // Nothing turns, so nothing leaves the memory.
  while (sent < 599.5 * SEC) send(Math.min(SEC, 599.5 * SEC - sent));
  expect(w.service.status().state).toBe('recording');
  send(SEC / 2);
  expect(w.service.status()).toMatchObject({ state: 'idle', failure: 'ERR_DISK_TOO_SLOW' });
  await w.quiet();
  expect(w.last.sinks.me?.samplesWritten()).toBeGreaterThanOrEqual(600 * SEC);
  expect(
    w.last.sinks.me
      ?.all()
      .subarray(0, 600 * SEC)
      .includes(0),
  ).toBe(false);
  expect(w.warnings).toHaveLength(1);
});

describe('what was captured before a stop and a pause', () => {
  async function recording(): Promise<World> {
    const w = new World();
    await w.service.start(REQUEST);
    await settled();
    await w.record(1000);
    return w;
  }
  const audio = (w: World, c: Channel) => [...(w.last.sinks[c]?.all() ?? [])].filter((x) => x !== 0).length;

  test('is taken until the source says it has stopped, what was captured after it is not', async () => {
    const w = await recording();
    const { source } = w;
    const stop = source.stop.bind(source);
    let stopped = () => {};
    source.stop = () =>
      new Promise((resolve) => {
        stopped = () => void stop().then(resolve);
      });
    w.jump(500);
    w.service.stop();
    await settled();
    expect(w.last.marks).toEqual([]);
    expect(w.service.status().writing).toEqual(['s1']);
    source.send('me', SEC, 4000);
    source.send('me', SEC + 4000, 8000); // half of it was captured after the stop
    source.send('others', SEC, 8000);
    source.send('others', SEC + 8000, 8000);
    stopped();
    await w.quiet();
    for (const c of CHANNELS) expect(audio(w, c)).toBe(1.5 * SEC);
    expect(w.last.marks).toEqual([{ finished: true }]);
    source.send('me', SEC, 4000);
    await w.quiet();
    expect(w.last.sinks.me?.samplesWritten()).toBe(1.5 * SEC);
  });

  test('a source that never says so is not waited for longer than 5 s', async () => {
    const w = await recording();
    w.stopAnswers = 'never';
    w.service.stop();
    await w.pass(4900);
    expect(w.last.marks).toEqual([]);
    await w.pass(200);
    await w.quiet();
    expect(w.last.marks).toEqual([{ finished: true }]);
    expect(w.openSinks()).toBe(0);
  });

  test('is taken after a pause until the source says it has given all, and nothing after', async () => {
    const w = await recording();
    let given = () => {};
    const { source } = w;
    const hold = source.pause.bind(source);
    source.pause = () => {
      hold();
      return new Promise<void>((resolve) => {
        given = resolve;
      });
    };
    w.jump(500);
    expect(w.service.pause()).toBe(true);
    source.send('me', SEC, 4000);
    source.send('me', SEC + 4000, 8000);
    source.send('others', SEC, 8000);
    await settled();
    given();
    await w.quiet();
    source.send('me', SEC + 4000, 4000);
    await w.quiet();
    for (const c of CHANNELS) {
      expect(audio(w, c)).toBe(1.5 * SEC);
      expect(w.last.sinks[c]?.samplesWritten()).toBe(1.5 * SEC);
    }
    expect(w.last.gaps.filter((g) => g.reason === 'late')).toEqual([]);
  });

  test('what a channel did not say before a pause is marked with the time of the pause, however late that is known', async () => {
    const w = await recording();
    let given = () => {};
    const hold = w.source.pause.bind(w.source);
    w.source.pause = () => {
      hold();
      return new Promise<void>((resolve) => {
        given = resolve;
      });
    };
    w.jump(600);
    w.source.skip();
    w.service.pause();
    await w.pass(1500);
    given();
    await w.quiet();
    const start = new Date(Date.parse('2026-11-24T18:00:01Z')).toISOString();
    expect(w.last.gaps.filter((g) => g.reason === 'late')).toMatchObject([
      { start, realMs: 600 },
      { start, realMs: 600 },
    ]);
    await w.stop();
    expect(w.last.gaps.filter((g) => g.reason === 'late')).toHaveLength(2); // not marked again
  });

  test('a limit that comes late, since the app was blocked, gives what waits one more turn', async () => {
    const w = await recording();
    let given = () => {};
    const { source } = w;
    const hold = source.pause.bind(source);
    source.pause = () => {
      hold();
      return new Promise<void>((resolve) => {
        given = resolve;
      });
    };
    w.jump(1000);
    w.service.pause();
    w.jump(3000); // blocked: the limit of 2 s is over before the chunks are looked at
    await w.turn();
    for (const c of CHANNELS) source.send(c, SEC, SEC);
    await settled();
    given();
    await w.quiet();
    for (const c of CHANNELS) expect(audio(w, c)).toBe(2 * SEC);
  });

  test('so at a stop after a block of 8 s and an append of 6 s', async () => {
    const w = new World();
    await w.service.start(REQUEST);
    await settled();
    const { source } = w;
    const stop = source.stop.bind(source);
    let stopped = () => {};
    source.stop = () =>
      new Promise((resolve) => {
        stopped = () => void stop().then(resolve);
      });
    w.jump(8000);
    for (let t = 0; t < 4; t++) for (const c of CHANNELS) source.send(c, t * SEC, SEC);
    let blocked = 0;
    w.onDisk = (on) => {
      if (on === 'append' && blocked++ === 0) w.jump(6000);
    };
    w.service.stop();
    if (blocked === 0) await w.turn();
    expect(blocked).toBeGreaterThan(0);
    await w.turn(); // the limit of 5 s is over, and the rest of the chunks still wait
    for (let t = 4; t < 8; t++) for (const c of CHANNELS) source.send(c, t * SEC, SEC);
    stopped();
    await w.quiet();
    for (const c of CHANNELS) expect(audio(w, c)).toBe(8 * SEC);
  });

  test('a pause whose source does not say so is closed after 2 s, at a resume, a sleep and a stop', async () => {
    for (const end of ['time', 'resume', 'suspend', 'stop'] as const) {
      const w = await recording();
      const { source } = w;
      const hold = source.pause.bind(source);
      source.pause = () => {
        hold();
        return new Promise<void>(() => {});
      };
      w.jump(500);
      w.service.pause();
      if (end === 'time') await w.pass(2100);
      else w.service[end]();
      if (end === 'stop') await w.quiet();
      source.send('me', SEC, 4000);
      await w.pass(3000);
      await w.quiet();
      expect(audio(w, 'me')).toBe(SEC);
    }
  });
});

describe('after the app was blocked', () => {
  test.each([8, 20, 60])('%d s of one channel and then of the other lose nothing', async (sec) => {
    for (const order of [CHANNELS, [...CHANNELS].reverse()]) {
      const w = new World();
      await w.service.start(REQUEST);
      await settled();
      await w.record(1000);
      w.jump(sec * 1000);
      const { source } = w;
      for (const c of order) for (let t = 0; t < sec; t++) source.send(c, (1 + t) * SEC, SEC);
      source.skip();
      await w.record(1000);
      await w.stop();
      expect(w.service.status().refusedSamples).toBe(0);
      for (const c of CHANNELS) {
        const all = w.last.sinks[c]?.all() ?? new Int16Array();
        expect(all.length).toBe((sec + 2) * SEC);
        expect(all.includes(0)).toBe(false);
      }
      expect(w.last.gaps).toEqual([]);
    }
  });

  test.each([8, 60])('also with the timers of %d s running before the chunks', async (sec) => {
    const w = new World();
    await w.service.start(REQUEST);
    await settled();
    await w.record(1000);
    w.jump(sec * 1000);
    await w.turn();
    await w.turn();
    const { source } = w;
    for (const c of CHANNELS) for (let t = 0; t < sec; t++) source.send(c, (1 + t) * SEC, SEC);
    source.skip();
    await w.record(1000);
    await w.stop();
    expect(w.service.status().refusedSamples).toBe(0);
    expect(w.last.gaps).toEqual([]);
  });

  test('a channel that was quiet is waited for again', async () => {
    const w = new World();
    await w.service.start(REQUEST);
    await settled();
    await w.record(1000);
    await w.pass(8000);
    w.source.skip();
    w.jump(8000);
    w.source.deliver('others');
    for (let i = 0; i < 8; i++) await w.turn(); // what may be written is
    w.source.deliver('me');
    await w.stop();
    expect(w.service.status().refusedSamples).toBe(0);
  });

  test('a channel that is really silent does not hold up the other while the app runs', async () => {
    const w = new World();
    await w.service.start(REQUEST);
    await settled();
    for (let t = 0; t < 20_000; t += 100) {
      await w.pass(100);
      w.source.deliver('me');
    }
    await w.quiet();
    const me = w.last.sinks.me?.samplesWritten() ?? 0;
    expect(20 * SEC - me).toBeLessThanOrEqual(7 * SEC);
    expect(w.last.sinks.others?.samplesWritten()).toBe(me);
  });

  test('one that says nothing for five minutes does not hold it up either, whatever the app does', async () => {
    const w = new World();
    await w.service.start(REQUEST);
    await settled();
    w.jump(400_000);
    for (let t = 0; t < 400; t++) w.source.send('me', t * SEC, SEC);
    await w.quiet();
    expect(w.last.sinks.me?.samplesWritten()).toBeGreaterThanOrEqual(95 * SEC);
  });
});

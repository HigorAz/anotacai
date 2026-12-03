import { describe, expect, test } from 'vitest';
import { IDLE_MS } from '../../../src/core/stt/service.ts';
import { expected, World } from './serviceWorld.ts';
import { audio, seeded } from './speech.ts';

// The meeting model is freed when nothing has needed it for IDLE_MS, and loaded again for the next need
// (core/stt/service.ts). The clock and the process are the fakes of serviceWorld.ts.

const R = 16_000;
const speech = (sec: number) => ({ speech: true, samples: Math.round(sec * R) });
const silence = (sec: number) => ({ speech: false, samples: Math.round(sec * R) });
const talk = (seed: number, n: number) =>
  audio(
    seeded(seed),
    Array.from({ length: 2 * n }, (_, i) => (i % 2 ? speech(1.5) : silence(1))),
  );
const loads = (w: World) => w.processes.flatMap((p) => p.got.filter((m) => m.type === 'load'));
const kinds = (w: World) =>
  w.events.map((e) => (e.type === 'failed' ? `failed ${e.reason} ${e.detail}` : e.type));

// The app started, the model was proven, and it was freed for want of work.
async function freed(): Promise<World> {
  const w = new World();
  w.service.load('parakeet-v3');
  await w.run(1000);
  expect(w.ofType('model').map((e) => e.state)).toEqual(['ready']);
  await w.run(IDLE_MS);
  expect(w.kills).toBe(1);
  return w;
}

describe('the model when nothing needs it', () => {
  test('is loaded at start and freed IDLE_MS after it is ready, not before, and no process starts for nobody', async () => {
    const w = new World();
    let readyAt: number | undefined;
    w.onEvent = (e) => {
      if (e.type === 'model') readyAt = w.now;
    };
    w.service.load('parakeet-v3');
    await w.run(1000);
    expect(readyAt).toBeDefined();
    await w.until((readyAt ?? 0) + IDLE_MS - 1);
    expect(w.kills).toBe(0);
    await w.run(2);
    expect(w.kills).toBe(1);
    await w.run(10 * IDLE_MS);
    expect(w.processes).toHaveLength(1);
    expect(w.kills).toBe(1);
  });

  test('is freed IDLE_MS after the last session is done', async () => {
    const w = new World();
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('s', talk(1, 3)));
    let doneAt: number | undefined;
    w.onEvent = (e) => {
      if (e.type === 'done') doneAt = w.now;
    };
    await w.run(10_000);
    expect(doneAt).toBeDefined();
    await w.until((doneAt ?? 0) + IDLE_MS - 1);
    expect(w.kills).toBe(0);
    await w.run(2);
    expect(w.kills).toBe(1);
  });

  test('is not freed while a recording runs, though nothing new comes for long', async () => {
    const w = new World();
    const me = talk(2, 3);
    const s = w.add('s', me);
    w.service.load('parakeet-v3');
    w.service.live(s);
    w.service.audio('s', 'me', 2 * R);
    await w.run(3 * IDLE_MS);
    expect(w.kills).toBe(0);
    w.service.audio('s', 'me', me.length);
    w.service.finish('s');
    await w.run(10_000);
    expect(w.ofType('done')).toHaveLength(1);
    expect(loads(w)).toHaveLength(1);
  });

  test('is not freed while a split of voices runs, however long it takes', async () => {
    const w = new World();
    w.service.load('parakeet-v3');
    await w.run(1000);
    w.beforeRequest = (p, m) => {
      if (m.type === 'diarize') w.at(w.now + 2 * IDLE_MS, () => p.engine.handle(m));
      return m.type !== 'diarize';
    };
    // An hour of audio: the split is waited for so long.
    w.service.diarize(w.add('d', talk(3, 1)), '/d.wav', 3600);
    await w.run(2 * IDLE_MS + 10);
    expect(w.ofType('diarization')).toHaveLength(1);
    expect(w.kills).toBe(0);
    await w.run(IDLE_MS + 10);
    expect(w.kills).toBe(1);
  });

  test('a recording that starts while it counts down keeps it: no second load', async () => {
    const w = new World();
    const me = talk(4, 3);
    const s = w.add('s', me);
    w.service.load('parakeet-v3');
    await w.run(IDLE_MS - 1000);
    w.service.live(s);
    w.service.audio('s', 'me', me.length);
    await w.run(2 * IDLE_MS);
    expect(w.kills).toBe(0);
    expect(loads(w)).toHaveLength(1);
    expect(w.processes).toHaveLength(1);
    w.service.finish('s');
    await w.run(10_000);
    expect(w.ofType('done')).toHaveLength(1);
  });

  test('a recording loads it again, and what was said while it loaded is transcribed', async () => {
    const w = await freed();
    const me = talk(5, 6);
    const others = talk(6, 6);
    const s = w.add('s', me, others);
    // A slow load: the process answers each request seconds later, while the recording goes on.
    w.delay = () => 3000;
    expect(w.service.live(s)).toBe('started');
    expect(w.processes).toHaveLength(2);
    expect(w.service.status('s')?.phase).toBe('waiting');
    for (let at = R; at <= me.length; at += R) {
      w.service.audio('s', 'me', at);
      w.service.audio('s', 'others', at);
      await w.run(1000);
    }
    w.delay = () => 1;
    w.service.finish('s');
    await w.run(60_000);
    expect(w.ofType('done')).toHaveLength(1);
    const journal = w.journal('s').phrases;
    const side = (c: 'me' | 'others') =>
      journal
        .filter((p) => p.channel === c)
        .map((p) => [Math.round(p.start * R), Math.round(p.end * R), p.text]);
    expect(side('me')).toEqual(expected(me));
    expect(side('others')).toEqual(expected(others));
    expect(w.ofType('failed')).toEqual([]);
  });

  test('needs that come together while it is freed share one load', async () => {
    const w = await freed();
    const a = w.add('a', talk(7, 3));
    const b = w.add('b', talk(8, 3));
    const c = w.add('c', talk(9, 2));
    w.service.live(c);
    w.service.catchUp(a);
    w.service.catchUp(b);
    w.service.diarize(w.add('d', talk(10, 1)), '/d.wav', 2);
    w.service.audio('c', 'me', 4 * R);
    w.service.finish('c');
    await w.run(60_000);
    expect(
      w
        .ofType('done')
        .map((e) => e.sessionId)
        .sort(),
    ).toEqual(['a', 'b', 'c']);
    expect(w.ofType('diarization')).toHaveLength(1);
    expect(w.processes).toHaveLength(2);
    expect(loads(w)).toHaveLength(2); // the one at start and the one for these
  });

  test('a split of voices loads it again', async () => {
    const w = await freed();
    w.service.diarize(w.add('d', talk(11, 1)), '/d.wav', 2);
    await w.run(10_000);
    expect(w.ofType('diarization')).toHaveLength(1);
    expect(w.processes).toHaveLength(2);
  });

  test('a reload that fails once and then loads transcribes what waited, and no failure is told', async () => {
    const w = await freed();
    let n = 0;
    w.beforeRequest = (_, m) => {
      if (m.type === 'load') w.loadFails = ++n === 1;
      return true;
    };
    const me = talk(12, 3);
    w.service.live(w.add('s', me));
    w.service.audio('s', 'me', me.length);
    w.service.finish('s');
    await w.run(60_000);
    expect(n).toBe(2);
    expect(w.ofType('done')).toHaveLength(1);
    expect(w.ofType('failed')).toEqual([]);
    expect(w.ofType('model').map((e) => e.state)).toEqual(['ready', 'ready']);
  });

  test('a reload that always fails is told once, with what waited, and the next need tries afresh', async () => {
    const w = await freed();
    w.loadFails = true;
    w.service.live(w.add('s', talk(13, 2)));
    w.service.audio('s', 'me', 2 * R);
    await w.run(60_000);
    expect(kinds(w)).toEqual(['model', 'model', 'failed model load-failed']);
    expect(w.ofType('model').at(-1)).toEqual({ type: 'model', state: 'failed', detail: 'load-failed' });
    // Bounded: nothing more is tried while nothing needs it.
    const tried = w.processes.length;
    await w.run(10 * IDLE_MS);
    expect(w.processes).toHaveLength(tried);
    // A later recording, once the model loads again, is transcribed.
    w.loadFails = false;
    const me = talk(14, 3);
    w.service.live(w.add('t', me));
    w.service.audio('t', 'me', me.length);
    w.service.finish('t');
    await w.run(60_000);
    expect(w.ofType('done').map((e) => e.sessionId)).toEqual(['t']);
    expect(w.ofType('model').filter((e) => e.state === 'failed')).toHaveLength(1);
  });

  test('a load slower than the idle time is not cut off by it', async () => {
    const w = new World(1000);
    w.delay = () => 3000; // each request and each answer takes 3 s: the load takes 6 s
    w.service.load('parakeet-v3');
    await w.run(10_000);
    expect(w.ofType('model').map((e) => e.state)).toEqual(['ready']);
    expect(w.processes).toHaveLength(1);
    expect(w.kills).toBe(1); // freed 1 s after it was ready, and not started again
    await w.run(10 * 1000);
    expect(w.processes).toHaveLength(1);
  });
});

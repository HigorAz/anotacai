import { describe, expect, test } from 'vitest';
import { toSamples } from '../../../src/core/stt/protocol.ts';
import {
  DIARIZE_RESTARTS,
  HANG_MS,
  PIECE,
  PRINTS_BEHIND_SEC,
  RESTART_MS,
  RESTARTS,
} from '../../../src/core/stt/service.ts';
import type { Channel } from '../../../src/shared/types.ts';
import { expected, World } from './serviceWorld.ts';
import { audio, seeded } from './speech.ts';

const R = 16_000;
const speech = (sec: number) => ({ speech: true, samples: Math.round(sec * R) });
const silence = (sec: number) => ({ speech: false, samples: Math.round(sec * R) });
const talk = (seed: number, n: number) =>
  audio(
    seeded(seed),
    Array.from({ length: 2 * n }, (_, i) => (i % 2 ? speech(1.5) : silence(1))),
  );

const journalOf = (w: World, id: string, channel: Channel = 'me') =>
  w
    .journal(id)
    .phrases.filter((p) => p.channel === channel)
    .map((p) => [toSamples(p.start), toSamples(p.end), p.text]);
// For tests that count the processes ended over the work: none ends for want of it (IDLE_MS, serviceIdle.test.ts).
const NEVER = 1e12;
const place = (id: string) => ({ sessionId: id, dir: `/sessions/${id}` });
// What is said of a session, without how far it was heard (`heard`, which has tests of its own below).
const kinds = (w: World) =>
  w.events
    .filter((e) => e.type !== 'heard')
    .map((e) => (e.type === 'failed' ? `failed ${e.reason} ${e.detail}` : e.type));

describe('a session', () => {
  test('every phrase is in the journal before it reaches the window', async () => {
    const w = new World();
    let seen = 0;
    w.onEvent = (e) => {
      if (e.type !== 'phrase') return;
      seen++;
      const line = `${JSON.stringify(e.phrase)}\n`;
      expect(w.text('s').endsWith(line)).toBe(true);
    };
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('s', talk(1, 5), talk(2, 4)));
    await w.run(10_000);
    expect(seen).toBe(9);
    expect(kinds(w)).toEqual(['model', ...Array(9).fill('phrase'), 'done']);
  });

  test('that is live is transcribed as its files grow, and done when it is finished', async () => {
    const w = new World();
    const me = talk(3, 6);
    const others = talk(4, 6);
    const s = w.add('s', me, others);
    w.service.load('parakeet-v3');
    expect(w.service.live(s)).toBe('started');
    expect(w.service.live(s)).toBe('running');
    let live = 0;
    for (let at = R; at <= me.length; at += R) {
      w.service.audio('s', 'me', at);
      w.service.audio('s', 'others', at);
      await w.run(1000);
      if (at < me.length - 2 * R) live = w.ofType('phrase').length;
    }
    expect(live).toBeGreaterThan(6); // they come while it runs
    expect(w.ofType('done')).toEqual([]);
    expect(w.service.status('s')).toEqual({ phase: 'live', behindSec: 0 });
    w.service.finish('s');
    await w.run(1000);
    expect(journalOf(w, 's', 'me')).toEqual(expected(me));
    expect(journalOf(w, 's', 'others')).toEqual(expected(others));
    expect(w.ofType('done')).toHaveLength(1);
    expect(w.service.status('s')).toBeUndefined();
  });

  test('is never read beyond what its files were said to hold', async () => {
    const w = new World();
    const s = w.add('s', talk(3, 6));
    w.service.load('parakeet-v3');
    w.service.live(s);
    w.service.audio('s', 'me', 2 * R);
    w.service.audio('s', 'me', R); // an older word changes nothing
    await w.run(1000);
    expect(w.reads).toEqual([{ dir: s.dir, channel: 'me', from: 0, count: 2 * R }]);
  });

  test('is done with its phrases by time, echoes marked', async () => {
    const w = new World();
    const said = 'vamos fechar o contrato novo com todos hoje';
    w.recognize = () => said;
    const pcm = audio(seeded(5), [silence(1), speech(3), silence(1)]);
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('s', pcm, pcm));
    await w.run(5000);
    const [done] = w.ofType('done');
    expect(done?.phrases.map((p) => [p.channel, p.echo])).toEqual([
      ['me', true],
      ['others', undefined],
    ]);
    expect(w.text('s')).not.toContain('echo');
  });

  test('waits for a model, and then catches up', async () => {
    const w = new World();
    const me = talk(6, 8);
    w.service.live(w.add('s', me));
    w.service.audio('s', 'me', me.length);
    await w.run(60_000);
    expect(w.reads).toEqual([]);
    expect(w.processes).toEqual([]);
    expect(w.service.status('s')).toEqual({ phase: 'waiting', behindSec: me.length / R });
    w.service.load('parakeet-v3');
    w.service.finish('s');
    await w.run(5000);
    expect(journalOf(w, 's')).toEqual(expected(me));
    expect(kinds(w).at(-1)).toBe('done');
  });

  test('goes on from its journal in another run of the app', async () => {
    const w = new World();
    const me = talk(7, 8);
    const s = w.add('s', me);
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    await w.until(0);
    while (w.ofType('phrase').length < 3) await w.run(1);
    w.service.stop();
    const before = w.text('s');
    const reads = w.reads.length;
    await w.run(60_000);
    expect(w.text('s')).toBe(before);
    w.start().load('parakeet-v3');
    w.service.catchUp(s);
    await w.run(5000);
    expect(w.text('s').startsWith(before)).toBe(true);
    expect(journalOf(w, 's')).toEqual(expected(me));
    expect(w.reads[reads]?.from).toBe(expected(me)[2]?.[1]);
  });

  test('that was done already is done again without a new phrase', async () => {
    const w = new World();
    const s = w.add('s', talk(8, 3));
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    await w.run(5000);
    const before = w.text('s');
    w.service.catchUp(s);
    await w.run(5000);
    expect(w.text('s')).toBe(before);
    expect(w.ofType('done')).toHaveLength(2);
    expect(w.ofType('done')[1]?.phrases).toEqual(w.ofType('done')[0]?.phrases);
  });

  test('without audio is done at once', async () => {
    const w = new World();
    w.service.load('parakeet-v3');
    w.service.catchUp({ sessionId: 's', dir: '/sessions/s' });
    await w.run(1000);
    expect(w.ofType('done')).toEqual([{ type: 'done', sessionId: 's', phrases: [] }]);
  });

  test('ends a phrase where the clock stopped', async () => {
    const w = new World();
    const me = audio(seeded(9), [speech(20)]);
    const s = w.add('s', me);
    w.cutsOf.set(s.dir, [7 * R, 12 * R]);
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    await w.run(5000);
    expect(journalOf(w, 's').map(([from, to]) => [Number(from) / R, Number(to) / R])).toEqual([
      [0, 7],
      [7, 12],
      [12, 20],
    ]);
  });

  test('a cut that is noted after the audio went past it gives the phrases a new process would make', async () => {
    const me = talk(3, 6);
    const cut = Math.round(5.6 * R); // inside speech
    const run = async (late: boolean, crash: boolean) => {
      const w = new World();
      const s = w.add('s', me);
      if (!late) w.cutsOf.set(s.dir, [cut]);
      let died = false;
      w.beforeRequest = (p, m) => {
        if (crash && !died && m.type === 'audio' && toSamples(m.offsetSec) >= 7 * R) {
          died = true;
          p.die();
          return false;
        }
        return true;
      };
      w.service.load('parakeet-v3');
      w.service.live(s);
      for (let at = R; at <= me.length; at += R) {
        w.service.audio('s', 'me', at);
        await w.run(300);
        if (late && at === 7 * R) w.cutsOf.set(s.dir, [cut]);
      }
      w.service.finish('s');
      await w.run(20_000);
      drops = w.processes.flatMap((p) => p.got).filter((m) => m.type === 'drop').length;
      return journalOf(w, 's');
    };
    let drops = 0;
    const known = await run(false, false);
    expect(known).toEqual(expected(me, [cut]));
    expect(drops).toBe(0); // known in time, nothing had to be done again
    expect(await run(true, false)).toEqual(known);
    expect(await run(true, true)).toEqual(known);
  });

  test('a cut that the journal went past changes nothing, live or after a crash', async () => {
    const me = talk(4, 6);
    const w = new World();
    const s = w.add('s', me);
    w.service.load('parakeet-v3');
    w.service.live(s);
    w.service.audio('s', 'me', 10 * R);
    await w.run(5000);
    const kept = journalOf(w, 's');
    const end = Number(kept.at(-1)?.[1]);
    w.cutsOf.set(s.dir, [Math.round(end / 2)]);
    w.service.audio('s', 'me', me.length);
    w.service.finish('s');
    await w.run(10_000);
    expect(journalOf(w, 's')).toEqual(expected(me));
    expect(w.last.got.map((m) => m.type)).not.toContain('drop');
  });

  test('a cut ahead of what was given is no reason to begin again', async () => {
    const me = talk(5, 6);
    const w = new World();
    const s = w.add('s', me);
    w.service.load('parakeet-v3');
    w.service.live(s);
    w.service.audio('s', 'me', 3 * R);
    await w.run(5000);
    w.cutsOf.set(s.dir, [10 * R]);
    w.service.audio('s', 'me', me.length);
    w.service.finish('s');
    await w.run(10_000);
    expect(journalOf(w, 's')).toEqual(expected(me, [10 * R]));
    expect(w.last.got.map((m) => m.type)).not.toContain('drop');
  });

  test('whose files are shorter than was said is done with what there is', async () => {
    const w = new World();
    const me = talk(10, 3);
    w.service.load('parakeet-v3');
    w.service.live(w.add('s', me));
    w.service.audio('s', 'me', me.length + 50 * R);
    await w.run(5000);
    w.service.finish('s');
    await w.run(5000);
    expect(w.reads.length).toBeLessThan(10); // it did not ask again and again
    expect(journalOf(w, 's')).toEqual(expected(me));
    expect(kinds(w).at(-1)).toBe('done');
  });

  test('a session that nobody started is ignored', async () => {
    const w = new World();
    w.service.load('parakeet-v3');
    w.service.audio('x', 'me', R);
    w.service.finish('x');
    w.service.forget('x');
    await w.run(1000);
    expect(kinds(w)).toEqual(['model']);
  });
});

describe('back pressure', () => {
  test('one piece at a time is in memory, and the next is read when the process dealt with it', async () => {
    const w = new World();
    const me = talk(11, 30);
    const others = talk(12, 30);
    const open = { now: 0, most: 0 };
    w.beforeRequest = (_p, m) => {
      if (m.type === 'audio') open.most = Math.max(open.most, ++open.now);
      if (m.type === 'audio') expect(m.pcm.length).toBeLessThanOrEqual(PIECE);
      return true;
    };
    w.beforeEvent = (_p, e) => {
      if (e.type === 'progress') open.now--;
      return true;
    };
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('s', me, others));
    await w.run(10_000);
    expect(open).toEqual({ now: 0, most: 1 });
    expect(journalOf(w, 's', 'others')).toEqual(expected(others));
  });

  test('the channel that is furthest behind comes next', async () => {
    const w = new World();
    const pcm = talk(13, 8);
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('s', pcm, pcm));
    await w.run(10_000);
    const order = w.reads.map((r) => `${r.channel}${r.from / PIECE}`);
    expect(order).toEqual(['me0', 'others0', 'me1', 'others1', 'me2', 'others2', 'me3', 'others3']);
  });

  test('a session that is being recorded goes before one that is not', async () => {
    const w = new World();
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('old', talk(14, 60)));
    await w.run(20);
    w.service.live(w.add('new', talk(15, 2)));
    w.service.audio('new', 'me', 5 * R);
    await w.run(20);
    expect(w.ofType('done')).toEqual([]);
    expect(journalOf(w, 'new').length).toBeGreaterThan(0);
    await w.run(10_000);
    expect(w.ofType('done')).toMatchObject([{ sessionId: 'old' }]);
  });

  test('the slow process of one hour behind loses nothing', async () => {
    const w = new World();
    const me = audio(
      seeded(16),
      Array.from({ length: 400 }, (_, i) => (i % 2 ? speech(8) : silence(1))),
    );
    w.delay = () => 500;
    w.service.load('parakeet-v3');
    w.service.live(w.add('s', me));
    w.service.audio('s', 'me', me.length);
    await w.run(10_000);
    expect(w.service.status('s')?.behindSec).toBeGreaterThan(1500);
    w.service.finish('s');
    await w.run(2_000_000);
    expect(journalOf(w, 's')).toEqual(expected(me));
  });
});

describe('a process that', () => {
  const start = (me = talk(20, 10), idleMs?: number) => {
    const w = new World(idleMs);
    const s = w.add('s', me);
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    return { w, s, me };
  };
  /** Does something to the process at the nth piece of audio it gets, for the first `times` processes. */
  const at = (w: World, nth: number, times: number, what: (p: World['last']) => void) => {
    let n = 0;
    w.beforeRequest = (p, m) => {
      if (m.type === 'audio' && ++n % nth === 0 && times-- > 0) what(p);
      return true;
    };
  };

  test('dies is replaced and goes on from the journal', async () => {
    const { w, me } = start();
    at(w, 3, 1, (p) => p.die());
    await w.run(20_000);
    expect(w.processes).toHaveLength(2);
    expect(journalOf(w, 's')).toEqual(expected(me));
    expect(new Set(w.ofType('phrase').map((e) => JSON.stringify(e.phrase))).size).toBe(
      w.ofType('phrase').length,
    );
    expect(kinds(w).at(-1)).toBe('done');
  });

  test('answers nothing for a minute is ended and replaced', async () => {
    const { w, me } = start();
    at(w, 3, 1, (p) => {
      p.silent = true;
    });
    await w.run(HANG_MS - 1000);
    expect(w.processes).toHaveLength(1);
    expect(w.kills).toBe(0);
    await w.run(2000);
    expect(w.kills).toBe(1);
    await w.run(20_000);
    expect(journalOf(w, 's')).toEqual(expected(me));
  });

  test('answers now and then is not hanging', async () => {
    const { w } = start(
      audio(
        seeded(1),
        [...Array(10)].flatMap(() => [speech(0.4), silence(0.6)]),
      ),
      NEVER,
    );
    w.delay = () => HANG_MS / 2 - 10;
    await w.run(40 * HANG_MS);
    expect(w.kills).toBe(0);
    expect(kinds(w).at(-1)).toBe('done');
  });

  test('that tells phrase after phrase of one piece is not hanging, however long the piece takes', async () => {
    const { w, me } = start(
      audio(
        seeded(1),
        [...Array(4)].flatMap(() => [speech(0.4), silence(0.8)]),
      ),
      NEVER,
    );
    w.gap = () => HANG_MS - 15_000; // each answer comes 45 s after the one before
    await w.run(20 * HANG_MS);
    expect(w.kills).toBe(0);
    expect(journalOf(w, 's')).toEqual(expected(me));
  });

  test('with nothing to do may be quiet for as long as it likes', async () => {
    const w = new World();
    w.service.load('parakeet-v3');
    w.service.live(w.add('s', talk(1, 2)));
    await w.run(1000);
    await w.run(100 * HANG_MS);
    expect(w.kills).toBe(0);
    expect(w.waiting).toBe(0);
  });

  test.each([
    ['refuses', { type: 'error', sessionId: 's', message: 'decode-failed' }],
    ['refuses without a name', { type: 'error', message: 'malformed' }],
    ['says what is no event', { type: 'phrase', sessionId: 's', phrase: { text: 'x' } }],
    ['says nothing at all', undefined],
    ['answers for a place it was not given', { type: 'progress', sessionId: 's', channel: 'me', samples: 1 }],
    [
      'answers for a channel it was not given',
      { type: 'progress', sessionId: 's', channel: 'others', samples: 3 * PIECE },
    ],
    ['is done before its time', { type: 'done', sessionId: 's' }],
    [
      'tells a phrase of the future',
      { type: 'phrase', sessionId: 's', phrase: { channel: 'me', start: 500, end: 501, text: 'x' } },
    ],
    [
      'tells a phrase of the past',
      { type: 'phrase', sessionId: 's', phrase: { channel: 'me', start: 0, end: 0.5, text: 'x' } },
    ],
    [
      'tells a phrase of another channel',
      { type: 'phrase', sessionId: 's', phrase: { channel: 'others', start: 0, end: 0.5, text: 'x' } },
    ],
    ['splits what nobody asked it to', { type: 'diarization', sessionId: 's', turns: [] }],
  ])('%s is replaced, and nothing of that is kept', async (_name, event) => {
    const { w, me } = start();
    let last = 0;
    at(w, 3, 1, (p) => {
      p.emit(event as never);
      last = p.got.length;
    });
    await w.run(20_000);
    expect(w.processes).toHaveLength(2);
    expect(w.processes[0]?.got).toHaveLength(last); // it was given nothing more
    expect(journalOf(w, 's')).toEqual(expected(me));
    expect(journalOf(w, 's', 'others')).toEqual([]);
  });

  test('floods a piece with phrases is replaced at the first that is too short or too long', async () => {
    const w = new World();
    const me = talk(1, 2);
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('s', me));
    let flooded = false;
    w.beforeRequest = (p, m) => {
      if (m.type !== 'audio' || flooded) return true;
      flooded = true;
      for (let i = 0; i < 4000; i++)
        p.emit({
          type: 'phrase',
          sessionId: 's',
          phrase: { channel: 'me', start: i / R, end: (i + 1) / R, text: 'x' },
        });
      p.emit({
        type: 'phrase',
        sessionId: 's',
        phrase: { channel: 'me', start: 0, end: 1, text: 'x'.repeat(201) },
      });
      return false;
    };
    await w.run(10_000);
    expect(w.processes).toHaveLength(2);
    expect(w.ofType('phrase').every((e) => e.phrase.end - e.phrase.start >= 512 / R)).toBe(true);
    expect(journalOf(w, 's')).toEqual(expected(me));
  });

  test('says ready while it hangs is replaced all the same', async () => {
    const { w } = start();
    w.beforeRequest = (p, m) => {
      if (m.type !== 'audio') return true;
      for (let t = 50_000; t < 600_000; t += 50_000) w.at(w.now + t, () => p.emit({ type: 'ready' }));
      return false;
    };
    await w.run(HANG_MS + 5000);
    expect(w.kills).toBeGreaterThan(0);
  });

  test('says words of its own: the failure says only a code', async () => {
    const { w } = start();
    w.beforeRequest = (p, m) => {
      if (m.type === 'audio') p.emit({ type: 'error', sessionId: 's', message: 'Ana Souza disse o plano' });
      return true;
    };
    await w.run(30_000);
    expect(w.ofType('failed')).toEqual([
      { type: 'failed', sessionId: 's', reason: 'worker', detail: 'worker' },
    ]);
  });

  test('says one of its own codes: the failure says it', async () => {
    const { w } = start();
    w.beforeRequest = (p, m) => {
      if (m.type === 'audio') p.emit({ type: 'error', sessionId: 's', message: 'decode-failed' });
      return true;
    };
    await w.run(30_000);
    expect(w.ofType('failed')[0]?.detail).toBe('decode-failed');
  });

  test('speaks of a session nobody knows is left alone', async () => {
    const { w } = start();
    at(w, 2, 1, (p) => p.emit({ type: 'progress', sessionId: 'x', channel: 'me', samples: 1 }));
    await w.run(20_000);
    expect(w.processes).toHaveLength(1);
    expect(kinds(w).at(-1)).toBe('done');
  });

  test('was replaced is not listened to any more', async () => {
    const { w, me } = start();
    at(w, 3, 1, (p) => {
      p.silent = true;
    });
    while (w.processes[1]?.got.at(-1)?.type !== 'audio') await w.run(1);
    const old = w.processes[0] as World['last'];
    const given = w.last.got.at(-1);
    const from = given?.type === 'audio' ? given.offsetSec : Number.NaN;
    old.alive = true;
    old.silent = false;
    old.emit({
      type: 'phrase',
      sessionId: 's',
      phrase: { channel: 'me', start: from + 1, end: from + 2, text: 'velha' },
    });
    await w.run(1);
    old.die();
    await w.run(20_000);
    expect(w.processes).toHaveLength(2);
    expect(journalOf(w, 's')).toEqual(expected(me));
  });

  test(`fails over one session ${RESTARTS + 1} times is enough, and its audio and journal stay`, async () => {
    const { w, s, me } = start();
    w.beforeRequest = (p, m) => {
      if (m.type === 'audio' && m.offsetSec * R + m.pcm.length > 12 * R) p.die();
      return true;
    };
    await w.run(60_000);
    expect(w.processes).toHaveLength(RESTARTS + 1);
    expect(kinds(w).at(-1)).toBe('failed worker exit');
    const kept = expected(me).filter(([, end]) => end <= 10 * R);
    expect(journalOf(w, 's').slice(0, kept.length)).toEqual(kept);
    expect(w.service.status('s')).toBeUndefined();
    // The next day it works.
    w.beforeRequest = () => true;
    w.service.catchUp(s);
    await w.run(20_000);
    expect(journalOf(w, 's')).toEqual(expected(me));
    expect(kinds(w).at(-1)).toBe('done');
  });

  test(`fails over one session ${RESTARTS} times does not stop it`, async () => {
    const { w, me } = start();
    at(w, 2, RESTARTS, (p) => p.die());
    await w.run(60_000);
    expect(w.processes).toHaveLength(RESTARTS + 1);
    expect(journalOf(w, 's')).toEqual(expected(me));
  });

  test('fails over one session does not stop another', async () => {
    const { w } = start();
    const other = talk(21, 4);
    w.service.catchUp(w.add('t', other));
    w.beforeRequest = (p, m) => {
      if (m.type === 'audio' && m.sessionId === 's') p.die();
      return true;
    };
    await w.run(60_000);
    expect(kinds(w).filter((k) => k.startsWith('failed'))).toEqual(['failed worker exit']);
    expect(w.ofType('failed')[0]?.sessionId).toBe('s');
    expect(journalOf(w, 't')).toEqual(expected(other));
    expect(w.ofType('done')).toMatchObject([{ sessionId: 't' }]);
  });

  test('dies with nothing to do is started again when there is', async () => {
    const w = new World();
    const me = talk(22, 3);
    w.service.load('parakeet-v3');
    w.service.live(w.add('s', me));
    await w.run(1000);
    w.last.die();
    await w.run(60_000);
    w.service.audio('s', 'me', me.length);
    w.service.finish('s');
    await w.run(10_000);
    expect(journalOf(w, 's')).toEqual(expected(me));
    expect(kinds(w).filter((k) => k.startsWith('failed'))).toEqual([]);
  });

  test('cannot load the model is tried four times, then the sessions fail and no process is left', async () => {
    const { w, s, me } = start();
    w.loadFails = true;
    await w.run(60_000);
    expect(w.processes).toHaveLength(RESTARTS + 1);
    expect(kinds(w)).toEqual(['model', 'failed model load-failed']);
    expect(w.ofType('model')).toEqual([{ type: 'model', state: 'failed', detail: 'load-failed' }]);
    expect(w.processes.every((p) => !p.alive)).toBe(true);
    expect(w.waiting).toBe(0);
    w.loadFails = false;
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    await w.run(10_000);
    expect(journalOf(w, 's')).toEqual(expected(me));
  });

  test('cannot be started is tried four times too', async () => {
    const { w } = start();
    w.service.stop();
    w.start();
    w.spawnFails = true;
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('s', talk(1, 1)));
    await w.run(10 * RESTART_MS);
    expect(kinds(w).slice(-2)).toEqual(['model', 'failed model EAGAIN']);
  });

  test('dies each time before it was given anything is not started for ever', async () => {
    const { w } = start();
    w.readDelay = () => 50;
    w.beforeEvent = (p, e) => {
      if (e.type === 'ready') w.at(w.now + 10, () => p.die());
      return true;
    };
    await w.run(60_000);
    expect(w.processes).toHaveLength(RESTARTS + 1);
    expect(kinds(w).at(-1)).toBe('failed model exit');
  });
});

describe('a drop that is waited for', () => {
  test('after a hold while nothing was in flight, by a process that hangs, does not stop the others for good', async () => {
    const w = new World();
    const a = w.add('a', talk(1, 2));
    const b = talk(2, 3);
    w.service.load('parakeet-v3');
    w.service.live(a);
    w.service.audio('a', 'me', 2 * R);
    await w.run(5000); // a was given audio and has nothing more to give
    w.last.silent = true;
    w.service.hold('a');
    w.service.catchUp(w.add('b', b));
    await w.run(10 * HANG_MS);
    expect(w.kills).toBeGreaterThan(0);
    expect(journalOf(w, 'b')).toEqual(expected(b));
    expect(w.ofType('done')).toMatchObject([{ sessionId: 'b' }]);
  });

  test('when a late cut begins a session again, by a process that hangs, is ended in time', async () => {
    const me = talk(3, 6);
    const w = new World(NEVER);
    const s = w.add('s', me);
    w.service.load('parakeet-v3');
    w.service.live(s);
    w.service.audio('s', 'me', 8 * R);
    await w.run(5000);
    w.beforeRequest = (p, m) => {
      if (m.type === 'drop') p.silent = true;
      return true;
    };
    w.cutsOf.set(s.dir, [Math.round(5.6 * R)]);
    w.service.audio('s', 'me', me.length);
    await w.run(5000);
    expect(w.last.got.at(-1)?.type).toBe('drop');
    w.beforeRequest = () => true;
    w.service.finish('s');
    await w.run(10 * HANG_MS);
    expect(w.kills).toBe(1);
    expect(journalOf(w, 's')).toEqual(expected(me, [Math.round(5.6 * R)]));
  });
});

describe('a hold that is only on the disk', () => {
  const padded = (a: Int16Array) => {
    const o = new Int16Array(a.length + 3 * R);
    o.set(a);
    return o;
  };

  test('that comes while its end is being made: no done, and nothing more is given', async () => {
    const w = new World();
    const s = w.add('s', padded(talk(1, 3)), padded(talk(2, 3)));
    w.beforeRequest = (_p, m) => {
      if (m.type === 'flush') w.held.add(s.dir);
      return true;
    };
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    await w.run(10_000);
    expect(w.ofType('done')).toEqual([]);
    expect(w.service.status('s')?.phase).toBe('held');
    expect(w.last.got.filter((m) => m.type === 'flush')).toHaveLength(1);
  });

  test('that comes while the files are measured: no flush', async () => {
    const w = new World();
    const s = w.add('s', new Int16Array());
    w.readDelay = () => 100;
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    await w.run(50);
    w.held.add(s.dir);
    await w.run(10_000);
    expect(w.last.got.map((m) => m.type)).not.toContain('flush');
    expect(w.ofType('done')).toEqual([]);
  });

  test('keeps voices from being split, asked for, or told', async () => {
    const w = new World();
    const s = w.add('s', new Int16Array());
    w.held.add(s.dir);
    w.service.diarize(s, '/x.wav', 2);
    expect(w.service.status('s')?.phase).toBe('held'); // at once, before any model
    w.service.load('parakeet-v3');
    await w.run(5_000);
    expect(w.last.got.map((m) => m.type)).not.toContain('diarize');
    const t = w.add('t', new Int16Array());
    w.service.diarize(t, '/x.wav', 2);
    w.beforeRequest = (_p, m) => {
      if (m.type === 'diarize') w.held.add(t.dir);
      return true;
    };
    await w.run(5_000);
    expect(w.ofType('diarization')).toEqual([]);
    expect(w.service.status('t')?.phase).toBe('held');
  });

  test('that comes before a split waits its turn: it is not split', async () => {
    const w = new World();
    const s = w.add('s', talk(1, 4));
    const t = w.add('t', new Int16Array());
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    w.service.diarize(t, '/x.wav', 2);
    w.held.add(t.dir); // after it was asked for, before its turn
    await w.run(10_000);
    expect(w.ofType('done')).toHaveLength(1);
    expect(w.processes.flatMap((p) => p.got.map((m) => m.type))).not.toContain('diarize');
  });
});

describe('hold', () => {
  test('stops feeding, keeps the model, and nothing more of the session is kept', async () => {
    const w = new World();
    const me = talk(30, 10);
    const s = w.add('s', me);
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    while (w.ofType('phrase').length < 3) await w.run(1);
    const before = w.text('s');
    const reads = w.reads.length;
    w.held.add(s.dir);
    w.service.hold('s');
    expect(w.service.status('s')).toEqual({ phase: 'held', behindSec: 0 });
    await w.run(60_000);
    expect(w.text('s')).toBe(before);
    expect(w.reads).toHaveLength(reads);
    expect(w.processes).toHaveLength(1);
    expect(w.last.alive).toBe(true);
    expect(w.last.model.freed).toBe(false);
    expect(kinds(w)).not.toContain('done');
    expect(w.service.catchUp(s)).toBe('held');
    expect(w.service.live(s)).toBe('held');
    await w.run(60_000);
    expect(w.text('s')).toBe(before);
    // The owner keeps it.
    w.held.delete(s.dir);
    expect(w.service.catchUp(s)).toBe('started');
    await w.run(10_000);
    expect(journalOf(w, 's')).toEqual(expected(me));
    expect(w.service.status('s')).toBeUndefined();
    w.service.diarize(place('s'), '/a.wav', 1);
    await w.run(1000);
    expect(kinds(w).at(-1)).toBe('diarization');
  });

  test('in the middle of a phrase that is being heard: it never reaches the journal', async () => {
    const w = new World();
    const waiting: ((t: string) => void)[] = [];
    w.recognize = () => new Promise((done) => waiting.push(done));
    const s = w.add('s', talk(31, 3));
    const t = w.add('t', talk(32, 2));
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    await w.run(100);
    expect(waiting).toHaveLength(1);
    w.service.hold('s');
    w.service.catchUp(t);
    await w.run(100);
    expect(waiting).toHaveLength(1); // the other one waits for the process
    waiting[0]?.('não guardar');
    await w.run(100);
    expect(w.text('s')).toBe('');
    expect(w.ofType('phrase')).toEqual([]);
    for (let i = 1; i < 10; i++) {
      waiting[i]?.('outra');
      await w.run(100);
    }
    expect(w.ofType('done')).toMatchObject([{ sessionId: 't' }]);
    expect(w.processes).toHaveLength(1);
  });

  test('a session that is held on the disk stops before the next piece and the next phrase', async () => {
    const w = new World();
    const s = w.add('s', talk(33, 10));
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    w.beforeEvent = (_p, e) => {
      if (e.type === 'phrase' && w.ofType('phrase').length === 2) w.held.add(s.dir);
      return true;
    };
    await w.run(10_000);
    expect(w.ofType('phrase')).toHaveLength(2);
    expect(journalOf(w, 's')).toHaveLength(2);
    expect(w.service.status('s')?.phase).toBe('held');
  });

  test('a session that becomes held while its audio is read is not heard', async () => {
    const w = new World();
    const s = w.add('s', talk(34, 2));
    w.readDelay = () => 100;
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    await w.run(150); // its length was read, its audio is being read
    expect(w.reads).toHaveLength(1);
    w.held.add(s.dir);
    await w.run(1000);
    expect(w.last.got.map((m) => m.type)).not.toContain('audio');
    expect(w.service.status('s')?.phase).toBe('held');
  });

  test('when it cannot be told whether it is held, it is', () => {
    const w = new World();
    const s = w.add('s', talk(35, 1));
    w.held.has = () => {
      throw new Error('EIO');
    };
    expect(w.service.catchUp(s)).toBe('held');
    w.held.has = () => undefined as never;
    expect(w.service.catchUp(s)).toBe('held');
  });

  test('forget ends it without a word, and it can begin again', async () => {
    const w = new World();
    const me = talk(36, 4);
    const s = w.add('s', me);
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    while (w.ofType('phrase').length < 2) await w.run(1);
    w.service.forget('s');
    expect(w.service.status('s')).toBeUndefined();
    await w.run(10_000);
    expect(kinds(w)).not.toContain('done');
    w.service.catchUp(s);
    await w.run(10_000);
    expect(journalOf(w, 's')).toEqual(expected(me));
  });
});

describe('load and unload', () => {
  test('unload ends the process, and what was open goes on after the next load', async () => {
    const w = new World();
    const me = talk(40, 10);
    w.service.load('parakeet-v3');
    w.service.live(w.add('s', me));
    w.service.audio('s', 'me', me.length);
    while (w.ofType('phrase').length < 3) await w.run(1);
    w.service.unload();
    expect(w.kills).toBe(1);
    expect(w.service.status('s')?.phase).toBe('waiting');
    await w.run(60_000);
    expect(w.processes).toHaveLength(1);
    expect(w.waiting).toBe(0);
    w.service.load('parakeet-v3');
    w.service.finish('s');
    await w.run(10_000);
    expect(journalOf(w, 's')).toEqual(expected(me));
    expect(kinds(w).filter((k) => k.startsWith('failed'))).toEqual([]);
  });

  test('a model that is loaded already is not loaded again', async () => {
    const w = new World();
    w.service.load('parakeet-v3');
    w.service.load('parakeet-v3');
    await w.run(1000);
    w.service.load('parakeet-v3');
    await w.run(1000);
    expect(w.processes).toHaveLength(1);
    expect(w.last.got).toEqual([{ type: 'load', model: 'parakeet-v3' }]);
    expect(w.ofType('model')).toEqual([
      { type: 'model', state: 'ready' },
      { type: 'model', state: 'ready' },
    ]);
  });

  test('another model gets a process of its own', async () => {
    const w = new World();
    const me = talk(41, 6);
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('s', me));
    while (w.ofType('phrase').length < 2) await w.run(1);
    w.service.load('whisper-turbo');
    await w.run(20_000);
    expect(w.processes).toHaveLength(2);
    expect(w.processes[0]?.alive).toBe(false);
    expect(w.last.got[0]).toEqual({ type: 'load', model: 'whisper-turbo' });
    expect(journalOf(w, 's')).toEqual(expected(me));
  });

  test('stop ends all of it, and nothing is taken after', async () => {
    const w = new World();
    const s = w.add('s', talk(42, 6));
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    w.service.diarize(place('d'), '/d.wav', 1);
    await w.run(20);
    w.service.stop();
    w.service.load('parakeet-v3');
    w.service.diarize(place('d'), '/d.wav', 1);
    expect(w.service.catchUp(s)).toBe('failed');
    const events = w.events.length;
    await w.run(60_000);
    expect(w.processes).toHaveLength(1);
    expect(w.last.alive).toBe(false);
    expect(w.events).toHaveLength(events);
  });
});

describe('the disk', () => {
  test('a phrase that cannot be kept is not shown, and the session fails with what it has', async () => {
    const w = new World();
    const me = talk(50, 6);
    const s = w.add('s', me);
    let writes = 0;
    w.disk.onWrite = () => {
      if (++writes === 3) throw Object.assign(new Error('x'), { code: 'ENOSPC' });
    };
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    await w.run(10_000);
    expect(kinds(w)).toEqual(['model', 'phrase', 'phrase', 'failed journal ENOSPC']);
    expect(journalOf(w, 's')).toEqual(expected(me).slice(0, 2));
    expect(w.processes).toHaveLength(1); // the process did nothing wrong
    w.service.catchUp(s);
    await w.run(10_000);
    expect(journalOf(w, 's')).toEqual(expected(me));
  });

  test('a journal that cannot be read is not begun anew', () => {
    const w = new World();
    const s = w.add('s', talk(51, 1));
    w.disk.read = () => {
      throw Object.assign(new Error('x'), { code: 'EIO' });
    };
    expect(w.service.catchUp(s)).toBe('failed');
    expect(kinds(w)).toEqual(['failed journal EIO']);
  });

  test('audio that cannot be read ends the session and not the others', async () => {
    const w = new World();
    const me = talk(52, 2);
    const s = w.add('s', me);
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    w.readFails = 'EIO';
    await w.run(1000);
    expect(kinds(w)).toEqual(['model', 'failed audio EIO']);
    w.readFails = undefined;
    w.service.catchUp(w.add('t', me));
    await w.run(10_000);
    expect(journalOf(w, 't')).toEqual(expected(me));
  });
});

describe('voices', () => {
  test('are split after all transcription', async () => {
    const w = new World();
    w.service.load('parakeet-v3');
    w.service.diarize(place('s'), '/a.wav', 60);
    w.service.catchUp(w.add('t', talk(60, 3)));
    await w.run(10_000);
    expect(kinds(w).slice(-2)).toEqual(['done', 'diarization']);
    expect(w.ofType('diarization')).toEqual([
      { type: 'diarization', sessionId: 's', turns: [{ start: 0, end: 1, speaker: 'S1' }] },
    ]);
  });

  test('may take as long as the audio and a minute', async () => {
    const w = new World();
    w.beforeRequest = (p, m) => {
      if (m.type === 'diarize') p.silent = true;
      return true;
    };
    w.service.load('parakeet-v3');
    w.service.diarize(place('s'), '/a.wav', 3600);
    await w.run(3600_000 + HANG_MS - 1000);
    expect(w.kills).toBe(0);
    await w.run(2000);
    expect(w.kills).toBe(1);
  });

  test('that fail twice are given up: a split is tried again once in a run', async () => {
    const w = new World();
    w.beforeRequest = (p, m) => {
      if (m.type === 'diarize') p.die();
      return true;
    };
    w.service.load('parakeet-v3');
    w.service.diarize(place('s'), '/a.wav', 1);
    await w.run(60_000);
    expect(w.processes).toHaveLength(DIARIZE_RESTARTS + 1);
    expect(DIARIZE_RESTARTS).toBe(1);
    expect(kinds(w).at(-1)).toBe('failed worker exit');
    expect(w.waiting).toBe(0);
  });

  test('of a session that was held or forgotten are not split', async () => {
    const w = new World();
    w.service.diarize(place('s'), '/a.wav', 1);
    w.service.hold('s');
    w.service.diarize(place('s'), '/a.wav', 1);
    w.service.diarize(place('t'), '/a.wav', 1);
    w.service.forget('t');
    w.service.load('parakeet-v3');
    await w.run(10_000);
    expect(kinds(w)).toEqual(['model']);
  });

  test('that are being split when they are forgotten say nothing, and others go on', async () => {
    const w = new World();
    w.delay = () => 10;
    w.service.load('parakeet-v3');
    w.service.diarize(place('s'), '/a.wav', 1);
    await w.run(25);
    w.service.forget('s');
    w.service.diarize(place('t'), '/a.wav', 1);
    await w.run(10_000);
    expect(w.ofType('diarization').map((e) => e.sessionId)).toEqual(['t']);
    expect(w.processes).toHaveLength(1);
  });

  test('without a model they fail with it', async () => {
    const w = new World();
    w.loadFails = true;
    w.service.load('parakeet-v3');
    w.service.diarize(place('s'), '/a.wav', 1);
    await w.run(60_000);
    expect(kinds(w)).toEqual(['model', 'failed model load-failed']);
  });
});

describe('how far a recording was heard', () => {
  const heard = (w: World) => w.events.flatMap((e) => (e.type === 'heard' ? [e] : []));

  test('a live session says, for each side, up to where it was heard and whether someone speaks there', async () => {
    const w = new World();
    // Me: a second of silence, three of speech, then silence. Others: silence all along.
    const me = audio(seeded(31), [silence(1), speech(3), silence(4)]);
    const others = audio(seeded(32), [silence(8)]);
    const s = w.add('s', me, others);
    w.service.load('parakeet-v3');
    w.service.live(s);
    for (let at = R; at <= me.length; at += R) {
      w.service.audio('s', 'me', at);
      w.service.audio('s', 'others', at);
      await w.run(1000);
    }
    const mine = heard(w).filter((e) => e.channel === 'me');
    expect(mine.every((e) => e.sessionId === 's')).toBe(true);
    // Every place is further than the one before, and the last is the end of what was given.
    expect(mine.map((e) => e.placeSec)).toEqual([...mine.map((e) => e.placeSec)].sort((a, b) => a - b));
    expect(mine.at(-1)?.placeSec).toBe(me.length / R);
    // Someone speaks in the middle, and nobody at the start or the end.
    expect(mine[0]?.speaking).toBe(false);
    expect(mine.some((e) => e.speaking)).toBe(true);
    expect(mine.at(-1)?.speaking).toBe(false);
    expect(
      heard(w)
        .filter((e) => e.channel === 'others')
        .some((e) => e.speaking),
    ).toBe(false);
  });

  test('a session whose recording is over says nothing of it: nobody asks whether anyone speaks', async () => {
    const w = new World();
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('s', talk(1, 3), talk(2, 3)));
    await w.run(10_000);
    expect(w.ofType('done')).toHaveLength(1);
    expect(heard(w)).toEqual([]);
  });
});

describe('voice prints of the other side', () => {
  /** A world whose app takes prints, and whose process makes one that says how long the piece was. */
  const printing = () => {
    const w = new World();
    w.takesPrints = true;
    w.print = (samples) => [samples.length / R, 1];
    w.start();
    return w;
  };
  const asked = (w: World) =>
    w.processes.flatMap((p) =>
      p.got.flatMap((m) => (m.type === 'audio' ? [[m.channel, 'prints' in m && m.prints === true]] : [])),
    );

  test('the audio of the other side asks for them, the microphone never, and they reach the app with their phrase', async () => {
    const w = printing();
    const me = talk(3, 4);
    const others = talk(4, 4);
    const s = w.add('s', me, others);
    w.service.load('parakeet-v3');
    w.service.live(s);
    for (let at = R; at <= me.length; at += R) {
      w.service.audio('s', 'me', at);
      w.service.audio('s', 'others', at);
      await w.run(1000);
    }
    w.service.finish('s');
    await w.run(1000);
    expect(new Set(asked(w).map(String))).toEqual(new Set(['me,false', 'others,true']));
    // One taking for each phrase of the other side, with the phrase the journal has.
    const theirs = w.journal('s').phrases.filter((p) => p.channel === 'others');
    expect(theirs.length).toBeGreaterThan(2);
    expect(w.printsTaken.map((t) => t.phrase)).toEqual(theirs);
    for (const taken of w.printsTaken) {
      expect(taken.sessionId).toBe('s');
      expect(taken.prints.length).toBeGreaterThan(0);
      for (const piece of taken.prints) expect(piece.print).toEqual([piece.to - piece.from, 1]);
    }
  });

  test('a print is never in the journal and never in what the app is told of a phrase', async () => {
    const w = printing();
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('s', talk(1, 3), talk(2, 3)));
    await w.run(10_000);
    expect(w.printsTaken.length).toBeGreaterThan(0);
    expect(w.text('s')).not.toMatch(/print/);
    for (const e of w.ofType('phrase'))
      expect(Object.keys(e).sort()).toEqual(['phrase', 'sessionId', 'type']);
    for (const p of w.ofType('done')[0]?.phrases ?? []) expect(p).not.toHaveProperty('prints');
  });

  test('an app that takes none asks for none', async () => {
    const w = new World();
    w.print = (samples) => [samples.length / R, 1];
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('s', talk(1, 3), talk(2, 3)));
    await w.run(10_000);
    expect(asked(w).some(([, prints]) => prints)).toBe(false);
    expect(w.ofType('done')).toHaveLength(1);
  });

  test('the app is asked for each session whether it wants them', async () => {
    const w = printing();
    w.printsWanted = (id) => id === 'yes';
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('yes', talk(1, 2), talk(2, 2)));
    w.service.catchUp(w.add('no', talk(3, 2), talk(4, 2)));
    await w.run(20_000);
    expect(new Set(w.printsTaken.map((t) => t.sessionId))).toEqual(new Set(['yes']));
  });

  test('a live session that is far behind is not asked for prints until it has caught up', async () => {
    expect(PRINTS_BEHIND_SEC).toBe(15);
    const w = printing();
    const others = talk(5, 16); // 40 s
    const s = w.add('s', new Int16Array(), others);
    w.service.load('parakeet-v3');
    w.service.live(s);
    w.service.audio('s', 'others', others.length); // all of it is there at once: 40 s behind
    await w.run(60_000);
    const sent = w.processes.flatMap((p) =>
      p.got.flatMap((m) =>
        m.type === 'audio' ? [{ from: m.offsetSec, prints: 'prints' in m && m.prints === true }] : [],
      ),
    );
    // Each piece is 5 s: asked from the piece that starts 15 s or less before the end of what is known.
    expect(sent.filter((m) => !m.prints).map((m) => m.from)).toEqual([0, 5, 10, 15, 20]);
    expect(sent.filter((m) => m.prints).map((m) => m.from)).toEqual([25, 30, 35]);
  });

  test('once the process had to be started again for a session, no more prints are asked for it', async () => {
    const w = printing();
    const s = w.add('s', new Int16Array(), talk(6, 8));
    let died = false;
    w.beforeRequest = (p, m) => {
      if (died || m.type !== 'audio' || m.offsetSec < 5) return true;
      died = true;
      p.die();
      return false;
    };
    w.service.load('parakeet-v3');
    w.service.catchUp(s);
    await w.run(60_000);
    expect(w.ofType('done')).toHaveLength(1);
    expect(w.processes.length).toBeGreaterThan(1);
    const [first, ...later] = w.processes;
    expect(first?.got.some((m) => m.type === 'audio' && 'prints' in m)).toBe(true);
    expect(later.flatMap((p) => p.got).some((m) => m.type === 'audio' && 'prints' in m)).toBe(false);
  });

  test('an app that fails to take the prints, or to say whether it wants them, does not fail the session', async () => {
    const w = printing();
    let n = 0;
    w.onPrints = () => {
      throw new Error('no');
    };
    w.printsWanted = () => {
      if (n++ === 1) throw new Error('no');
      return true;
    };
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('s', talk(1, 3), talk(2, 3)));
    await w.run(10_000);
    expect(kinds(w).at(-1)).toBe('done');
    expect(w.journal('s').phrases.filter((p) => p.channel === 'others')).toHaveLength(3);
  });

  test('prints that come with a phrase of the microphone are no message the app takes: nothing of them is used', async () => {
    const w = printing();
    w.beforeEvent = (_p, e) => {
      if (e.type === 'phrase' && e.phrase.channel === 'me')
        (e as { prints?: unknown }).prints = [{ from: 0, to: 1, print: [1] }];
      return true;
    };
    w.service.load('parakeet-v3');
    w.service.catchUp(w.add('s', talk(1, 3), new Int16Array()));
    await w.run(60_000);
    // Nobody asked for them, so the process said what it cannot have to say: it is ended, as for any such message.
    expect(w.printsTaken).toEqual([]);
    expect(w.ofType('phrase')).toEqual([]);
    expect(kinds(w).at(-1)).toBe('failed worker malformed');
  });
});

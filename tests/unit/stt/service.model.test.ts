import { join } from 'node:path';
import { expect, test } from 'vitest';
import { JOURNAL } from '../../../src/core/stt/journal.ts';
import { toSamples } from '../../../src/core/stt/protocol.ts';
import type { Channel } from '../../../src/shared/types.ts';
import { seedCount, sized } from '../seeds.ts';
import { expected, World } from './serviceWorld.ts';
import { audio, seeded } from './speech.ts';

// A recording and everything that can go wrong with its transcription, 2000 times, each the same for its seed. In
// the end the journal has what an undisturbed run makes: no phrase is missing, there twice, or another one.

const R = 16_000;
const CHANNELS: readonly Channel[] = ['me', 'others'];
type Tally = Record<string, number>;

async function meeting(seed: number, tally: Tally): Promise<void> {
  const random = seeded(seed);
  const chance = (p: number) => random() < p;
  const count = (what: string) => {
    tally[what] = (tally[what] ?? 0) + 1;
  };
  const stretches = () =>
    Array.from({ length: 2 + Math.floor(random() * 4) }, (_, i) => ({
      speech: i % 2 === 1,
      samples: Math.floor((0.1 + random() * (chance(0.1) ? 8 : 2)) * R),
    }));
  const w = new World();
  const sound = { me: audio(random, stretches()), others: audio(random, stretches()) };
  const s = w.add('s', sound.me, sound.others);
  const longest = Math.max(sound.me.length, sound.others.length);
  const cuts = chance(0.4) ? [Math.floor(random() * longest) + 1] : [];
  w.cutsOf.set(s.dir, cuts);
  const speed = random();
  w.delay = () => Math.floor(random() * 40 * speed);
  w.readDelay = () => (chance(0.5) ? 0 : Math.floor(random() * 20));

  // At most three of these, so that the session gets through.
  let faults = Math.floor(random() * 4);
  const fault = (p: number) => faults > 0 && chance(p) && faults-- > 0;
  w.beforeRequest = (p, m) => {
    if (m.type === 'load') return true;
    if (fault(0.15)) {
      count('died at a request');
      p.die();
      return false;
    }
    if (fault(0.08)) {
      count('hung');
      p.silent = true;
    } else if (fault(0.07)) {
      count('refused');
      p.emit({ type: 'error', sessionId: 's', message: 'decode-failed' });
    } else if (fault(0.05)) {
      count('nonsense');
      p.emit({ type: 'phrase', sessionId: 's', phrase: { channel: 'me', start: 0, end: 99_999 } });
    }
    return true;
  };
  w.beforeEvent = (p, e) => {
    if (e.type !== 'ready' && fault(0.1)) {
      count('died at an answer');
      p.die();
      return chance(0.5);
    }
    return true;
  };

  const shown = new Set<string>();
  w.onEvent = (e) => {
    if (e.type !== 'phrase') return;
    const line = JSON.stringify(e.phrase);
    expect(shown.has(line), `seed ${seed}: shown twice`).toBe(false);
    shown.add(line);
    expect(w.text('s').split('\n').includes(line), `seed ${seed}: shown before it was kept`).toBe(true);
  };
  const path = join(s.dir, JOURNAL);
  let journalFaults = chance(0.15) ? 1 : 0;
  w.disk.onWrite = () => {
    if (journalFaults === 0 || !chance(0.5)) return;
    journalFaults--;
    count('journal full');
    throw Object.assign(new Error('x'), { code: 'ENOSPC' });
  };
  const restartApp = () => {
    w.service.stop();
    if (chance(0.5)) {
      count('torn journal');
      const line = JSON.stringify({ channel: 'me', start: 0, end: 1, text: 'meio' });
      // What the journal writes, cut where the crash came: it begins on a new line after one that was cut before.
      const before = w.disk.files.get(path) ?? Buffer.alloc(0);
      const next = `${before.length === 0 || before.at(-1) === 10 ? '' : '\n'}${line}`;
      const torn = Buffer.from(next.slice(0, 1 + Math.floor(random() * (next.length - 2))));
      w.disk.files.set(path, Buffer.concat([before, torn]));
    }
    w.start().load('parakeet-v3');
  };

  // The service never waits for an answer with no timer to end the wait: something always moves.
  const moving = (where: string) => {
    const st = w.service.status('s');
    if (st && st.phase !== 'waiting' && st.phase !== 'held' && w.waiting === 0 && (st.behindSec > 0 || ended))
      expect.fail(`seed ${seed}: stuck ${where}: ${JSON.stringify(st)}`);
  };
  const realRun = w.run;
  w.run = async (ms) => {
    await realRun(ms);
    moving('after a run');
  };
  let ended = false;
  if (chance(0.8)) w.service.load('parakeet-v3');
  const live = chance(0.7);
  if (live) {
    w.service.live(s);
    for (let at = 0; at < longest; ) {
      at += Math.floor((0.2 + random()) * R);
      for (const c of CHANNELS) w.service.audio('s', c, Math.min(at, sound[c].length));
      await w.run(chance(0.1) ? 70_000 : 200);
      if (chance(0.04)) {
        count('unloaded');
        w.service.unload();
      }
      if (chance(0.1)) w.service.load('parakeet-v3');
      if (chance(0.03)) {
        count('app restarted');
        restartApp();
        w.service.live(s); // as after a crash: from its journal
      }
      if (chance(0.03)) {
        count('held');
        w.held.add(s.dir);
        w.service.hold('s');
        const before = w.text('s');
        await w.run(500);
        expect(w.text('s'), `seed ${seed}: kept while held`).toBe(before);
        w.held.delete(s.dir);
        w.service.live(s);
      }
    }
    w.service.finish('s');
    ended = true;
  } else {
    w.service.catchUp(s);
    ended = true;
  }

  for (let i = 0; i < 30 && w.ofType('done').length === 0; i++) {
    await w.run(chance(0.5) ? 50 : 70_000);
    if (chance(0.1)) {
      count('app restarted at the end');
      restartApp();
    }
    if (chance(0.3)) w.service.load('parakeet-v3');
    w.service.catchUp(s);
  }
  // No more trouble from here on.
  faults = 0;
  journalFaults = 0;
  w.service.load('parakeet-v3');
  w.service.catchUp(s);
  await w.run(400_000);
  expect(w.ofType('done').length, `seed ${seed}: done`).toBeGreaterThan(0);
  for (const c of CHANNELS) {
    const kept = w
      .journal('s')
      .phrases.filter((p) => p.channel === c)
      .map((p) => [toSamples(p.start), toSamples(p.end), p.text]);
    expect(kept, `seed ${seed}: ${c}`).toEqual(expected(sound[c], cuts));
    tally.phrases = (tally.phrases ?? 0) + kept.length;
  }
  if (shown.size === w.journal('s').phrases.length) count('all shown');
}

// 400 runs by default, in four parts so that none takes long; with ANOTACAI_SEEDS the full 2000 (or the number it
// names, above 1). The kinds of trouble must come at least as often as at the full size, in proportion.
const RUNS = seedCount(2000, 400);
const PART = Math.ceil(RUNS / 4);
test.each([0, 1, 2, 3])(
  `no phrase is lost or doubled, whatever happens (part %i of ${RUNS} runs)`,
  async (part) => {
    const tally: Tally = {};
    for (let seed = part * PART; seed < (part + 1) * PART; seed++) await meeting(seed, tally);
    // Each kind of trouble really came.
    for (const what of [
      'died at a request',
      'died at an answer',
      'hung',
      'refused',
      'nonsense',
      'journal full',
      'torn journal',
      'unloaded',
      'app restarted',
      'app restarted at the end',
      'held',
    ])
      expect(tally[what], what).toBeGreaterThan(sized(5, 0));
    expect(tally.phrases).toBeGreaterThan(sized(1000, 2 * PART));
  },
);

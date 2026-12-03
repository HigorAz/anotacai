import { expect, test } from 'vitest';
import { World } from './serviceWorld.ts';
import { audio, seeded } from './speech.ts';

// A diarization of a long meeting can take minutes in the one speech process. A meeting that is being recorded
// never waits for it: the diarization is given up (the process with it) and starts again from the beginning once
// no session records.

const R = 16_000;
const talk = (seed: number, n: number) =>
  audio(
    seeded(seed),
    Array.from({ length: 2 * n }, (_, i) => ({
      speech: i % 2 === 1,
      samples: Math.round((i % 2 ? 1.5 : 1) * R),
    })),
  );
const place = (id: string) => ({ sessionId: id, dir: `/sessions/${id}` });

test('a live phrase is not delayed by a running diarization', async () => {
  const w = new World();
  // The split takes ten minutes of the process, in which it answers nothing.
  let splits = 0;
  w.beforeRequest = (p, m) => {
    if (m.type !== 'diarize') return true;
    splits++;
    if (splits === 1) p.silent = true;
    return true;
  };
  w.service.load('parakeet-v3');
  w.service.diarize(place('d'), '/d.wav', 600);
  await w.run(1000);
  expect(splits).toBe(1);

  const me = talk(1, 4);
  const s = w.add('s', me);
  const started = w.now;
  w.service.live(s);
  w.service.audio('s', 'me', me.length);
  await w.run(5000);
  const phrases = w.ofType('phrase');
  expect(phrases.length).toBeGreaterThan(0);
  // Within seconds of fake time, not after the ten minutes of the split.
  expect(w.now - started).toBeLessThanOrEqual(5000);
  expect(w.ofType('diarization')).toEqual([]);

  // No split starts while the session records; once it is done, the split runs again from its start.
  await w.run(60_000);
  expect(splits).toBe(1);
  w.service.finish('s');
  await w.run(10_000);
  expect(w.ofType('done').map((e) => e.sessionId)).toEqual(['s']);
  expect(splits).toBe(2);
  expect(w.ofType('diarization').map((e) => e.sessionId)).toEqual(['d']);
  expect(w.ofType('failed')).toEqual([]);
});

test('a session that is only caught up still waits its turn behind a split', async () => {
  const w = new World();
  let splits = 0;
  w.beforeRequest = (_p, m) => {
    if (m.type === 'diarize') splits++;
    return true;
  };
  w.service.load('parakeet-v3');
  w.service.diarize(place('d'), '/d.wav', 1);
  w.service.catchUp(w.add('s', talk(2, 2)));
  await w.run(10_000);
  expect(splits).toBe(1);
  expect(w.kills).toBe(0);
});

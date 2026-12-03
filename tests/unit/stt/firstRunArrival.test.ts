import { expect, test } from 'vitest';
import { createModelSetup, modelArrival } from '../../../src/core/firstRun/modelSetup.ts';
import { World } from './serviceWorld.ts';
import { audio, seeded } from './speech.ts';

const R = 16_000;
const talk = (seed: number) =>
  audio(seeded(seed), [
    { speech: false, samples: R },
    { speech: true, samples: 2 * R },
    { speech: false, samples: R },
  ]);

test('a session recorded before the model arrived is transcribed once it does', async () => {
  const w = new World();
  // At launch, without a model: an earlier session is handed over and waits.
  const earlier = w.add('earlier', talk(1), talk(2));
  w.service.catchUp(earlier);
  // One recorded in this run while the model was downloading: catch-up finds it when the model arrives.
  const recent = w.add('recent', talk(3));
  const found: string[] = [];
  const loadedFrom: string[] = [];
  let finish = () => {};
  const setup = createModelSetup({
    ensure: () => new Promise<string>((done) => (finish = () => done('/real/models'))),
    now: () => w.now,
    changed: () => {},
    arrived: modelArrival({
      load: (dir) => {
        loadedFrom.push(dir);
        w.service.load('parakeet-v3');
      },
      catchUp: () => {
        found.push(recent.sessionId);
        w.service.catchUp(recent);
      },
    }),
    present: false,
  });
  setup.start();
  await w.run(10_000);
  expect(w.ofType('done')).toEqual([]);
  expect(w.processes).toEqual([]);
  finish();
  await w.run(10_000);
  expect(setup.step().state).toBe('ready');
  expect(found).toEqual(['recent']);
  expect(loadedFrom).toEqual(['/real/models']);
  expect(w.ofType('model').map((e) => e.state)).toEqual(['ready']);
  const done = w.ofType('done');
  expect(done.map((e) => e.sessionId).toSorted()).toEqual(['earlier', 'recent']);
  for (const e of done) expect(e.phrases.length).toBeGreaterThan(0);
});

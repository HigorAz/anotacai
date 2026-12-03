import { afterEach, vi } from 'vitest';
import { hooks } from './racesHooks.ts';
import { repairSweeps } from './racesSweeps.ts';

vi.mock('node:fs/promises', async (load) => {
  const { wrapFsPromises } = await import('./racesHooks.ts');
  return wrapFsPromises(await load<Record<string, (...args: unknown[]) => Promise<unknown>>>());
});
afterEach(() => {
  hooks.after = undefined;
  hooks.answer = undefined;
});

// The sweeps over every moment of a repair of the single file (the others are in models-races-segmentation.test.ts).
repairSweeps([
  ['vad', 'full'],
  ['.vad.new', 'full'],
  ['.vad.new', 'empty'],
]);

import { expect, test, vi } from 'vitest';
import { seedCount } from '../../seeds.ts';
import type * as Memory from './memoryFiles.ts';

vi.mock('node:fs', () => import('./memoryFiles.ts'));
const memory = (await import('node:fs')) as unknown as typeof Memory;
const { createSettingsService } = await import('../../../../src/core/settings/service.ts');
const { runOrder } = await import('./model.ts');

// A run of 24,000 takes about 20 seconds on a fast Mac. CI minutes are short, so it runs fewer:
// 2,000 by default, 4,000 with ANOTACAI_SEEDS set (a number above 1 in it is the count).
const ORDERS = seedCount(4000, 2000);

test('in thousands of orders nothing is lost, damage opens nothing, and there is a way out', () => {
  expect(ORDERS).toBeGreaterThanOrEqual(2000);
  const found = new Map<string, number[]>();
  for (let seed = 1; seed <= ORDERS; seed++) {
    memory.reset();
    const world = { files: memory, dir: memory.DIR, now: memory.now, create: createSettingsService };
    // Some are long, so that there are more backups than are kept.
    const steps = seed % 40 === 0 ? 120 : 14;
    for (const what of runOrder(seed, world as unknown as Parameters<typeof runOrder>[1], steps))
      found.set(what, [...(found.get(what) ?? []), seed]);
  }
  // How many orders, and the first one to run again.
  expect([...found].map(([what, seeds]) => `${what}: ${seeds.length}, first ${seeds[0]}`)).toEqual([]);
}, 120_000);

import * as files from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createSettingsService } from '../../../../src/core/settings/service.ts';
import { sized } from '../../seeds.ts';
import { runOrder } from './model.ts';

// The same orders as in memory, on a real disk, which shows that the folder in memory behaves like one.
// 150 orders with ANOTACAI_SEEDS set, the first 50 of them otherwise.
const ORDERS = sized(150, 50);
test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  `in ${ORDERS} orders on a real disk the same holds`,
  () => {
    const found: string[] = [];
    for (let seed = 1; seed <= ORDERS; seed++) {
      const dir = files.mkdtempSync(join(tmpdir(), 'anotacai-model-'));
      const world = { files, dir, now: () => new Date(), create: createSettingsService };
      for (const what of runOrder(seed, world, 14)) found.push(`${what}: ${seed}`);
      files.rmSync(dir, { recursive: true, force: true });
    }
    expect(found).toEqual([]);
  },
  120_000,
);

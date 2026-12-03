import { expect, test } from 'vitest';
import { HOSTILE } from './hostile.ts';
import { cost, OUTCOME } from './icsCostSupport.ts';

// The limits are 2,000 and about 250 on the owner's Mac. The rest is room for a slow machine.
test.each(Object.keys(HOSTILE))('costs little: %s', { timeout: 120_000 }, async (name) => {
  const hostile = HOSTILE[name];
  const { events, total, piece, detail } = await cost(hostile?.text() ?? '', hostile?.days ?? 0);
  expect(total, 'all').toBeLessThan(4000);
  expect(piece, 'one piece').toBeLessThan(1250);
  const outcome = OUTCOME[name];
  if (outcome instanceof RegExp) expect(detail).toMatch(outcome);
  else if (outcome !== undefined) expect(events).toHaveLength(outcome);
});

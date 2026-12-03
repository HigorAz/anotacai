import { expect, test } from 'vitest';
import { throttle } from '../../../../src/core/models/throttle.ts';

test('lets the first call through and then one per interval', () => {
  const due = throttle(100);
  expect([5, 6, 104.9, 105, 106, 204, 205, 1000].map((t) => due(t))).toEqual([
    true,
    false,
    false,
    true,
    false,
    false,
    true,
    true,
  ]);
});

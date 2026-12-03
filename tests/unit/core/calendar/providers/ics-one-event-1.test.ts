import { test } from 'vitest';
import { partOfAll } from './oneEvent.ts';

test(
  'made up events, one at a time, leave the 50 others as they are: part 1 of 4',
  {
    timeout: 240_000,
  },
  () => partOfAll(0, 4),
);

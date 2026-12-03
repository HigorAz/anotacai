import { measurePace } from '../../src/core/pace.ts';

/**
 * How slow this computer is (core/pace.ts), measured once per test file that asks: 1 on the owner's Mac, up to 2
 * on a slower one. A test with a limit in milliseconds gives it this much more room, as the app gives a feed.
 */
export const PACE = measurePace();

import { expect, test } from 'vitest';
import { htmlToText } from '../../../../src/core/calendar/html.ts';
import { detectJoinLink } from '../../../../src/core/calendar/links.ts';
import { bodies, HOSTILE } from './linksHostile.ts';

// Sizes double, so work that grows with the square of the size fails early instead of hanging at 1 MB.
// Half of them here and half in links.timingB.test.ts, so that they run side by side.
const TIMED = HOSTILE.flatMap((part) => [0, 1, 2, 3].map((shape) => [part, shape] as const)).filter(
  (_, i) => i % 2 === 0,
);
test.each(TIMED)('a hostile body of 1 MB takes time in proportion: %j, shape %i', (part, shape) => {
  for (let size = 1 << 14; size <= 1 << 20; size *= 2) {
    const body = bodies(part, size)[shape] ?? '';
    const before = process.cpuUsage(); // not the clock, so a busy machine does not count
    detectJoinLink({ bodyText: body });
    detectJoinLink({ joinUrl: body });
    detectJoinLink({ location: body });
    htmlToText(body);
    const used = process.cpuUsage(before);
    expect((used.user + used.system) / 1000, `${size} characters`).toBeLessThan(1500);
  }
});

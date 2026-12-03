// How slow this computer is, for the limits that are times. A limit in milliseconds was set on the owner's Mac;
// a computer that needs twice as long for the same work reached it at half the work, and a calendar that the
// Mac reads whole ended there in "took too long to read" (measured 2026-11-29 on a Windows PC: ten years of
// 30,000 meetings). So such a limit is counted on a clock that runs slower by the pace: 1 on a computer as fast
// as the reference or faster, never a shorter limit than before, and at most 2, so that the most a hostile
// feed can cost is twice what it could.
//
// The reference is half of what the PC needed for the work below (2.95 ms, the least of nine), so that PC has
// a pace of about 2. Measured on the owner's Mac (M5) on 2026-11-30: 0.87 to 1.18 ms when it is quiet, so a pace
// of 1; but 1.40 at an app start while other work loaded it, since the pace is measured once, at the start. A
// busy start therefore gives longer limits, never more than the most below.
// The app says the pace it measured once at the start (`calendar: pace`), which is where to read it.

/** Milliseconds the work below takes on a computer whose pace is 1. */
export const PACE_REFERENCE_MS = 1.5;
export const PACE_MOST = 2;

/** The pace of a computer that needed `ms` for the work. Anything that is no time counts as 1. */
export function paceOf(ms: number): number {
  if (!(ms > 0) || !Number.isFinite(ms)) return 1;
  return Math.min(PACE_MOST, Math.max(1, ms / PACE_REFERENCE_MS));
}

/** A pace that came from elsewhere (a worker is told it): a number from 1 to the most, or 1. */
export function paceFrom(value: unknown): number {
  return typeof value === 'number' && value >= 1 && value <= PACE_MOST ? value : 1;
}

const fib = (n: number): number => (n < 2 ? n : fib(n - 1) + fib(n - 2));

/**
 * Measures the pace: plain calls and additions, the least of seven runs after two that warm it up, so that
 * other work on the computer counts as little as it can. About 30 ms in all where the pace is 2.
 */
export function measurePace(now: () => number = () => performance.now()): number {
  fib(27);
  fib(27);
  let least = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 7; i++) {
    const before = now();
    fib(27);
    least = Math.min(least, now() - before);
  }
  return paceOf(least);
}

/** `clock`, slower by the pace: a limit counted on it is that many times longer. */
export const paced =
  (clock: () => number, pace: number): (() => number) =>
  () =>
    clock() / pace;

import { addDays, isoInZone, localToIso } from './zone.ts';

export type PollWindow = { from: Date; to: Date };

/** From the start of yesterday to the end of the day after tomorrow, in a zone. */
export function pollWindow(now: Date, timeZone: string): PollWindow {
  const today = isoInZone(now.getTime(), timeZone).slice(0, 10);
  const start = (days: number) => new Date(localToIso(`${addDays(today, days)}T00:00:00`, timeZone));
  return { from: start(-1), to: start(3) };
}

export const sameWindow = (a: PollWindow, b: PollWindow): boolean =>
  a.from.getTime() === b.from.getTime() && a.to.getTime() === b.to.getTime();

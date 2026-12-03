import { type EventInstance, expandRecurringEvent, sync, type VEvent } from 'node-ical';

// The one place that calls node-ical. It prints content of a feed on the console, so it is kept quiet
// while it runs. Nothing else runs meanwhile: both calls are synchronous.
function quietly<T>(work: () => T): T {
  const { warn } = console;
  console.warn = () => {};
  try {
    return work();
  } finally {
    console.warn = warn;
  }
}

/** The component with a UID in some lines of a calendar. */
export function parseOne(lines: string[], uid: string): VEvent | undefined {
  const text = ['BEGIN:VCALENDAR', ...lines, 'END:VCALENDAR'].join('\r\n');
  const found = quietly(() => sync.parseICS(text))[uid];
  return found?.type === 'VEVENT' ? found : undefined;
}

/** The occurrences of a series. Throws when its rule takes more steps than `maxIterations` to get there. */
export function expand(entry: VEvent, from: Date, to: Date, maxIterations: number): EventInstance[] {
  return quietly(() => expandRecurringEvent(entry, { from, to, expandOngoing: true, maxIterations }));
}

/** The times of a rule around a time, and the last one before them. */
export function datesOf(entry: VEvent, from: Date, to: Date): Date[] {
  return quietly(() => {
    const last = entry.rrule?.before(from, true);
    const near = entry.rrule?.between(from, to, true) ?? [];
    return last ? [last, ...near] : near;
  });
}

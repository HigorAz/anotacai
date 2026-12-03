import type { CalendarEvent } from '../../shared/types.ts';

const titleOrder = new Intl.Collator('en'); // fixed, so the order does not depend on the machine

export const startMs = (e: Pick<CalendarEvent, 'start'>) => Date.parse(e.start);

export function byStartThenTitle(a: CalendarEvent, b: CalendarEvent): number {
  return startMs(a) - startMs(b) || titleOrder.compare(a.title, b.title) || (a.id < b.id ? -1 : 1);
}

/**
 * Groups of two or more events that start within `windowMs` of each other. Neighbours chain, so every
 * pair that close shares a group. All-day events have no start time and are left out.
 */
export function findOverlaps(events: CalendarEvent[], windowMs = 5 * 60_000): CalendarEvent[][] {
  const groups: CalendarEvent[][] = [];
  let last = Number.NEGATIVE_INFINITY;
  for (const e of events.filter((x) => !x.isAllDay).sort(byStartThenTitle)) {
    if (startMs(e) - last <= windowMs) groups.at(-1)?.push(e);
    else groups.push([e]);
    last = startMs(e);
  }
  return groups.filter((g) => g.length > 1);
}

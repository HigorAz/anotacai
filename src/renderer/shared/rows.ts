import { currentUntil } from '../../core/calendar/agenda.ts';
import { findOverlaps } from '../../core/calendar/overlap.ts';
import type { EventView } from '../../core/calendar/view.ts';

/**
 * The events of a list that are not over at `at`, each made into a row that knows whether it collides with
 * another of the list and whether it is running.
 */
export function rowsOf<R>(
  events: EventView[],
  at: number,
  row: (e: EventView, overlaps: Set<string>, running: boolean) => R,
): R[] {
  const shown = events.filter((e) => e.isAllDay || currentUntil(e) > at);
  const overlaps = new Set(findOverlaps(shown).flatMap((group) => group.map((e) => e.id)));
  return shown.map((e) => row(e, overlaps, !e.isAllDay && Date.parse(e.start) <= at && at < currentUntil(e)));
}

import type { CalendarEvent, FilterSettings } from '../../shared/types.ts';
import { calendarsOf } from './copies.ts';
import { detectJoinLink } from './links.ts';

export const DEFAULT_FILTERS: FilterSettings = {
  hideDeclined: true,
  hideAllDay: true,
  hideCancelled: true,
  hideTentative: false,
  hideLinkless: false,
};

/**
 * Keeps the events the owner wants to see. No `calendarIds` means every calendar, an empty list means none.
 * A merged event counts for every calendar it was seen in.
 */
export function applyFilters(events: CalendarEvent[], f: FilterSettings): CalendarEvent[] {
  return events.filter(
    (e) =>
      !(f.hideDeclined && e.myResponse === 'declined') &&
      !(f.hideAllDay && e.isAllDay) &&
      !(f.hideCancelled && e.status === 'cancelled') &&
      !(f.hideTentative && (e.status === 'tentative' || e.myResponse === 'tentative')) &&
      !(f.hideLinkless && detectJoinLink(e) === undefined) &&
      (f.calendarIds === undefined || calendarsOf(e).some((c) => f.calendarIds?.includes(c.calendarId))),
  );
}

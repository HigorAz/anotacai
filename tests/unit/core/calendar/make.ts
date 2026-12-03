import type { CalendarEvent } from '../../../../src/shared/types.ts';

/** An event with only what a test cares about. */
export function event(
  title: string,
  start: string,
  end: string,
  over: Partial<CalendarEvent> = {},
): CalendarEvent {
  return {
    id: `${title}:${start}`,
    providerId: 'ics',
    calendarId: 'work',
    title,
    start,
    end,
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    attendees: [],
    attendeesKnown: true,
    ...over,
  };
}

export function allDay(title: string, from: string, until: string): CalendarEvent {
  return event(title, `${from}T00:00:00+00:00`, `${until}T00:00:00+00:00`, { isAllDay: true });
}

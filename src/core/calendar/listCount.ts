import type { CalendarEvent, ProviderId } from '../../shared/types.ts';

// How many events of a provider come with their whole attendee list (attendeesKnown), and how many without: the
// share a rule about attendees can be checked for (rules/rules.ts, a rule by outsideAttendee). The calendar
// service logs it for each provider when it changes. Numbers only: never a title or an address.

/** `calendar eventkit: attendee lists 12 whole, 3 not`. Undefined when the provider has no event. */
export function attendeeListLine(id: ProviderId, events: readonly CalendarEvent[]): string | undefined {
  if (events.length === 0) return undefined;
  const whole = events.filter((e) => e.attendeesKnown === true).length;
  return `calendar ${id}: attendee lists ${whole} whole, ${events.length - whole} not`;
}

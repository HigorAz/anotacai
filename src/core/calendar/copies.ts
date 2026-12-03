import type { CalendarEvent } from '../../shared/types.ts';

export type CalendarRef = Pick<CalendarEvent, 'providerId' | 'calendarId'>;
export type EventCopy = NonNullable<CalendarEvent['copies']>[number];
export type Times = Pick<CalendarEvent, 'start' | 'end'>;

export const calendarKey = (c: CalendarRef): string => JSON.stringify([c.providerId, c.calendarId]);

/** Every calendar an event was seen in, its own first. */
export const calendarsOf = (e: CalendarEvent): CalendarRef[] => [e, ...(e.copies ?? [])];

/** When the kept copy itself is, without what others added. */
export function ownTimes(e: CalendarEvent): Times {
  const { start, end } = e.copies?.find((c) => c.kept) ?? e;
  return { start, end };
}

/** The part of an event that rules, reminders and the next merge look at. */
function copyOf(e: EventCopy): EventCopy {
  const { providerId, calendarId, id, title, titleCut, start, end, organizer, attendees } = e;
  const { attendeesKnown, joinUrl } = e;
  return {
    providerId,
    calendarId,
    id,
    title,
    ...(titleCut && { titleCut }),
    start,
    end,
    ...(organizer && { organizer }),
    attendees,
    attendeesKnown,
    ...(joinUrl !== undefined && { joinUrl }),
  };
}

const texts = new WeakMap<EventCopy, string>(); // guest lists are long, and every pass compares them

/** What a copy says, whether it is the kept one or not. */
function textOf(copy: EventCopy): string {
  let text = texts.get(copy);
  if (text === undefined) {
    text = JSON.stringify(copyOf(copy));
    texts.set(copy, text);
  }
  return text;
}

/** An event as its providers gave it: itself, unless it got other times by merging, and what it holds. */
function originals(e: CalendarEvent): EventCopy[] {
  const held = e.copies ?? [];
  return held.some((c) => c.kept) ? held : [copyOf(e), ...held];
}

/**
 * The kept event, at these times, with the originals of all in `copies`: each once, none that says the same
 * as the kept one or only lacks its link, in a fixed order.
 */
export function withCopies(kept: CalendarEvent, others: CalendarEvent[], times: Times = kept): CalendarEvent {
  const self = kept.copies?.find((c) => c.kept) ?? copyOf(kept);
  const byText = new Map<string, EventCopy>();
  for (const c of [kept, ...others].flatMap(originals)) byText.set(textOf(c), c.kept ? copyOf(c) : c);
  byText.delete(textOf({ ...self, joinUrl: undefined }));
  byText.delete(textOf(self));
  if (self.start !== times.start || self.end !== times.end) byText.set(textOf(self), { ...self, kept: true });
  const copies = [...byText].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, c]) => c);
  const { start, end } = times;
  return copies.length > 0 ? { ...kept, start, end, copies } : { ...kept, start, end };
}

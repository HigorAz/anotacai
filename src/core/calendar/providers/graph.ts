import { normalizeGraphEvent } from '../event.ts';
import { type PagedCalendar, type PagedOptions, PagedProvider, type PagedSpec } from './paged.ts';

const ORIGIN = 'https://graph.microsoft.com';
const PAGE_SIZE = 100;

// Dates come in UTC, as EventKit and ICS ids are written. `originalStart` is always UTC, and
// `originalStartTimeZone` stays the zone of the series: the header is about start and end only.
const PREFER = 'outlook.timezone="UTC", outlook.body-content-type="text"';

/** The fields `normalizeGraphEvent` reads. A test compares the two. */
const FIELDS = [
  'id',
  'iCalUId',
  'type',
  'seriesMasterId',
  'originalStart',
  'originalStartTimeZone',
  'subject',
  'start',
  'end',
  'isAllDay',
  'isCancelled',
  'isOrganizer',
  'hideAttendees',
  'responseStatus',
  'organizer',
  'attendees',
  'location',
  'body',
  'onlineMeeting',
  'onlineMeetingUrl',
  'importance',
];

/** The detail when no account is signed in, which is no reason to offer a sign-out. */
export const NOT_SIGNED_IN = 'sign in to Microsoft';

export type GraphOptions = PagedOptions & {
  calendarIds?: string[]; // read besides the default calendar
};

const CALENDAR_ID = /^[\w+/=-]{1,1024}$/;

/** In a message a calendar is its place in the list, never its id. */
function calendarsOf(ids: string[]): PagedCalendar[] {
  const found = new Map<string, PagedCalendar>();
  for (const [i, given] of ids.entries()) {
    const id = given.trim();
    const path = CALENDAR_ID.test(id)
      ? `/v1.0/me/calendars/${encodeURIComponent(id)}/calendarView`
      : undefined;
    found.set(id, { name: `calendar ${i + 2}`, calendarId: id, path });
  }
  return [
    { name: 'default calendar', calendarId: 'graph', path: '/v1.0/me/calendarView' },
    ...found.values(),
  ];
}

function graphSpec(calendarIds: string[]): PagedSpec {
  return {
    id: 'graph',
    origin: ORIGIN,
    headers: { prefer: PREFER },
    calendars: calendarsOf(calendarIds),
    query(from, to) {
      const query = new URLSearchParams({
        startDateTime: from.toISOString(),
        endDateTime: to.toISOString(),
        $select: FIELDS.join(','),
        $top: String(PAGE_SIZE),
      });
      return `?${query}`;
    },
    parse(body) {
      const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
      if (!Array.isArray(fields.value)) return undefined;
      return { value: fields.value, next: fields['@odata.nextLink'] ?? undefined };
    },
    normalize: (entry, calendarId) => normalizeGraphEvent({ ...entry, calendarId }),
    words: {
      notSignedIn: NOT_SIGNED_IN,
      signInAgain: 'sign in to Microsoft again',
      askedToWait: 'Microsoft asked to wait until',
    },
  };
}

/** Calendars of a Microsoft account through Graph, which gives the occurrences of series itself. */
export class GraphProvider extends PagedProvider {
  constructor(options: GraphOptions) {
    super(options, graphSpec(options.calendarIds ?? []));
  }
}

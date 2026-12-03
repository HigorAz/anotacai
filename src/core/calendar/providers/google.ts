import { normalizeGoogleEvent } from '../event.ts';
import { type PagedOptions, PagedProvider, type PagedSpec } from './paged.ts';

// https://developers.google.com/workspace/calendar/api/v3/reference/events/list, read on 2026-11-29.

const ORIGIN = 'https://www.googleapis.com';
const PATH = '/calendar/v3/calendars/primary/events';
const PAGE_SIZE = 250;

/** The fields `normalizeGoogleEvent` reads, and the kind of entry. A test compares the two. */
const FIELDS = [
  'id',
  'iCalUID',
  'recurringEventId',
  'originalStartTime',
  'summary',
  'status',
  'start',
  'end',
  'organizer',
  'attendees',
  'attendeesOmitted',
  'guestsCanSeeOtherGuests',
  'location',
  'description',
  'hangoutLink',
  'conferenceData',
  'eventType',
];

/** Entries of the calendar that are no meetings: where the owner works that day, and birthdays of contacts. */
const NOT_MEETINGS: readonly unknown[] = ['workingLocation', 'birthday'];

/** The detail when no account is signed in, which is no reason to offer a sign-out. */
export const NOT_SIGNED_IN_GOOGLE = 'sign in to Google';

export type GoogleOptions = PagedOptions & {
  origin?: string; // for the test build
};

function googleSpec(origin: string): PagedSpec {
  return {
    id: 'google',
    origin,
    headers: {},
    // The primary calendar only: the list of the others needs a permission of its own.
    calendars: [{ name: 'primary calendar', calendarId: 'google', path: PATH }],
    query(from, to) {
      const query = new URLSearchParams({
        timeMin: from.toISOString(),
        timeMax: to.toISOString(),
        singleEvents: 'true',
        maxResults: String(PAGE_SIZE),
        fields: `items(${FIELDS.join(',')}),nextPageToken`,
      });
      return `?${query}`;
    },
    parse(body, address) {
      const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
      if (!Array.isArray(fields.items)) return undefined;
      const mark = fields.nextPageToken;
      if (typeof mark !== 'string' || mark === '') return { value: fields.items, next: undefined };
      // Google gives a mark, not an address: the next page is the same question with the mark.
      const next = new URL(address);
      next.searchParams.set('pageToken', mark);
      return { value: fields.items, next: next.href };
    },
    normalize(entry, calendarId) {
      if (NOT_MEETINGS.includes((entry as { eventType?: unknown }).eventType)) return undefined;
      return normalizeGoogleEvent({ ...entry, calendarId });
    },
    words: {
      notSignedIn: NOT_SIGNED_IN_GOOGLE,
      signInAgain: 'sign in to Google again',
      askedToWait: 'Google asked to wait until',
    },
  };
}

/** The primary calendar of a Google account, which gives the occurrences of series itself. */
export class GoogleProvider extends PagedProvider {
  constructor(options: GoogleOptions) {
    super(options, googleSpec(options.origin ?? ORIGIN));
  }
}

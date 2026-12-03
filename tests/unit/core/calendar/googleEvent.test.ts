import { expect, test } from 'vitest';
import {
  MalformedEventError,
  normalizeGoogleEvent,
  normalizeIcsEvent,
  type RawGoogleEvent,
} from '../../../../src/core/calendar/event.ts';
import { NO_TITLE } from '../../../../src/core/display/title.ts';

/** Written by hand from the Google Calendar reference of an event: no real answer exists yet. */
const raw = (over: Partial<RawGoogleEvent> = {}): RawGoogleEvent => ({
  id: 'abc123',
  iCalUID: 'abc123@google.com',
  status: 'confirmed',
  summary: 'Planning',
  start: { dateTime: '2026-11-24T15:00:00-03:00', timeZone: 'America/Sao_Paulo' },
  end: { dateTime: '2026-11-24T15:30:00-03:00', timeZone: 'America/Sao_Paulo' },
  organizer: { email: 'ana@example.com', displayName: 'Ana Souza' },
  attendees: [
    { email: 'ana@example.com', displayName: 'Ana Souza', organizer: true, responseStatus: 'accepted' },
    { email: 'bia@example.com', displayName: 'Bia Lima', self: true, responseStatus: 'accepted' },
  ],
  eventType: 'default',
  ...over,
});

const at = (iso: string) => Date.parse(iso);

test('a timed event', () => {
  const event = normalizeGoogleEvent(raw());
  expect(event).toMatchObject({
    id: 'abc123@google.com:2026-11-24T18:00:00Z',
    providerId: 'google',
    calendarId: 'google',
    title: 'Planning',
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    organizer: { name: 'Ana Souza', email: 'ana@example.com' },
    attendees: [
      { name: 'Ana Souza', email: 'ana@example.com' },
      { name: 'Bia Lima', email: 'bia@example.com' },
    ],
    attendeesKnown: true,
  });
  expect(at(event.start)).toBe(at('2026-11-24T18:00:00Z'));
  expect(at(event.end)).toBe(at('2026-11-24T18:30:00Z'));
  expect(event.seriesId).toBeUndefined();
  expect(event.idFallback).toBeUndefined();
});

test('an all-day event keeps its dates, with the end not included', () => {
  const event = normalizeGoogleEvent(raw({ start: { date: '2026-11-24' }, end: { date: '2026-11-26' } }));
  expect(event).toMatchObject({
    id: 'abc123@google.com:2026-11-24',
    isAllDay: true,
    start: '2026-11-24T00:00:00+00:00',
    end: '2026-11-26T00:00:00+00:00',
  });
});

test('an occurrence of a series is told by its original start, also when it was moved', () => {
  const event = normalizeGoogleEvent(
    raw({
      id: 'abc123_20261125T180000Z',
      recurringEventId: 'abc123',
      originalStartTime: { dateTime: '2026-11-25T15:00:00-03:00', timeZone: 'America/Sao_Paulo' },
      start: { dateTime: '2026-11-25T16:00:00-03:00' },
      end: { dateTime: '2026-11-25T16:30:00-03:00' },
    }),
  );
  expect(event.id).toBe('abc123@google.com:2026-11-25T18:00:00Z');
  expect(event.seriesId).toBe('abc123@google.com');
  expect(at(event.start)).toBe(at('2026-11-25T19:00:00Z'));
});

test('the same meeting through a calendar link and through the sign-in has one id', () => {
  const linked = normalizeIcsEvent(
    { uid: 'abc123@google.com', start: '2026-11-24T15:00:00-03:00', end: '2026-11-24T15:30:00-03:00' },
    'feed-1',
  );
  expect(normalizeGoogleEvent(raw()).id).toBe(linked.id);
});

test('an event with no start is the only one that is lost, and the error says nothing of it', () => {
  for (const start of [undefined, {}, { dateTime: 'soon' }, { date: '24/11/2026' }]) {
    const error = (() => {
      try {
        normalizeGoogleEvent({ ...raw(), start, summary: 'segredo-zulu' });
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(MalformedEventError);
    expect(String((error as Error).message)).toBe('google event: start');
  }
});

test('an event without an end lasts half an hour, and says that this was assumed', () => {
  const event = normalizeGoogleEvent({ ...raw(), end: undefined });
  expect(at(event.end) - at(event.start)).toBe(30 * 60_000);
  expect(event.endAssumed).toBe(true);
});

test('no title is the title for that', () => {
  expect(normalizeGoogleEvent(raw({ summary: '  ' })).title).toBe(NO_TITLE);
});

test.each([
  ['confirmed', 'confirmed'],
  ['tentative', 'tentative'],
  ['cancelled', 'cancelled'],
  [undefined, 'confirmed'],
] as const)('status %s is %s', (status, expected) => {
  expect(normalizeGoogleEvent(raw({ status })).status).toBe(expected);
});

test.each([
  ['accepted', 'accepted'],
  ['declined', 'declined'],
  ['tentative', 'tentative'],
  ['needsAction', 'none'],
  ['something new', 'unknown'],
] as const)('my answer %s is %s', (responseStatus, expected) => {
  const attendees = [{ email: 'bia@example.com', self: true, responseStatus }];
  expect(normalizeGoogleEvent(raw({ attendees })).myResponse).toBe(expected);
});

test('the one who made the meeting is its organizer, whatever the list says', () => {
  const mine = raw({
    organizer: { email: 'bia@example.com', self: true },
    attendees: [{ email: 'bia@example.com', self: true, organizer: true, responseStatus: 'accepted' }],
  });
  expect(normalizeGoogleEvent(mine).myResponse).toBe('organizer');
  expect(normalizeGoogleEvent(raw({ organizer: { self: true }, attendees: undefined })).myResponse).toBe(
    'organizer',
  );
});

test('with no entry for the owner the answer is not known', () => {
  const attendees = [{ email: 'ana@example.com', responseStatus: 'accepted' }];
  expect(normalizeGoogleEvent(raw({ attendees })).myResponse).toBe('unknown');
});

test('an event with no guests has an empty list that is known', () => {
  const event = normalizeGoogleEvent(raw({ attendees: undefined, organizer: { self: true } }));
  expect(event.attendees).toEqual([]);
  expect(event.attendeesKnown).toBe(true);
});

test('rooms are not people', () => {
  const attendees = [
    { email: 'bia@example.com', self: true, responseStatus: 'accepted' },
    { email: 'room-3@resource.calendar.google.com', displayName: 'Room 3', resource: true },
  ];
  expect(normalizeGoogleEvent(raw({ attendees })).attendees).toEqual([{ email: 'bia@example.com' }]);
});

test.each<[string, Partial<RawGoogleEvent>]>([
  ['Google left guests out', { attendeesOmitted: true }],
  ['guests may not see each other', { guestsCanSeeOtherGuests: false }],
  ['an entry cannot be read', { attendees: [{ self: true }, {}] }],
  ['the list is not a list', { attendees: 'ana' as unknown as [] }],
])('the list is not known when %s, so a rule about guests fails closed', (_name, over) => {
  expect(normalizeGoogleEvent(raw(over)).attendeesKnown).toBe(false);
});

test('the organizer sees every guest, also of a meeting whose guests may not see each other', () => {
  const event = normalizeGoogleEvent(
    raw({ guestsCanSeeOtherGuests: false, organizer: { email: 'bia@example.com', self: true } }),
  );
  expect(event.attendeesKnown).toBe(true);
});

test('the link of Google Meet is the link to join', () => {
  const event = normalizeGoogleEvent(raw({ hangoutLink: 'https://meet.google.com/abc-defg-hij' }));
  expect(event).toMatchObject({ joinUrl: 'https://meet.google.com/abc-defg-hij', platform: 'meet' });
});

test('a call of another service that Google knows of is found among the ways to join', () => {
  const conferenceData = {
    entryPoints: [
      { entryPointType: 'phone', uri: 'tel:+15550100' },
      { entryPointType: 'video', uri: 'https://zoom.us/j/123456789' },
    ],
  };
  expect(normalizeGoogleEvent(raw({ conferenceData }))).toMatchObject({
    joinUrl: 'https://zoom.us/j/123456789',
    platform: 'zoom',
  });
});

test('a link in the place or in the description is found, and the description is text', () => {
  expect(normalizeGoogleEvent(raw({ location: 'https://zoom.us/j/987654321' })).platform).toBe('zoom');
  const event = normalizeGoogleEvent(
    raw({ description: '<p>Agenda</p><a href="https://zoom.us/j/555000111">Join</a>' }),
  );
  expect(event.platform).toBe('zoom');
  expect(event.bodyText).toContain('Agenda');
  expect(event.bodyText).not.toContain('<p>');
});

test('without a uid the id is the one of Google, and it says that it matches no other calendar', () => {
  const event = normalizeGoogleEvent({ ...raw(), iCalUID: undefined });
  expect(event.id).toBe('abc123:2026-11-24T18:00:00Z');
  expect(event.idFallback).toBe(true);
});

test('what is not an object is an event without a start', () => {
  for (const odd of [null, 'x', 7, []]) expect(() => normalizeGoogleEvent(odd)).toThrow(MalformedEventError);
});

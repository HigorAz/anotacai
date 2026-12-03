import { expect, test } from 'vitest';
import { buildAgenda } from '../../../../src/core/calendar/agenda.ts';
import {
  MalformedEventError,
  type NormalizedEvent,
  normalizeEventKitEvent,
  normalizeGraphEvent,
  normalizeIcsEvent,
  normalizeUid,
  type RawEventKitEvent,
  type RawGraphEvent,
  type RawIcsEvent,
} from '../../../../src/core/calendar/event.ts';
import { applyFilters, DEFAULT_FILTERS } from '../../../../src/core/calendar/filters.ts';
import { addDays, localToIso } from '../../../../src/core/calendar/zone.ts';
import { trayText } from '../../../../src/core/display/countdown.ts';

const GOID = '040000008200E00074C5B7101A82E008';
const TAIL = '10203040506070800000000000000000100000000102030405060708090A0B0C0D0E0F10';
const MASTER = `${GOID}00000000${TAIL}`;
const occurrence = (date: string) => `${GOID}${date}${TAIL}`;

const graph = (over: Partial<RawGraphEvent> = {}): RawGraphEvent => ({
  id: 'AAMk1',
  iCalUId: MASTER,
  type: 'singleInstance',
  subject: 'Standup',
  start: { dateTime: '2026-11-24T15:00:00.0000000', timeZone: 'E. South America Standard Time' },
  end: { dateTime: '2026-11-24T15:30:00.0000000', timeZone: 'E. South America Standard Time' },
  isAllDay: false,
  isCancelled: false,
  isOrganizer: false,
  responseStatus: { response: 'accepted' },
  organizer: { emailAddress: { name: 'Ana Souza', address: 'ana@example.com' } },
  attendees: [{ type: 'required', emailAddress: { name: 'Rui Lima', address: 'rui@example.com' } }],
  location: { displayName: 'Room 4' },
  body: { contentType: 'html', content: '<p>Notes</p>' },
  ...over,
});
const ics = (over: Partial<RawIcsEvent> = {}): RawIcsEvent => ({
  uid: 'standup@example.com',
  title: 'Standup',
  start: '2026-11-24T15:00:00-03:00',
  end: '2026-11-24T15:30:00-03:00',
  ...over,
});
const eventKit = (over: Partial<RawEventKitEvent> = {}): RawEventKitEvent => ({
  externalId: MASTER,
  isRecurring: false,
  occurrenceStart: '2026-11-24T15:00:00-03:00',
  title: 'Standup',
  start: '2026-11-24T15:00:00-03:00',
  end: '2026-11-24T15:30:00-03:00',
  isAllDay: false,
  status: 'confirmed',
  myStatus: 'accepted',
  iAmOrganizer: false,
  attendees: [{ name: 'Rui Lima', email: 'rui@example.com' }],
  calendarId: 'cal-1',
  calendarName: 'Work',
  ...over,
});

test('maps a Graph event', () => {
  expect(
    normalizeGraphEvent(graph({ onlineMeeting: { joinUrl: 'https://teams.microsoft.com/meet/1?p=2' } })),
  ).toEqual({
    id: `${MASTER}:2026-11-24T18:00:00Z`,
    providerId: 'graph',
    calendarId: 'graph',
    title: 'Standup',
    start: '2026-11-24T15:00:00-03:00',
    end: '2026-11-24T15:30:00-03:00',
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    organizer: { name: 'Ana Souza', email: 'ana@example.com' },
    attendees: [{ name: 'Rui Lima', email: 'rui@example.com' }],
    attendeesKnown: true,
    location: 'Room 4',
    bodyText: 'Notes',
    joinUrl: 'https://teams.microsoft.com/meet/1?p=2',
    platform: 'teams',
  });
});

test('keeps the original time zone offset', () => {
  expect(
    normalizeIcsEvent(ics({ start: '2026-11-24T20:30:00+05:30', end: '2026-11-24T21:00:00+05:30' }), 'c'),
  ).toMatchObject({
    start: '2026-11-24T20:30:00+05:30',
    end: '2026-11-24T21:00:00+05:30',
  });
  expect(normalizeEventKitEvent(eventKit()).start).toBe('2026-11-24T15:00:00-03:00');
  expect(
    normalizeGraphEvent(
      graph({
        start: { dateTime: '2026-03-08T09:00:00.0000000', timeZone: 'Eastern Standard Time' },
        end: { dateTime: '2026-03-08T09:30:00.0000000', timeZone: 'America/New_York' },
      }),
    ),
  ).toMatchObject({ start: '2026-03-08T09:00:00-04:00', end: '2026-03-08T09:30:00-04:00' });
});

test.each([
  ['none', 'none'],
  ['notResponded', 'none'],
  ['organizer', 'organizer'],
  ['tentativelyAccepted', 'tentative'],
  ['accepted', 'accepted'],
  ['declined', 'declined'],
  ['somethingNew', 'unknown'],
  [undefined, 'unknown'],
])('maps Graph responseStatus to myResponse: %s', (response, mine) => {
  expect(normalizeGraphEvent(graph({ responseStatus: response ? { response } : undefined })).myResponse).toBe(
    mine,
  );
});

test('an organizer who has no response is still the organizer', () => {
  expect(
    normalizeGraphEvent(graph({ isOrganizer: true, responseStatus: { response: 'none' } })).myResponse,
  ).toBe('organizer');
  expect(normalizeEventKitEvent(eventKit({ iAmOrganizer: true })).myResponse).toBe('organizer');
});

test('an unanswered invite that Outlook shows as tentative stays confirmed', () => {
  expect(normalizeGraphEvent(graph({ showAs: 'tentative' })).status).toBe('confirmed');
  expect(normalizeGraphEvent(graph({ isCancelled: true })).status).toBe('cancelled');
});

test('ICS without attendees sets attendeesKnown false', () => {
  expect(normalizeIcsEvent(ics(), 'c')).toMatchObject({
    attendees: [],
    attendeesKnown: false,
    myResponse: 'unknown',
  });
  expect(normalizeIcsEvent(ics({ attendees: [] }), 'c').attendeesKnown).toBe(false);
  expect(
    normalizeIcsEvent(
      ics({ attendees: [{ email: 'mailto:rui@example.com' }], partstat: 'NEEDS-ACTION' }),
      'c',
    ),
  ).toMatchObject({ attendees: [{ email: 'rui@example.com' }], attendeesKnown: true, myResponse: 'none' });
});

test('attendees are not known when the list is missing, hidden or partly unreadable', () => {
  expect(normalizeGraphEvent(graph({ attendees: undefined })).attendeesKnown).toBe(false);
  expect(normalizeGraphEvent(graph({ hideAttendees: true })).attendeesKnown).toBe(false);
  expect(normalizeGraphEvent(graph({ hideAttendees: true, isOrganizer: true })).attendeesKnown).toBe(true);
  expect(normalizeGraphEvent({ ...graph(), attendees: [null, 4] })).toMatchObject({
    attendees: [],
    attendeesKnown: false,
  });
  expect(normalizeEventKitEvent(eventKit({ attendees: null })).attendeesKnown).toBe(false);
  expect(normalizeEventKitEvent(eventKit({ attendees: [] })).attendeesKnown).toBe(true);
});

test('meeting rooms are not attendees', () => {
  const room = { type: 'resource', emailAddress: { name: 'Room 4', address: 'room4@example.com' } };
  expect(normalizeGraphEvent(graph({ attendees: [room] }))).toMatchObject({
    attendees: [],
    attendeesKnown: true,
  });
});

test('the same occurrence seen through two providers gets the same id', () => {
  const fromGraph = normalizeGraphEvent(
    graph({
      iCalUId: occurrence('07EA0B18').toLowerCase(),
      type: 'occurrence',
      seriesMasterId: 'AAMk0',
      originalStart: '2026-11-24T18:00:00Z',
      start: { dateTime: '2026-11-24T18:00:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2026-11-24T18:30:00.0000000', timeZone: 'UTC' },
    }),
  );
  const fromIcs = normalizeIcsEvent(ics({ uid: MASTER, recurrenceId: '2026-11-24T15:00:00-03:00' }), 'c');
  const fromEventKit = normalizeEventKitEvent(eventKit({ isRecurring: true }));
  expect(fromGraph.id).toBe(`${MASTER}:2026-11-24T18:00:00Z`);
  expect(fromIcs.id).toBe(fromGraph.id);
  expect(fromEventKit.id).toBe(fromGraph.id);
  expect([fromGraph, fromIcs, fromEventKit].map((e) => e.seriesId)).toEqual([MASTER, MASTER, MASTER]);
});

test('a moved occurrence keeps the id of its original start in every provider', () => {
  const ids = [
    normalizeGraphEvent(
      graph({
        iCalUId: occurrence('07EA0B17'),
        type: 'exception',
        seriesMasterId: 'AAMk0',
        originalStart: '2026-11-23T18:00:00Z',
      }),
    ),
    normalizeIcsEvent(ics({ uid: MASTER, recurrenceId: '2026-11-23T15:00:00-03:00' }), 'c'),
    normalizeEventKitEvent(
      eventKit({
        externalId: `${MASTER}/RID=785700000`,
        isRecurring: true,
        occurrenceStart: '2026-11-23T18:00:00Z',
      }),
    ),
  ].map((e) => e.id);
  expect(ids).toEqual(Array(3).fill(`${MASTER}:2026-11-23T18:00:00Z`));
});

test('two occurrences of one series get different ids', () => {
  const on = (day: string) =>
    normalizeGraphEvent(
      graph({
        iCalUId: occurrence(`07EA0B${day === '24' ? '18' : '19'}`),
        type: 'occurrence',
        seriesMasterId: 'AAMk0',
        originalStart: `2026-11-${day}T18:00:00Z`,
        start: { dateTime: `2026-11-${day}T18:00:00`, timeZone: 'UTC' },
        end: { dateTime: `2026-11-${day}T18:30:00`, timeZone: 'UTC' },
      }),
    );
  expect(on('24').id).not.toBe(on('25').id);
  expect(on('24').seriesId).toBe(on('25').seriesId);
});

test('a moved single event takes its id from its current start', () => {
  expect(normalizeEventKitEvent(eventKit({ occurrenceStart: '2026-11-20T15:00:00-03:00' })).id).toBe(
    `${MASTER}:2026-11-24T18:00:00Z`,
  );
});

test('a foreign UID wrapped by Exchange is unwrapped', () => {
  const data =
    Buffer.from('vCal-Uid').toString('hex') +
    '01000000' +
    Buffer.from('abc-1@example.com').toString('hex') +
    '00';
  const wrapped = `${GOID}07EA0B18${'0'.repeat(32)}${'32000000'}${data}`;
  expect(normalizeUid(wrapped)).toBe('abc-1@example.com');
  const hexOf = (s: string) => Buffer.from(s).toString('hex');
  const inner = occurrence('07EA0B18').toLowerCase();
  expect(
    normalizeUid(`${GOID}00000000${'0'.repeat(32)}32000000${hexOf('vCal-Uid')}01000000${hexOf(inner)}00`),
  ).toBe(MASTER);
  expect(normalizeUid('AbC-1@example.com')).toBe('AbC-1@example.com');
  expect(normalizeUid(`${GOID}zz`)).toBe(`${GOID}zz`);
});

const ALL_DAY = {
  id: `${MASTER}:2026-11-24`,
  isAllDay: true,
  start: '2026-11-24T00:00:00+00:00',
  end: '2026-11-25T00:00:00+00:00',
};
test.each(['UTC', 'E. South America Standard Time', 'Tokyo Standard Time'])(
  'an all-day event keeps its date: %s',
  (timeZone) => {
    expect(
      normalizeGraphEvent(
        graph({
          isAllDay: true,
          start: { dateTime: '2026-11-24T00:00:00.0000000', timeZone },
          end: { dateTime: '2026-11-25T00:00:00.0000000', timeZone },
        }),
      ),
    ).toMatchObject(ALL_DAY);
  },
);
test('an all-day event keeps its date in the other providers', () => {
  expect(normalizeIcsEvent(ics({ uid: MASTER, start: '2026-11-24', end: '2026-11-25' }), 'c')).toMatchObject(
    ALL_DAY,
  );
  expect(normalizeIcsEvent(ics({ uid: MASTER, start: '2026-11-24', end: '2026-11-24' }), 'c')).toMatchObject(
    ALL_DAY,
  );
  for (const [start, end] of [
    ['2026-11-24T00:00:00-03:00', '2026-11-24T23:59:59-03:00'],
    ['2026-11-24T00:00:00+09:00', '2026-11-25T00:00:00+09:00'],
  ] as const)
    expect(
      normalizeEventKitEvent(
        eventKit({ isAllDay: true, start, end, occurrenceStart: start, isRecurring: true }),
      ),
    ).toMatchObject(ALL_DAY);
});
test.each([
  ['2026-11-23T00:00:00Z', 'UTC'],
  ['2026-11-23T03:00:00Z', 'E. South America Standard Time'],
  ['2026-11-22T15:00:00Z', 'Tokyo Standard Time'],
  ['2026-11-22T15:00:00Z', 'Ana Standard Time'],
])('a moved all-day occurrence keeps its original date: %s %s', (originalStart, originalStartTimeZone) => {
  const e = normalizeGraphEvent(
    graph({
      isAllDay: true,
      type: 'exception',
      seriesMasterId: 'AAMk0',
      originalStart,
      originalStartTimeZone,
      start: { dateTime: '2026-11-24T00:00:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2026-11-25T00:00:00.0000000', timeZone: 'UTC' },
    }),
  );
  expect(e.id).toBe(`${MASTER}:2026-11-23`);
});

test('an unknown zone keeps the event, reads it as UTC and marks it', () => {
  const at = { dateTime: '2026-11-24T15:00:00.0000000', timeZone: 'Ana Standard Time' };
  expect(normalizeGraphEvent(graph({ start: at, end: at }))).toMatchObject({
    start: '2026-11-24T15:00:00+00:00',
    unknownZone: 'Ana Standard Time',
  });
  const end = { dateTime: '2026-11-24T15:30:00.0000000', timeZone: 'Pacific/Kiritimati' };
  expect(normalizeGraphEvent(graph({ start: at, end })).end).toBe('2026-11-24T15:30:00+00:00');
  expect(normalizeGraphEvent(graph())).not.toHaveProperty('unknownZone');
  expect(normalizeGraphEvent(graph({ isAllDay: true, start: at, end: at }))).not.toHaveProperty(
    'unknownZone',
  );
});

const day = { timeZone: 'UTC', dateTime: '2026-11-24T15:00:00' };
test.each([
  null,
  'text',
  [],
  {},
  { ...graph(), start: undefined },
  { ...graph(), start: { dateTime: '2026-02-31T10:00:00', timeZone: 'UTC' } },
  { ...graph(), start: { dateTime: 'soon', timeZone: 'UTC' } },
  { ...graph(), start: { dateTime: '2026-11-24T25:00:00', timeZone: 'UTC' } },
  { ...graph(), start: { dateTime: '0000-01-01T00:00:00', timeZone: 'UTC' } },
])('only an unusable start throws, as a typed error: %j', (raw) => {
  expect(() => normalizeGraphEvent(raw)).toThrow(MalformedEventError);
  expect(() => normalizeIcsEvent({ ...ics(), start: 'x' }, 'c')).toThrow(MalformedEventError);
  expect(() => normalizeIcsEvent(raw as RawIcsEvent, 'c')).toThrow(MalformedEventError);
  expect(() => normalizeEventKitEvent({ ...(raw as object), start: 4 })).toThrow(MalformedEventError);
});
test('malformed ICS and EventKit events throw a typed error without content', () => {
  expect(() => normalizeIcsEvent(ics({ start: '2026-11-24T15:00:00' }), 'c')).toThrow(MalformedEventError);
  for (const raw of [null, {}, { ...eventKit(), start: 'private words' }])
    expect(() => normalizeEventKitEvent(raw)).toThrow(/^eventkit event: start$/);
  expect(() =>
    normalizeGraphEvent({ ...graph(), start: { dateTime: 'private words', timeZone: 'UTC' } }),
  ).toThrow(/^graph event: start$/);
});

test('the error names the field and carries no content', () => {
  expect(() => normalizeIcsEvent(ics({ start: '2026-11-24T15:00:00' }), 'c')).toThrow(/^ics event: start$/);
  expect(() =>
    normalizeGraphEvent({ ...graph(), start: { dateTime: 'private words', timeZone: 'UTC' } }),
  ).toThrow(/^graph event: start$/);
});

test.each([
  [
    'Eastern Standard Time',
    '2026-03-08T02:30:00',
    '2026-03-08T03:00:00',
    '2026-03-08T03:30:00-04:00',
    '2026-03-08T04:00:00-04:00',
    undefined,
  ],
  [
    'Eastern Standard Time',
    '2026-11-01T01:45:00',
    '2026-11-01T01:15:00',
    '2026-11-01T01:45:00-04:00',
    '2026-11-01T01:15:00-05:00',
    true,
  ],
  [
    'W. Europe Standard Time',
    '2026-03-29T02:30:00',
    '2026-03-29T03:00:00',
    '2026-03-29T03:30:00+02:00',
    '2026-03-29T04:00:00+02:00',
    undefined,
  ],
  [
    'E. South America Standard Time',
    '2018-11-04T00:30:00',
    '2018-11-04T01:00:00',
    '2018-11-04T01:30:00-02:00',
    '2018-11-04T02:00:00-02:00',
    undefined,
  ],
  // a start that happens twice means the first pass
  [
    'Eastern Standard Time',
    '2026-11-01T01:30:00',
    '2026-11-01T02:00:00',
    '2026-11-01T01:30:00-04:00',
    '2026-11-01T02:00:00-05:00',
    undefined,
  ],
  // the skipped start lands on the end: still an hour
  [
    'Eastern Standard Time',
    '2026-03-08T02:00:00',
    '2026-03-08T03:00:00',
    '2026-03-08T03:00:00-04:00',
    '2026-03-08T04:00:00-04:00',
    undefined,
  ],
])('a clock change never loses a meeting: %s %s to %s', (timeZone, from, to, start, end, endAssumed) => {
  const e = normalizeGraphEvent(
    graph({ start: { dateTime: from, timeZone }, end: { dateTime: to, timeZone } }),
  );
  expect({ start: e.start, end: e.end, endAssumed: e.endAssumed }).toEqual({ start, end, endAssumed });
});

test('the end is read in its own zone', () => {
  const e = normalizeGraphEvent(
    graph({
      start: { dateTime: '2026-11-24T15:00:00', timeZone: 'E. South America Standard Time' },
      end: { dateTime: '2026-11-24T13:30:00', timeZone: 'Eastern Standard Time' },
    }),
  );
  expect(e).toMatchObject({ start: '2026-11-24T15:00:00-03:00', end: '2026-11-24T13:30:00-05:00' });
  expect(e).not.toHaveProperty('endAssumed');
});

test.each([
  ['ICS end before start', () => normalizeIcsEvent(ics({ end: '2026-11-24T14:00:00-03:00' }), 'c')],
  ['ICS end empty', () => normalizeIcsEvent(ics({ end: '' }), 'c')],
  ['ICS end missing', () => normalizeIcsEvent(ics({ end: undefined }), 'c')],
  ['ICS end of another type', () => normalizeIcsEvent({ ...ics(), end: 5 as unknown as string }, 'c')],
  [
    'Graph end 0001',
    () => normalizeGraphEvent(graph({ end: { dateTime: '0001-01-01T00:00:00', timeZone: 'UTC' } })),
  ],
  ['Graph end missing', () => normalizeGraphEvent({ ...graph(), end: undefined })],
  ['EventKit end missing', () => normalizeEventKitEvent({ ...eventKit(), end: null })],
])('a bad end becomes start plus 30 minutes: %s', (_name, make) => {
  expect(make()).toMatchObject({
    start: '2026-11-24T15:00:00-03:00',
    end: '2026-11-24T15:30:00-03:00',
    endAssumed: true,
  });
});

test('an end before the start by instant uses the wall-clock length when there is one', () => {
  const e = normalizeIcsEvent(
    ics({ start: '2026-03-08T01:30:00-05:00', end: '2026-03-08T02:30:00-03:00' }),
    'c',
  );
  expect(e).toMatchObject({ start: '2026-03-08T01:30:00-05:00', end: '2026-03-08T02:30:00-05:00' });
  expect(e).not.toHaveProperty('endAssumed');
});

test('an event without length keeps it, an all-day event with a bad end is one day', () => {
  const zero = normalizeIcsEvent(ics({ end: '2026-11-24T15:00:00-03:00' }), 'c');
  expect(zero.end).toBe(zero.start);
  expect(zero).not.toHaveProperty('endAssumed');
  for (const end of ['', '2026-11-20', undefined])
    expect(normalizeIcsEvent(ics({ start: '2026-11-24', end }), 'c')).toMatchObject({
      end: '2026-11-25T00:00:00+00:00',
      endAssumed: true,
    });
  expect(normalizeGraphEvent(graph({ isAllDay: true, start: day, end: undefined }))).toMatchObject({
    end: '2026-11-25T00:00:00+00:00',
    endAssumed: true,
  });
});

test('a far end is kept within the years this app can write', () => {
  expect(normalizeGraphEvent(graph({ end: { dateTime: '9999-12-31T23:59:59', timeZone: 'UTC' } })).end).toBe(
    '9998-12-31T23:59:59+00:00',
  );
  expect(normalizeEventKitEvent(eventKit({ isAllDay: true, end: '9999-12-31T23:59:59-03:00' })).end).toBe(
    '9999-01-01T00:00:00+00:00',
  );
});

test.each([
  ['2026-11-24T18:00:00Z', '2026-11-24T18:00:00+00:00'],
  ['2026-11-24T15:00:00.0000000-03:00', '2026-11-24T18:00:00+00:00'],
  ['2026-11-24T18:00', '2026-11-24T18:00:00+00:00'],
  ['2026-11-24', '2026-11-24T00:00:00+00:00'],
])('a Graph start in another shape is still usable: %s', (dateTime, start) => {
  expect(normalizeGraphEvent(graph({ start: { dateTime, timeZone: 'UTC' } })).start).toBe(start);
  expect(normalizeGraphEvent(graph({ isAllDay: true, start: { dateTime, timeZone: 'UTC' } })).id).toBe(
    `${MASTER}:2026-11-24`,
  );
});

test('an all-day start with an offset keeps the date as written', () => {
  const e = normalizeGraphEvent(
    graph({
      isAllDay: true,
      start: { dateTime: '2026-11-24T00:00:00+09:00', timeZone: 'Tokyo Standard Time' },
    }),
  );
  expect(e).toMatchObject({ start: '2026-11-24T00:00:00+00:00', id: `${MASTER}:2026-11-24` });
});

test('offsets without a colon are read', () => {
  expect(normalizeEventKitEvent(eventKit({ start: '2026-11-24T15:00:00-0300' })).start).toBe(
    '2026-11-24T15:00:00-03:00',
  );
});

test('a missing external id falls back to the own id, then to a stable hash', () => {
  const own = normalizeGraphEvent({ ...graph(), iCalUId: 4 });
  expect(own).toMatchObject({ id: 'AAMk1:2026-11-24T18:00:00Z', idFallback: true });
  expect(normalizeEventKitEvent(eventKit({ externalId: '', eventId: 'EK-1' }))).toMatchObject({
    id: 'EK-1:2026-11-24T18:00:00Z',
    idFallback: true,
  });
  const hash = (over: Partial<RawEventKitEvent>) => {
    const e = normalizeEventKitEvent(eventKit({ externalId: '', isRecurring: true, ...over }));
    expect(e.idFallback).toBe(true);
    expect(e).not.toHaveProperty('seriesId');
    return e.id;
  };
  expect(hash({})).toMatch(/^hash-[0-9a-f]{32}:2026-11-24T18:00:00Z$/);
  expect(hash({ start: '2026-11-24T18:00:00Z', occurrenceStart: '2026-11-24T18:00:00Z', end: 'x' })).toBe(
    hash({}),
  );
  expect(
    new Set([
      hash({}),
      hash({ title: 'Retro' }),
      hash({ calendarId: 'cal-2' }),
      hash({ start: '2026-11-24T16:00:00-03:00' }),
    ]).size,
  ).toBe(4);
  expect(normalizeIcsEvent(ics({ uid: '' }), 'c')).toMatchObject({
    id: expect.stringMatching(/^hash-/),
    idFallback: true,
  });
  expect(
    normalizeGraphEvent({ ...graph(), iCalUId: '', id: 4, type: 'occurrence', seriesMasterId: 'AAMk0' }),
  ).toMatchObject({ seriesId: 'AAMk0', idFallback: true });
  expect(normalizeGraphEvent(graph())).not.toHaveProperty('idFallback');
  // two different meetings with the same title, start and calendar
  const same = [
    hash({}),
    hash({ end: '2026-11-24T16:00:00-03:00' }),
    hash({ location: 'Room 4' }),
    hash({ location: 'Room 5' }),
  ];
  expect(new Set(same).size).toBe(4);
  const day = { start: '2026-11-24T00:00:00+00:00', end: '2026-11-25T00:00:00+00:00', isRecurring: false };
  expect(hash({ ...day, isAllDay: true })).not.toBe(hash({ ...day, isAllDay: false }));
});

test('an external id that is only a /RID= suffix counts as missing', () => {
  const make = (title: string, eventId?: string) =>
    normalizeEventKitEvent(eventKit({ externalId: '/RID=773', title, eventId }));
  expect(make('A', 'E-1')).toMatchObject({ id: 'E-1:2026-11-24T18:00:00Z', idFallback: true });
  expect(make('A').id).toMatch(/^hash-/);
  expect(make('A').id).not.toBe(make('B').id);
  const data = `${Buffer.from('vCal-Uid').toString('hex')}01000000${Buffer.from('/RID=5').toString('hex')}00`;
  expect(
    normalizeGraphEvent(graph({ iCalUId: `${GOID}00000000${'0'.repeat(32)}32000000${data}` })),
  ).toMatchObject({ idFallback: true });
});

test('starts at 00:00 and 21:00 of one series never share an id', () => {
  const times = ['23T00:00', '23T21:00', '24T00:00', '24T21:00'].map((t) => `2026-11-${t}:00-03:00`);
  const providers = [
    (t: string) => normalizeIcsEvent(ics({ uid: MASTER, recurrenceId: t, start: t }), 'c'),
    (t: string) => normalizeEventKitEvent(eventKit({ isRecurring: true, occurrenceStart: t, start: t })),
    (t: string) =>
      normalizeGraphEvent(
        graph({
          type: 'occurrence',
          originalStart: new Date(t).toISOString(),
          originalStartTimeZone: 'E. South America Standard Time',
          start: { dateTime: new Date(t).toISOString().slice(0, 19), timeZone: 'UTC' },
        }),
      ),
  ];
  const ids = providers.map((make) => times.map((t) => make(t).id));
  expect(new Set(ids[0]).size).toBe(4);
  expect(ids[1]).toEqual(ids[0]);
  expect(ids[2]).toEqual(ids[0]);
});

// Daily at 16:00 in Los Angeles: Monday timed, Tuesday turned all-day.
test('an all-day occurrence never takes the id of a timed one', () => {
  const at = (day: number) => `2026-11-${day}T16:00:00-08:00`;
  const ids = [
    normalizeEventKitEvent(
      eventKit({
        externalId: 'U1',
        isRecurring: true,
        occurrenceStart: at(23),
        start: at(23),
        end: '2026-11-23T16:30:00-08:00',
      }),
    ),
    normalizeEventKitEvent(
      eventKit({
        externalId: 'U1',
        isRecurring: true,
        occurrenceStart: at(24),
        isAllDay: true,
        start: '2026-11-24T00:00:00-03:00',
        end: '2026-11-24T23:59:59-03:00',
      }),
    ),
    normalizeIcsEvent(ics({ uid: 'U1', recurrenceId: at(23), start: at(23), end: undefined }), 'c'),
    normalizeIcsEvent(ics({ uid: 'U1', recurrenceId: at(24), start: '2026-11-24', end: '2026-11-25' }), 'c'),
  ].map((e) => e.id);
  expect(ids).toEqual([
    'U1:2026-11-24T00:00:00Z',
    'U1:2026-11-24',
    'U1:2026-11-24T00:00:00Z',
    'U1:2026-11-24',
  ]);
});

test('a start at local midnight never takes the id of an all-day occurrence of that date', () => {
  const t = (time: string) => `2026-11-24T${time}:00-03:00`;
  const timed = normalizeIcsEvent(ics({ uid: 'U1', recurrenceId: t('00:00'), start: t('00:00') }), 'c');
  const allDay = normalizeIcsEvent(
    ics({ uid: 'U1', recurrenceId: t('21:00'), start: '2026-11-24', end: '2026-11-25' }),
    'c',
  );
  expect([timed.id, allDay.id]).toEqual(['U1:2026-11-24T00:00', 'U1:2026-11-24']);
});

test.each([
  ['2026-03-08T00:00:00Z', 'Pacific Standard Time', '2026-03-07'], // 16:00 -08:00
  ['2026-03-08T23:00:00Z', 'Pacific Standard Time', '2026-03-08'], // 16:00 -07:00, clocks changed
  ['2026-11-01T00:00:00Z', 'Pacific Standard Time', '2026-10-31'], // 17:00 -07:00
  ['2026-11-02T01:00:00Z', 'Pacific Standard Time', '2026-11-01'], // 17:00 -08:00
  ['2026-11-24T00:00:00Z', 'E. South America Standard Time', '2026-11-23'],
  ['2026-11-24T00:00:00Z', 'India Standard Time', '2026-11-24'],
])(
  'a Graph occurrence turned all-day keeps the local date of its original start: %s %s',
  (originalStart, originalStartTimeZone, date) => {
    const day = { dateTime: '2026-11-24T00:00:00', timeZone: 'UTC' };
    const e = normalizeGraphEvent(
      graph({
        type: 'exception',
        isAllDay: true,
        originalStart,
        originalStartTimeZone,
        start: day,
        end: { ...day, dateTime: '2026-11-25T00:00:00' },
      }),
    );
    expect(e.id).toBe(`${MASTER}:${date}`);
  },
);

test('a zero offset written as -00:00 is an instant too', () => {
  expect(normalizeIcsEvent(ics({ uid: 'U1', recurrenceId: '2026-11-24T00:00:00-00:00' }), 'c').id).toBe(
    'U1:2026-11-24T00:00:00Z',
  );
});

const SERIES_ZONES = [
  'America/Los_Angeles',
  'America/New_York',
  'America/Sao_Paulo',
  'America/St_Johns',
  'Europe/London',
  'Europe/Berlin',
  'Africa/Cairo',
  'Asia/Kolkata',
  'Asia/Kathmandu',
  'Australia/Adelaide',
  'Pacific/Auckland',
  'Pacific/Chatham',
];
test.each(SERIES_ZONES)(
  'no two occurrences of a daily series share an id, whatever became of them: %s',
  (zone) => {
    for (const time of ['00:00', '00:30', '08:00', '10:30', '16:00', '17:00', '19:00', '21:00', '23:30'])
      for (const first of [
        '2026-03-05',
        '2026-03-26',
        '2026-04-02',
        '2026-09-24',
        '2026-10-22',
        '2026-10-29',
        '2026-11-20',
      ]) {
        const ids = { graph: new Set<string>(), eventkit: new Set<string>(), ics: new Set<string>() };
        for (let i = 0; i < 8; i++) {
          const date = addDays(first, i);
          const at = localToIso(`${date}T${time}:00`, zone);
          const utcAt = new Date(at).toISOString();
          const end = { start: at, end: at };
          const g = { iCalUId: 'U1', originalStart: utcAt, originalStartTimeZone: zone };
          const day = (d: string) => ({ dateTime: `${d}T00:00:00`, timeZone: 'UTC' });
          const now = { dateTime: utcAt.slice(0, 19), timeZone: 'UTC' };
          const one = {
            graph: [
              normalizeGraphEvent(graph({ ...g, type: 'occurrence', start: now, end: now })),
              normalizeGraphEvent(
                graph({
                  ...g,
                  type: 'exception',
                  isAllDay: true,
                  start: day(date),
                  end: day(addDays(date, 1)),
                }),
              ),
            ],
            eventkit: [
              normalizeEventKitEvent(
                eventKit({ externalId: 'U1', isRecurring: true, occurrenceStart: at, ...end }),
              ),
              normalizeEventKitEvent(
                eventKit({
                  externalId: 'U1',
                  isRecurring: true,
                  occurrenceStart: at,
                  isAllDay: true,
                  start: `${date}T00:00:00Z`,
                  end: `${date}T23:59:59Z`,
                }),
              ),
            ],
            ics: [
              normalizeIcsEvent(ics({ uid: 'U1', recurrenceId: at, ...end }), 'c'),
              normalizeIcsEvent(
                ics({ uid: 'U1', recurrenceId: at, start: date, end: addDays(date, 1) }),
                'c',
              ),
            ],
          };
          for (const p of ['graph', 'eventkit', 'ics'] as const) for (const e of one[p]) ids[p].add(e.id);
          expect(one.eventkit.map((e) => e.id)).toEqual(one.ics.map((e) => e.id));
          expect(one.graph.map((e) => e.id)).toEqual(one.ics.map((e) => e.id));
        }
        for (const p of ['graph', 'eventkit', 'ics'] as const)
          expect(ids[p].size, `${p} ${first} ${time}`).toBe(16);
      }
  },
);

test('an original start written in UTC is an instant', () => {
  const utcWritten = normalizeIcsEvent(ics({ uid: MASTER, recurrenceId: '2026-11-25T00:00:00Z' }), 'c');
  const graphSide = normalizeGraphEvent(
    graph({
      type: 'exception',
      originalStart: '2026-11-25T00:00:00Z',
      originalStartTimeZone: 'E. South America Standard Time',
    }),
  );
  expect(utcWritten.id).toBe(`${MASTER}:2026-11-25T00:00:00Z`);
  expect(graphSide.id).toBe(utcWritten.id);
});

test('a bad original start falls back to the start', () => {
  expect(normalizeEventKitEvent(eventKit({ isRecurring: true, occurrenceStart: undefined }))).toMatchObject({
    id: `${MASTER}:2026-11-24T18:00:00Z`,
    seriesId: MASTER,
  });
  expect(normalizeIcsEvent(ics({ recurrenceId: 'x' }), 'c')).toMatchObject({
    id: 'standup@example.com:2026-11-24T18:00:00Z',
    seriesId: 'standup@example.com',
  });
  expect(normalizeGraphEvent(graph({ type: 'exception', originalStart: 'x' })).id).toBe(
    `${MASTER}:2026-11-24T18:00:00Z`,
  );
});

test('a missing calendar id falls back to the provider', () => {
  expect(normalizeEventKitEvent({ ...eventKit(), calendarId: undefined }).calendarId).toBe('eventkit');
  expect(normalizeIcsEvent(ics(), 4 as unknown as string).calendarId).toBe('ics');
});

test.each([
  ['CANCELLED', 'cancelled'],
  ['cancelled', 'cancelled'],
  ['TENTATIVE', 'tentative'],
  ['CONFIRMED', 'confirmed'],
  [5, 'confirmed'],
  [undefined, 'confirmed'],
])('ICS status %j is %s', (status, expected) => {
  expect(normalizeIcsEvent(ics({ status: status as string }), 'c').status).toBe(expected);
});
test('EventKit status and responses', () => {
  expect(normalizeEventKitEvent(eventKit({ status: 'canceled' })).status).toBe('cancelled');
  const mine = (myStatus: string | null) => normalizeEventKitEvent(eventKit({ myStatus })).myResponse;
  expect(['pending', 'accepted', 'declined', 'tentative', 'delegated', null].map(mine)).toEqual([
    'none',
    'accepted',
    'declined',
    'tentative',
    'unknown',
    'unknown',
  ]);
});
test('ICS responses', () => {
  const mine = (partstat: unknown) =>
    normalizeIcsEvent(ics({ partstat: partstat as string }), 'c').myResponse;
  expect(['NEEDS-ACTION', 'accepted', 'DECLINED', 'TENTATIVE', 'DELEGATED', 5].map(mine)).toEqual([
    'none',
    'accepted',
    'declined',
    'tentative',
    'unknown',
    'unknown',
  ]);
});

test('a join link is found in every field a provider has', () => {
  const url = 'https://acme.zoom.us/j/123';
  const found = { joinUrl: url, platform: 'zoom' };
  expect(normalizeGraphEvent(graph({ location: { displayName: url } }))).toMatchObject(found);
  expect(normalizeGraphEvent(graph({ location: { displayName: 'acme.zoom.us/j/123' } }))).toMatchObject(
    found,
  );
  expect(normalizeGraphEvent(graph({ location: { displayName: 'Room 4', locationUri: url } }))).toMatchObject(
    found,
  );
  expect(normalizeGraphEvent(graph({ onlineMeetingUrl: url }))).toMatchObject(found);
  expect(normalizeEventKitEvent(eventKit({ url }))).toMatchObject(found);
  expect(normalizeEventKitEvent(eventKit({ notes: url }))).toMatchObject(found);
  expect(normalizeEventKitEvent(eventKit({ location: url }))).toMatchObject(found);
  expect(
    normalizeIcsEvent(ics({ location: url, url: 'https://meet.google.com/abc-defg-hij' }), 'c'),
  ).toMatchObject(found);
  expect(normalizeIcsEvent(ics({ url: 'acme.zoom.us/j/123' }), 'c').joinUrl).toBeUndefined();
});

test('a timed exception of an all-day series gets one id', () => {
  const at = { start: '2026-11-24T15:00:00-03:00', end: '2026-11-24T16:00:00-03:00' };
  const ids = [
    normalizeGraphEvent(
      graph({
        type: 'exception',
        originalStart: '2026-11-23T03:00:00Z',
        originalStartTimeZone: 'E. South America Standard Time',
      }),
    ),
    normalizeIcsEvent(ics({ uid: MASTER, recurrenceId: '2026-11-23', ...at }), 'c'),
    normalizeEventKitEvent(eventKit({ isRecurring: true, occurrenceStart: '2026-11-23T00:00:00-03:00' })),
    normalizeIcsEvent(
      ics({
        uid: MASTER,
        recurrenceId: '2026-11-23',
        start: '2026-11-24T18:00:00Z',
        end: '2026-11-24T19:00:00Z',
      }),
      'c',
    ),
  ].map((e) => e.id);
  expect(ids).toEqual(Array(4).fill(`${MASTER}:2026-11-23T00:00`));
});

test('a single event at midnight is named by its instant', () => {
  const at = (dateTime: string) => ({ dateTime, timeZone: 'UTC' });
  const ids = [
    normalizeGraphEvent(graph({ start: at('2026-11-24T03:00:00'), end: at('2026-11-24T03:30:00') })),
    normalizeIcsEvent(ics({ uid: MASTER, start: '2026-11-24T00:00:00-03:00' }), 'c'),
  ].map((e) => e.id);
  expect(ids).toEqual(Array(2).fill(`${MASTER}:2026-11-24T03:00:00Z`));
});

test('a series that starts at midnight keeps one id, moved or not', () => {
  const midnight = { dateTime: '2026-11-24T03:00:00', timeZone: 'UTC' };
  const end = { dateTime: '2026-11-24T03:30:00', timeZone: 'UTC' };
  const zone = {
    originalStartTimeZone: 'E. South America Standard Time',
    originalStart: '2026-11-24T03:00:00Z',
  };
  const ids = [
    normalizeGraphEvent(graph({ type: 'occurrence', start: midnight, end, ...zone })),
    normalizeGraphEvent(graph({ type: 'exception', ...zone })),
    normalizeIcsEvent(ics({ uid: MASTER, recurrenceId: '2026-11-24T00:00:00-03:00' }), 'c'),
    normalizeIcsEvent(
      ics({ uid: MASTER, recurrenceId: '2026-11-24T00:00:00-03:00', start: '2026-11-24T00:00:00-03:00' }),
      'c',
    ),
  ].map((e) => e.id);
  expect(new Set(ids)).toEqual(new Set([`${MASTER}:2026-11-24T00:00`]));
});

test('optional Graph fields of the wrong type are ignored', () => {
  const e = normalizeGraphEvent({
    ...graph(),
    subject: 3,
    location: 'x',
    body: 1,
    organizer: [],
    responseStatus: 'y',
    onlineMeeting: 2,
  });
  expect(e).toMatchObject({ title: '(No title)', myResponse: 'unknown' });
  expect(e.organizer).toBeUndefined();
  expect(e.joinUrl).toBeUndefined();
});

test('finds the join link in an HTML body and in the ICS url', () => {
  const href = 'https://example.zoom.us/j/1?pwd=a&amp;from=b';
  expect(
    normalizeGraphEvent(graph({ body: { contentType: 'html', content: `<a href="${href}">Join</a>` } })),
  ).toMatchObject({
    joinUrl: 'https://example.zoom.us/j/1?pwd=a&from=b',
    platform: 'zoom',
  });
  expect(normalizeIcsEvent(ics({ url: 'https://calendar.example.com/e/1' }), 'c').joinUrl).toBeUndefined();
  expect(normalizeIcsEvent(ics({ url: 'https://meet.google.com/abc-defg-hij' }), 'c').platform).toBe('meet');
  expect(
    normalizeIcsEvent(
      ics({ conferenceUrl: 'https://teams.live.com/meet/1', location: 'https://zoom.us/j/1' }),
      'c',
    ).platform,
  ).toBe('teams');
});

const JUNK = [
  undefined,
  null,
  '',
  ' ',
  'x',
  0,
  -1,
  Number.NaN,
  true,
  10n,
  Symbol('s'),
  [],
  [[]],
  {},
  { a: 1 },
  () => 0,
  '9999-12-31',
  '0001-01-01T00:00:00Z',
  '2026-11-24',
  '2026-11-24T15:00:00Z',
  '\ud800',
  '\u0000',
];
const PROVIDERS = ['graph', 'eventkit', 'ics'] as const;
const CASES = PROVIDERS.flatMap((p) => JUNK.map((_, i) => [p, i] as const));
test.each(CASES)('any value in any field is survived: %s, value %i', (provider, index) => {
  const value = JUNK[index];
  const now = new Date('2026-11-24T12:00:00Z');
  const run = (make: () => NormalizedEvent) => {
    let e: NormalizedEvent;
    try {
      e = make();
    } catch (error) {
      expect(error).toBeInstanceOf(MalformedEventError);
      expect((error as MalformedEventError).field).toBe('start');
      return;
    }
    expect(Date.parse(e.end)).toBeGreaterThanOrEqual(Date.parse(e.start));
    for (const zone of ['Asia/Tokyo', 'America/Sao_Paulo', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      const agenda = buildAgenda(applyFilters([e], DEFAULT_FILTERS), now, zone, false);
      trayText(agenda, { state: 'idle' }, now, { maxTitle: 20 });
      buildAgenda([e], now, zone, false);
    }
  };
  const keys = (o: object) => [
    ...Object.keys(o),
    'originalStart',
    'originalStartTimeZone',
    'onlineMeeting',
    'onlineMeetingUrl',
    'recurrenceId',
    'status',
    'partstat',
    'organizer',
    'notes',
    'url',
    'conferenceUrl',
    'description',
    'eventId',
  ];
  if (provider === 'graph') run(() => normalizeGraphEvent(value));
  if (provider === 'eventkit') run(() => normalizeEventKitEvent(value));
  if (provider === 'ics') run(() => normalizeIcsEvent(value as RawIcsEvent, value as string));
  for (const allDay of [false, true]) {
    if (provider === 'graph')
      for (const k of keys(graph())) {
        run(() => normalizeGraphEvent({ ...graph({ isAllDay: allDay, type: 'exception' }), [k]: value }));
        for (const inner of [
          'dateTime',
          'timeZone',
          'displayName',
          'content',
          'joinUrl',
          'emailAddress',
          'response',
        ])
          run(() => normalizeGraphEvent({ ...graph({ isAllDay: allDay }), [k]: { [inner]: value } }));
      }
    if (provider === 'eventkit')
      for (const k of keys(eventKit()))
        run(() =>
          normalizeEventKitEvent({ ...eventKit({ isAllDay: allDay, isRecurring: true }), [k]: value }),
        );
    if (provider === 'ics')
      for (const k of keys(ics()))
        run(() =>
          normalizeIcsEvent(
            { ...ics(allDay ? { start: '2026-11-24', end: '2026-11-25' } : {}), [k]: value },
            'c',
          ),
        );
  }
});

test('EventKit: a title that the helper cut says so, and nothing but true does', () => {
  expect(normalizeEventKitEvent(eventKit({ titleCut: true })).titleCut).toBe(true);
  expect(normalizeEventKitEvent(eventKit({ title: '', titleCut: true })).titleCut).toBe(true);
  for (const titleCut of [undefined, null, false, 'true', 1, {}, [true]])
    expect(normalizeEventKitEvent({ ...eventKit(), titleCut })).not.toHaveProperty('titleCut');
  // Nobody else gives it.
  expect(normalizeGraphEvent({ ...graph(), titleCut: true })).not.toHaveProperty('titleCut');
});

test('EventKit: an organizer that cannot be read makes the list unknown, as a guest does', () => {
  const guests = [{ name: 'Rui Lima', email: 'rui@example.com' }];
  const known = (organizer: unknown, attendees: unknown = guests) =>
    normalizeEventKitEvent({ ...eventKit(), organizer, attendees }).attendeesKnown;
  expect(known({})).toBe(false);
  expect(known({ name: ' ' })).toBe(false);
  expect(known(undefined, [...guests, {}])).toBe(false);
  for (const organizer of [undefined, null, { name: 'Ana Souza' }, { email: 'ana@example.com' }])
    expect(known(organizer)).toBe(true);
  expect(known({ name: 'Ana Souza' }, null)).toBe(false);
});

// The keep side of the scrubber, written out in full: every property, parameter, key and value that may stay
// appears here once. Both sides are literal, so dropping any of them from the scrubber fails a test.
import { expect, test } from 'vitest';
import { scrubIcs, scrubJson } from '../../../scripts/scrub-fixture.ts';

// Each row is a captured line and the line the scrubber must write for it.
const ICS: [string, string | undefined][] = [
  ['BEGIN:VCALENDAR', 'BEGIN:VCALENDAR'],
  ['PRODID:-//Google Inc//Google Calendar 70.9054//EN', undefined],
  ['VERSION:2.0', 'VERSION:2.0'],
  ['CALSCALE:GREGORIAN', 'CALSCALE:GREGORIAN'],
  ['METHOD:PUBLISH', 'METHOD:PUBLISH'],
  ['X-WR-CALNAME:Ana Souza', undefined],
  ['X-WR-TIMEZONE:America/Sao_Paulo', 'X-WR-TIMEZONE:America/Sao_Paulo'],
  ['BEGIN:VTIMEZONE', 'BEGIN:VTIMEZONE'],
  ['TZID:W. Europe Standard Time', 'TZID:W. Europe Standard Time'],
  ['BEGIN:STANDARD', 'BEGIN:STANDARD'],
  ['DTSTART:16010101T030000', 'DTSTART:16010101T030000'],
  ['TZOFFSETFROM:+0200', 'TZOFFSETFROM:+0200'],
  ['TZOFFSETTO:+0100', 'TZOFFSETTO:+0100'],
  [
    'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10',
    'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10',
  ],
  ['END:STANDARD', 'END:STANDARD'],
  ['BEGIN:DAYLIGHT', 'BEGIN:DAYLIGHT'],
  ['END:DAYLIGHT', 'END:DAYLIGHT'],
  ['END:VTIMEZONE', 'END:VTIMEZONE'],
  ['BEGIN:VEVENT', 'BEGIN:VEVENT'],
  ['UID:040000008200E00074C5@realcompany.com', 'UID:uid-1@example.com'],
  ['DTSTAMP:20261120T101112Z', 'DTSTAMP:20261120T101112Z'],
  [
    'DTSTART;TZID=W. Europe Standard Time:20261124T150000',
    'DTSTART;TZID=W. Europe Standard Time:20261124T150000',
  ],
  ['DTEND;TZID="Ana, Home":20261124T153000', 'DTEND;TZID=Zone 1:20261124T153000'],
  ['DURATION:PT30M', 'DURATION:PT30M'],
  ['RRULE:FREQ=WEEKLY;COUNT=10;WKST=SU;BYDAY=TU,TH', 'RRULE:FREQ=WEEKLY;COUNT=10;WKST=SU;BYDAY=TU,TH'],
  [
    'EXDATE;TZID=America/Sao_Paulo:20261201T150000,20261208T150000',
    'EXDATE;TZID=America/Sao_Paulo:20261201T150000,20261208T150000',
  ],
  ['RDATE;VALUE=DATE:20261225,20261226', 'RDATE;VALUE=DATE:20261225,20261226'],
  ['RDATE;VALUE=PERIOD:20261227T100000Z/PT1H', 'RDATE;VALUE=PERIOD:20261227T100000Z/PT1H'],
  [
    'RECURRENCE-ID;TZID=America/Sao_Paulo;VALUE=DATE-TIME;RANGE=THISANDFUTURE:20261215T150000',
    'RECURRENCE-ID;TZID=America/Sao_Paulo;VALUE=DATE-TIME;RANGE=THISANDFUTURE:20261215T150000',
  ],
  [
    'ORGANIZER;CN="Souza, Ana";SENT-BY="mailto:bob@realcompany.com":mailto:ana@realcompany.com',
    'ORGANIZER;CN=Person 1:mailto:person1@example.com',
  ],
  [
    'ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Bob Lee;X-NUM-GUESTS=0:mailto:bob@vendor.io',
    'ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Person 2:mailto:person2@example.com',
  ],
  ['SUMMARY;LANGUAGE=pt-BR:Merger with RealCompany', 'SUMMARY:Text 1'],
  ['DESCRIPTION:Dial +55 11 99999-0000\\nBring Ana', 'DESCRIPTION:Text 2'],
  ['LOCATION:Room 4\\, HQ', 'LOCATION:Text 3'],
  ['URL:https://realcompany.zoom.us/j/987654321?pwd=abc', 'URL:https://zoom.us/j/SCRUBBED1'],
  [
    'X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij',
    'X-GOOGLE-CONFERENCE:https://meet.google.com/SCRUBBED2',
  ],
  [
    'X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.microsoft.com/l/meetup-join/19%3ameeting_Zm9v/0',
    'X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.microsoft.com/l/meetup-join/SCRUBBED3',
  ],
  ['CLASS:PUBLIC', 'CLASS:PUBLIC'],
  ['PRIORITY:5', 'PRIORITY:5'],
  ['SEQUENCE:2', 'SEQUENCE:2'],
  ['STATUS:CONFIRMED', 'STATUS:CONFIRMED'],
  ['TRANSP:OPAQUE', 'TRANSP:OPAQUE'],
  ['CREATED:20261101T000000Z', 'CREATED:20261101T000000Z'],
  ['LAST-MODIFIED:20261119T090000Z', 'LAST-MODIFIED:20261119T090000Z'],
  ['X-MICROSOFT-CDO-ALLDAYEVENT:FALSE', 'X-MICROSOFT-CDO-ALLDAYEVENT:FALSE'],
  ['X-MICROSOFT-CDO-BUSYSTATUS:BUSY', 'X-MICROSOFT-CDO-BUSYSTATUS:BUSY'],
  ['BEGIN:VALARM', 'BEGIN:VALARM'],
  ['TRIGGER:-PT15M', undefined],
  ['END:VALARM', 'END:VALARM'],
  ['END:VEVENT', 'END:VEVENT'],
  ['END:VCALENDAR', 'END:VCALENDAR'],
];

const lines = (rows: (string | undefined)[]) =>
  rows
    .filter((r) => r !== undefined)
    .map((r) => `${r}\r\n`)
    .join('');

test('a full Google and Outlook calendar keeps exactly these lines', () => {
  expect(scrubIcs(lines(ICS.map(([raw]) => raw)))).toBe(lines(ICS.map(([, kept]) => kept)));
});

// The remaining values of a property or parameter, one by one.
test.each([
  ...['VERSION:1.0', 'VERSION:2.0'],
  ...'PUBLISH REQUEST REPLY ADD CANCEL REFRESH COUNTER DECLINECOUNTER'.split(' ').map((v) => `METHOD:${v}`),
  ...'TENTATIVE CONFIRMED CANCELLED'.split(' ').map((v) => `STATUS:${v}`),
  ...'OPAQUE TRANSPARENT'.split(' ').map((v) => `TRANSP:${v}`),
  ...'PUBLIC PRIVATE CONFIDENTIAL'.split(' ').map((v) => `CLASS:${v}`),
  ...'TRUE FALSE'.split(' ').map((v) => `X-MICROSOFT-CDO-ALLDAYEVENT:${v}`),
  ...'FREE TENTATIVE BUSY OOF WORKINGELSEWHERE'.split(' ').map((v) => `X-MICROSOFT-CDO-BUSYSTATUS:${v}`),
  ...'SECONDLY MINUTELY HOURLY DAILY WEEKLY MONTHLY YEARLY'.split(' ').map((v) => `RRULE:FREQ=${v}`),
  ...'SU MO TU WE TH FR SA'
    .split(' ')
    .flatMap((v) => [`RRULE:BYDAY=${v}`, `RRULE:BYDAY=-1${v}`, `RRULE:WKST=${v}`]),
  ...'SECOND MINUTE HOUR MONTHDAY YEARDAY WEEKNO MONTH SETPOS'.split(' ').map((v) => `RRULE:BY${v}=1,2`),
  ...['RRULE:COUNT=3', 'RRULE:INTERVAL=2', 'RRULE:UNTIL=20261231T235959Z', 'RRULE:UNTIL=20261231'],
  ...'DATE DATE-TIME PERIOD'.split(' ').map((v) => `RDATE;VALUE=${v}:20261124`),
  ...['RDATE:20261124T100000Z/20261124T110000Z', 'RDATE:20261124T100000Z/PT1H'],
  ...[
    'DURATION:P1W',
    'DURATION:P1D',
    'DURATION:PT1H',
    'DURATION:PT1M',
    'DURATION:PT1S',
    'DURATION:-P1DT2H3M4S',
  ],
  ...['TZOFFSETFROM:-0300', 'TZOFFSETTO:+1400', 'TZOFFSETTO:+053000', 'DTSTART;VALUE=DATE:20261124'],
])('%s stays as it is', (line) => {
  expect(scrubIcs(`${line}\r\n`)).toBe(`${line}\r\n`);
});

test.each([
  ...'NEEDS-ACTION ACCEPTED DECLINED TENTATIVE DELEGATED'.split(' ').map((v) => `PARTSTAT=${v}`),
  ...'CHAIR REQ-PARTICIPANT OPT-PARTICIPANT NON-PARTICIPANT'.split(' ').map((v) => `ROLE=${v}`),
  ...'INDIVIDUAL GROUP RESOURCE ROOM UNKNOWN'.split(' ').map((v) => `CUTYPE=${v}`),
  ...'TRUE FALSE'.split(' ').map((v) => `RSVP=${v}`),
])('an attendee keeps %s', (param) => {
  const line = `ATTENDEE;${param};CN=Person 1:mailto:person1@example.com\r\n`;
  expect(scrubIcs(line)).toBe(line);
});

// One Graph page with a full event, the same way: [captured, kept] for every key.
test('a full Graph capture keeps exactly these keys and values', () => {
  const captured = {
    '@odata.context': 'https://graph.microsoft.com/v1.0/$metadata#users',
    '@odata.count': 7,
    '@odata.nextLink': 'https://graph.microsoft.com/v1.0/next',
    '@odata.deltaLink': 'https://graph.microsoft.com/v1.0/delta',
    value: [
      {
        '@odata.type': '#microsoft.graph.event',
        '@odata.etag': 'W/"abc"',
        '@removed': { reason: 'deleted' },
        id: 'AAMk1',
        changeKey: 'ck1',
        iCalUId: '0400',
        uid: '0401',
        seriesMasterId: 'AAMk2',
        occurrenceId: 'OID.1',
        transactionId: 'tx1',
        createdDateTime: '2026-11-01T10:00:00.1234567Z',
        lastModifiedDateTime: '2026-11-02T10:00:00Z',
        originalStart: '2026-11-24T18:00:00Z',
        originalStartTimeZone: 'E. South America Standard Time',
        originalEndTimeZone: 'W. Europe Standard Time',
        categories: ['RealCompany'],
        subject: 'Merger with RealCompany',
        bodyPreview: 'Hi Ana',
        body: { contentType: 'html', content: '<p>Hi Ana</p>' },
        importance: 'high',
        sensitivity: 'private',
        showAs: 'oof',
        type: 'occurrence',
        webLink: 'https://outlook.office365.com/owa/?itemid=1',
        onlineMeetingProvider: 'teamsForBusiness',
        onlineMeetingUrl: 'https://realcompany.zoom.us/j/1',
        isAllDay: false,
        isCancelled: true,
        isOrganizer: true,
        isOnlineMeeting: true,
        isReminderOn: true,
        isDraft: true,
        hasAttachments: true,
        responseRequested: true,
        allowNewTimeProposals: true,
        hideAttendees: true,
        reminderMinutesBeforeStart: 15,
        responseStatus: { response: 'tentativelyAccepted', time: '2026-11-03T10:00:00Z' },
        start: { dateTime: '2026-11-24T15:00:00.0000000', timeZone: 'UTC' },
        end: { dateTime: '2026-11-24T15:30:00.0000000', timeZone: 'Ana Home' },
        location: {
          displayName: 'Room 4',
          locationType: 'conferenceRoom',
          uniqueId: 'room4',
          uniqueIdType: 'private',
          locationUri: 'https://realcompany.com/room4',
          coordinates: { latitude: -23.56141, longitude: -46.65588 },
          address: {
            street: 'Av. Paulista 1',
            city: 'Campinas',
            state: 'SP',
            countryOrRegion: 'Brazil',
            postalCode: '13000-000',
          },
        },
        locations: [],
        recurrence: {
          pattern: {
            type: 'relativeMonthly',
            interval: 2,
            month: 11,
            dayOfMonth: 24,
            daysOfWeek: ['tuesday', 'thursday'],
            firstDayOfWeek: 'sunday',
            index: 'last',
          },
          range: {
            type: 'numbered',
            startDate: '2026-11-24',
            endDate: '2027-11-24',
            recurrenceTimeZone: 'America/Sao_Paulo',
            numberOfOccurrences: 10,
          },
        },
        cancelledOccurrences: ['OID.2'],
        exceptionOccurrences: ['OID.3'],
        organizer: { emailAddress: { name: 'Ana Souza', address: 'ana@realcompany.com' } },
        attendees: [
          {
            type: 'optional',
            emailAddress: { name: 'Bob Lee', address: 'bob@vendor.io' },
            proposedNewTime: null,
          },
        ],
        onlineMeeting: {
          joinUrl: 'https://teams.microsoft.com/l/meetup-join/19:meeting_Zm9v@thread.v2/0',
          conferenceId: '987654321',
          tollNumber: '+55 11 99999-0000',
          tollFreeNumbers: ['+55 800 000'],
          quickDial: '+55 11,,9#',
          phones: [{ type: 'business', number: '+55 11 99999-0001' }],
        },
        attachments: [],
      },
    ],
  };
  expect(scrubJson(captured)).toEqual({
    '@odata.context': 'Text 1',
    '@odata.count': 0,
    '@odata.nextLink': 'Text 2',
    '@odata.deltaLink': 'Text 3',
    value: [
      {
        '@odata.type': 'Text 4',
        '@odata.etag': 'id-1',
        '@removed': { reason: 'deleted' },
        id: 'id-2',
        changeKey: 'id-3',
        iCalUId: 'id-4',
        uid: 'id-5',
        seriesMasterId: 'id-6',
        occurrenceId: 'id-7',
        transactionId: 'id-8',
        createdDateTime: '2026-11-01T10:00:00.0000000Z',
        lastModifiedDateTime: '2026-11-02T10:00:00Z',
        originalStart: '2026-11-24T18:00:00Z',
        originalStartTimeZone: 'E. South America Standard Time',
        originalEndTimeZone: 'W. Europe Standard Time',
        categories: ['Text 5'],
        subject: 'Text 6',
        bodyPreview: 'Text 7',
        body: { contentType: 'html', content: 'Text 8' },
        importance: 'high',
        sensitivity: 'private',
        showAs: 'oof',
        type: 'occurrence',
        webLink: 'Text 9',
        onlineMeetingProvider: 'teamsForBusiness',
        onlineMeetingUrl: 'https://zoom.us/j/SCRUBBED1',
        isAllDay: false,
        isCancelled: true,
        isOrganizer: true,
        isOnlineMeeting: true,
        isReminderOn: true,
        isDraft: true,
        hasAttachments: true,
        responseRequested: true,
        allowNewTimeProposals: true,
        hideAttendees: true,
        reminderMinutesBeforeStart: 15,
        responseStatus: { response: 'tentativelyAccepted', time: '2026-11-03T10:00:00Z' },
        start: { dateTime: '2026-11-24T15:00:00.0000000', timeZone: 'UTC' },
        end: { dateTime: '2026-11-24T15:30:00.0000000', timeZone: 'Zone 1' },
        location: {
          displayName: 'Text 10',
          locationType: 'conferenceRoom',
          uniqueId: 'id-9',
          uniqueIdType: 'private',
          locationUri: 'Text 11',
          coordinates: { latitude: 0, longitude: 0 },
          address: {
            street: 'Text 12',
            city: 'Text 13',
            state: 'Text 14',
            countryOrRegion: 'Text 15',
            postalCode: 'Text 16',
          },
        },
        locations: [],
        recurrence: {
          pattern: {
            type: 'relativeMonthly',
            interval: 2,
            month: 11,
            dayOfMonth: 24,
            daysOfWeek: ['tuesday', 'thursday'],
            firstDayOfWeek: 'sunday',
            index: 'last',
          },
          range: {
            type: 'numbered',
            startDate: '2026-11-24',
            endDate: '2027-11-24',
            recurrenceTimeZone: 'America/Sao_Paulo',
            numberOfOccurrences: 10,
          },
        },
        cancelledOccurrences: ['id-10'],
        exceptionOccurrences: ['id-11'],
        organizer: { emailAddress: { name: 'Person 1', address: 'person1@example.com' } },
        attendees: [
          {
            type: 'optional',
            emailAddress: { name: 'Person 2', address: 'person2@example.com' },
            proposedNewTime: null,
          },
        ],
        onlineMeeting: {
          joinUrl: 'https://teams.microsoft.com/l/meetup-join/SCRUBBED2',
          conferenceId: 'Text 17',
          tollNumber: 'Text 18',
          tollFreeNumbers: ['Text 19'],
          quickDial: 'Text 20',
          phones: [{ type: 'business', number: 'Text 21' }],
        },
        attachments: [],
      },
    ],
  });
});

test('keys from calendars, the EventKit helper and our own events stay too', () => {
  expect(
    scrubJson({
      calendars: [{ calendar: { name: 'Ana', calendarId: 'c1' } }],
      events: [{ event: { eventIdentifier: 'e1', seriesId: 's1', title: 'Merger', notes: 'Hi', url: 'x' } }],
      status: 'confirmed',
      availability: 'busy',
      participantStatus: 'pending',
      myResponse: 'organizer',
      hasAlarms: true,
      isDetached: true,
      isCurrentUser: true,
      date: '2026-11-24',
      start: '2026-11-24T15:00:00Z',
      end: '2026-11-24T15:30:00Z',
      occurrenceDate: '2026-11-24T15:00:00-03:00',
      creationDate: '2026-11-01T10:00:00Z',
      lastModifiedDate: '2026-11-02T10:00:00Z',
      startTimeZone: 'America/Sao_Paulo',
      endTimeZone: 'Europe/Berlin',
      organizer: { name: 'Ana Souza', email: 'ana@realcompany.com' },
      attendees: [{ name: 'Room 4', email: null }],
    }),
  ).toEqual({
    calendars: [{ calendar: { name: 'Text 1', calendarId: 'id-1' } }],
    events: [
      {
        event: { eventIdentifier: 'id-2', seriesId: 'id-3', title: 'Text 2', notes: 'Text 3', url: 'Text 4' },
      },
    ],
    status: 'confirmed',
    availability: 'busy',
    participantStatus: 'pending',
    myResponse: 'organizer',
    hasAlarms: true,
    isDetached: true,
    isCurrentUser: true,
    date: '2026-11-24',
    start: '2026-11-24T15:00:00Z',
    end: '2026-11-24T15:30:00Z',
    occurrenceDate: '2026-11-24T15:00:00-03:00',
    creationDate: '2026-11-01T10:00:00Z',
    lastModifiedDate: '2026-11-02T10:00:00Z',
    startTimeZone: 'America/Sao_Paulo',
    endTimeZone: 'Europe/Berlin',
    organizer: { name: 'Person 1', email: 'person1@example.com' },
    attendees: [{ name: 'Text 5', email: null }],
  });
});

test.each([
  [
    'type',
    'singleInstance occurrence exception seriesMaster required optional resource daily weekly absoluteMonthly relativeMonthly absoluteYearly relativeYearly endDate noEnd numbered home business mobile other',
  ],
  ['response', 'none organizer tentativelyAccepted accepted declined notResponded'],
  ['myResponse', 'accepted declined tentative none organizer unknown'],
  ['status', 'none confirmed tentative canceled cancelled'],
  ['showAs', 'free tentative busy oof workingElsewhere unknown'],
  ['availability', 'notSupported busy free tentative unavailable'],
  ['participantStatus', 'unknown pending accepted declined tentative delegated completed inProcess'],
  ['sensitivity', 'normal personal private confidential'],
  ['importance', 'low normal high'],
  ['contentType', 'text html'],
  ['onlineMeetingProvider', 'unknown teamsForBusiness skypeForBusiness skypeForConsumer'],
  [
    'locationType',
    'default conferenceRoom homeAddress businessAddress geoCoordinates streetAddress hotel restaurant localBusiness postalAddress',
  ],
  ['uniqueIdType', 'unknown locationStore directory private bing'],
  ['daysOfWeek', 'sunday monday tuesday wednesday thursday friday saturday'],
  ['firstDayOfWeek', 'sunday monday tuesday wednesday thursday friday saturday'],
  ['index', 'first second third fourth last'],
  ['reason', 'deleted changed'],
])('every allowed value of %s stays', (key, values) => {
  const all = { [key]: values.split(' ') };
  expect(scrubJson(all)).toEqual(all);
});

test.each([
  ['reminderMinutesBeforeStart', 40320],
  ['interval', 999],
  ['numberOfOccurrences', 999],
  ['dayOfMonth', 31],
  ['month', 12],
])('%s keeps numbers up to %i', (key, max) => {
  expect(scrubJson({ [key]: max })).toEqual({ [key]: max });
  expect(scrubJson({ [key]: max + 1 })).toEqual({ [key]: 0 });
});

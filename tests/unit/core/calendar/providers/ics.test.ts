import { afterEach, describe, expect, test, vi } from 'vitest';
import { localToIso } from '../../../../../src/core/calendar/zone.ts';
import { event, feed, ids, list, provider, starts } from './feeds.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

// As Outlook on the web publishes a calendar: Windows zone names, and their rules written out.
const OUTLOOK_SAO_PAULO = [
  'BEGIN:VTIMEZONE',
  'TZID:E. South America Standard Time',
  'BEGIN:STANDARD',
  'DTSTART:16010101T000000',
  'TZOFFSETFROM:-0300',
  'TZOFFSETTO:-0300',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:16010101T000000',
  'TZOFFSETFROM:-0300',
  'TZOFFSETTO:-0300',
  'END:DAYLIGHT',
  'END:VTIMEZONE',
];

/** The rules of a zone under any name, as Outlook writes them. */
function customZone(
  name: string,
  standard: { to: string; month: number; day: string; time?: string },
  daylight: { to: string; month: number; day: string; time?: string },
): string[] {
  const block = (kind: string, rule: typeof standard, from: string) => [
    `BEGIN:${kind}`,
    `DTSTART:16010101T${rule.time ?? '020000'}`,
    `TZOFFSETFROM:${from}`,
    `TZOFFSETTO:${rule.to}`,
    `RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=${rule.day};BYMONTH=${rule.month}`,
    `END:${kind}`,
  ];
  return [
    'BEGIN:VTIMEZONE',
    `TZID:${name}`,
    ...block('STANDARD', standard, daylight.to),
    ...block('DAYLIGHT', daylight, standard.to),
    'END:VTIMEZONE',
  ];
}

describe('series', () => {
  test('expands a weekly series inside the window', async () => {
    const text = feed(
      event(
        'DTSTART;TZID=America/Sao_Paulo:20200107T100000',
        'DTEND;TZID=America/Sao_Paulo:20200107T103000',
        'RRULE:FREQ=WEEKLY;BYDAY=TU',
      ),
    );
    const found = await list(text, '2026-11-20', 14);
    expect(starts(found)).toEqual(['2026-11-24T10:00:00-03:00', '2026-12-01T10:00:00-03:00']);
    expect(found[0]).toMatchObject({
      id: 'weekly@example.com:2026-11-24T13:00:00Z',
      seriesId: 'weekly@example.com',
      providerId: 'ics',
      title: 'Weekly',
      end: '2026-11-24T10:30:00-03:00',
      isAllDay: false,
      status: 'confirmed',
    });
  });

  // Review Focus 3
  test('skips a cancelled instance and moves a rescheduled one', async () => {
    const text = feed(
      OUTLOOK_SAO_PAULO,
      event(
        'DTSTART;TZID=E. South America Standard Time:20261103T100000',
        'DTEND;TZID=E. South America Standard Time:20261103T110000',
        'RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=TU;WKST=SU',
        'EXDATE;TZID=E. South America Standard Time:20261110T100000',
        'SEQUENCE:1',
      ),
      event(
        'RECURRENCE-ID;TZID=E. South America Standard Time:20261117T100000',
        'DTSTART;TZID=E. South America Standard Time:20261118T153000',
        'DTEND;TZID=E. South America Standard Time:20261118T160000',
        'SUMMARY;LANGUAGE=en-us:Moved',
        'SEQUENCE:2',
      ),
      event(
        'RECURRENCE-ID;TZID=E. South America Standard Time:20261124T100000',
        'DTSTART;TZID=E. South America Standard Time:20261124T100000',
        'STATUS:CANCELLED',
        'SEQUENCE:2',
      ),
    );
    const found = await list(text, '2026-11-01', 32);
    expect(found.map((e) => [e.title, e.start, e.end])).toEqual([
      ['Weekly', '2026-11-03T10:00:00-03:00', '2026-11-03T11:00:00-03:00'],
      ['Moved', '2026-11-18T15:30:00-03:00', '2026-11-18T16:00:00-03:00'],
      ['Weekly', '2026-12-01T10:00:00-03:00', '2026-12-01T11:00:00-03:00'],
    ]);
    // The moved one keeps the id of the occurrence it replaces.
    expect(found[1]?.id).toBe('weekly@example.com:2026-11-17T13:00:00Z');
  });

  const weeklyInUtc = [
    'DTSTART;TZID=America/Sao_Paulo:20261103T100000',
    'DTEND;TZID=America/Sao_Paulo:20261103T110000',
    'RRULE:FREQ=WEEKLY;BYDAY=TU',
  ];

  test('an override moves an occurrence into the window or out of it', async () => {
    const moved = (original: string, to: string) =>
      event(`RECURRENCE-ID:${original}`, `DTSTART:${to}`, `DTEND:${to.slice(0, 9)}235900Z`);
    const into = feed(event(...weeklyInUtc), moved('20261215T130000Z', '20261125T180000Z'));
    expect(ids(await list(into, '2026-11-24', 2))).toEqual([
      'weekly@example.com:2026-11-24T13:00:00Z',
      'weekly@example.com:2026-12-15T13:00:00Z',
    ]);
    const out = feed(event(...weeklyInUtc), moved('20261124T130000Z', '20261220T180000Z'));
    expect(await list(out, '2026-11-24', 2)).toEqual([]);
    const past = feed(event(...weeklyInUtc), moved('20261103T130000Z', '20261125T180000Z'));
    expect(ids(await list(past, '2026-11-24', 2))).toEqual([
      'weekly@example.com:2026-11-24T13:00:00Z',
      'weekly@example.com:2026-11-03T13:00:00Z',
    ]);
  });

  test('the newest revision of an override wins, in any order', async () => {
    const text = feed(
      event(
        'RECURRENCE-ID:20261124T130000Z',
        'DTSTART:20261124T200000Z',
        'DTEND:20261124T210000Z',
        'SEQUENCE:3',
        'SUMMARY:Newest',
      ),
      event(...weeklyInUtc),
      event(
        'RECURRENCE-ID:20261124T130000Z',
        'DTSTART:20261124T170000Z',
        'DTEND:20261124T180000Z',
        'SEQUENCE:2',
        'SUMMARY:Older',
      ),
    );
    const warn = vi.spyOn(console, 'warn');
    expect((await list(text, '2026-11-24', 1)).map((e) => [e.title, e.start])).toEqual([
      ['Newest', '2026-11-24T20:00:00+00:00'],
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  test('overrides without their series still show, a cancelled one does not', async () => {
    const text = feed(
      event(
        'RECURRENCE-ID;TZID=Europe/Berlin:20261124T000000',
        'DTSTART;TZID=Europe/Berlin:20261124T150000',
        'DTEND;TZID=Europe/Berlin:20261124T160000',
      ),
      event('RECURRENCE-ID:20261125T130000Z', 'DTSTART:20261125T130000Z', 'DTEND:20261125T140000Z'),
      event('RECURRENCE-ID:20261126T130000Z', 'DTSTART:20261126T130000Z', 'STATUS:CANCELLED'),
    );
    expect(ids(await list(text, '2026-11-23', 5))).toEqual([
      'weekly@example.com:2026-11-24T00:00',
      'weekly@example.com:2026-11-25T13:00:00Z',
    ]);
  });

  test('a cancelled event that is not an occurrence is kept as cancelled', async () => {
    const text = feed(event('DTSTART:20261124T130000Z', 'DTEND:20261124T140000Z', 'STATUS:CANCELLED'));
    expect((await list(text, '2026-11-24', 1)).map((e) => e.status)).toEqual(['cancelled']);
  });

  test('THISANDFUTURE changes only the occurrence it names', async () => {
    const text = feed(
      event(...weeklyInUtc),
      event(
        'RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=America/Sao_Paulo:20261117T100000',
        'DTSTART;TZID=America/Sao_Paulo:20261117T150000',
        'DTEND;TZID=America/Sao_Paulo:20261117T160000',
      ),
    );
    expect(starts(await list(text, '2026-11-15', 14))).toEqual([
      '2026-11-17T15:00:00-03:00',
      '2026-11-24T10:00:00-03:00',
    ]);
  });

  test('a recurring original start at local midnight is written in the zone of the series', async () => {
    const text = feed(
      event(
        'DTSTART;TZID=Europe/Berlin:20261103T000000',
        'DTEND;TZID=Europe/Berlin:20261103T010000',
        'RRULE:FREQ=WEEKLY',
      ),
      // Google names the occurrence in UTC. It is the same midnight.
      event('RECURRENCE-ID:20261123T230000Z', 'DTSTART:20261124T150000Z', 'DTEND:20261124T160000Z'),
    );
    expect(ids(await list(text, '2026-11-15', 14))).toEqual([
      'weekly@example.com:2026-11-17T00:00',
      'weekly@example.com:2026-11-24T00:00',
    ]);
  });

  test('a series can start on a daylight-saving change', async () => {
    const text = feed(
      event(
        'DTSTART;TZID=America/New_York:20261030T090000',
        'DTEND;TZID=America/New_York:20261030T093000',
        'RRULE:FREQ=DAILY;COUNT=5',
      ),
    );
    expect(starts(await list(text, '2026-10-29', 10))).toHaveLength(5);
  });

  test('RDATE adds occurrences, and EXDATE and overrides apply to them', async () => {
    const text = feed(
      event(
        'DTSTART;TZID=America/Sao_Paulo:20261103T100000',
        'DTEND;TZID=America/Sao_Paulo:20261103T104500',
        'RRULE:FREQ=WEEKLY;COUNT=2',
        'RDATE;TZID=America/Sao_Paulo:20261120T090000,20261121T090000',
        'RDATE:20261122T120000Z,20261110T130000Z',
        'EXDATE;TZID=America/Sao_Paulo:20261121T090000',
      ),
      event(
        'RECURRENCE-ID;TZID=America/Sao_Paulo:20261122T090000',
        'DTSTART;TZID=America/Sao_Paulo:20261122T180000',
        'DTEND;TZID=America/Sao_Paulo:20261122T190000',
      ),
    );
    expect((await list(text, '2026-11-01', 30)).map((e) => [e.id.slice(19), e.start, e.end])).toEqual([
      ['2026-11-03T13:00:00Z', '2026-11-03T10:00:00-03:00', '2026-11-03T10:45:00-03:00'],
      ['2026-11-10T13:00:00Z', '2026-11-10T10:00:00-03:00', '2026-11-10T10:45:00-03:00'],
      ['2026-11-20T12:00:00Z', '2026-11-20T09:00:00-03:00', '2026-11-20T09:45:00-03:00'],
      ['2026-11-22T12:00:00Z', '2026-11-22T18:00:00-03:00', '2026-11-22T19:00:00-03:00'],
    ]);
  });

  test('a series of RDATE values only, timed or all-day', async () => {
    const timed = feed(
      event(
        'DTSTART;TZID=America/Sao_Paulo:20261123T100000',
        'DURATION:PT30M',
        'RDATE;TZID=America/Sao_Paulo;VALUE=PERIOD:20261125T100000/PT30M',
      ),
      event('RECURRENCE-ID:20261123T130000Z', 'DTSTART:20261124T180000Z', 'DTEND:20261124T190000Z'),
    );
    expect((await list(timed, '2026-11-20', 10)).map((e) => [e.start, e.end])).toEqual([
      ['2026-11-24T18:00:00+00:00', '2026-11-24T19:00:00+00:00'],
      ['2026-11-25T10:00:00-03:00', '2026-11-25T10:30:00-03:00'],
    ]);
    const allDay = feed(
      event('DTSTART;VALUE=DATE:20261123', 'DTEND;VALUE=DATE:20261125', 'RDATE;VALUE=DATE:20261130'),
    );
    expect((await list(allDay, '2026-11-20', 14)).map((e) => [e.id.slice(19), e.end.slice(0, 10)])).toEqual([
      ['2026-11-23', '2026-11-25'],
      ['2026-11-30', '2026-12-02'],
    ]);
  });

  test.each([
    ['UTC', 'UNTIL=20261125T130000Z'],
    ['local', 'UNTIL=20261125T100000'],
    ['a date', 'UNTIL=20261125'],
  ])('UNTIL in %s form includes the last occurrence', async (_, until) => {
    const text = feed(
      event(
        'DTSTART;TZID=America/Sao_Paulo:20261120T100000',
        'DTEND;TZID=America/Sao_Paulo:20261120T103000',
        `RRULE:FREQ=DAILY;${until}`,
      ),
    );
    expect(starts(await list(text, '2026-11-23', 10))).toEqual([
      '2026-11-23T10:00:00-03:00',
      '2026-11-24T10:00:00-03:00',
      '2026-11-25T10:00:00-03:00',
    ]);
  });

  test('an evening UNTIL given as a date counts in the zone of the series', async () => {
    const text = feed(
      event(
        'DTSTART;TZID=America/Sao_Paulo:20261120T220000',
        'DTEND;TZID=America/Sao_Paulo:20261120T223000',
        'RRULE:FREQ=DAILY;UNTIL=20261125',
      ),
    );
    // 22:00 on the 25th is already the 26th in UTC.
    expect(starts(await list(text, '2026-11-25', 10))).toEqual([
      '2026-11-24T22:00:00-03:00',
      '2026-11-25T22:00:00-03:00',
    ]);
  });

  test('COUNT ends a series, counting occurrences before the window and excluded ones', async () => {
    const text = feed(
      event(
        'DTSTART;TZID=America/Sao_Paulo:20261102T100000',
        'DTEND;TZID=America/Sao_Paulo:20261102T103000',
        'RRULE:FREQ=WEEKLY;COUNT=5;BYDAY=MO,WE',
        'EXDATE;TZID=America/Sao_Paulo:20261104T100000',
      ),
    );
    expect(starts(await list(text, '2026-11-08', 30))).toEqual([
      '2026-11-09T10:00:00-03:00',
      '2026-11-11T10:00:00-03:00',
      '2026-11-16T10:00:00-03:00',
    ]);
  });

  test('a monthly series on the last Friday, every third month, and far from its start', async () => {
    const text = feed(
      event(
        'DTSTART;TZID=America/Sao_Paulo:20200228T100000',
        'DTEND;TZID=America/Sao_Paulo:20200228T110000',
        'RRULE:FREQ=MONTHLY;INTERVAL=3;BYDAY=-1FR',
      ),
    );
    expect(starts(await list(text, '2026-10-01', 70))).toEqual(['2026-11-27T10:00:00-03:00']);
  });

  test('an occurrence that began before the window and runs into it is listed', async () => {
    const text = feed(
      event('DTSTART:20261123T200000Z', 'DTEND:20261124T013000Z', 'RRULE:FREQ=WEEKLY'),
      event('UID:long@example.com', 'DTSTART:20261101T120000Z', 'DTEND:20261130T120000Z'),
      event('UID:over@example.com', 'DTSTART:20261123T200000Z', 'DTEND:20261124T000000Z'),
      event('UID:late@example.com', 'DTSTART:20261125T000000Z', 'DTEND:20261125T010000Z'),
      event('UID:point@example.com', 'DTSTART:20261124T000000Z'),
    );
    expect(ids(await list(text, '2026-11-24', 1))).toEqual([
      'long@example.com:2026-11-01T12:00:00Z',
      'weekly@example.com:2026-11-23T20:00:00Z',
      'point@example.com:2026-11-24T00:00:00Z',
    ]);
  });
});

describe('all-day', () => {
  const holiday = ['DTSTART;VALUE=DATE:20261124', 'DTEND;VALUE=DATE:20261125', 'SUMMARY:Holiday'];

  test.each([
    ['America/Sao_Paulo', '-03:00'],
    ['America/Los_Angeles', '-08:00'],
    ['UTC', 'Z'],
    ['Pacific/Kiritimati', '+14:00'],
  ])('an all-day event never shows on the previous evening (%s)', async (timeZone, offset) => {
    const midnight = Date.parse(`2026-11-24T00:00:00${offset}`);
    const { ics } = provider([feed(event(...holiday))], { timeZone });
    const at = (from: number, to: number) =>
      ics.listEvents(new Date(midnight + from * 3_600_000), new Date(midnight + to * 3_600_000));
    expect(await at(-24, 0)).toEqual([]);
    expect(await at(24, 48)).toEqual([]);
    expect(await at(-1, 1)).toHaveLength(1);
    expect(await at(0, 24)).toMatchObject([
      {
        id: 'weekly@example.com:2026-11-24',
        isAllDay: true,
        start: '2026-11-24T00:00:00+00:00',
        end: '2026-11-25T00:00:00+00:00',
      },
    ]);
  });

  test.each(['America/Los_Angeles', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'])(
    'a daily all-day series covers each day once for an owner in %s',
    async (timeZone) => {
      const text = feed(
        event('DTSTART;VALUE=DATE:20261101', 'DTEND;VALUE=DATE:20261102', 'RRULE:FREQ=DAILY'),
      );
      const { ics } = provider([text], { timeZone });
      const at = (date: string) => new Date(localToIso(`${date}T00:00:00`, timeZone));
      const found = await ics.listEvents(at('2026-11-24'), at('2026-11-26'));
      expect(found.map((e) => e.start.slice(0, 10))).toEqual(['2026-11-24', '2026-11-25']);
    },
  );

  test.each([
    ['as a date', 'UNTIL=20261124'],
    ['as a midnight UTC', 'UNTIL=20261124T000000Z'],
    ['as a local midnight east of UTC', 'UNTIL=20261123T230000Z'],
    ['as a local midnight west of UTC', 'UNTIL=20261124T030000Z'],
    ['as the end of the day', 'UNTIL=20261124T235959Z'],
    ['as a floating midnight', 'UNTIL=20261124T000000'],
  ])('an all-day series, UNTIL %s', async (_, until) => {
    const text = feed(
      event('DTSTART;VALUE=DATE:20261120', 'DTEND;VALUE=DATE:20261121', `RRULE:FREQ=DAILY;${until}`),
    );
    expect((await list(text, '2026-11-22', 10, 'UTC')).map((e) => e.start.slice(0, 10))).toEqual([
      '2026-11-22',
      '2026-11-23',
      '2026-11-24',
    ]);
  });

  test('an all-day series with an excluded day, a moved day and one that got a time', async () => {
    const text = feed(
      event(
        'DTSTART;VALUE=DATE:20261102',
        'DTEND;VALUE=DATE:20261104',
        'RRULE:FREQ=WEEKLY;BYDAY=MO',
        'EXDATE;VALUE=DATE:20261109',
      ),
      event('RECURRENCE-ID;VALUE=DATE:20261116', 'DTSTART;VALUE=DATE:20261118', 'DTEND;VALUE=DATE:20261119'),
      event(
        'RECURRENCE-ID;VALUE=DATE:20261123',
        'DTSTART;TZID=America/Sao_Paulo:20261123T180000',
        'DTEND;TZID=America/Sao_Paulo:20261123T190000',
      ),
    );
    expect((await list(text, '2026-11-01', 30)).map((e) => [e.id.slice(19), e.start, e.isAllDay])).toEqual([
      ['2026-11-02', '2026-11-02T00:00:00+00:00', true],
      ['2026-11-16', '2026-11-18T00:00:00+00:00', true],
      ['2026-11-23T00:00', '2026-11-23T18:00:00-03:00', false],
      ['2026-11-30', '2026-11-30T00:00:00+00:00', true],
    ]);
  });

  test('a timed series with one day made all-day', async () => {
    const text = feed(
      event(
        'DTSTART;TZID=America/Sao_Paulo:20261102T100000',
        'DTEND;TZID=America/Sao_Paulo:20261102T110000',
        'RRULE:FREQ=WEEKLY',
      ),
      event(
        'RECURRENCE-ID;TZID=America/Sao_Paulo:20261109T100000',
        'DTSTART;VALUE=DATE:20261109',
        'DTEND;VALUE=DATE:20261110',
      ),
    );
    expect((await list(text, '2026-11-08', 3)).map((e) => [e.id.slice(19), e.start, e.end])).toEqual([
      ['2026-11-09', '2026-11-09T00:00:00+00:00', '2026-11-10T00:00:00+00:00'],
    ]);
  });

  test('exceptions written in the other form than the series still apply', async () => {
    const timed = feed(
      event(
        'DTSTART;TZID=America/Sao_Paulo:20261123T220000',
        'DTEND;TZID=America/Sao_Paulo:20261123T230000',
        'RRULE:FREQ=DAILY;COUNT=4',
        'EXDATE;VALUE=DATE:20261124',
      ),
      event('RECURRENCE-ID;VALUE=DATE:20261125', 'DTSTART:20261125T120000Z', 'DTEND:20261125T130000Z'),
    );
    expect(starts(await list(timed, '2026-11-20', 10))).toEqual([
      '2026-11-23T22:00:00-03:00',
      '2026-11-25T12:00:00+00:00',
      '2026-11-26T22:00:00-03:00',
    ]);
    const allDay = feed(
      event(
        'DTSTART;VALUE=DATE:20261123',
        'DTEND;VALUE=DATE:20261124',
        'RRULE:FREQ=DAILY;COUNT=4',
        'EXDATE;TZID=Europe/Berlin:20261124T000000',
        'EXDATE:20261124T230000Z',
      ),
    );
    expect((await list(allDay, '2026-11-20', 10)).map((e) => e.start.slice(0, 10))).toEqual([
      '2026-11-23',
      '2026-11-26',
    ]);
  });
});

describe('time zones', () => {
  test('event written in another time zone lands at the right local time', async () => {
    const text = feed(
      event('DTSTART;TZID=Asia/Tokyo:20261125T083000', 'DTEND;TZID=Asia/Tokyo:20261125T093000'),
      event('UID:utc@example.com', 'DTSTART:20261124T233000Z', 'DTEND:20261125T003000Z'),
      event(
        'UID:flight@example.com',
        'DTSTART;TZID=America/Sao_Paulo:20261124T200000',
        'DTEND;TZID=Europe/Lisbon:20261125T090000',
      ),
    );
    const found = await list(text, '2026-11-24', 2);
    expect(found.map((e) => [Date.parse(e.start), Date.parse(e.end)])).toEqual([
      [Date.parse('2026-11-24T20:00:00-03:00'), Date.parse('2026-11-25T06:00:00-03:00')],
      [Date.parse('2026-11-24T20:30:00-03:00'), Date.parse('2026-11-24T21:30:00-03:00')],
      [Date.parse('2026-11-24T20:30:00-03:00'), Date.parse('2026-11-24T21:30:00-03:00')],
    ]);
  });

  test('Outlook\'s Windows zone names such as "E. South America Standard Time" resolve', async () => {
    const text = feed(
      OUTLOOK_SAO_PAULO,
      event(
        'DTSTART;TZID=E. South America Standard Time:20261124T150000',
        'DTEND;TZID="E. South America Standard Time":20261124T160000',
      ),
      event(
        'UID:ny@example.com',
        'DTSTART;TZID=Eastern Standard Time:20261124T150000',
        'DTEND;TZID=Eastern Standard Time:20261124T160000',
      ),
      event('UID:scheme@example.com', 'DTSTART;TZID=tzone://Microsoft/Utc:20261124T150000'),
    );
    expect(starts(await list(text, '2026-11-24', 1))).toEqual([
      '2026-11-24T15:00:00+00:00',
      '2026-11-24T15:00:00-03:00',
      '2026-11-24T15:00:00-05:00',
    ]);
  });

  test('daylight-saving week keeps wall-clock time', async () => {
    const weekly = (zone: string, uid: string) =>
      event(
        `UID:${uid}`,
        `DTSTART;TZID=${zone}:20260901T090000`,
        `DTEND;TZID=${zone}:20260901T093000`,
        'RRULE:FREQ=DAILY',
      );
    const text = feed(weekly('America/New_York', 'iana'), weekly('Eastern Standard Time', 'windows'));
    const autumn = ['2026-10-31T09:00:00-04:00', '2026-11-01T09:00:00-05:00'];
    const spring = ['2026-03-07T09:00:00-05:00', '2026-03-08T09:00:00-04:00'];
    const twice = (times: string[]) => times.flatMap((t) => [t, t]);
    expect(starts(await list(text, '2026-10-31', 2))).toEqual(twice(autumn));
    const early = text.replaceAll('20260901', '20260301');
    expect(starts(await list(early, '2026-03-07', 2))).toEqual(twice(spring));
  });

  test.each([
    // name, standard, daylight, [date, offset expected]
    [
      'Customized Time Zone',
      { to: '-0500', month: 11, day: '1SU' },
      { to: '-0400', month: 3, day: '2SU' },
      { '20260701': '-04:00', '20261031': '-04:00', '20261101': '-05:00', '20261124': '-05:00' },
    ],
    [
      'Kyiv Office', // not Cairo, which changes on other days
      { to: '+0200', month: 10, day: '-1SU', time: '040000' },
      { to: '+0300', month: 3, day: '-1SU', time: '030000' },
      { '20260410': '+03:00', '20261024': '+03:00', '20261026': '+02:00', '20261027': '+02:00' },
    ],
    [
      'Santiago Office', // summer in January
      { to: '-0400', month: 4, day: '1SU', time: '000000' },
      { to: '-0300', month: 9, day: '1SU', time: '000000' },
      { '20260115': '-03:00', '20260701': '-04:00', '20261124': '-03:00' },
    ],
  ])('a zone named %s follows the rules the feed gives for it', async (name, standard, daylight, days) => {
    for (const [date, offset] of Object.entries(days)) {
      const text = feed(
        customZone(name, standard, daylight),
        event(`DTSTART;TZID=${name}:${date}T090000`, `DTEND;TZID=${name}:${date}T093000`),
        event(`UID:series@example.com`, `DTSTART;TZID="${name}":20250101T090000`, 'RRULE:FREQ=DAILY'),
      );
      const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`;
      expect(starts(await list(text, iso, 1))).toEqual([
        `${iso}T09:00:00${offset}`,
        `${iso}T09:00:00${offset}`,
      ]);
    }
  });

  test('a zone by its rules is right across its own change, not across that of a neighbour', async () => {
    const zone = customZone(
      'Kyiv Office',
      { to: '+0200', month: 10, day: '-1SU', time: '040000' },
      { to: '+0300', month: 3, day: '-1SU', time: '030000' },
    );
    const daily = feed(
      zone,
      event('DTSTART;TZID=Kyiv Office:20260101T090000', 'DURATION:PT1H', 'RRULE:FREQ=DAILY'),
    );
    expect(starts(await list(daily, '2026-10-24', 3))).toEqual([
      '2026-10-24T09:00:00+03:00',
      '2026-10-25T09:00:00+02:00',
      '2026-10-26T09:00:00+02:00',
    ]);
    expect(starts(await list(daily, '2026-03-28', 3))).toEqual([
      '2026-03-28T09:00:00+02:00',
      '2026-03-29T09:00:00+03:00',
      '2026-03-30T09:00:00+03:00',
    ]);
    // Cairo changes on the last Friday of April.
    expect(starts(await list(daily, '2026-04-23', 3)).map((s) => s.slice(19))).toEqual(
      Array(3).fill('+03:00'),
    );
  });

  test('rules that ended long ago leave the zone at its last offset', async () => {
    const block = (kind: string, from: string, to: string, rule: string) => [
      `BEGIN:${kind}`,
      'DTSTART:19990101T020000',
      `TZOFFSETFROM:${from}`,
      `TZOFFSETTO:${to}`,
      `RRULE:${rule}`,
      `END:${kind}`,
    ];
    const zone = [
      'BEGIN:VTIMEZONE',
      'TZID:Old Office',
      ...block('DAYLIGHT', '+0100', '+0200', 'FREQ=YEARLY;BYMONTH=3;BYDAY=1SU;UNTIL=20150301T010000Z'),
      ...block('STANDARD', '+0200', '+0100', 'FREQ=YEARLY;BYMONTH=10;BYDAY=1SU;UNTIL=20141101T000000Z'),
      'END:VTIMEZONE',
    ];
    const text = feed(zone, event('DTSTART;TZID=Old Office:20261124T090000', 'DURATION:PT1H'));
    expect(starts(await list(text, '2026-11-24', 1))).toEqual(['2026-11-24T09:00:00+02:00']);
  });

  test('a zone rule that is not yearly is not followed', async () => {
    const zone = (freq: string) => [
      'BEGIN:VTIMEZONE',
      'TZID:Odd Office',
      'BEGIN:STANDARD',
      'DTSTART:20000101T000000',
      'TZOFFSETFROM:+0200',
      'TZOFFSETTO:+0100',
      'END:STANDARD',
      'BEGIN:DAYLIGHT',
      'DTSTART:19990101T000000',
      'TZOFFSETFROM:+0100',
      'TZOFFSETTO:+0200',
      `RRULE:FREQ=${freq}`,
      'END:DAYLIGHT',
      'END:VTIMEZONE',
    ];
    const at = event('DTSTART;TZID=Odd Office:20261124T090000', 'DURATION:PT1H');
    expect(starts(await list(feed(zone('MONTHLY'), at), '2026-11-24', 1))).toEqual([
      '2026-11-24T09:00:00+01:00',
    ]);
    expect(starts(await list(feed(zone('YEARLY'), at), '2026-11-24', 1))).toEqual([
      '2026-11-24T09:00:00+02:00',
    ]);
  });

  test.each([
    ['GMT -0300 (Standard)', '-0300', '-03:00'],
    ['(UTC+05:30) Chennai', '+0530', '+05:30'],
    ['Reykjavik office', '+0000', '+00:00'],
  ])('a zone named %s without daylight saving', async (name, offset, iso) => {
    const zone = [
      'BEGIN:VTIMEZONE',
      `TZID:${name}`,
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      `TZOFFSETFROM:${offset}`,
      `TZOFFSETTO:${offset}`,
      'END:STANDARD',
      'END:VTIMEZONE',
    ];
    const text = feed(
      zone,
      event(`DTSTART;TZID="${name}":20261123T090000`, 'DURATION:PT1H', 'RRULE:FREQ=DAILY'),
    );
    expect(starts(await list(text, '2026-11-24', 1))).toEqual([`2026-11-24T09:00:00${iso}`]);
  });

  test('an offset used as a zone name, and rules with a past change', async () => {
    const zone = [
      'BEGIN:VTIMEZONE',
      'TZID:Office',
      'X-LIC-LOCATION:Nowhere/Known',
      'BEGIN:STANDARD',
      'DTSTART:20190217T000000',
      'TZOFFSETFROM:-0200',
      'TZOFFSETTO:-0300',
      'END:STANDARD',
      'BEGIN:DAYLIGHT',
      'DTSTART:20081019T000000',
      'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=3SU;UNTIL=20171015T030000Z',
      'TZOFFSETFROM:-0300',
      'TZOFFSETTO:-0200',
      'END:DAYLIGHT',
      'END:VTIMEZONE',
    ];
    const text = feed(
      zone,
      event('DTSTART;TZID=Office:20261124T090000', 'DURATION:PT1H'),
      event('UID:offset@example.com', 'DTSTART;TZID="+05:30":20261124T203000', 'DURATION:PT1H'),
    );
    expect(starts(await list(text, '2026-11-24', 1))).toEqual([
      '2026-11-24T09:00:00-03:00',
      '2026-11-24T20:30:00+05:30',
    ]);
  });

  test('a zone nobody knows is read as UTC and named', async () => {
    const text = feed(event('DTSTART;TZID=Mars/Olympus:20261124T150000', 'DURATION:PT1H'));
    expect(await list(text, '2026-11-24', 1)).toMatchObject([
      { start: '2026-11-24T15:00:00+00:00', unknownZone: 'Mars/Olympus' },
    ]);
    const mixed = feed(
      event('DTSTART;TZID=America/Sao_Paulo:20261124T150000', 'DTEND;TZID=Mars/Olympus:20261124T230000'),
    );
    expect(await list(mixed, '2026-11-24', 1)).toMatchObject([
      { end: '2026-11-24T15:30:00-03:00', endAssumed: true },
    ]);
  });

  test('a time without zone is in the zone of the calendar, else in that of the owner', async () => {
    const floating = event('DTSTART:20261124T150000', 'DTEND:20261124T160000');
    expect(starts(await list(feed(floating), '2026-11-24', 1, 'America/Sao_Paulo'))).toEqual([
      '2026-11-24T15:00:00-03:00',
    ]);
    const zoned = feed(['X-WR-TIMEZONE:Europe/Berlin'], floating);
    expect(starts(await list(zoned, '2026-11-24', 1))).toEqual(['2026-11-24T15:00:00+01:00']);
    // A zone block alone does not say what the time means.
    expect(
      starts(
        await list(
          feed(
            customZone(
              'Office',
              { to: '+0900', month: 1, day: '1SU' },
              { to: '+1000', month: 6, day: '1SU' },
            ),
            floating,
          ),
          '2026-11-24',
          1,
        ),
      ),
    ).toEqual(['2026-11-24T15:00:00-03:00']);
  });
});

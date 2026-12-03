import { describe, expect, test } from 'vitest';
import type { NormalizedEvent } from '../../../../../src/core/calendar/event.ts';
import { IcsProvider } from '../../../../../src/core/calendar/providers/ics.ts';
import {
  MAX_YEARDAYS_WITH_DAYS,
  MAX_YEARLY_WEEKDAYS,
} from '../../../../../src/core/calendar/providers/icsText.ts';
import { addDays } from '../../../../../src/core/calendar/zone.ts';
import { PACE } from '../../../pace.ts';
import { day, event, feed, ids, list, NOW, provider, SECRET, starts } from './feeds.ts';

const TODAY = day('2026-11-24');

describe('zones', () => {
  const block = (kind: string, start: string, from: string, to: string, rule?: string) => [
    `BEGIN:${kind}`,
    `DTSTART:${start}`,
    `TZOFFSETFROM:${from}`,
    `TZOFFSETTO:${to}`,
    ...(rule ? [`RRULE:FREQ=YEARLY;${rule}`] : []),
    `END:${kind}`,
  ];
  const zone = (name: string, ...blocks: string[][]) => [
    'BEGIN:VTIMEZONE',
    `TZID:${name}`,
    ...blocks.flat(),
    'END:VTIMEZONE',
  ];
  const at = (name: string) =>
    event(`DTSTART;TZID=${name}:20261124T100000`, 'DURATION:PT1H', 'RRULE:FREQ=DAILY');

  // Names that Intl knows and Temporal, which node-ical uses, may not: that differs between runtimes.
  test.each([
    ['US/Pacific-New', '-08:00'],
    ['SystemV/EST5', '-05:00'],
  ])('%s is read by name where that works, else by the rules the feed gives', async (name, offset) => {
    const rules = zone(name, block('STANDARD', '19700101T000000', '+0900', '+0900'));
    const ruled = await list(feed(rules, at(name)), '2026-11-24', 1);
    expect(ruled).toHaveLength(1);
    expect(['+09:00', offset]).toContain(ruled[0]?.start.slice(19));
    const [bare] = await list(feed(at(name)), '2026-11-24', 1);
    const byName = ruled[0]?.start.endsWith(offset);
    expect(bare).toMatchObject(
      byName
        ? { start: `2026-11-24T10:00:00${offset}` }
        : { start: '2026-11-24T10:00:00+00:00', unknownZone: name },
    );
  });

  test('a zone whose rules are of no known zone is right today and says it is unknown', async () => {
    const rules = zone(
      'Odd Office',
      block('STANDARD', '19700101T030000', '+0417', '+0300', 'BYMONTH=10;BYDAY=2WE'),
      block('DAYLIGHT', '19700101T020000', '+0300', '+0417', 'BYMONTH=5;BYDAY=2WE'),
    );
    expect(await list(feed(rules, at('Odd Office')), '2026-11-24', 1)).toMatchObject([
      { start: '2026-11-24T10:00:00+03:00', unknownZone: 'Odd Office' },
    ]);
  });

  test('a zone that lists its changes is followed across them', async () => {
    const dates = (kind: string, from: string, to: string, ...at: string[]) => [
      `BEGIN:${kind}`,
      'DTSTART:19700101T000000',
      `TZOFFSETFROM:${from}`,
      `TZOFFSETTO:${to}`,
      `RDATE:${at.join(',')}`,
      `END:${kind}`,
    ];
    const rules = zone(
      'Listed Office',
      dates('STANDARD', '+0200', '+0100', '20251026T030000', '20261025T030000', '20271031T030000'),
      dates('DAYLIGHT', '+0100', '+0200', '20250330T020000', '20260329T020000', '20270328T020000'),
    );
    const text = feed(
      rules,
      event('DTSTART;TZID=Listed Office:20260101T100000', 'DURATION:PT1H', 'RRULE:FREQ=DAILY'),
    );
    expect(starts(await list(text, '2026-10-24', 3)).map((s) => s.slice(19))).toEqual([
      '+02:00',
      '+01:00',
      '+01:00',
    ]);
    expect(starts(await list(text, '2026-07-01', 1))).toEqual(['2026-07-01T10:00:00+02:00']);
    expect((await list(text, '2026-07-01', 1))[0]).not.toHaveProperty('unknownZone');
  });

  test('a known name counts more than the rules a feed gives for it', async () => {
    const rules = zone('America/New_York', block('STANDARD', '19700101T000000', '+0900', '+0900'));
    expect(starts(await list(feed(rules, at('America/New_York')), '2026-11-24', 1))).toEqual([
      '2026-11-24T10:00:00-05:00',
    ]);
  });

  const berlin = [
    block('STANDARD', '16010101T030000', '+0200', '+0100', 'BYMONTH=10;BYDAY=-1SU'),
    block('DAYLIGHT', '16010101T020000', '+0100', '+0200', 'BYMONTH=3;BYDAY=-1SU'),
  ];
  test.each([
    ['as Outlook writes them', berlin],
    [
      'with their own month and day',
      [block('STANDARD', '16010101T000000', '+0300', '+0300', 'INTERVAL=1;WKST=SU')],
    ],
    [
      'with two values in a part',
      [block('STANDARD', '19700101T000000', '+0300', '+0300', 'BYMONTH=1,7;BYDAY=1SU,2SU;BYMONTHDAY=1,2')],
    ],
    ['that began on 29 February', [block('STANDARD', '16040229T000000', '+0300', '+0300', 'COUNT=999')]],
  ])('rules of a zone are followed %s', async (_, blocks) => {
    const [found] = await list(feed(zone('Office', ...blocks), at('Office')), '2026-11-24', 1);
    expect(found?.start.slice(19)).toBe(blocks.length === 2 ? '+01:00' : '+03:00');
    expect(found).not.toHaveProperty('unknownZone');
  });

  test.each([
    'BYHOUR=2',
    'BYSETPOS=1;BYDAY=SU',
    'BYYEARDAY=300',
    'BYWEEKNO=44',
    'BYMONTH=1,2,3',
    'BYDAY=1SU,2SU,3SU',
    'BYMONTHDAY=1,2,3',
    'X',
  ])('a block of a zone with %s is ignored and the zone is a guess', async (rule) => {
    const odd = block('DAYLIGHT', '20200101T000000', '+0100', '+0900', rule);
    const plain = block('STANDARD', '19700101T000000', '+0300', '+0300');
    expect(await list(feed(zone('Office', odd, plain), at('Office')), '2026-11-24', 1)).toMatchObject([
      { start: '2026-11-24T10:00:00+03:00', unknownZone: 'Office' },
    ]);
    // Also when the rest is a known zone.
    expect(await list(feed(zone('Office', odd, ...berlin), at('Office')), '2026-11-24', 1)).toMatchObject([
      { start: '2026-11-24T10:00:00+01:00', unknownZone: 'Office' },
    ]);
    // And when there is no rest.
    expect(await list(feed(zone('Office', odd), at('Office')), '2026-11-24', 1)).toMatchObject([
      { start: '2026-11-24T10:00:00+00:00', unknownZone: 'Office' },
    ]);
  });

  test('a rule of a zone counts from 1970, and one for 29 February stays on it', async () => {
    const standard = block('STANDARD', '16010101T030000', '+0200', '+0100', 'BYMONTH=10;BYDAY=-1SU');
    const inJuly = async (start: string, rule: string) => {
      const text = feed(
        zone('Office', standard, block('DAYLIGHT', start, '+0100', '+0200', rule)),
        event('DTSTART;TZID=Office:20260701T100000', 'DURATION:PT1H'),
      );
      return (await list(text, '2026-07-01', 1))[0]?.start.slice(19);
    };
    // Every second year: 1601, 1603 and so on, or 1970, 1972 and so on.
    expect(await inJuly('16010101T020000', 'INTERVAL=2;BYMONTH=3;BYDAY=-1SU')).toBe('+02:00');
    expect(await inJuly('19710101T020000', 'INTERVAL=2;BYMONTH=3;BYDAY=-1SU')).toBe('+01:00');
    expect(await inJuly('16040229T020000', 'INTERVAL=1')).toBe('+01:00'); // last in 2024
    expect(await inJuly('16040229T020000', 'COUNT=999')).toBe('+01:00'); // also from 1900, which had none
  });

  test('a rule of a zone that never occurs is ignored, and the feed is read', async () => {
    const plain = block('STANDARD', '19700101T000000', '+0300', '+0300');
    for (const rule of [
      'BYMONTH=2;BYMONTHDAY=30',
      'BYMONTH=4;BYMONTHDAY=31;COUNT=5',
      'UNTIL=19600101T000000Z',
    ]) {
      const never = block('DAYLIGHT', '20200101T000000', '+0300', '+0900', rule);
      const text = feed(
        zone('Office', never, plain),
        at('Office'),
        event('UID:a', 'DTSTART:20261124T180000Z'),
      );
      expect(await list(text, '2026-11-24', 1), rule).toMatchObject([
        { start: '2026-11-24T10:00:00+03:00', unknownZone: 'Office' },
        { start: '2026-11-24T18:00:00+00:00' },
      ]);
    }
    // One that begins later is none of these.
    const later = block('DAYLIGHT', '20400301T000000', '+0300', '+0900', 'BYMONTH=3;BYDAY=1SU');
    const [found] = await list(feed(zone('Office', later, plain), at('Office')), '2026-11-24', 1);
    expect(found).toMatchObject({ start: '2026-11-24T10:00:00+03:00' });
    expect(found).not.toHaveProperty('unknownZone');
  });

  test('a rule of a zone that ended before 1970 is one that ended', async () => {
    const now = async (...blocks: string[][]) => {
      const [found] = await list(feed(zone('Office', ...blocks), at('Office')), '2026-11-24', 1);
      return [found?.start.slice(19), (found as NormalizedEvent | undefined)?.unknownZone];
    };
    // America/Regina as zone files give its history.
    const day = (start: string, rule?: string) => block('DAYLIGHT', start, '-0700', '-0600', rule);
    const standard = (start: string, rule?: string) => block('STANDARD', start, '-0600', '-0700', rule);
    const regina = [
      block('STANDARD', '19050901T000000', '-0658', '-0700'),
      day('19180414T020000'),
      standard('19181027T020000'),
      day('19300504T000000', 'UNTIL=19340506T070000Z;BYMONTH=5;BYDAY=1SU'),
      standard('19301005T000000', 'UNTIL=19341007T060000Z;BYMONTH=10;BYDAY=1SU'),
      day('19370411T000000', 'UNTIL=19410413T070000Z;BYMONTH=4;BYDAY=2SU'),
      standard('19371010T000000', 'UNTIL=19411012T060000Z;BYMONTH=10;BYDAY=2SU'),
      day('19470427T020000', 'UNTIL=19570428T090000Z;BYMONTH=4;BYDAY=-1SU'),
      standard('19470928T020000', 'UNTIL=19570929T080000Z;BYMONTH=9;BYDAY=-1SU'),
      day('19590426T020000'),
      standard('19591025T020000'),
      block('STANDARD', '19600424T020000', '-0700', '-0600'),
    ];
    expect(await now(...regina)).toEqual(['-06:00', undefined]);
    // The last time of a rule counts, not the first.
    const until = 'UNTIL=19601231T000000Z;BYMONTH=10;BYDAY=-1SU';
    const before = day('19500430T020000', 'UNTIL=19590430T000000Z;BYMONTH=4;BYDAY=-1SU');
    expect(await now(standard('19491030T020000', until), before)).toEqual(['-07:00', undefined]);
    expect(await now(before, standard('19491030T020000', until.replace('1960', '1958')))).toEqual([
      '-06:00',
      undefined,
    ]);
    // One with a count ended as well.
    expect(
      await now(day('19300504T000000', 'COUNT=5;BYMONTH=5;BYDAY=1SU'), standard('19351006T000000')),
    ).toEqual(['-07:00', undefined]);
    expect(await now(day('19040229T000000', 'COUNT=3'), standard('19351006T000000'))).toEqual([
      '-07:00',
      undefined,
    ]);
    expect(await now(day('16040229T000000', 'COUNT=3'), standard('19351006T000000'))).toEqual([
      '-07:00',
      undefined,
    ]);
    // Also one that gave many times a year.
    expect(await now(day('19000101T000000', 'COUNT=7000;BYDAY=MO,TU'), standard('19691005T000000'))).toEqual([
      '-07:00',
      undefined,
    ]);
    // One that never occurs is still a mistake, and one that ended in 1970 or later still ended.
    expect(
      await now(
        day('19300504T000000', 'UNTIL=19600101T000000Z;BYMONTH=2;BYMONTHDAY=30'),
        standard('19351006T000000'),
      ),
    ).toEqual(['-07:00', 'Office']);
    expect(
      await now(
        day('19300504T000000', 'UNTIL=19700601T000000Z;BYMONTH=5;BYDAY=1SU'),
        standard('19691005T000000'),
      ),
    ).toEqual(['-06:00', undefined]);
  });

  test('a week of days with one weekday is followed, as the second Sunday', async () => {
    const standard = block(
      'STANDARD',
      '20071104T020000',
      '-0400',
      '-0500',
      'BYMONTH=11;BYMONTHDAY=1,2,3,4,5,6,7;BYDAY=SU',
    );
    const daylight = (rule: string) => block('DAYLIGHT', '20070311T020000', '-0500', '-0400', rule);
    const office = (rule: string) => zone('Office', standard, daylight(rule));
    const week = 'BYMONTH=3;BYMONTHDAY=8,9,10,11,12,13,14;BYDAY=SU';
    const text = feed(
      office(week),
      event('DTSTART;TZID=Office:20260101T100000', 'DURATION:PT1H', 'RRULE:FREQ=DAILY'),
    );
    expect(starts(await list(text, '2026-10-31', 2)).map((s) => s.slice(19))).toEqual(['-04:00', '-05:00']);
    expect(starts(await list(text, '2026-03-07', 2)).map((s) => s.slice(19))).toEqual(['-05:00', '-04:00']);
    expect((await list(text, '2026-03-07', 1))[0]).not.toHaveProperty('unknownZone');
    for (const odd of [
      'BYMONTH=3;BYMONTHDAY=8,9,10,11,12,13,14,15;BYDAY=SU',
      'BYMONTH=3;BYMONTHDAY=8,9,10,12,13,14;BYDAY=SU',
      'BYMONTH=3;BYMONTHDAY=8,9,10,11,12,13,14;BYDAY=SU,MO',
      'BYMONTH=3,4;BYMONTHDAY=8,9,10,11,12,13,14;BYDAY=SU',
      'BYMONTHDAY=8,9,10,11,12,13,14;BYDAY=SU',
      'BYMONTH=3;BYMONTHDAY=8,9,10,11,12,13,14',
    ])
      expect((await list(text.replace(week, odd), '2026-11-24', 1))[0], odd).toHaveProperty('unknownZone');
    // Also where the rule changes nothing, so that only what is ignored makes the zone unknown.
    const still = (rule: string) =>
      feed(zone('Still', block('STANDARD', '20070311T020000', '-0500', '-0500', rule)), at('Still'));
    expect((await list(still(week), '2026-11-24', 1))[0]).not.toHaveProperty('unknownZone');
    for (const odd of ['BYMONTH=3;BYMONTHDAY=8,9,10', 'BYDAY=SU;BYMONTHDAY=8,9,10']) {
      const both = feed(
        zone(
          'Still',
          block('STANDARD', '20070311T020000', '-0500', '-0500'),
          block('DAYLIGHT', '20070311T020000', '-0500', '-0500', odd),
        ),
        at('Still'),
      );
      expect((await list(both, '2026-11-24', 1))[0], odd).toHaveProperty('unknownZone');
    }
  });

  test('a zone defined twice is what the first definition says', async () => {
    const first = zone('Office', block('STANDARD', '19700101T000000', '+0300', '+0300'));
    const second = zone('Office', block('STANDARD', '19700101T000000', '+0500', '+0500'));
    expect(starts(await list(feed(first, second, at('Office')), '2026-11-24', 1))).toEqual([
      '2026-11-24T10:00:00+03:00',
    ]);
  });

  test.each<[string, string, [string, string][]]>([
    // The day after a change counts with the day before it, east and west of Greenwich.
    [
      'Pacific/Auckland',
      'DTSTART',
      [
        ['20260926T120000', '+12:00'],
        ['20260927T003000', '+12:00'],
        ['20260927T120000', '+13:00'],
        ['20260928T003000', '+13:00'],
      ],
    ],
    [
      'America/Los_Angeles',
      'DTSTART',
      [
        ['20261031T233000', '-07:00'],
        ['20261101T003000', '-07:00'],
        ['20261101T120000', '-08:00'],
        ['20261102T003000', '-08:00'],
      ],
    ],
    [
      'America/Nuuk',
      'DTSTART',
      [
        ['20260327T233000', '-02:00'],
        ['20260328T223000', '-02:00'],
        ['20260329T003000', '-01:00'],
        ['20261024T223000', '-01:00'],
        ['20261025T003000', '-02:00'],
      ],
    ],
    [
      'America/Santiago',
      'DTSTART',
      [
        ['20260404T233000', '-03:00'],
        ['20260405T003000', '-04:00'],
        ['20260905T233000', '-04:00'],
        ['20260906T013000', '-03:00'],
      ],
    ],
  ])('times in %s around a change are exact', async (name, _, times) => {
    for (const [time, offset] of times) {
      const iso = `${time.slice(0, 4)}-${time.slice(4, 6)}-${time.slice(6, 8)}`;
      const text = feed(event(`DTSTART;TZID=${name}:${time}`, 'DURATION:PT5M'));
      const found = await list(text, addDays(iso, -1), 4);
      expect(
        found.map((e) => e.start.slice(0, 10) + e.start.slice(19)),
        time,
      ).toEqual([iso + offset]);
    }
  });

  test('a zone that does not change is not unknown', async () => {
    const rules = zone('Office', block('STANDARD', '19700101T030000', '+0300', '+0300'));
    const [found] = await list(feed(rules, at('Office')), '2026-11-24', 1);
    expect(found).toMatchObject({ start: '2026-11-24T10:00:00+03:00' });
    expect(found).not.toHaveProperty('unknownZone');
  });

  test('a day with a change of offset is read exactly', async () => {
    const times = [
      '20261031T233000',
      '20261101T003000',
      '20261101T013000',
      '20261101T023000',
      '20261102T003000',
    ];
    const text = feed(
      ...times.map((t, i) => event(`UID:${i}`, `DTSTART;TZID=America/New_York:${t}`, 'DURATION:PT5M')),
    );
    expect(starts(await list(text, '2026-10-31', 4))).toEqual([
      '2026-10-31T23:30:00-04:00',
      '2026-11-01T00:30:00-04:00',
      '2026-11-01T01:30:00-04:00',
      '2026-11-01T02:30:00-05:00',
      '2026-11-02T00:30:00-05:00',
    ]);
  });
});

describe('as Outlook writes it', () => {
  test('a cancelled override without a start removes its occurrence', async () => {
    const text = feed(
      event('DTSTART:20261123T130000Z', 'DTEND:20261123T140000Z', 'RRULE:FREQ=DAILY;COUNT=3'),
      event('RECURRENCE-ID:20261124T130000Z', 'STATUS:CANCELLED'),
    );
    const { ics } = provider([text]);
    expect(starts(await ics.listEvents(...day('2026-11-22', 5)))).toEqual([
      '2026-11-23T13:00:00+00:00',
      '2026-11-25T13:00:00+00:00',
    ]);
    expect((await ics.status()).detail).toBeUndefined();
  });

  test('an override without a start that is not cancelled is a bad event', async () => {
    const { ics } = provider([
      feed(
        event('DTSTART:20261123T130000Z', 'RRULE:FREQ=DAILY;COUNT=3'),
        event('RECURRENCE-ID:20261124T130000Z', 'SUMMARY:Lost'),
      ),
    ]);
    expect(await ics.listEvents(...TODAY)).toHaveLength(1);
    expect((await ics.status()).detail).toContain('1 event could not be read');
  });

  const SP = 'TZID=E. South America Standard Time';
  test('an event from midnight to midnight with the all-day flag is an all-day event', async () => {
    const flagged = (flag: string, start: string, end: string) =>
      list(
        feed(event(`DTSTART;${SP}:${start}`, `DTEND;${SP}:${end}`, `X-MICROSOFT-CDO-ALLDAYEVENT:${flag}`)),
        '2026-11-24',
        2,
      );
    expect(await flagged('TRUE', '20261124T000000', '20261126T000000')).toMatchObject([
      {
        id: 'weekly@example.com:2026-11-24',
        isAllDay: true,
        start: '2026-11-24T00:00:00+00:00',
        end: '2026-11-26T00:00:00+00:00',
      },
    ]);
    const timed = { isAllDay: false };
    expect(await flagged('FALSE', '20261124T000000', '20261126T000000')).toMatchObject([timed]);
    expect(await flagged('TRUE', '20261124T080000', '20261125T000000')).toMatchObject([timed]);
    expect(await flagged('TRUE', '20261124T000000', '20261124T170000')).toMatchObject([timed]);
  });

  test('a series of flagged days, with an excluded one and one that moved', async () => {
    const flag = 'X-MICROSOFT-CDO-ALLDAYEVENT:TRUE';
    const text = feed(
      event(
        `DTSTART;${SP}:20261123T000000`,
        `DTEND;${SP}:20261124T000000`,
        'RRULE:FREQ=DAILY;COUNT=4',
        `EXDATE;${SP}:20261124T000000`,
        flag,
      ),
      event(
        `RECURRENCE-ID;${SP}:20261125T000000`,
        `DTSTART;${SP}:20261128T000000`,
        `DTEND;${SP}:20261129T000000`,
        flag,
      ),
    );
    expect((await list(text, '2026-11-22', 10)).map((e) => [e.id.slice(19), e.start.slice(0, 10)])).toEqual([
      ['2026-11-23', '2026-11-23'],
      ['2026-11-26', '2026-11-26'],
      ['2026-11-25', '2026-11-28'],
    ]);
  });

  // rrule-temporal 2.2.8 listed wrong days for BYYEARDAY with BYDAY, so such a rule was skipped until 2.2.9.
  // The days expected here are the calendar's own, not the library's: days 325 to 329 of 2026 are 21 to 25
  // November, Saturday to Wednesday; of 2027, Sunday 21 to Thursday 25; of 2028, a leap year, Monday 20 to
  // Friday 24.
  describe('a rule with BYYEARDAY and BYDAY', () => {
    const days = async (text: string, from: string, n: number) =>
      starts(await list(text, from, n)).map((s) => s.slice(0, 16));

    test('a yearly one lists the days that are both, in each year', async () => {
      const text = feed(
        event('DTSTART:20260101T130000Z', 'RRULE:FREQ=YEARLY;BYYEARDAY=325,326,327,328,329;BYDAY=TU,WE'),
      );
      expect(await days(text, '2026-11-18', 10)).toEqual(['2026-11-24T13:00', '2026-11-25T13:00']);
      expect(await days(text, '2027-11-18', 10)).toEqual(['2027-11-23T13:00', '2027-11-24T13:00']);
      expect(await days(text, '2028-11-18', 10)).toEqual(['2028-11-21T13:00', '2028-11-22T13:00']);
      const { ics } = provider([text]);
      await ics.listEvents(...TODAY);
      expect((await ics.status()).state).toBe('ok');
    });

    // The first three days of a year that are a Monday: 3 January 2022, 2 January 2023, 1 January 2024, and
    // none in 2025, 2026 or 2027 (their first Mondays are the 6th, the 5th and the 4th).
    test('the first days of the year that are a Monday', async () => {
      const text = feed(event('DTSTART:20200101T090000Z', 'RRULE:FREQ=YEARLY;BYYEARDAY=1,2,3;BYDAY=MO'));
      expect(await days(text, '2022-01-01', 7)).toEqual(['2022-01-03T09:00']);
      expect(await days(text, '2023-01-01', 7)).toEqual(['2023-01-02T09:00']);
      expect(await days(text, '2024-01-01', 7)).toEqual(['2024-01-01T09:00']);
      for (const year of [2025, 2026, 2027]) expect(await days(text, `${year}-01-01`, 7)).toEqual([]);
    });

    // Measured on rrule-temporal 2.2.9 (2026-11-27), for days 325 to 329 with BYDAY=TU,WE in November 2026:
    // a weekly rule lists 21 to 25 (BYDAY ignored), a monthly one 17, 18, 24, 25 (BYYEARDAY ignored), and a
    // yearly one with BYWEEKNO=47 lists 17, 18 and 21 to 25. BYYEARDAY has no place outside a yearly rule
    // (RFC 5545, 3.3.10), and what a numbered weekday means beside a day of the year is nobody's guess. A wrong
    // meeting is worse than a missing one: all of these stay skipped and counted.
    test.each([
      'FREQ=WEEKLY;BYYEARDAY=325,326,327,328,329;BYDAY=TU,WE',
      'FREQ=MONTHLY;BYYEARDAY=325,326,327,328,329;BYDAY=TU,WE',
      'FREQ=DAILY;BYYEARDAY=325,326,327,328,329;BYDAY=TU,WE',
      'FREQ=HOURLY;BYHOUR=13;BYYEARDAY=325,326,327,328,329;BYDAY=TU,WE',
      'FREQ=YEARLY;BYWEEKNO=47;BYYEARDAY=325,326,327,328,329;BYDAY=TU,WE',
      'FREQ=YEARLY;BYYEARDAY=325,326,327,328,329;BYDAY=1TU,WE',
      'FREQ=YEARLY;BYYEARDAY=325,326,327,328,329;BYDAY=-1WE',
    ])('one that is not a plain yearly rule is skipped and counted: %s', async (rule) => {
      const { ics } = provider([
        feed(
          event('UID:odd@example.com', 'DTSTART:20260101T130000Z', `RRULE:${rule}`),
          event('UID:a@example.com', 'DTSTART:20261124T140000Z'),
        ),
      ]);
      const found = starts(await ics.listEvents(...day('2026-11-16', 14))).map((s) => s.slice(0, 16));
      expect(found).toEqual(['2026-11-24T14:00']);
      expect((await ics.status()).detail).toBe('feed 1 (cal1.example.com): 1 event could not be read');
    });

    // A rule that no day can ever fit ends in nothing and is no fault of the feed.
    test('a rule that no day fits lists nothing, and the feed is read all the same', async () => {
      const text = feed(
        event(
          'UID:never@example.com',
          'DTSTART:20200101T090000Z',
          'RRULE:FREQ=YEARLY;BYYEARDAY=1;BYMONTHDAY=2',
        ),
        event('UID:a@example.com', 'DTSTART:20261124T140000Z'),
      );
      const { ics } = provider([text]);
      const found = starts(await ics.listEvents(...TODAY)).map((s) => s.slice(0, 16));
      expect(found).toEqual(['2026-11-24T14:00']);
      expect((await ics.status()).state).toBe('ok');
    });

    // 2.2.9 looks through up to 400 years for a day that fits when days of the year stand with weekdays or
    // with days of the month, and what that costs grows with how many days are named. Measured with a rule
    // as long as a rule may be: 480 ms with weekdays, 310 ms with a day of the month, for one event of a feed
    // that comes from outside. More days of the year than a rule of a person names are too dear to look into.
    const many = (n: number) => Array.from({ length: n }, (_, i) => String(i + 1)).join(',');
    test.each([
      ['weekdays', `FREQ=YEARLY;BYYEARDAY=${many(MAX_YEARDAYS_WITH_DAYS + 1)};BYDAY=MO,TU`],
      ['a day of the month', `FREQ=YEARLY;BYMONTHDAY=31;BYYEARDAY=${many(MAX_YEARDAYS_WITH_DAYS + 1)}`],
      [
        'a day of the month and every day of the year',
        `FREQ=YEARLY;BYSETPOS=999;BYMONTHDAY=31;BYYEARDAY=${many(366)}`,
      ],
    ])('more days of the year than that, with %s, are skipped and counted', async (_what, rule) => {
      const { ics } = provider([
        feed(
          event('UID:dear@example.com', 'DTSTART:20200101T090000Z', `RRULE:${rule}`),
          event('UID:a@example.com', 'DTSTART:20261124T140000Z'),
        ),
      ]);
      expect(await ics.listEvents(...TODAY)).toHaveLength(1);
      expect((await ics.status()).detail).toBe('feed 1 (cal1.example.com): 1 event could not be read');
    });

    // A day of the year that no year has is dropped by the library without a word, and the rule then lists
    // what is left of it: measured on 2.2.9, `BYYEARDAY=400;BYDAY=TU,WE` gave every Tuesday and Wednesday.
    test.each([
      'FREQ=YEARLY;BYYEARDAY=0;BYDAY=TU,WE',
      'FREQ=YEARLY;BYYEARDAY=400;BYDAY=TU,WE',
      'FREQ=YEARLY;BYYEARDAY=-400;BYDAY=TU,WE',
      'FREQ=YEARLY;BYYEARDAY=328,367;BYDAY=TU,WE',
      'FREQ=YEARLY;BYYEARDAY=-367',
      'FREQ=YEARLY;BYYEARDAY=0',
    ])('a day of the year that no year has makes the rule unreadable: %s', async (rule) => {
      const { ics } = provider([
        feed(
          event('UID:odd@example.com', 'DTSTART:20260101T130000Z', `RRULE:${rule}`),
          event('UID:a@example.com', 'DTSTART:20261124T140000Z'),
        ),
      ]);
      const found = starts(await ics.listEvents(...day('2026-11-16', 14))).map((s) => s.slice(0, 16));
      expect(found).toEqual(['2026-11-24T14:00']);
      expect((await ics.status()).detail).toBe('feed 1 (cal1.example.com): 1 event could not be read');
    });

    // The last day of 2026 is a Thursday: counted from the end, with the weekday it has.
    test('a day counted from the end of the year is read', async () => {
      const text = feed(event('DTSTART:20260101T130000Z', 'RRULE:FREQ=YEARLY;BYYEARDAY=-1,366;BYDAY=TH,FR'));
      expect(starts(await list(text, '2026-12-20', 14)).map((s) => s.slice(0, 10))).toEqual(['2026-12-31']);
    });

    // The same look through the years is taken for weekdays counted over the year, and with week numbers:
    // measured with rules as long as a rule may be, 629 ms (a day of the month with every weekday, plain and
    // numbered) and 305 ms (a week number with 287 days of the year, in a zone).
    const weekdays = (n: number) =>
      Array.from(
        { length: n },
        (_, i) => `${Math.floor(i / 7) + 1}${['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'][i % 7]}`,
      ).join(',');
    test.each([
      [
        'more weekdays than a yearly rule of a person names',
        `FREQ=YEARLY;BYDAY=${weekdays(MAX_YEARLY_WEEKDAYS + 1)}`,
      ],
      [
        'the same with a day of the month',
        `FREQ=YEARLY;BYSETPOS=999;BYMONTHDAY=31;BYDAY=${weekdays(MAX_YEARLY_WEEKDAYS + 1)}`,
      ],
      [
        'a week number with too many days of the year',
        `FREQ=YEARLY;BYWEEKNO=30;BYYEARDAY=${many(MAX_YEARDAYS_WITH_DAYS + 1)}`,
      ],
    ])('%s is skipped and counted', async (_what, rule) => {
      const { ics } = provider([
        feed(
          event('UID:dear@example.com', 'DTSTART:20200101T090000Z', `RRULE:${rule}`),
          event('UID:a@example.com', 'DTSTART:20261124T140000Z'),
        ),
      ]);
      expect(await ics.listEvents(...TODAY)).toHaveLength(1);
      expect((await ics.status()).detail).toBe('feed 1 (cal1.example.com): 1 event could not be read');
    });

    test('as many days of the year as are let through are read, and quickly', async () => {
      const rules = [
        `FREQ=YEARLY;BYYEARDAY=${many(MAX_YEARDAYS_WITH_DAYS)};BYDAY=MO,TU,WE,TH,FR,SA,SU`,
        `FREQ=YEARLY;BYSETPOS=999;BYMONTHDAY=31;BYYEARDAY=${many(MAX_YEARDAYS_WITH_DAYS)}`,
        `FREQ=YEARLY;BYWEEKNO=30;BYYEARDAY=${many(MAX_YEARDAYS_WITH_DAYS)}`,
        `FREQ=YEARLY;BYDAY=${weekdays(MAX_YEARLY_WEEKDAYS)}`,
        `FREQ=YEARLY;BYSETPOS=999;BYMONTHDAY=31;BYDAY=${weekdays(MAX_YEARLY_WEEKDAYS)}`,
      ];
      for (const rule of rules) {
        const { ics } = provider([feed(event('DTSTART:20200101T090000Z', `RRULE:${rule}`))]);
        const began = performance.now();
        await ics.listEvents(...TODAY);
        // Measured at under 1 ms to 15 ms, by shape (2026-11-27); the bound is far above that so that a busy
        // machine does not fail the test.
        expect(performance.now() - began).toBeLessThan(250 * PACE);
        expect((await ics.status()).state).toBe('ok');
      }
    });
  });

  // A numbered weekday ("the second Tuesday") belongs to a monthly or a yearly rule only (RFC 5545, 3.3.10).
  // In another rule the library walks a month day by day for each of them at every step: measured on 2.2.9,
  // one event with `FREQ=DAILY;COUNT=46000` and ten numbered Tuesdays from 1900 cost 8.7 s, and an hourly one
  // with a rule of 2000 characters 4.4 s. The process that reads a feed is ended after 5 s.
  describe('numbered weekdays', () => {
    const numbered = Array.from({ length: 5 }, (_, i) => [`${i + 1}TU`, `-${i + 1}TU`]).flat();
    const dear = async (start: string, rule: string) => {
      const { ics } = provider([
        feed(
          event('UID:dear@example.com', `DTSTART:${start}`, `RRULE:${rule}`),
          event('UID:a@example.com', 'DTSTART:20261124T140000Z'),
        ),
      ]);
      const began = performance.now();
      const found = starts(await ics.listEvents(...TODAY)).map((s) => s.slice(0, 16));
      return { found, ms: performance.now() - began, detail: (await ics.status()).detail };
    };

    test.each([
      ['19000101T090000Z', `FREQ=DAILY;COUNT=46000;BYDAY=${numbered.join(',')}`],
      ['20200401T090000Z', `FREQ=HOURLY;COUNT=57000;BYDAY=${numbered.join(',')}`],
      ['20200101T090000Z', 'FREQ=WEEKLY;BYDAY=1TU,2TU,-1FR'],
      ['20200101T090000Z', 'FREQ=DAILY;BYDAY=TU,1WE'],
    ])(
      'in a rule that is not monthly or yearly they make it unreadable, at once: %s %s',
      async (start, rule) => {
        const { found, ms, detail } = await dear(start, rule);
        expect(found).toEqual(['2026-11-24T14:00']);
        expect(detail).toBe('feed 1 (cal1.example.com): 1 event could not be read');
        expect(ms).toBeLessThan(1000 * PACE);
      },
    );

    // The fourth Tuesday of November 2026 is the 24th; the last Tuesday of the year is 29 December.
    test('in a monthly and in a yearly rule they are read', async () => {
      const monthly = feed(event('DTSTART:20200101T090000Z', 'RRULE:FREQ=MONTHLY;BYDAY=4TU'));
      expect(starts(await list(monthly, '2026-11-01', 30)).map((s) => s.slice(0, 10))).toEqual([
        '2026-11-24',
      ]);
      const yearly = feed(event('DTSTART:20200101T090000Z', 'RRULE:FREQ=YEARLY;BYDAY=-1TU'));
      expect(starts(await list(yearly, '2026-12-01', 31)).map((s) => s.slice(0, 10))).toEqual(['2026-12-29']);
    });

    // Plain and numbered weekdays in one yearly rule, with a day of the month and a place in the set, sent
    // 2.2.9 on its look through 400 years for 509 ms with a rule of 69 characters. Named by month, it is quick.
    test('plain and numbered ones together in a yearly rule without months make it unreadable', async () => {
      const mixed = 'BYDAY=MO,TU,WE,TH,FR,SA,SU,1MO';
      const refused = await dear('20200101T090000Z', `FREQ=YEARLY;BYSETPOS=999;BYMONTHDAY=31;${mixed}`);
      expect(refused.detail).toBe('feed 1 (cal1.example.com): 1 event could not be read');
      expect(refused.ms).toBeLessThan(250 * PACE);
      const byMonth = await dear(
        '20200101T090000Z',
        `FREQ=YEARLY;BYSETPOS=999;BYMONTH=1,2,3;BYMONTHDAY=31;${mixed}`,
      );
      expect(byMonth.detail).toBeUndefined();
      expect(byMonth.ms).toBeLessThan(250 * PACE);
    });
  });

  describe('a rule with COUNT', () => {
    const read = async (start: string, rule: string, ...more: string[][]) => {
      const { ics } = provider([
        feed(event(`DTSTART:${start}`, 'DURATION:PT1H', `RRULE:${rule}`, 'RDATE:20261124T180000Z'), ...more),
      ]);
      const found = await ics.listEvents(...TODAY);
      return { starts: starts(found).map((s) => s.slice(0, 16)), detail: (await ics.status()).detail };
    };
    const added = '2026-11-24T18:00';

    test.each([
      ['20150101T100000Z', 'FREQ=DAILY;COUNT=10'],
      ['20200101T100000Z', 'FREQ=HOURLY;COUNT=20'],
      ['19900101T100000Z', 'FREQ=HOURLY;COUNT=9000'],
      ['19900101T100000Z', 'FREQ=HOURLY;COUNT=99999'],
      ['19300101T100000Z', 'FREQ=DAILY;BYHOUR=9,10;COUNT=20'],
      ['19300101T100000Z', 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9,10;COUNT=4000'],
      ['19310131T100000Z', 'FREQ=MONTHLY;COUNT=400'],
      ['19120229T100000Z', 'FREQ=YEARLY;COUNT=9'],
      ['20150101T100000Z', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30;COUNT=3'],
      ['20150101T100000Z', 'FREQ=MONTHLY;BYDAY=-1FR;COUNT=12'],
    ])('that is used up is finished, and its added dates stay: %s %s', async (start, rule) => {
      expect(await read(start, rule)).toEqual({ starts: [added], detail: undefined });
    });

    test.each([
      ['20261120T130000Z', 'FREQ=DAILY;COUNT=5', true],
      ['20261120T130000Z', 'FREQ=DAILY;COUNT=4', false],
      ['20200101T130000Z', 'FREQ=DAILY;COUNT=2520', true],
      ['20200101T130000Z', 'FREQ=DAILY;COUNT=2519', false],
      ['19980101T130000Z', 'FREQ=DAILY;COUNT=99999', true],
      ['20190101T130000Z', 'FREQ=HOURLY;COUNT=99999', true], // too dear to walk through, and not needed
      ['20210603T130000Z', 'FREQ=DAILY;INTERVAL=400;COUNT=6', true],
      ['20210603T130000Z', 'FREQ=DAILY;INTERVAL=400;COUNT=5', false],
      ['20250101T130000Z', 'FREQ=HOURLY;COUNT=16609', true],
      ['20250101T130000Z', 'FREQ=HOURLY;COUNT=16608', false],
      ['20061124T130000Z', 'FREQ=MONTHLY;COUNT=241', true],
      ['20061124T130000Z', 'FREQ=MONTHLY;COUNT=240', false],
      ['19491124T130000Z', 'FREQ=YEARLY;COUNT=78', true],
      ['19491124T130000Z', 'FREQ=YEARLY;COUNT=77', false],
      ['20261117T130000Z', 'FREQ=WEEKLY;INTERVAL=1;BYDAY=TU;COUNT=2', true],
    ])('ends where it ends: %s %s', async (start, rule, listed) => {
      const found = await read(start, rule);
      expect(found.detail).toBeUndefined();
      expect(found.starts.includes('2026-11-24T13:00')).toBe(listed);
      expect(found.starts).toContain(added);
    });

    test('of months without a 31st is not taken for finished', async () => {
      const text = feed(event('DTSTART:20100131T130000Z', 'DURATION:PT1H', 'RRULE:FREQ=MONTHLY;COUNT=118'));
      expect(starts(await list(text, '2026-10-31', 1))).toHaveLength(1);
      expect(starts(await list(text.replace('118', '117'), '2026-10-31', 1))).toEqual([]);
    });

    test.each([
      ['20080229T130000Z', 'FREQ=MONTHLY;INTERVAL=12;COUNT=10', '2040-02-29', 9],
      ['20080229T130000Z', 'FREQ=YEARLY;COUNT=10', '2040-02-29', 9],
      ['20100531T130000Z', 'FREQ=MONTHLY;INTERVAL=7;COUNT=9', '2026-12-31', 0],
    ])('of days that not every month or year has: %s %s', async (start, rule, date, before) => {
      const text = (count: number) =>
        feed(
          event(`DTSTART:${start}`, 'DURATION:PT1H', `RRULE:${rule.replace(/COUNT=.*/, '')}COUNT=${count}`),
        );
      if (before > 0) {
        expect(starts(await list(text(before), date, 1))).toHaveLength(1); // the ninth of them
        expect(starts(await list(text(before - 1), date, 1))).toEqual([]);
      } else expect((await list(text(99), date, 1)).length).toBeLessThanOrEqual(1);
    });

    test('whose last occurrences are long is not taken for finished', async () => {
      const text = feed(event('DTSTART:20261120T000000Z', 'DURATION:P5D', 'RRULE:FREQ=HOURLY;COUNT=10'));
      expect(starts(await list(text, '2026-11-24', 1))).toHaveLength(10);
    });

    test('that is used up still has its overrides', async () => {
      const moved = event('RECURRENCE-ID:20150103T100000Z', 'DTSTART:20261124T200000Z', 'DURATION:PT1H');
      expect(await read('20150101T100000Z', 'FREQ=DAILY;COUNT=10', moved)).toEqual({
        starts: [added, '2026-11-24T20:00'],
        detail: undefined,
      });
    });
  });

  test('an override that began long before the window and runs into it is listed', async () => {
    const text = feed(
      event('DTSTART:20200101T130000Z', 'DTEND:20200101T140000Z', 'RRULE:FREQ=YEARLY'),
      event('RECURRENCE-ID:20260101T130000Z', 'DTSTART:20261110T130000Z', 'DTEND:20261125T130000Z'),
      event('RECURRENCE-ID:20250101T130000Z', 'DTSTART:20261111T130000Z', 'DURATION:P20D'),
      event('RECURRENCE-ID:20240101T130000Z', 'DTSTART:20261110T130000Z', 'DTEND:20261112T130000Z'),
    );
    expect(ids(await list(text, '2026-11-24', 1))).toEqual([
      'weekly@example.com:2026-01-01T13:00:00Z',
      'weekly@example.com:2025-01-01T13:00:00Z',
    ]);
  });

  test('spaces in the lists of a rule', async () => {
    const text = feed(event('DTSTART:20261123T130000Z', 'RRULE:FREQ=WEEKLY; BYDAY=MO, WE ,FR'));
    expect(starts(await list(text, '2026-11-23', 5)).map((s) => s.slice(8, 10))).toEqual(['23', '25', '27']);
  });

  test('a series that began days before the window and still runs is listed', async () => {
    const text = feed(
      event('DTSTART:20261001T120000Z', 'DTEND:20261011T120000Z', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=16'),
      event(
        'UID:days@example.com',
        'DTSTART;VALUE=DATE:20261002',
        'DTEND;VALUE=DATE:20261012',
        'RRULE:FREQ=MONTHLY;BYMONTHDAY=17',
      ),
    );
    expect(ids(await list(text, '2026-11-24', 1))).toEqual([
      'weekly@example.com:2026-11-16T12:00:00Z',
      'days@example.com:2026-11-17',
    ]);
  });
});

describe('bytes', () => {
  const text = feed(event('DTSTART:20261124T130000Z', 'SUMMARY:Reunião – ação'));
  const title = 'Reunião – ação';
  const latin = (t: string) => Uint8Array.from(t, (c) => (c === '–' ? 0x96 : c.charCodeAt(0))); // Windows-1252
  const utf16 = (t: string, big: boolean) => {
    const bytes = Buffer.from(`﻿${t}`, 'utf16le');
    return big ? bytes.swap16() : bytes;
  };
  const read = async (bytes: Uint8Array | string, contentType?: string) => {
    const { ics } = provider([
      new Response(bytes as BodyInit, { headers: contentType ? { 'content-type': contentType } : {} }),
    ]);
    const events = await ics.listEvents(...TODAY);
    return events[0]?.title ?? (await ics.status()).detail;
  };

  test.each<[string, Uint8Array, string | undefined]>([
    ['UTF-8', new TextEncoder().encode(text), undefined],
    ['UTF-8 as declared', new TextEncoder().encode(text), 'text/calendar; charset=utf-8'],
    ['Windows-1252, declared as that', latin(text), 'text/calendar; charset=windows-1252'],
    ['Windows-1252, declared as Latin-1 in quotes', latin(text), 'text/calendar;charset="ISO-8859-1"'],
    ['Windows-1252, declared as UTF-8', latin(text), 'text/calendar; charset=utf-8'],
    ['Windows-1252, not declared', latin(text), undefined],
    ['Windows-1252, declared as something unknown', latin(text), 'text/calendar; charset=klingon'],
    ['UTF-16 with its mark', utf16(text, false), undefined],
    ['UTF-16 the other way', utf16(text, true), undefined],
  ])('%s is read', async (_, bytes, contentType) => {
    expect(await read(bytes, contentType)).toBe(title);
  });

  test('a charset that the server or the file names is used', async () => {
    const greek = feed(event('DTSTART:20261124T130000Z', 'SUMMARY:Αθήνα'));
    const iso = (t: string) =>
      Uint8Array.from(t, (c) => (c.charCodeAt(0) > 0x370 ? c.charCodeAt(0) - 0x370 + 0xa0 : c.charCodeAt(0)));
    const name = 'Αθήνα';
    expect(await read(iso(greek), 'text/calendar; charset=iso-8859-7')).toBe(name);
    expect(await read(iso(greek.replace('SUMMARY:', 'SUMMARY;CHARSET=ISO-8859-7:')))).toBe(name);
    expect(await read(iso(greek))).not.toBe(name);
    // The server counts more than the file.
    const both = iso(greek.replace('SUMMARY:', 'SUMMARY;CHARSET=ISO-8859-1:'));
    expect(await read(both, 'text/calendar; charset=iso-8859-7')).toBe(name);
    // One event cannot make the rest unreadable.
    for (const label of ['utf-16le', 'utf-16be', 'replacement']) {
      const odd = latin(text.replace('SUMMARY:', `SUMMARY;CHARSET=${label}:`));
      for (const bytes of [odd, Uint8Array.of(...odd, 10)]) expect(await read(bytes), label).toBe(title);
    }
    // What is valid UTF-8 is that, whatever is declared.
    for (const type of ['text/calendar', 'text/calendar; charset=iso-8859-1']) {
      const declared = text.replace('SUMMARY:', 'SUMMARY;CHARSET=windows-1252:');
      expect(await read(new TextEncoder().encode(declared), type)).toBe(title);
    }
  });

  test.each([
    ['escaped in a text', 'DESCRIPTION:a\\;CHARSET=ISO-8859-7 b'],
    ['in a text', 'DESCRIPTION:a;CHARSET=ISO-8859-7:b'],
    ['in a quoted parameter', 'X-A;CN="a;CHARSET=ISO-8859-7":b'],
    ['in a folded line', 'DESCRIPTION:a\r\n ;CHARSET=ISO-8859-7:b'],
    ['without a colon', 'X-A;CHARSET=ISO-8859-7'],
  ])('a charset %s is none', async (_, line) => {
    const note = text.replace('SUMMARY:', `${line}\r\nSUMMARY:`);
    expect(await read(latin(note))).toBe(title); // Windows-1252
  });

  test('a charset after other parameters, also quoted ones, is one', async () => {
    const greek = feed(event('DTSTART:20261124T130000Z', 'SUMMARY;X-A="b:c;d";CHARSET="iso-8859-7":\u0391'));
    const bytes = Uint8Array.from(greek, (c) => (c === '\u0391' ? 0xc1 : c.charCodeAt(0)));
    expect(await read(bytes)).toBe('\u0391');
  });

  test('a byte order mark says more than anyone else', async () => {
    const marked = new TextEncoder().encode(`\uFEFF${text}`);
    expect(await read(marked, 'text/calendar; charset=iso-8859-1')).toBe(title);
    expect(await read(utf16(text, true), 'text/calendar; charset=utf-8')).toBe(title);
    // Also when a byte of it is broken.
    const broken = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from(text.replace('a\u00E7', 'a')),
    ]);
    broken[broken.indexOf('weekly')] = 0xe3;
    expect(await read(broken)).toBe('Reuni\u00E3o \u2013 a\u00E3o');
  });

  test('a file whose lines end in CR only', async () => {
    expect(await read(text.replaceAll('\r\n', '\r'))).toBe(title);
    const folded = feed(event('DTSTART:20261124T130000Z', 'SUMMARY:One', ' piece'));
    expect(await read(folded.replaceAll('\r\n', '\r'))).toBe('Onepiece');
  });

  test.each(['\0', '\r\n\0\0', '\u001A', ` ${' '.repeat(5000)}\r\n`])(
    'what trails a calendar is ignored: %j',
    async (end) => {
      expect(await read(`${text}${end}`)).toBe(title);
    },
  );

  test.each(['X-NOTE:END:VCALENDAR', 'END:VCALENDARS', 'XEND:VCALENDAR', 'END:VEVENT'])(
    'a calendar that ends in %s is cut short',
    async (end) => {
      expect(await read(text.replace('END:VCALENDAR', end))).toBe(
        'feed 1 (cal1.example.com): the calendar is cut short',
      );
    },
  );
});

describe('redirects to a private address', () => {
  const go = async (from: string, to: string) => {
    const requests: string[] = [];
    const ics = new IcsProvider({
      urls: [from],
      fetch: (async (input: unknown) => {
        requests.push(String(input));
        return requests.length === 1
          ? new Response(null, { status: 302, headers: { location: to } })
          : new Response(feed(event('DTSTART:20261124T130000Z')));
      }) as typeof fetch,
      now: () => new Date(NOW),
      timeZone: 'UTC',
    });
    const found = await ics.listEvents(...TODAY);
    return { found: found.length, requests: requests.length, detail: (await ics.status()).detail };
  };

  test.each([
    'localhost',
    'a.localhost',
    'localhost.',
    'mac.local',
    '127.0.0.1',
    '127.1',
    '0x7f.0.0.1',
    '2130706433',
    '0.0.0.0',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '[::1]',
    '[::]',
    '[fe80::1]',
    '[febf::1]',
    '[fd00::1]',
    '[fc00::1]',
    '[fec0::1]',
    '[ff02::1]',
    '[ff0e::1]',
    '[64:ff9b:1::1]',
    '[64:ff9b:1:ffff::1]',
    '[::ffff:127.0.0.1]',
    '[::ffff:192.168.1.1]',
    '[::ffff:8.8.8.8]',
    '[::ffff:808:808]',
    '[0:0:0:0:0:FFFF:8.8.8.8]',
    '[::8.8.8.8]',
    '[::10.0.0.1]',
    '[64:ff9b::a00:1]',
    '[64:ff9b::8.8.8.8]',
    '[2002:a00:1::]',
    '[2002::1]',
    '198.18.0.1',
    '198.19.255.255',
    '100.127.255.255',
    '224.0.0.1',
    '239.255.255.255',
    '240.0.0.1',
    '255.255.255.255',
    '127.0.0.1.',
    '192.168.1.1..',
    'localhost..',
    'mac.local.',
  ])('%s is refused', async (host) => {
    expect(await go('https://cal1.example.com/a.ics', `https://${host}/${SECRET}`)).toEqual({
      found: 0,
      requests: 1,
      detail: 'feed 1 (cal1.example.com): redirected to a private address',
    });
  });

  test.each([
    'cal2.example.com',
    'localhost.example.com',
    'mylocal',
    '172.32.0.1',
    '172.15.0.1',
    '11.0.0.1',
    '192.169.0.1',
    '100.128.0.1',
    '8.8.8.8',
    '[2001:db8::1]',
    '[2003::1]',
    '[64:ff9c::1]',
    '[64:ff9b:2::1]',
    '[2a00::1]',
    '[::1:ffff:808:808]',
    '198.17.255.255',
    '198.20.0.1',
    '100.63.255.255',
    '223.255.255.255',
  ])('%s is followed', async (host) => {
    expect((await go('https://cal1.example.com/a.ics', `https://${host}/a`)).found).toBe(1);
  });

  test('a link on a private host may stay on it, and not go to another', async () => {
    expect((await go('https://192.168.1.5/a.ics', 'https://192.168.1.5/b.ics')).found).toBe(1);
    expect((await go('https://192.168.1.5/a.ics', '/b.ics')).found).toBe(1);
    expect((await go('https://localhost/a.ics', 'https://localhost:8443/b.ics')).found).toBe(1);
    expect((await go('https://localhost/a.ics', 'https://localhost./b.ics')).found).toBe(1);
    expect((await go('https://[::1]/a.ics', 'https://[::1]/b.ics')).found).toBe(1);
    expect((await go('https://192.168.1.5/a.ics', 'https://192.168.1.6/b.ics')).detail).toContain('private');
  });
});

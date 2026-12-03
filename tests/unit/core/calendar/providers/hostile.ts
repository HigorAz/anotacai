// Feeds made to cost a lot. Each gives its text and the days of the window it is read for.

const MB = 1_000_000;
const CRLF = '\r\n';

/** A calendar around some lines. */
const calendar = (...parts: (string | string[])[]) =>
  [['BEGIN:VCALENDAR'], ...parts, ['END:VCALENDAR', '']].flat().join(CRLF);

/** Lines from a counter until they hold this many characters. */
function lines(size: number, line: (i: number) => string): string[] {
  const out: string[] = [];
  for (let i = 0, length = 0; length < size; i++) {
    const next = line(i);
    out.push(next);
    length += next.length + 2;
  }
  return out;
}

const vevent = (...l: string[]) => ['BEGIN:VEVENT', ...l, 'END:VEVENT'].join(CRLF);
const two = (n: number) => String(n).padStart(2, '0');
/** A different second of 2026 for each number. */
function second(i: number): string {
  const d = new Date(Date.UTC(2026, 0, 1) + ((i * 37) % (365 * 86_400)) * 1000).toISOString();
  return d.slice(0, 19).replace(/[-:]/g, '');
}

const ZONE = (id: string, ...more: string[]) => [
  'BEGIN:VTIMEZONE',
  `TZID:${id}`,
  'BEGIN:STANDARD',
  'DTSTART:16010101T020000',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:16010101T020000',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3',
  ...more,
  'END:DAYLIGHT',
  'END:VTIMEZONE',
];

const attendees = (size: number) => lines(size, (i) => `ATTENDEE;CN=Guest ${i}:mailto:g${i}@example.com`);

/** The same name in another mix of capitals for each number. */
function variant(name: string, i: number): string {
  let bits = i;
  return name.replace(/[a-z]/gi, (c) => {
    const upper = bits % 2 === 1;
    bits = Math.floor(bits / 2);
    return upper ? c.toUpperCase() : c.toLowerCase();
  });
}

export type Hostile = { text: () => string; days: number };

export const HOSTILE: Record<string, Hostile> = {
  '160 KB of BEGIN:A and END:B': {
    text: () => calendar(lines(160_000, (i) => (i % 2 ? 'END:B' : 'BEGIN:A'))),
    days: 2,
  },
  '10 MB of BEGIN:A and END:B': {
    text: () => calendar(lines(10 * MB - 100, (i) => (i % 2 ? 'END:B' : 'BEGIN:A'))),
    days: 2,
  },
  'a VTIMEZONE with 9 MB of RDATE': {
    text: () =>
      calendar(
        ZONE(
          'Office',
          ...lines(9 * MB, (i) => `RDATE:${Array.from({ length: 5000 }, (_, k) => second(i * 5000 + k))}`),
        ),
        vevent('UID:a', 'DTSTART;TZID=Office:20261124T100000'),
      ),
    days: 2,
  },
  '10 MB of case variants of one TZID': {
    text: () =>
      calendar(
        lines(10 * MB - 1000, (i) =>
          vevent(
            `UID:${i}`,
            `DTSTART;TZID=${variant('America/Argentina/ComodRivadavia', i)}:20200101T100000`,
          ),
        ),
      ),
    days: 2,
  },
  'an hourly series with 580 KB of ATTENDEE': {
    text: () =>
      calendar(vevent('UID:a', 'DTSTART:20200101T100000Z', 'RRULE:FREQ=HOURLY', ...attendees(580_000))),
    days: 30,
  },
  'an hourly series with 1.7 MB of ATTENDEE': {
    text: () =>
      calendar(vevent('UID:a', 'DTSTART:20200101T100000Z', 'RRULE:FREQ=HOURLY', ...attendees(1_700_000))),
    days: 30,
  },
  '10 MB of overrides of one UID': {
    text: () =>
      calendar(
        vevent('UID:a', 'DTSTART:20200101T000000Z', 'RRULE:FREQ=DAILY'),
        lines(10 * MB - 1000, (i) => {
          const at = `2026112${4 + (i % 2)}T${two(i % 24)}${two(Math.floor(i / 24) % 60)}${two(Math.floor(i / 1440) % 60)}Z`;
          return vevent('UID:a', `RECURRENCE-ID:${at}`, `DTSTART:${at}`);
        }),
      ),
    days: 2,
  },
  '10 MB of overrides of one UID, years away': {
    text: () =>
      calendar(
        vevent('UID:a', 'DTSTART:20200101T000000Z', 'RRULE:FREQ=DAILY'),
        lines(10 * MB - 1000, (i) =>
          vevent('UID:a', `RECURRENCE-ID:${second(i)}Z`.replace('2026', '2031'), 'DTSTART:20310101T000000Z'),
        ),
      ),
    days: 2,
  },
  // The same two with fewer properties than a feed may have, so that the rest has to hold.
  '10 MB of case variants of one TZID, padded': {
    text: () =>
      calendar(
        lines(10 * MB - 1000, (i) =>
          vevent(
            `UID:${i}`,
            `DTSTART;TZID=${variant('America/Argentina/ComodRivadavia', i)}:20261124T100000`,
            `SUMMARY:${'a'.repeat(60)}`,
          ),
        ),
      ),
    days: 2,
  },
  '10 MB of overrides of one UID, padded': {
    text: () =>
      calendar(
        vevent('UID:a', 'DTSTART:20200101T000000Z', 'RRULE:FREQ=DAILY'),
        lines(10 * MB - 1000, (i) => {
          const at = `2026112${4 + (i % 2)}T${two(i % 24)}${two(Math.floor(i / 24) % 60)}${two(Math.floor(i / 1440) % 60)}Z`;
          return vevent('UID:a', `RECURRENCE-ID:${at}`, `DTSTART:${at}`, `SUMMARY:${'a'.repeat(200)}`);
        }),
      ),
    days: 2,
  },
  '10 MB of overrides of one UID, years away, padded': {
    text: () =>
      calendar(
        vevent('UID:a', 'DTSTART:20200101T000000Z', 'RRULE:FREQ=DAILY'),
        lines(10 * MB - 1000, (i) =>
          vevent(
            'UID:a',
            `RECURRENCE-ID:${second(i)}Z`.replace('2026', '2031'),
            'DTSTART:20310101T000000Z',
            `SUMMARY:${'a'.repeat(200)}`,
          ),
        ),
      ),
    days: 2,
  },
  '10 MB of events without overrides': {
    text: () =>
      calendar(
        lines(10 * MB - 1000, (i) =>
          vevent(
            `UID:${i}@example.com`,
            'DTSTART;TZID=America/Sao_Paulo:20250101T100000',
            'DTEND;TZID=America/Sao_Paulo:20250101T110000',
            'SUMMARY:Planning',
            `DESCRIPTION:${'a'.repeat(400)}`,
          ),
        ),
      ),
    days: 2,
  },
  'texts of 300 KB': {
    text: () =>
      calendar(
        [
          '<a href="',
          'https://zoom.us/',
          'context={',
          '<!-- --!>',
          ';zoom.us/j/',
          '&amp;',
          '\u2013',
          'href ',
        ].map((part, i) =>
          vevent(
            `UID:${i}`,
            'DTSTART:20261124T100000Z',
            ...['DESCRIPTION', 'LOCATION', 'URL', 'X-GOOGLE-CONFERENCE'].map(
              (name, k) =>
                `${name}:${k ? 'https://a.example.com/' : ''}${part.repeat(Math.floor(240_000 / part.length))}`,
            ),
          ),
        ),
      ),
    days: 2,
  },
  'a description of almost 1 MB': {
    text: () =>
      calendar(
        ...[
          '<a href="',
          'https://zoom.us/',
          'context={',
          '<!-- --!>',
          'href ',
          '&amp;',
          '\u2013',
          '<a title="',
        ].map((part, i) =>
          vevent(
            `UID:${i}`,
            'DTSTART:20261124T100000Z',
            `DESCRIPTION:<a>${part.repeat(Math.floor(999_000 / part.length))}`,
          ),
        ),
      ),
    days: 2,
  },
  'a year of the dearest rules': {
    text: () =>
      calendar(
        lines(10 * MB - 1000, (i) =>
          vevent(
            `UID:${i}`,
            'DTSTART;TZID=America/Sao_Paulo:19000101T000000',
            'RRULE:FREQ=YEARLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYSETPOS=-1;COUNT=9000',
          ),
        ),
      ),
    days: 2,
  },
  'a rule every three minutes with days of length': {
    text: () =>
      calendar(
        lines(MB, (i) =>
          vevent(
            `UID:${i}`,
            'DTSTART:20200101T000000Z',
            'DURATION:P40D',
            `RRULE:FREQ=HOURLY;BYMINUTE=${Array.from({ length: 18 }, (_, k) => k * 3)};BYMONTH=1`,
          ),
        ),
      ),
    days: 2,
  },
  '10 MB of one-character folds': {
    text: () =>
      calendar(
        'BEGIN:VEVENT',
        'UID:a',
        'DTSTART:20261124T100000Z',
        'DESCRIPTION:',
        lines(10 * MB - 1000, () => ' a'),
        'END:VEVENT',
      ),
    days: 2,
  },
  '2.5 MB of events that never end': {
    text: () =>
      calendar(
        lines(2.5 * MB, () => ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'END:VCALENDAR'].join(CRLF)),
        vevent('UID:a', 'DTSTART:20261124T100000Z'),
      ),
    days: 2,
  },
  '10 MB of rules for zones': {
    text: () =>
      calendar(
        lines(10 * MB - 1000, (i) =>
          [
            'BEGIN:VTIMEZONE',
            `TZID:Zone ${i}`,
            'BEGIN:STANDARD',
            'DTSTART:16010101T020000',
            'TZOFFSETFROM:+0200',
            'TZOFFSETTO:+0100',
            'RRULE:FREQ=YEARLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYHOUR=0,1,2,3,4,5,6,7,8,9,10,11;BYSETPOS=-1;COUNT=9999',
            'END:STANDARD',
            'END:VTIMEZONE',
            vevent(`UID:${i}`, `DTSTART;TZID=Zone ${i}:20261124T100000`),
          ].join(CRLF),
        ),
      ),
    days: 2,
  },
  '25 MB of guests with 100,000 parameters': {
    text: () =>
      calendar(
        vevent(
          'UID:a',
          'DTSTART:20261124T100000Z',
          ...Array.from(
            { length: 25 },
            (_, i) =>
              `ATTENDEE${Array.from({ length: 100_000 }, (_, k) => `;P${k}=b`).join('')}:mailto:g${i}@example.com`,
          ),
        ),
      ),
    days: 2,
  },
  '10 MB of END lines': { text: () => calendar(lines(10 * MB - 1000, () => 'END:B')), days: 2 },
  '10 MB of broken lines': { text: () => calendar(lines(10 * MB - 1000, () => 'x')), days: 2 },
  '4,900 EXDATE values in many zones': {
    text: () =>
      calendar(
        vevent(
          'UID:a',
          'DTSTART;TZID=America/Sao_Paulo:20260101T100000',
          'RRULE:FREQ=DAILY',
          ...Array.from(
            { length: 4900 },
            (_, i) =>
              `EXDATE;TZID=${['America/New_York', 'Europe/Berlin', 'Asia/Tokyo'][i % 3]}:${second(i)}`,
          ),
        ),
      ),
    days: 2,
  },
  '50 zones of 20 blocks that match almost': {
    text: () =>
      calendar(
        ...Array.from({ length: 50 }, (_, i) =>
          ZONE(
            `Zone ${i}`,
            'END:DAYLIGHT',
            ...Array.from({ length: 18 }, (_, k) => [
              'BEGIN:STANDARD',
              `DTSTART:2026${two((k % 12) + 1)}${two(k + 1)}T010000`,
              'TZOFFSETFROM:+0100',
              `TZOFFSETTO:+0${k === 17 ? 3 : 1}00`,
              'END:STANDARD',
            ]).flat(),
            'BEGIN:DAYLIGHT',
          ),
        ).flat(),
        ...Array.from({ length: 50 }, (_, i) =>
          vevent(`UID:${i}`, `DTSTART;TZID=Zone ${i}:20261124T1000${two(i)}`),
        ),
      ),
    days: 2,
  },
  'a UID of 1 MB on an hourly series': {
    text: () =>
      calendar(vevent(`UID:${'a'.repeat(900_000)}`, 'DTSTART:20200101T000000Z', 'RRULE:FREQ=HOURLY')),
    days: 30,
  },
  'a title of 1 MB on an hourly series without UID': {
    text: () =>
      calendar(vevent(`SUMMARY:${'a'.repeat(900_000)}`, 'DTSTART:20200101T000000Z', 'RRULE:FREQ=HOURLY')),
    days: 30,
  },
  '1 MB parameters': {
    text: () =>
      calendar(
        ['SUMMARY;A="', 'SUMMARY;A=', 'ATTENDEE;CN="'].map((start, i) =>
          vevent(`UID:${i}`, 'DTSTART:20261124T100000Z', `${start}${'",'.repeat(400_000)}:x TZID=`),
        ),
        vevent('UID:p', 'DTSTART:20261124T100000Z', `SUMMARY${';A=b'.repeat(220_000)}:x`),
        vevent('UID:d', `DTSTART${';A=b'.repeat(220_000)}:20261124T100000Z`),
      ),
    days: 2,
  },
  'a 10 MB feed of guests': {
    text: () =>
      calendar(
        lines(10 * MB - 100_000, (i) => vevent(`UID:${i}`, 'DTSTART:20261124T100000Z', ...attendees(60_000))),
      ),
    days: 2,
  },
  'a 1 MB CN': {
    text: () =>
      calendar(
        vevent(
          'UID:a',
          'DTSTART:20200101T000000Z',
          'RRULE:FREQ=HOURLY',
          `ATTENDEE;CN=${'x'.repeat(900_000)}:mailto:a@example.com`,
        ),
      ),
    days: 30,
  },
  'a feed of one blank 10 MB line': { text: () => calendar(`${' '.repeat(10 * MB - 1000)}x`), days: 2 },
  '400 zone dates that change': {
    text: () =>
      calendar(
        ZONE('Office', `RDATE:${Array.from({ length: 390 }, (_, i) => second(i * 2000))}`),
        vevent('UID:a', 'DTSTART;TZID=Office:20261124T100000'),
      ),
    days: 2,
  },
  'a 100 KB DESCRIPTION on a half-hourly rule': {
    text: () =>
      calendar(
        vevent(
          'UID:a',
          'DTSTART:20200101T100000Z',
          'RRULE:FREQ=HOURLY;BYMINUTE=0,30',
          `DESCRIPTION:${'<a href="https://zoom.us/'.repeat(4000).slice(0, 99_000)}`,
        ),
      ),
    days: 30,
  },
  '1,000 EXDATE lines each with its own custom zone': {
    text: () =>
      calendar(
        ...Array.from({ length: 1000 }, (_, i) => ZONE(`Zone ${i}`)).flat(),
        vevent(
          'UID:a',
          'DTSTART:20260101T100000Z',
          'RRULE:FREQ=DAILY',
          ...Array.from({ length: 1000 }, (_, i) => `EXDATE;TZID=Zone ${i}:${second(i * 3)}`),
        ),
      ),
    days: 2,
  },
};

import { event } from './feeds.ts';

// One event made to take its whole feed with it. Each number gives another one, aimed at the fields that are
// read (`field`), at the limits of a feed (`limit`), or at its time (`time`).

const BLOCK = ['DTSTART:19700101T000000', 'TZOFFSETFROM:+1400', 'TZOFFSETTO:+1400'];
const zone = (id: string, blocks = 1) => [
  'BEGIN:VTIMEZONE',
  `TZID:${id}`,
  ...Array.from({ length: blocks }, () => ['BEGIN:STANDARD', ...BLOCK, 'END:STANDARD']).flat(),
  'END:VTIMEZONE',
];
const stamp = (i: number) =>
  `${new Date(Date.UTC(2026, 10, 24, 11, 0, i)).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;

export const LIMITS: Record<string, (n: number) => string[]> = {
  'nested blocks': (n) => [...Array(n % 60).fill('BEGIN:A'), ...Array(n % 60).fill('END:A')],
  'nested blocks that never end': (n) => Array(n % 60).fill('BEGIN:VALARM'),
  'events that never end': (n) => Array(n % 60).fill('BEGIN:VEVENT'),
  'the end of the calendar': () => ['END:VCALENDAR'],
  'a zone and a name of the calendar in an alarm': () => [
    'BEGIN:VALARM',
    'X-WR-TIMEZONE:Pacific/Kiritimati',
    'X-WR-CALNAME:ana@example.com',
    'END:VALARM',
  ],
  'a block of a zone': () => ['BEGIN:STANDARD', 'DTSTART:20200101T000000', ...BLOCK.slice(1), 'END:STANDARD'],
  'the zones of the others': () => [...zone('Office'), ...zone('Late')],
  'many zones': (n) => Array.from({ length: 1 + (n % 60) }, (_, i) => zone(`Z${i}`)).flat(),
  'zones with many blocks': () =>
    ['Z1', 'Z2', 'Z3'].flatMap((id) => [...zone(id, 399), `EXDATE;TZID=${id}:20261124T100000`]),
  'a zone that never ends': () => ['BEGIN:VTIMEZONE', 'TZID:Late', 'BEGIN:STANDARD', ...BLOCK],
  'added dates': (n) => [
    `RDATE:${Array.from({ length: 4900 + (n % 120) }, (_, i) => stamp(i)).join(',')}`,
    'RRULE:FREQ=HOURLY;BYMINUTE=0,5,10,15,20,25,30,35,40,45,50,55',
  ],
  'excluded dates': (n) => [
    'RRULE:FREQ=DAILY',
    `EXDATE:${Array(4900 + (n % 120))
      .fill('20261120T100000Z')
      .join(',')}`,
  ],
  guests: (n) =>
    Array.from({ length: 495 + (n % 10) }, (_, i) => `ATTENDEE;CN=\x01${'\x01'.repeat(250)}:${i}`),
  parameters: (n) => [`ATTENDEE${';X=1'.repeat(n * 10)}:mailto:ana@example.com`],
  'a long property': (n) => [`DESCRIPTION:${'a '.repeat(499_985 + (n % 30))}`],
};
/** Too dear for more than a few. */
export const PROPERTIES = (n: number) => [Array(n).fill('X-A:1').join('\r\n')];

const LENGTHS = [
  0, 1, 199, 200, 201, 400, 401, 499, 501, 999, 1001, 1650, 1700, 2000, 2001, 4001, 8200, 20_001,
];
const FILL = ['a', 'é', '\u{1F600}', '́', '\x01', '"', '\\', '&#xD800;', '<p>', ' ', ',', ';', ':', '%'];
const LINKS = [
  'https://zoom.us/j/1?x=',
  'https://teams.microsoft.com/l/meetup-join/',
  'https://example.com/',
  'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fzoom.us%2Fj%2F1%3Fx%3D',
  'https://zoom.us/j/1?context={"',
  'zoom.us/my/',
  'mailto:',
  'mailto:a@',
];
const TEXTS = [
  'SUMMARY',
  'DESCRIPTION',
  'LOCATION',
  'URL',
  'STATUS',
  'CONFERENCE',
  'X-GOOGLE-CONFERENCE',
  'X-MICROSOFT-SKYPETEAMSMEETINGURL',
  'X-ALT-DESC',
  'ORGANIZER',
  'ATTENDEE',
  'SEQUENCE',
  'CLASS',
];
const PARAMS = ['', '', ';CN=', ';PARTSTAT=', ';EMAIL=', ';TZID=', ';VALUE=', ';LANGUAGE='];
const DATES = [
  '20261124T130000Z',
  '20261124T130000',
  ';VALUE=DATE:20261124',
  ';TZID=Africa/Monrovia:19000101T000000',
  ';TZID=Mars/Olympus:20261124T130000',
  ';TZID=Office:20261124T130000',
  '19000101T000000Z',
  '18991231T235959Z',
  '00010101T000000Z',
  '99981231T235959Z',
  '99991231T235959Z',
  ';VALUE=DATE:99991231',
  '20261124T240000Z',
  'soon',
  '',
];
const RULES = [
  'FREQ=DAILY',
  'FREQ=YEARLY;UNTIL=99991231T235959Z',
  'FREQ=HOURLY;BYMINUTE=0,10,20,30,40,50',
  'FREQ=WEEKLY;BYDAY=TU;COUNT=3',
  'FREQ=DAILY;INTERVAL=9999',
  'FREQ=MONTHLY;BYMONTHDAY=31;BYMONTH=2',
  'FREQ=DAILY;UNTIL=20261124',
  'FREQ=NEVER',
];

const block = (start: string, rule: string) => [
  'BEGIN:STANDARD',
  `DTSTART:${start}T000000`,
  'TZOFFSETFROM:+0300',
  'TZOFFSETTO:+0300',
  `RRULE:FREQ=YEARLY;${rule}`,
  'END:STANDARD',
];
/** A zone in an event that is dear to follow, and the line that asks for it. */
export const DEAR_ZONE = (id: string, blocks: number, start: string, rule: string) => [
  'BEGIN:VTIMEZONE',
  `TZID:${id}`,
  ...Array.from({ length: blocks }, () => block(start, rule)).flat(),
  'END:VTIMEZONE',
];
const ZONE_RULES = [
  'BYDAY=MO,TU;COUNT=999999',
  'BYDAY=MO,TU;COUNT=7000',
  'BYDAY=MO,TU;UNTIL=20200101T000000Z',
  'BYDAY=MO,TU;UNTIL=19691231T000000Z',
  'BYMONTH=4;BYMONTHDAY=31',
  'BYMONTH=2;BYMONTHDAY=30;COUNT=5',
  'BYMONTH=1,12;BYDAY=1SU,-1SU;COUNT=600',
  'BYMONTHDAY=1,2;INTERVAL=3',
];
const often = (n: number) => `RRULE:FREQ=HOURLY;BYMINUTE=${Array.from({ length: n }, (_, i) => i).join(',')}`;
export const OFTEN = often(24);
const DEAR_RULES = [
  'RRULE:FREQ=HOURLY;BYMINUTE=0,20,40;BYSECOND=0,1,2,3,4,5,6,7;BYDAY=TU',
  'RRULE:FREQ=MONTHLY;BYDAY=MO;BYHOUR=0,12;COUNT=900',
  'RRULE:FREQ=YEARLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYHOUR=0,1,2,3,4,5,6,7,8,9,10,11;BYMINUTE=0,30',
  'RRULE:FREQ=YEARLY;BYMONTHDAY=31;BYMONTH=2,4,6',
  'RRULE:FREQ=DAILY;COUNT=40000',
  'RRULE:FREQ=HOURLY;BYSETPOS=2;COUNT=5000',
  'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1,1,2;BYHOUR=0,1,2,3',
  'RRULE:FREQ=WEEKLY;INTERVAL=7;BYDAY=MO,TU,WE;BYHOUR=9,10;COUNT=3000',
];
const DEAR_TEXT = [
  'a ',
  'https://a ',
  '<p>',
  '<!--',
  '&#',
  '\\n',
  'zoom.us/j/',
  '?context={',
  '\u{1F468}\u200D',
  'e\u0301',
  '<a ',
];

export function hostileEvent(seed: number, kind: 'field' | 'limit' | 'time'): string[] {
  let state = seed;
  const int = (most: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return Math.floor((state / 0x7fffffff) * most);
  };
  const pick = <T>(of: readonly T[]) => of[int(of.length)] as T;
  const when = (name: string) => `${name}${pick(DATES).replace(/^(?!;)/, ':')}`;
  const start = int(3) > 0 ? 'DTSTART:20261124T130000Z' : when('DTSTART');
  const uid = `UID:hostile${seed}`;
  if (kind === 'limit') return event(uid, start, ...(LIMITS[pick(Object.keys(LIMITS))]?.(seed) ?? []));
  if (kind === 'time') {
    /** Mostly small, and now and then as large as it gets. */
    const size = (most: number) => Math.floor(most ** (((int(1000) + 1) / 1000) ** 2.5));
    const zones = () =>
      Array.from({ length: 1 + size(3) }, (_, i) => [
        ...DEAR_ZONE(`D${i}`, size(30), pick(['19000101', '00010101', '19700101']), pick(ZONE_RULES)),
        `EXDATE;TZID=D${i}:20261120T100000`,
      ]).flat();
    const texts = () =>
      Array.from({ length: 1 + int(3) }, () => {
        const piece = pick(DEAR_TEXT);
        return `${pick(TEXTS)}:${piece.repeat(size(300_000 / piece.length))}`;
      });
    const parts = () =>
      pick([
        () => [Array(size(50_000)).fill('X-A:1').join('\r\n')],
        () => [Array(size(5000)).fill('BEGIN:A\r\nX:1\r\nEND:A').join('\r\n')],
        () => [`DESCRIPTION:a${'\r\n b'.repeat(size(50_000))}`],
        () =>
          Array.from(
            { length: size(3000) },
            (_, i) => `ATTENDEE;CN=${i}${';X=1'.repeat(int(30))}:mailto:g${i}@a.example`,
          ),
        () => [`EXDATE:${Array(size(4900)).fill('20261120T100000Z').join(',')}`],
        () => [`RDATE:${Array.from({ length: size(4900) }, (_, i) => stamp(i)).join(',')}`],
        () => Array.from({ length: size(300) }, (_, i) => `EXDATE;TZID=Z${i}:20261120T100000`),
      ])();
    const some = pick([zones, ...Array(5).fill(texts), ...Array(6).fill(parts)]);
    const rule = pick([OFTEN, often(size(24)), ...DEAR_RULES]);
    const begin = pick([
      'DTSTART:20261124T130000Z',
      'DTSTART:20261101T000000Z',
      'DTSTART;TZID=D0:20261124T100000',
    ]);
    const more = pick([[], ['DURATION:P300D'], ['DURATION:PT1H']]);
    const lines = event(uid, begin, ...more, ...(int(5) === 0 ? [rule] : []), ...some());
    return int(3) === 0 ? lines.filter((l) => !l.startsWith('UID')) : lines;
  }
  const value = () => pick([...LINKS, '', '']) + pick(FILL).repeat(pick(LENGTHS));
  const text = () => {
    const param = pick(PARAMS);
    return `${pick(TEXTS)}${param && `${param}"${value().replaceAll('"', '')}"`}:${value()}`;
  };
  return event(
    pick([uid, uid, `UID:hostile${'u'.repeat(1980 + int(30))}${seed}`]),
    start,
    ...pick([[], [when('DTEND')], ['DURATION:P99999W'], ['DURATION:PT0S'], ['DURATION:x']]),
    ...pick([[], [], [`RRULE:${pick(RULES)}`], [when('RDATE')], [when('RECURRENCE-ID')]]),
    ...pick([[], [], [when('EXDATE')], ['X-MICROSOFT-CDO-ALLDAYEVENT:TRUE']]),
    ...Array.from({ length: 1 + int(4) }, text),
  );
}

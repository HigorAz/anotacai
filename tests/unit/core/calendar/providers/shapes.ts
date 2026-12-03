import { feed } from './feeds.ts';

/** Events of all shapes, odd ones too. `forced` ones hold a line nobody reads, so that none is left out. */
export function shapes(n: number, seed: number, forced: boolean): string {
  let state = seed;
  const int = (most: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return Math.floor((state / 0x7fffffff) * most);
  };
  const pick = <T>(of: T[]) => of[int(of.length)] as T;
  const date = () => {
    const days = pick([int(30) - 15, int(30) - 15, int(4000) - 3000]);
    return new Date(Date.UTC(2026, 10, 24) + days * 86_400_000)
      .toISOString()
      .slice(0, 10)
      .replaceAll('-', '');
  };
  const time = () => `T${String(int(24)).padStart(2, '0')}0000`;
  const alarm = ['BEGIN:VALARM', 'TRIGGER:-PT15M', 'DURATION:PT5M', 'DTSTART:20200101T000000Z', 'END:VALARM'];
  const one = (i: number): string[] => {
    const start = date();
    const zone = pick(['Z', 'Z', '', ';TZID=America/Sao_Paulo']);
    const stamp = (name: string, d: string) =>
      zone.startsWith(';') ? `${name}${zone}:${d}${time()}` : `${name}:${d}${time()}${zone}`;
    const lines = [
      pick([
        `UID:${i}`,
        `UID:${i}`,
        `UID:${i}`,
        `UID:u${int(40)}`,
        'UID:',
        'UID: ',
        'X-NO:UID',
        `UID;X=1:${i}\r\n x`,
      ]),
      pick([
        stamp('DTSTART', start),
        stamp('DTSTART', start),
        `DTSTART;VALUE=DATE:${start}`,
        stamp('dtstart', start),
        `DTSTART:${start.slice(0, 5)}\r\n ${start.slice(5)}T100000Z`,
      ]),
      ...pick([[], [], [`SEQUENCE:${int(3)}`], ['SEQUENCE:x']]),
      ...pick([[], [], [], alarm]),
      ...pick([
        [stamp('DTEND', start)],
        [stamp('DTEND', start)],
        [],
        [stamp('DTEND', date())],
        ['DURATION:PT1H'],
        ['DURATION:P900D'],
        ['DTEND:soon'],
      ]),
      ...pick([
        [],
        [],
        [],
        [],
        alarm,
        ['RRULE:FREQ=YEARLY'],
        [`RDATE:${date()}T100000Z`],
        ['X-A:b\r\n  c'],
        ['', 'DTSTART'],
        ['EXDATE:x'],
        ['BEGIN:VALARM'],
        ['END:VALARM'],
        ['STATUS:CANCELLED'],
        [`RECURRENCE-ID;VALUE=DATE:${date()}`],
        [stamp('RECURRENCE-ID', date())],
      ]),
      `SUMMARY:${i}`,
    ];
    const end = pick([
      ['END:VEVENT'],
      ['END:VEVENT'],
      ['END:VEVENT'],
      ['END:VEVENT'],
      ['END:VEVENT'],
      ['END:VEVENT'],
      ['end:vevent'],
      ['END:VEV\r\n ENT'],
      ['END:VEVENT '],
      [],
    ]);
    const begin = pick(['BEGIN:VEVENT', 'BEGIN:VEVENT', 'BEGIN:VEVENT', 'BEGIN:VEVENT', 'begin:vevent']);
    return [begin, ...(forced ? ['a line nobody reads'] : []), ...lines, ...end];
  };
  // Many calendars in one text, so that blocks that never end do not add up.
  const some = (k: number) => feed(...Array.from({ length: 10 }, (_, i) => one(k * 10 + i)));
  return Array.from({ length: n / 10 }, (_, k) => some(k)).join('');
}

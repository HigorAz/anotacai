import { describe, expect, test, vi } from 'vitest';
import type { NormalizedEvent } from '../../../../../src/core/calendar/event.ts';
import { type FeedEvents, readFeed } from '../../../../../src/core/calendar/providers/icsEvents.ts';
import {
  FeedError,
  OutOfTime,
  Share,
  TooDear,
  Work,
} from '../../../../../src/core/calendar/providers/icsLimits.ts';
import { readText } from '../../../../../src/core/calendar/providers/icsText.ts';
import { heldFormatters } from '../../../../../src/core/calendar/zone.ts';
import { shown, sized } from '../../../seeds.ts';
import { event, feed, ids, list, NOW, provider, starts } from './feeds.ts';
import { HOSTILE } from './hostile.ts';
import { cost, OUTCOME, TODAY } from './icsCostSupport.ts';
import { shapes } from './shapes.ts';

// Seeds of the feeds of all shapes, 1,000 events each: 50 with ANOTACAI_SEEDS set, 5 otherwise.
const SHAPE_SEEDS = sized(50, 5);

/** Ten years of meetings, made up, as Google writes them. */
function tenYears(n: number) {
  const first = Date.UTC(2017, 0, 1);
  const day = (i: number) =>
    new Date(first + Math.floor((i * 3652) / n) * 86_400_000).toISOString().slice(0, 10);
  const stamp = (i: number) => `${day(i).replaceAll('-', '')}T1${i % 10}`;
  const fold = (line: string) => line.replace(/(.{70})(?=.)/g, '$1\r\n ');
  const events = Array.from({ length: n }, (_, i) =>
    [
      'BEGIN:VEVENT',
      `DTSTART:${stamp(i)}0000Z`,
      `DTEND:${stamp(i)}3000Z`,
      'DTSTAMP:20261124T120000Z',
      'ORGANIZER;CN=Ana Souza:mailto:ana@example.com',
      `UID:${i.toString(36).padStart(26, 'a')}@google.com`,
      fold(
        'ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN=Ana Souza;X-NUM-GUESTS=0:mailto:ana@example.com',
      ),
      'X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij',
      'CREATED:20200101T000000Z',
      fold(`DESCRIPTION:Pauta da reuni\u00E3o ${i}\\, com o time\\nNotas e pr\u00F3ximos passos`),
      'LAST-MODIFIED:20200102T000000Z',
      'LOCATION:Sala 4',
      'SEQUENCE:0',
      'STATUS:CONFIRMED',
      `SUMMARY:Reuni\u00E3o ${i}`,
      'TRANSP:OPAQUE',
      'END:VEVENT',
    ].join('\r\n'),
  );
  const inWindow = Array.from({ length: n }, (_, i) => i).filter((i) =>
    ['2026-11-24', '2026-11-25'].includes(day(i)),
  );
  return {
    text: feed(['X-WR-TIMEZONE:America/Sao_Paulo'], events),
    titles: inWindow.map((i) => `Reuni\u00E3o ${i}`),
  };
}

// The limit is 2,000 on the owner's Mac; see the report for what was measured.
test.each([15_000, 30_000])('ten years of %i meetings are read', { timeout: 120_000 }, async (n) => {
  const { text, titles } = tenYears(n);
  const { events, total, detail } = await cost(text, 2);
  expect(detail).toBeUndefined();
  expect(titles.length).toBeGreaterThan(5);
  expect(events.map((e) => e.title).sort()).toEqual(titles.sort());
  expect(total).toBeLessThan(4000);
});

describe('an event that cannot touch the window is left out unread', () => {
  // Two days outside the 23rd to the 9th, as zones can move a date.
  const near = {
    zones: ['20251124T000000', '20271124T000000'] as [string, string],
    events: ['2026-11-21', '2026-12-11'] as [string, string],
  };
  /** Whether an event is read, and not left out. */
  const isRead = async (...lines: string[]) => {
    const text = await readText(feed(event('UID:x', ...lines)), near, new Work(() => 0));
    expect(text.events.length + text.leftOut.size).toBe(1);
    return text.events.length === 1;
  };
  const read = async (...lines: string[]) => {
    const { ics } = provider([feed(event('UID:x', ...lines))]);
    const events = await ics.listEvents(...TODAY);
    return { events: events.length, detail: (await ics.status()).detail };
  };

  test.each([
    ['20261120', false],
    ['20261121', true],
    ['20261211', true],
    ['20261212', false],
  ])('one on %s: read %s', async (date, isOne) => {
    expect(await isRead(`DTSTART:${date}T100000Z`, `DTEND:${date}T110000Z`)).toBe(isOne);
    expect(await isRead(`DTSTART;VALUE=DATE:${date}`, `DTEND;VALUE=DATE:${date}`)).toBe(isOne);
    expect(await isRead(`DTSTART;TZID=America/Sao_Paulo:${date}T100000`)).toBe(isOne || date === '20261120');
  });

  test.each(['20261120', '20261121'])('one that ends on %s', async (date) => {
    expect(await isRead('DTSTART:20261118T100000Z', `DTEND:${date}T110000Z`)).toBe(date === '20261121');
  });

  test.each([
    ['a rule', ['DTSTART:20200101T130000Z', 'RRULE:FREQ=DAILY']],
    ['a rule in small letters', ['DTSTART:20200101T130000Z', 'rrule:FREQ=DAILY']],
    ['a rule with a parameter', ['DTSTART:20200101T130000Z', 'RRULE;X-A=1:FREQ=DAILY']],
    ['a rule folded in its name', ['DTSTART:20200101T130000Z', 'RRU\r\n LE:FREQ=DAILY']],
    ['added dates', ['DTSTART:20200101T130000Z', 'RDATE:20261124T130000Z']],
    ['an original date', ['RECURRENCE-ID:20200101T130000Z', 'DTSTART:20261124T130000Z']],
    ['a long length', ['DTSTART:20200101T130000Z', 'DURATION:P9999D']],
    [
      'a long length after an alarm',
      ['DTSTART:20200101T130000Z', 'BEGIN:VALARM', 'DURATION:PT5M', 'END:VALARM', 'DURATION:P9999D'],
    ],
    ['a late end', ['DTSTART:20200101T130000Z', 'DTEND:20270101T130000Z']],
    [
      'a late end after an alarm',
      ['DTSTART:20200101T130000Z', 'BEGIN:VALARM', 'TRIGGER:-PT5M', 'END:VALARM', 'DTEND:20270101T130000Z'],
    ],
    [
      'a late end, and an early one in an alarm',
      [
        'DTSTART:20200101T130000Z',
        'DTEND:20270101T130000Z',
        'BEGIN:VALARM',
        'DTEND:20200101T130000Z',
        'END:VALARM',
      ],
    ],
    ['a start folded in two', ['DTSTART:2026\r\n 1124T130000Z', 'DTEND:20261124T140000Z']],
    ['an end folded in two', ['DTSTART:20200101T130000Z', 'DTEND:2027010\r\n 1T130000Z']],
    [
      'a start in an alarm before it',
      ['BEGIN:VALARM', 'DTSTART:20200101T130000Z', 'END:VALARM', 'DTSTART:20261124T130000Z'],
    ],
  ])('not one with %s', async (_, lines) => {
    expect((await read(...lines)).events).toBe(1);
  });

  // What is read alike, but not surely.
  test.each([
    ['a line without a name', ['odd']],
    ['two ends', ['DTEND:20200101T140000Z', 'DTEND:20200101T150000Z']],
    ['two UIDs', ['UID:y']],
    ['an end that is no date', ['DTEND:20200101T140000Zx']],
    ['an end that does not exist', ['DTEND:20200231T140000Z']],
    ['an excluded date', ['EXDATE:20200101T130000Z']],
    ['another event in it', ['BEGIN:VEVENT', 'END:VEVENT']],
    ['another event in it, with a folded end', ['BEGIN:VEVENT', 'END:VEV\r\n ENT']],
    ['a calendar in it', ['BEGIN:VCALENDAR', 'END:VCALENDAR']],
    ['a block that does not end', ['BEGIN:VALARM']],
    ['a block that does not begin', ['END:VALARM']],
    ['blocks that cross', ['BEGIN:A', 'BEGIN:B', 'END:A', 'END:B']],
    ['an end in small letters', ['end:vevent']],
    ['a folded end', ['END:VEV\r\n ENT']],
    ['an end that goes on in the next line', ['END:VEVENT\r\n X']],
    ['another event in it, in small letters', ['begin:vevent', 'end:vevent']],
    ['a folded rule', ['RRU\r\n LE:FREQ=DAILY']],
    ['a folded added date', ['RDA\r\n TE:20261124T130000Z']],
    ['a folded excluded date', ['EXDA\r\n TE:20261124T130000Z']],
    ['a folded original date', ['RECUR\r\n RENCE-ID:20261124T130000Z']],
  ])('nor one with %s', async (_, lines) => {
    const text = await readText(
      feed(event('UID:x', 'DTSTART:20200101T130000Z', ...lines)),
      near,
      new Work(() => 0),
    );
    expect(text.leftOut.size).toBe(0);
  });

  test('nor one with a zone in it, which is for all events', async () => {
    const zone = [
      'BEGIN:VTIMEZONE',
      'TZID:Office',
      'BEGIN:STANDARD',
      'DTSTART:19700101T000000',
      'TZOFFSETFROM:-0500',
      'TZOFFSETTO:-0500',
      'END:STANDARD',
      'END:VTIMEZONE',
    ];
    expect(await isRead('DTSTART:20200101T100000Z', ...zone)).toBe(true);
    const text = feed(
      event('UID:far', 'DTSTART:20200101T100000Z', ...zone),
      event('DTSTART;TZID=Office:20261124T100000'),
    );
    const [found] = await list(text, '2026-11-24', 1);
    expect(found?.start).toBe('2026-11-24T10:00:00-05:00');
    expect(found).not.toHaveProperty('unknownZone');
  });

  test.each([
    ['a time', ['DTSTART:20200101T130000Z'], '2026-11-24T13:00:00Z'],
    ['a time in a zone', ['DTSTART;TZID=America/Sao_Paulo:20200101T220000'], '2026-11-25T01:00:00Z'],
    ['a day', ['DTSTART;VALUE=DATE:20200101'], '2026-11-24T00:00'],
    [
      'a flagged day',
      ['DTSTART:20200101T000000', 'DTEND:20200102T000000', 'X-MICROSOFT-CDO-ALLDAYEVENT:TRUE'],
      '2026-11-24T00:00',
    ],
  ])('an override by date has the id it has when %s that is left out is read', async (_, lines, id) => {
    const override = event('RECURRENCE-ID;VALUE=DATE:20261124', 'DTSTART:20261124T150000Z', 'DURATION:PT1H');
    const masters = [
      event('SEQUENCE:1', ...lines),
      ['BEGIN:VEVENT', 'UID:other', 'DTSTART:20200101', 'END:VEVENT'],
    ];
    const texts = [feed(...masters, override), feed(override, ...masters)];
    for (const text of texts) {
      expect((await readText(text, near, new Work(() => 0))).leftOut.size).toBe(2);
      const forced = text.replaceAll('BEGIN:VEVENT', 'BEGIN:VEVENT\r\na line nobody reads');
      expect((await readText(forced, near, new Work(() => 0))).leftOut.size).toBe(0);
      const found = await list(text, '2026-11-24', 1);
      expect(found).toEqual(await list(forced, '2026-11-24', 1));
      expect(ids(found)).toEqual([`weekly@example.com:${id}`]);
    }
  });

  test('nor one of a calendar in a calendar', async () => {
    const inner = feed(event('UID:x', 'DTSTART:20200101T130000Z'));
    const { leftOut } = await readText(feed([inner.trimEnd()]), near, new Work(() => 0));
    expect(leftOut.size).toBe(0);
  });

  test('nor one whose first line goes on in the next', async () => {
    const odd = ['BEGIN:VEVENT\r\n X:1', 'UID:x', 'DTSTART:20200101T130000Z', 'END:VEVENT'];
    const { events, leftOut } = await readText(feed(odd), near, new Work(() => 0));
    expect([events.length, leftOut.size]).toEqual([0, 0]);
  });

  test('nor one that is a newer revision of an event that is listed', async () => {
    const old = event('DTSTART:20261124T130000Z', 'SEQUENCE:1');
    const moved = (...sequence: string[]) =>
      event('DTSTART:20270601T130000Z', 'DTEND:20270601T140000Z', ...sequence);
    const listed = async (...parts: string[][]) => (await list(feed(...parts), '2026-11-24', 1)).length;
    expect(await listed(old, moved('SEQUENCE:2'))).toBe(0);
    expect(await listed(moved('SEQUENCE:2'), old)).toBe(0);
    expect(await listed(old, moved('SEQUENCE:1'))).toBe(0); // of equal ones the last counts
    expect(await listed(moved('SEQUENCE:1'), old)).toBe(1);
    expect(await listed(old, moved())).toBe(1);
    // The newest of those that are left out counts, and of equal ones the last.
    expect(await listed(moved('SEQUENCE:1'), old, moved('SEQUENCE:1'))).toBe(0);
    expect(await listed(moved('SEQUENCE:2'), old, moved('SEQUENCE:0'))).toBe(0);
    const long = `UID:${'a'.repeat(60)}\\,\r\n ${'b'.repeat(40)}@example.com`;
    expect(
      await listed(
        event(long, 'DTSTART:20261124T130000Z'),
        event(long, 'DTSTART:20270601T130000Z', 'DTEND:20270601T140000Z', 'SEQUENCE:1'),
      ),
    ).toBe(0);
  });

  test.each([
    ['without UID', []],
    ['with an empty UID', ['UID:']],
    ['with a blank UID', ['UID:  ']],
  ])('events %s are no revisions of each other', async (_, uid) => {
    const plain = (...lines: string[]) => ['BEGIN:VEVENT', ...uid, ...lines, 'END:VEVENT'];
    const text = feed(
      plain('DTSTART:20261124T130000Z', 'SUMMARY:One'),
      plain('DTSTART:20270601T130000Z', 'SEQUENCE:5'),
      plain('DTSTART:20261124T140000Z', 'SUMMARY:Two'),
    );
    expect((await list(text, '2026-11-24', 1)).map((e) => e.title)).toEqual(['One', 'Two']);
  });

  test('bad dates far away are still counted', async () => {
    expect((await read('DTSTART:20200230T100000Z', 'DTEND:soon')).detail).toContain('1 event');
    expect((await read('DTSTART:20200101T100000Z', 'DTSTART:20200101T110000Z')).detail).toContain('1 event');
    expect((await read('DTSTART:20200101X')).detail).toContain('1 event');
    expect((await read('DTSTART:20200101T250000Z')).detail).toContain('1 event');
    expect((await read('DTSTART:20200101Z')).detail).toContain('1 event');
    const long = feed(event(`UID:${'a'.repeat(2001)}`, 'DTSTART:20200101T100000Z'));
    const { ics } = provider([long]);
    await ics.listEvents(...TODAY);
    expect((await ics.status()).detail).toContain('1 event');
    expect((await read('BEGIN:VALARM', 'DTSTART:20200101T100000Z', 'END:VALARM')).detail).toContain(
      '1 event',
    );
  });

  test(`${shown(SHAPE_SEEDS * 1000)} events of all shapes give what they give when none is left out`, {
    timeout: 120_000,
  }, async () => {
    const [from, to] = TODAY;
    const keepFrom = new Date(from.getTime() - 86_400_000);
    const keepTo = new Date(to.getTime() + 14 * 86_400_000);
    const options = { calendarId: 'x', from, to, keepFrom, keepTo, now: from, timeZone: 'America/Sao_Paulo' };
    let listed = 0;
    let left = 0;
    for (let seed = 1; seed <= SHAPE_SEEDS; seed++) {
      const give = async (forced: boolean) =>
        readFeed(shapes(1000, seed, forced), { ...options, work: new Work(() => 0) });
      const [read, all] = [await give(false), await give(true)];
      // Events at one time have no order of their own.
      const inOrder = (events: NormalizedEvent[]) =>
        events.map((e) => JSON.stringify(e, Object.keys(e).sort())).sort();
      expect(inOrder(read.events)).toEqual(inOrder(all.events));
      expect(inOrder(read.later)).toEqual(inOrder(all.later));
      expect([read.bad, read.tooMany]).toEqual([all.bad, all.tooMany]);
      listed += read.events.length + read.later.length;
      left += (await readText(shapes(1000, seed, false), near, new Work(() => 0))).leftOut.size;
    }
    // The events were not all the same, and many were left out.
    expect(listed).toBeGreaterThan(SHAPE_SEEDS * 40);
    expect(left).toBeGreaterThan(SHAPE_SEEDS * 20);
  });
});

test('guests and other properties keep 20 parameters', async () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => `;X-${i}=a`).join('');
  const read = async (line: string) =>
    (await list(feed(event('DTSTART:20261124T130000Z', line)), '2026-11-24', 1))[0];
  const guest = (n: number) => `ATTENDEE${many(n)};CN="Souza; Ana: A"${many(100_000)}:mailto:ana@example.com`;
  expect((await read(guest(19)))?.attendees).toEqual([{ name: 'Souza; Ana: A', email: 'ana@example.com' }]);
  expect((await read(guest(20)))?.attendees).toEqual([{ email: 'ana@example.com' }]);
  expect((await read(guest(20)))?.attendeesKnown).toBe(true);
  expect((await read(`SUMMARY${many(1000)}:Planning: part 2`))?.title).toBe('Planning: part 2');
  expect((await read(`SUMMARY;X-A="b:${'c'.repeat(50)}":Planning`))?.title).toBe('Planning');
});

test('a series with many excluded dates gives the app a turn while they are read', async () => {
  let ms = 0;
  const { ics } = provider(
    [
      feed(
        event(
          'DTSTART:20260101T130000Z',
          'RRULE:FREQ=DAILY',
          `EXDATE:${Array(4800).fill('20261124T130000Z').join(',')}`,
        ),
      ),
    ],
    {
      now: () => {
        ms += 0.8; // 300 looks for the dates, and an event may cost 300
        return new Date(Date.parse(NOW) + ms);
      },
    },
  );
  let turns = 0;
  let on = true;
  const turn = () => {
    turns++;
    if (on) setImmediate(turn);
  };
  setImmediate(turn);
  await ics.listEvents(...TODAY);
  on = false;
  expect(turns).toBeGreaterThan(7);
});

test('every named outcome is of a feed that exists', () => {
  expect(Object.keys(HOSTILE)).toEqual(expect.arrayContaining(Object.keys(OUTCOME)));
});

describe('limits, on both sides', () => {
  const detailOf = async (text: string) => {
    const { ics } = provider([text]);
    const events = await ics.listEvents(...TODAY);
    return { events, detail: (await ics.status()).detail };
  };
  const today = event('DTSTART:20261124T130000Z', 'DTEND:20261124T140000Z');
  const at = 'feed 1 (cal1.example.com): ';

  describe('the time of a component', () => {
    const line = (n: number) => Array(n).fill('X-A:1').join('\r\n');
    const zone = (id: string, ...more: string[]) => [
      'BEGIN:VTIMEZONE',
      `TZID:${id}`,
      ...['BEGIN:STANDARD', 'DTSTART:19700101T000000', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0500', ...more],
      'END:STANDARD',
      'END:VTIMEZONE',
    ];
    const [from, to] = TODAY;
    const options = { calendarId: 'x', from, to, keepFrom: from, keepTo: to, now: from, timeZone: 'UTC' };
    /** Reads with a clock that goes on at each look. */
    const read = async (text: string, step: number, most = 1e9) => {
      let ms = 0;
      const work = new Work(() => (ms += step), most);
      const { events, bad, incomplete } = await readFeed(text, { ...options, work });
      const sorted = events.toSorted((x, y) => Date.parse(x.start) - Date.parse(y.start));
      return {
        ids: sorted.map((e) => e.id.split(':')[0]),
        starts: sorted.map((e) => e.start),
        bad,
        incomplete,
      };
    };
    const ordinary = ['a', 'b'].map((id) => event(`UID:${id}`, 'DTSTART:20261124T100000Z'));
    const [a = [], b = []] = ordinary;

    test('is 300 ms: over it an event is counted and the rest of it is not read', async () => {
      // 64 lines for each look: 6,400 are 100 looks.
      const long = event('UID:long', 'DTSTART:20261124T100000Z', line(6400));
      expect(await read(feed(a, long, b), 2.5)).toMatchObject({ ids: ['a', 'long', 'b'], bad: 0 });
      expect(await read(feed(a, long, b), 3.5)).toMatchObject({
        ids: ['a', 'b'],
        bad: 1,
        incomplete: undefined,
      });
      for (const odd of [['END:VEVENTS'], ['END:VEVENT\r\n X'], ['BEGIN:A'], ['BEGIN:VTIMEZONE', 'TZID:Z']]) {
        const more = event('UID:long', 'DTSTART:20261124T100000Z', line(6400), ...odd, line(64_000));
        expect(await read(feed(a, more, b), 3.5), odd[0]).toMatchObject({ ids: ['a', 'b'], bad: 1 });
      }
      // What is nested in it is its own, however many blocks there are.
      const blocks = Array(1000)
        .fill(`BEGIN:A\r\n${line(64)}\r\nEND:A`)
        .join('\r\n');
      const nested = event('UID:long', 'DTSTART:20261124T100000Z', blocks);
      expect(await read(feed(a, nested, b), 3.5)).toMatchObject({ ids: ['a', 'b'], bad: 1 });
      // One that does not end, and one that is not an event.
      const open = ['BEGIN:VEVENT', line(64_000)];
      expect(await read(feed(a, open, b), 3.5)).toMatchObject({ ids: ['a', 'b'], bad: 0 });
      expect(await read(feed(a, b, open), 3.5)).toMatchObject({ ids: ['a', 'b'], bad: 0 });
      const task = ['BEGIN:VTODO', line(64_000), 'END:VTODO'];
      expect(await read(feed(a, task, b), 3.5)).toMatchObject({ ids: ['a', 'b'], bad: 0 });
      const odd = ['BEGIN:X (Y', line(64_000), 'END:X (Y'];
      expect(await read(feed(a, odd, b), 3.5)).toMatchObject({ ids: ['a', 'b'], bad: 0 });
    });

    test('is for each on its own, also behind a CR', async () => {
      const long = (id: string) => event(`UID:${id}`, 'DTSTART:20261124T100000Z', line(5000));
      const text = feed(...['c', 'd', 'e', 'f', 'g'].map(long));
      expect((await read(text, 3)).ids).toEqual(['c', 'd', 'e', 'f', 'g']);
      const dear = feed(a, event('UID:long', 'DTSTART:20261124T100000Z', line(64_000)), b);
      expect(await read(dear.replaceAll('\r\n', '\r'), 3.5)).toMatchObject({ ids: ['a', 'b'], bad: 1 });
    });

    test('is also that of its dates and its occurrences', async () => {
      const dates = event(
        'UID:c',
        'DTSTART:20261101T100000Z',
        `EXDATE:${Array(4800).fill('20261120T100000Z').join(',')}`,
      );
      expect((await read(feed(a, dates, b), 0.8)).bad).toBe(0);
      expect(await read(feed(a, dates, b), 1.1)).toMatchObject({
        ids: ['a', 'b'],
        bad: 1,
        incomplete: undefined,
      });
      // Its text, and then its dates.
      const both = event('UID:c', ...dates.slice(3, -1), line(6400));
      expect((await read(feed(a, both, b), 0.8)).bad).toBe(1);
      const often = event('UID:c', 'DTSTART:20261124T000000Z', 'RRULE:FREQ=HOURLY;BYMINUTE=0,10,20,30,40,50');
      const all = await read(feed(a, often, b), 1);
      expect([all.ids.length, all.bad]).toEqual([146, 0]);
      expect((await read(feed(a, often, b), 12)).ids).toEqual(['a', 'b']);
      // Those nearest to now were read before it was over, and none after that.
      const some = await read(feed(a, often, b), 3);
      const listed = some.starts.filter((_, i) => some.ids[i] === 'c');
      expect(some.ids.filter((id) => id !== 'c')).toEqual(['a', 'b']);
      expect(listed.length).toBeGreaterThan(20);
      expect(listed).toEqual(all.starts.filter((_, i) => all.ids[i] === 'c').slice(0, listed.length));
      const whole = (await read(feed(often), 1)).starts;
      let cut = 0;
      for (let step = 2; step < 10; step += 0.25) {
        const { starts, bad } = await read(feed(often), step);
        expect(starts).toEqual(whole.slice(0, starts.length));
        if (starts.length < whole.length) expect(bad).toBe(1); // and not once for each occurrence
        if (starts.length > 0 && starts.length < whole.length) cut++;
      }
      expect(cut).toBeGreaterThan(2);
      // What its text has cost counts for its occurrences.
      const long = event('UID:c', ...often.slice(3, -1), line(6400));
      expect((await read(feed(often), 2)).bad).toBe(0);
      expect((await read(feed(long), 2)).bad).toBe(1);
      expect((await read(feed(long), 1)).bad).toBe(0);
      // An event and its overrides have one.
      const at = (i: number) =>
        `20261124T${String(Math.floor(i / 60)).padStart(2, '0')}${String(i % 60).padStart(2, '0')}00Z`;
      const overrides = Array.from({ length: 150 }, (_, i) =>
        event('UID:c', `RECURRENCE-ID:${at(i)}`, `DTSTART:${at(i)}`),
      );
      const invite = await read(feed(a, ...overrides, b), 2);
      expect(invite.ids.filter((id) => id !== 'c')).toEqual(['a', 'b']);
      expect(invite.bad).toBeGreaterThan(0);
      expect((await read(feed(a, ...overrides, b), 1)).bad).toBe(0);
    });

    test('is 600 ms for the zones of the calendar; events that need another one then are not readable', async () => {
      const dear = zone('Dear', `RRULE:FREQ=YEARLY;X-A=${'1,'.repeat(10)}1`);
      dear.splice(2, dear.length - 3, ...Array(300).fill(dear.slice(2, -1)).flat());
      const at = (id: string, tz: string) => event(`UID:${id}`, `DTSTART;TZID=${tz}:20261124T100000`);
      const text = feed(
        zone('Office'),
        dear,
        at('o', 'Office'),
        at('d', 'Dear'),
        at('l', 'Late'),
        a,
        zone('Late'),
      );
      const found = async (step: number) => {
        const { ids, bad } = await read(text, step);
        return [ids.sort().join(), bad];
      };
      expect(await found(0.1)).toEqual(['a,d,l,o', 0]);
      expect(await found(3)).toEqual(['a,o', 2]);
      // However many need it.
      const five = [1, 2, 3, 4, 5].map((i) => at(`d${i}`, 'Dear'));
      expect(await read(feed(dear, ...five, a), 3)).toMatchObject({ ids: ['a'], bad: 5 });
      // Names that everybody knows need none of them.
      expect((await read(feed(dear, at('d', 'Dear'), at('s', 'America/Sao_Paulo')), 3)).ids).toEqual(['s']);
      // Their lines count as well, and those of one that is cut off are not known.
      const mid = zone('Mid');
      mid.splice(2, 0, line(8500));
      expect((await read(feed(mid, at('m', 'Mid'), at('n', 'Nobody')), 3)).bad).toBe(0);
      const names = Array(64_000).fill('TZID:Lines').join('\r\n');
      const lines = ['BEGIN:VTIMEZONE', names, 'END:VTIMEZONE'];
      const cut = feed(lines, at('x', 'Lines'), at('y', 'Nobody'), at('s', 'America/Sao_Paulo'), a, b);
      expect(await read(cut, 0.1)).toMatchObject({ ids: ['x', 'y', 'a', 'b', 's'], bad: 0 });
      expect(await read(cut, 3)).toMatchObject({ ids: ['a', 'b', 's'], bad: 2 });
    });

    test('of a zone for times that name none: without it they are not readable', async () => {
      const dear = zone('Dear');
      dear.splice(2, dear.length - 3, ...Array(300).fill(dear.slice(2, -1)).flat());
      const floating = event('UID:f', 'DTSTART:20261124T100000');
      const text = feed(
        ['X-WR-TIMEZONE:Dear'],
        dear,
        floating,
        a,
        event('UID:day', 'DTSTART;VALUE=DATE:20261124'),
      );
      expect((await read(text, 0.1)).ids.sort()).toEqual(['a', 'day', 'f']);
      expect(await read(text, 3)).toMatchObject({ bad: 1 });
      expect((await read(text, 3)).ids.sort()).toEqual(['a', 'day']);
    });

    test('of the whole feed shows what was read, nearest to now first', async () => {
      const at = (i: number) => `2026112${4 + Math.floor(i / 24)}T${String(i % 24).padStart(2, '0')}0000Z`;
      const many = Array.from({ length: 96 }, (_, i) => event(`UID:${95 - i}`, `DTSTART:${at(95 - i)}`));
      const wide = { ...options, to: new Date(to.getTime() + 4 * 86_400_000) };
      const within = async (most: number) => {
        let ms = 0;
        const work = new Work(() => ++ms, most);
        return readFeed(feed(...many), { ...wide, keepTo: wide.to, work }).catch((error: unknown) => error);
      };
      expect(await within(20)).toBeInstanceOf(OutOfTime);
      // What stands before a text that takes all the time.
      const rest = await read(feed(a, [line(64_000)], b), 1, 1000);
      expect(rest).toMatchObject({ ids: ['a'], bad: 0, incomplete: true });
      let some = 0;
      for (let most = 100; most < 1200; most += 10) {
        const read = await within(most);
        if (read instanceof Error) continue;
        const { events, later, incomplete } = read as FeedEvents;
        const numbers = [...events, ...later].map((e) => Number(e.id.split(':')[0]));
        if (incomplete !== true) expect(numbers).toHaveLength(96);
        // Once all of its text and events were read, only those far from now are missing.
        else if (most > 600) {
          expect(numbers).toEqual(Array.from({ length: numbers.length }, (_, i) => i));
          some++;
        }
      }
      expect(some).toBeGreaterThan(3);
    });

    test('does not count what others do meanwhile, and the time of the feed comes first', async () => {
      let ms = 0;
      const work = new Work(() => ms, 1000);
      const [one, two] = [new Share(), new Share(100)];
      expect(work.pay(one)).toBeUndefined();
      ms += 200;
      setImmediate(() => {
        ms += 5000;
      });
      await work.turn();
      ms += 50;
      expect(work.paidBy(two, () => ms + 1)).toBe(ms + 1);
      expect([one.spent, one.isOver]).toEqual([250, false]);
      expect(() =>
        work.paidBy(two, () => {
          ms += 101;
          work.due();
        }),
      ).toThrow(TooDear);
      expect(two.isOver).toBe(true);
      expect(work.due()).toBe(true); // back to the first
      ms += 51;
      expect(() => work.due()).toThrow(TooDear);
      work.until(0.1);
      expect(() => work.due()).toThrow(OutOfTime);
      work.until(1);
      expect(work.pay(undefined)).toBe(one);
      expect(one.spent).toBe(301);
      expect(work.due()).toBe(true);
      ms += 600;
      expect(() => work.due()).toThrow(OutOfTime);
    });
  });

  test('components 20 deep are read, 21 deep are not', async () => {
    const nested = (n: number) => [...Array(n).fill('BEGIN:A'), ...Array(n).fill('END:A')];
    expect((await detailOf(feed(nested(19), today))).events).toHaveLength(1);
    expect(await detailOf(feed(nested(20), today))).toEqual({
      events: [],
      detail: `${at}the calendar is nested too deep`,
    });
  });

  test('600,000 properties are read, one more is not', { timeout: 60_000 }, async () => {
    const known = 4 + 5; // of the calendar and the event
    const text = (n: number) => feed(Array(n - known).fill('X-A:1'), today);
    expect((await detailOf(text(600_000))).events).toHaveLength(1);
    expect(await detailOf(text(600_001))).toEqual({
      events: [],
      detail: `${at}the calendar has too many properties`,
    });
  });

  test('100,000 properties of an event are read; one with more is counted and the rest of it is not', async () => {
    const known = 6; // of the event
    const full = (n: number) =>
      event(
        'UID:full',
        'DTSTART:20261124T150000Z',
        'DTEND:20261124T160000Z',
        Array(n - known)
          .fill('X-A:1')
          .join('\r\n'),
        'LOCATION:Room 1',
      );
    expect((await detailOf(feed(full(100_000), today))).events).toMatchObject([{}, { location: 'Room 1' }]);
    const over = await detailOf(feed(full(100_001), today));
    expect(over.events.map((e) => e.title)).toEqual(['Weekly']);
    expect(over.detail).toBe(`${at}1 event could not be read`);
    // Those in blocks count, and those of the event before it do not.
    const inner = event(
      'DTSTART:20261124T150000Z',
      'BEGIN:A',
      Array(100_000).fill('X-A:1').join('\r\n'),
      'END:A',
    );
    expect((await detailOf(feed(inner))).detail).toBe(`${at}1 event could not be read`);
    expect((await detailOf(feed(full(60_000), full(60_000)))).detail).toBeUndefined();
  });

  test('a property is read up to 1 MB', async () => {
    const link = 'https://zoom.us/j/123 ';
    const described = async (before: number) =>
      (
        await list(
          feed(event('DTSTART:20261124T130000Z', `DESCRIPTION:${'a '.repeat(before / 2)}${link}`)),
          '2026-11-24',
          1,
        )
      )[0];
    expect(await described(999_900)).toMatchObject({ platform: 'zoom' });
    expect(await described(1_000_000)).not.toHaveProperty('platform');
    // One property of 999,900 pieces.
    const folded = `DESCRIPTION:${'\r\n a'.repeat(999_900)}\r\n  ${link}`;
    const found = await list(feed(event('DTSTART:20261124T130000Z', folded)), '2026-11-24', 1);
    expect(found).toMatchObject([{ platform: 'zoom' }]);
  });

  test('an answer comes in 100,000 pieces, not in one more, and the app gets a turn meanwhile', async () => {
    const inPieces = (n: number) => {
      const text = new TextEncoder().encode(
        feed(['X-NOTE:'], today).replace('X-NOTE:', `X-NOTE:${'a'.repeat(n)}`),
      );
      let next = 0;
      const pull = (c: ReadableStreamDefaultController) => {
        if (next < text.length) c.enqueue(text.subarray(next, ++next));
        else c.close();
      };
      return { size: text.length, response: new Response(new ReadableStream({ pull })) };
    };
    const rest = inPieces(0).size;
    let turns = 0;
    let on = true;
    const turn = () => {
      turns++;
      if (on) setImmediate(turn);
    };
    setImmediate(turn);
    const read = async (n: number) => {
      const { ics } = provider([inPieces(n - rest).response]);
      return { found: (await ics.listEvents(...TODAY)).length, detail: (await ics.status()).detail };
    };
    expect(await read(100_000)).toEqual({ found: 1, detail: undefined });
    on = false;
    expect(turns).toBeGreaterThan(20);
    expect(await read(100_001)).toEqual({ found: 0, detail: `${at}the answer is in too many pieces` });
  });

  const office = (name: string, dates: string[] = []) => [
    'BEGIN:VTIMEZONE',
    `TZID:${name}`,
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:-0500',
    'TZOFFSETTO:-0500',
    ...(dates.length > 0 ? [`RDATE:${dates.join(',')}`] : []),
    'END:STANDARD',
    'END:VTIMEZONE',
  ];
  const inZone = (name: string) => event(`DTSTART;TZID="${name}":20261124T100000`, 'DURATION:PT1H');

  test('50 zone definitions are read, the next is not', async () => {
    const zones = Array.from({ length: 51 }, (_, i) => office(`Office ${i + 1}`)).flat();
    expect((await detailOf(feed(zones, inZone('Office 50')))).events).toMatchObject([
      { start: '2026-11-24T10:00:00-05:00' },
    ]);
    expect((await detailOf(feed(zones, inZone('Office 51')))).events).toMatchObject([
      { start: '2026-11-24T10:00:00+00:00', unknownZone: 'Office 51' },
    ]);
  });

  test('events define zones of 20 blocks together, and not those of the calendar', async () => {
    const block = office('x').slice(2, -1);
    const zone = (name: string, n: number) => [
      'BEGIN:VTIMEZONE',
      `TZID:${name}`,
      ...Array(n).fill(block).flat(),
      'END:VTIMEZONE',
    ];
    const read = async (...parts: string[][]) => (await detailOf(feed(...parts, inZone('Office')))).events;
    const known = [{ start: '2026-11-24T10:00:00-05:00' }];
    const with19 = event('UID:far', 'DTSTART:20200101', ...zone('Other', 19));
    expect(await read(with19, event('UID:far2', 'DTSTART:20200101', ...zone('Office', 1)))).toMatchObject(
      known,
    );
    expect(await read(with19, event('UID:far2', 'DTSTART:20200101', ...zone('Office', 2)))).toMatchObject([
      { unknownZone: 'Office' },
    ]);
    // The zones of the calendar come first, and are 50 with these.
    const many = Array.from({ length: 50 }, (_, i) => office(`Office ${i}`)).flat();
    const inner = event('UID:far', 'DTSTART:20200101', ...zone('Office', 1));
    expect(await read(inner, many)).toMatchObject([{ unknownZone: 'Office' }]);
    expect(await read(inner, many.slice(0, 49 * office('x').length))).toMatchObject(known);
  });

  test('a zone has 400 dates near the window, and as many as it likes far away', async () => {
    // Its start is one.
    const dates = (n: number, year: number) =>
      Array.from({ length: n }, (_, i) =>
        `${year}${String(101 + (i % 28))}T${String(100_000 + i)}`.replace(/^(\d{4})(\d{3})T/, '$10$2T'),
      );
    const read = async (d: string[]) => (await detailOf(feed(office('Office', d), inZone('Office')))).events;
    expect(await read(dates(399, 2026))).toMatchObject([{ start: '2026-11-24T10:00:00-05:00' }]);
    expect(await read(dates(400, 2026))).toMatchObject([{ unknownZone: 'Office' }]);
    expect(await read([...dates(5000, 2031), ...dates(5000, 2001), ...dates(399, 2026)])).toMatchObject([
      { start: '2026-11-24T10:00:00-05:00' },
    ]);
  });

  test('the last date before the year of the window still counts', async () => {
    const zone = [
      'BEGIN:VTIMEZONE',
      'TZID:Office',
      'BEGIN:STANDARD',
      'DTSTART:20100101T000000',
      'TZOFFSETFROM:+0200',
      'TZOFFSETTO:+0100',
      'END:STANDARD',
      'BEGIN:DAYLIGHT',
      'DTSTART:20000101T000000',
      'TZOFFSETFROM:+0100',
      'TZOFFSETTO:+0200',
      'RDATE:20050101T000000,20150101T000000,20120101T000000',
      'END:DAYLIGHT',
      'END:VTIMEZONE',
    ];
    expect(starts(await list(feed(zone, inZone('Office')), '2026-11-24', 1))).toEqual([
      '2026-11-24T10:00:00+02:00',
    ]);
  });

  test('500 guests are known, of 501 the first 500', async () => {
    const guests = (n: number) =>
      Array.from({ length: n }, (_, i) => `ATTENDEE;CN=Guest ${i}:mailto:g${i}@example.com`);
    const room = 'ATTENDEE;CUTYPE=ROOM;CN=Room:mailto:room@example.com';
    const read = async (n: number) =>
      (await list(feed(event('DTSTART:20261124T130000Z', room, ...guests(n))), '2026-11-24', 1))[0];
    const full = await read(500);
    expect(full?.attendees).toHaveLength(500);
    expect(full?.attendeesKnown).toBe(true);
    const over = await read(501);
    expect(over?.attendees).toEqual(full?.attendees);
    expect(over?.attendeesKnown).toBe(false);
  });

  test('a feed has 5,000 excluded and added dates; a series past them is skipped and counted', async () => {
    const dates = (name: string, n: number) => `${name}:${Array(n).fill('20261124T130000Z').join(',')}`;
    const series = (uid: string, ...more: string[]) =>
      event(`UID:${uid}`, 'DTSTART:20261101T150000Z', 'RRULE:FREQ=DAILY', ...more);
    const full = feed(series('a', dates('EXDATE', 2500)), series('b', dates('RDATE', 2500)));
    const within = await detailOf(full);
    expect(within.events.map((e) => e.id[0])).toEqual(['b', 'a', 'b']);
    expect(within.detail).toBeUndefined();
    const over = await detailOf(
      feed(series('a', dates('EXDATE', 2500)), series('b', dates('RDATE', 2501)), series('c')),
    );
    expect(over.events.map((e) => e.id[0])).toEqual(['a', 'c']);
    expect(over.detail).toBe(`${at}1 event could not be read`);
  });

  test('1,000 occurrences of one event count before those of others, the rest only fill what is left', async () => {
    const [from, to] = TODAY;
    const second = (i: number) =>
      `${new Date(from.getTime() + i * 1000).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
    const many = (uid: string, n: number) =>
      event(
        `UID:${uid}`,
        'DTSTART:20260101T000000Z',
        `RDATE:${Array.from({ length: n }, (_, i) => second(i)).join(',')}`,
      );
    const single = (n: number) =>
      Array.from({ length: n }, (_, i) => event(`UID:s${i}`, 'DTSTART:20261124T230000Z', 'DURATION:PT1M'));
    const count = async (...parts: string[][]) => {
      const options = {
        calendarId: 'x',
        from,
        to,
        keepFrom: from,
        keepTo: new Date(to.getTime() + 10 * 86_400_000),
        now: from,
        timeZone: 'UTC',
      };
      const { events, later, tooMany } = await readFeed(feed(...parts), {
        ...options,
        work: new Work(() => 0),
      });
      const of = (letter: string) => events.filter((e) => e.id.startsWith(letter)).length;
      return [of('m'), of('s'), later.length, tooMany];
    };
    expect(await count(many('m', 3000), ...single(2000))).toEqual([3000, 2000, 0, false]);
    expect(await count(many('m', 3000), ...single(2500))).toEqual([2500, 2500, 0, true]);
    // Also when one has more than that alone.
    const often = many('m', 4990);
    often.splice(-1, 0, 'RRULE:FREQ=HOURLY;BYMINUTE=0,5,10,15,20,25,30,35,40,45,50,55');
    expect(await count(often)).toEqual([5000, 0, 0, true]);
    expect(await count(many('m', 3000), ...single(4500))).toEqual([1000, 4000, 0, true]); // the nearest of both
    // What is asked for comes before what is not, also when there is much of it.
    const nextWeek = Array.from({ length: 4500 }, (_, i) => event(`UID:t${i}`, 'DTSTART:20261201T100000Z'));
    expect(await count(many('m', 3000), ...nextWeek)).toEqual([3000, 0, 2000, false]);
  });

  test('a UID has 2,000 characters', async () => {
    const read = (n: number) => detailOf(feed(event(`UID:${'a'.repeat(n)}`, 'DTSTART:20261124T130000Z')));
    expect((await read(2000)).events).toHaveLength(1);
    expect(await read(2001)).toEqual({ events: [], detail: `${at}1 event could not be read` });
  });

  test('a rule gives at most 20,000 times and is walked through at most 60,000', async () => {
    const read = async (...lines: string[]) =>
      (await detailOf(feed(event('DTSTART:20200101T000000Z', ...lines)))).detail;
    const minutes = (n: number) => Array.from({ length: n }, (_, i) => i).join(',');
    // The window and what is read around it are 22 days, and the length.
    expect(
      await read('DURATION:P10D', `RRULE:FREQ=HOURLY;BYMINUTE=${minutes(20)};BYMONTH=1`),
    ).toBeUndefined();
    expect(await read('DURATION:P60D', `RRULE:FREQ=HOURLY;BYMINUTE=${minutes(20)};BYMONTH=1`)).toContain(
      '1 event',
    );
    const counted = async (start: string) =>
      (
        await detailOf(
          feed(event(`DTSTART:${start}T000000Z`, 'RRULE:FREQ=MONTHLY;BYDAY=MO;BYHOUR=0,12;COUNT=900')),
        )
      ).detail;
    expect(await counted('19460101')).toBeUndefined();
    expect(await counted('19440101')).toContain('1 event');
  });

  test('a feed may use many overrides, of which those far away cost nothing', async () => {
    const override = (i: number, date: string) => {
      const time = new Date(Date.UTC(2000, 0, 1, 0, 0, i)).toISOString().slice(11, 19).replaceAll(':', '');
      return event(`RECURRENCE-ID:${date}T${time}Z`, `DTSTART:${date}T${time}Z`);
    };
    const master = event('DTSTART:20200101T130000Z', 'RRULE:FREQ=DAILY');
    const far = Array.from({ length: 6000 }, (_, i) => override(i, '20300101'));
    expect((await detailOf(feed(master, ...far))).events).toHaveLength(1);
    const near = Array.from({ length: 5001 }, (_, i) => override(i, '20261124'));
    expect(await detailOf(feed(master, ...near))).toEqual({
      events: [], // not read at all
      detail: `${at}too many events, some are missing`,
    });
  });
});

test('the time is looked at between the blocks of a zone', async () => {
  const block = [
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0300',
    'TZOFFSETTO:+0300',
    'RRULE:FREQ=YEARLY',
    'END:STANDARD',
  ];
  const zone = ['BEGIN:VTIMEZONE', 'TZID:Office', ...Array(300).fill(block).flat(), 'END:VTIMEZONE'];
  let looks = 0;
  const work = new Work(() => {
    looks++;
    return 0;
  });
  const [from, to] = TODAY;
  const options = { calendarId: 'x', from, to, keepFrom: from, keepTo: to, now: from, timeZone: 'UTC', work };
  const read = await readFeed(feed(zone, event('DTSTART;TZID=Office:20261124T100000')), options);
  expect(read.events).toHaveLength(1);
  expect(looks).toBeGreaterThan(300);
});

test('what is read ahead are the 5,000 nearest at most', async () => {
  const [from, to] = TODAY;
  const work = new Work(() => 0);
  const keepTo = new Date(to.getTime() + 14 * 86_400_000);
  const options = { calendarId: 'x', from, to, keepFrom: from, keepTo, now: from, timeZone: 'UTC', work };
  const many = Array.from({ length: 20 }, (_, i) =>
    event(`UID:${i}`, 'DTSTART:20261125T000000Z', 'DURATION:PT1H', 'RRULE:FREQ=HOURLY'),
  );
  const { events, later } = await readFeed(feed(...many), options);
  expect(events).toEqual([]);
  expect(later).toHaveLength(5000);
  expect(later.at(-1)?.start).toBe('2026-12-05T09:00:00+00:00'); // 250 hours of 20 series
});

test('whenever its time runs out, a feed says so', async () => {
  const zone = [
    'BEGIN:VTIMEZONE',
    'TZID:Office',
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0300',
    'TZOFFSETTO:+0300',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];
  const override = (i: number) => {
    const at = `20261124T1300${String(i % 60).padStart(2, '0')}Z`;
    return event('UID:z', `RECURRENCE-ID:${at}`, `DTSTART:${at}`);
  };
  const text = feed(
    zone,
    event('UID:a', 'DTSTART;TZID=Office:20261124T100000'),
    event(
      'UID:z', // the last group, so that nothing after it looks at the time
      'DTSTART:20200101T130000Z',
      'RRULE:FREQ=DAILY',
      `EXDATE:${Array(200).fill('20261124T130000Z').join(',')}`,
      `RDATE:${Array.from({ length: 100 }, (_, i) => `20261124T14${String(i % 60).padStart(2, '0')}00Z`).join(',')}`,
    ),
    ...Array.from({ length: 60 }, (_, i) => override(i)),
  );
  const [from, to] = TODAY;
  const read = async (runsOutAt: number) => {
    let looks = 0;
    const work = new Work(() => (++looks < runsOutAt ? 0 : 1e6), 1000);
    const result = await readFeed(text, {
      calendarId: 'x',
      from,
      to,
      keepFrom: from,
      keepTo: to,
      now: from,
      timeZone: 'UTC',
      work,
    }).catch((error: unknown) => error);
    return { looks, result };
  };
  const { looks, result: all } = await read(Number.POSITIVE_INFINITY);
  expect(looks).toBeGreaterThan(20);
  let some = 0;
  for (let i = 2; i <= looks; i += 2) {
    const { result } = await read(i);
    if (result instanceof FeedError) expect(result.message).toBe('took too long to read');
    else {
      // After all was read it is too late to matter.
      const whole = JSON.stringify(result) === JSON.stringify(all);
      if (!whole) expect(result, `look ${i}`).toMatchObject({ incomplete: true });
      some++;
    }
  }
  expect(some).toBeGreaterThan(10);
});

describe('what a feed shares', () => {
  test('occurrences share guests and text, and only differ in time and id', async () => {
    const text = feed(
      event(
        'DTSTART:20261124T130000Z',
        'DTEND:20261124T140000Z',
        'RRULE:FREQ=HOURLY;COUNT=3',
        'DESCRIPTION:Join https://zoom.us/j/123',
        'LOCATION:Room 4',
        'ATTENDEE;CN=Ana Souza:mailto:ana@example.com',
      ),
    );
    const [a, b, c] = await list(text, '2026-11-24', 1);
    expect(b?.attendees).toBe(a?.attendees);
    const { id, start, end, ...rest } = a ?? {};
    expect(b).toEqual({
      ...rest,
      id: 'weekly@example.com:2026-11-24T14:00:00Z',
      start: '2026-11-24T14:00:00+00:00',
      end: '2026-11-24T15:00:00+00:00',
    });
    expect(c?.id).toBe('weekly@example.com:2026-11-24T15:00:00Z');
    expect(b).toMatchObject({ platform: 'zoom', location: 'Room 4' });
  });

  test('a series without UID gets the ids of single events with the same title and place', async () => {
    const lines = ['SUMMARY:Planning', 'LOCATION:Room 4'];
    const without = (...more: string[]) => ['BEGIN:VEVENT', ...more, ...lines, 'END:VEVENT'];
    const series = await list(
      feed(without('DTSTART:20261124T130000Z', 'DTEND:20261124T140000Z', 'RRULE:FREQ=HOURLY;COUNT=2')),
      '2026-11-24',
      1,
    );
    const single = await list(
      feed(without('DTSTART:20261124T140000Z', 'DTEND:20261124T150000Z')),
      '2026-11-24',
      1,
    );
    expect(series[1]?.id).toBe(single[0]?.id);
    expect(series[0]?.id).not.toBe(series[1]?.id);
  });

  test('an assumed end and an unknown zone are said of each occurrence', async () => {
    const found = await list(
      feed(event('DTSTART;TZID=Mars/Olympus:20261124T130000', 'DTEND:soon', 'RRULE:FREQ=HOURLY;COUNT=2')),
      '2026-11-24',
      1,
    );
    const both = { unknownZone: 'Mars/Olympus', endAssumed: true, seriesId: 'weekly@example.com' };
    expect(found).toMatchObject([both, both]);
  });
});

test('names in many capitals use one formatter, and no more than 200 are held', async () => {
  const variants = ['America/Sao_Paulo', 'america/sao_paulo', 'AMERICA/SAO_PAULO', 'aMERICA/sAO_pAULO'];
  const named = (zones: string[]) =>
    feed(...zones.map((z, i) => event(`UID:${i}`, `DTSTART;TZID=${z}:20261124T100000`)));
  await list(named(variants.slice(0, 1)), '2026-11-24', 1);
  const held = heldFormatters();
  expect(await list(named(variants), '2026-11-24', 1)).toHaveLength(4);
  expect(heldFormatters()).toBe(held);
  const all = Intl.supportedValuesOf('timeZone');
  expect(all.length).toBeGreaterThan(300);
  expect(await list(named(all), '2026-11-23', 3)).toHaveLength(all.length);
  expect(heldFormatters()).toBe(200);
});

test('what node-ical prints is dropped, what others print meanwhile is not', async () => {
  const lines: unknown[] = [];
  const warn = vi.spyOn(console, 'warn').mockImplementation((line) => void lines.push(line));
  const mine = console.warn;
  let ms = 0;
  const bad = (i: number) =>
    event(`UID:${i}`, 'DTSTART:20261124T130000Z', 'RRULE:FREQ=DAILY;UNTIL=20261124T250000Z');
  const { ics } = provider([feed(...Array.from({ length: 50 }, (_, i) => bad(i)))], {
    now: () => {
      ms += 1;
      return new Date(Date.parse(NOW) + ms);
    },
  });
  let other = 0;
  setImmediate(() => {
    other++;
    console.warn('from the app');
  });
  const listing = ics.listEvents(...TODAY);
  await listing;
  expect(other).toBe(1);
  expect(lines).toEqual(['from the app']);
  expect(console.warn).toBe(mine);
  warn.mockRestore();
  expect((await ics.status()).detail).toContain('50 events could not be read');
});

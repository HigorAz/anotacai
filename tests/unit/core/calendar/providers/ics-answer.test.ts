import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { type NormalizedEvent, normalizeIcsEvent } from '../../../../../src/core/calendar/event.ts';
import { inProcess } from '../../../../../src/core/calendar/providers/ics.ts';
import {
  packAnswer,
  sharesWith,
  unpackAnswer,
} from '../../../../../src/core/calendar/providers/icsAnswer.ts';
import { type FeedEvents, readFeed } from '../../../../../src/core/calendar/providers/icsEvents.ts';
import { FeedError, MAX_ANSWER, Work } from '../../../../../src/core/calendar/providers/icsLimits.ts';
import { day, event, feed, list, provider } from './feeds.ts';

const TODAY = day('2026-11-24');
const [from, to] = TODAY;
const options = { calendarId: 'x', from, to, keepFrom: from, keepTo: to, now: from, timeZone: 'UTC' };
const read = (text: string) => readFeed(text, { ...options, work: new Work(() => 0) });
const one = async (...lines: string[]) =>
  (await list(feed(event('DTSTART:20261124T130000Z', ...lines)), '2026-11-24', 1))[0] as NormalizedEvent;

describe('texts are cut', () => {
  test.each([
    ['a title', 500, 'SUMMARY:', 'title'],
    ['a place', 1000, 'LOCATION:', 'location'],
    ['a body', 20_000, 'DESCRIPTION:', 'bodyText'],
  ] as const)('%s at %i characters', async (_, most, start, field) => {
    const whole = await one(`${start}${'a'.repeat(most)}`);
    expect(whole[field]).toBe('a'.repeat(most));
    expect(whole).not.toHaveProperty('textCut');
    const cut = await one(`${start}${'a'.repeat(most + 1)}`);
    expect(cut[field]).toBe('a'.repeat(most));
    expect(cut.textCut).toBe(true);
  });

  test('names and addresses at 200, and a cut address makes the list unknown', async () => {
    const guest = (name: number, address: number) =>
      one(
        `ORGANIZER;CN=${'o'.repeat(name)}:mailto:o@example.com`,
        `ATTENDEE;CN=${'n'.repeat(name)}:mailto:${'a'.repeat(address - 12)}@example.com`,
      );
    expect(await guest(200, 200)).toMatchObject({
      organizer: { name: 'o'.repeat(200) },
      attendees: [{ name: 'n'.repeat(200), email: `${'a'.repeat(188)}@example.com` }],
      attendeesKnown: true,
    });
    const named = await guest(201, 200);
    expect(named.organizer?.name).toBe('o'.repeat(200));
    expect(named.attendees[0]?.name).toBe('n'.repeat(200));
    expect(named).toMatchObject({ attendeesKnown: true, textCut: true });
    const cut = await guest(200, 201);
    expect(cut.attendees).toEqual([{ name: 'n'.repeat(200) }]);
    expect(cut).toMatchObject({
      organizer: { email: 'o@example.com' },
      attendeesKnown: false,
      textCut: true,
    });
  });

  test('the name of an unknown zone at 200', async () => {
    const zone = async (n: number) =>
      (await list(feed(event(`DTSTART;TZID=${'z'.repeat(n)}:20261124T130000`)), '2026-11-24', 1))[0];
    expect(await zone(201)).toMatchObject({ unknownZone: 'z'.repeat(200) });
  });

  test.each([
    ['an emoji', '\u{1F600}'],
    ['a family of emoji', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'],
    ['a letter with an accent of its own', 'e\u0301'],
    ['a flag', '\u{1F1E7}\u{1F1F7}'],
  ])('not inside %s', async (_, character) => {
    const points = [...character].length;
    for (let before = 500 - points; before <= 500; before++) {
      const title = (await one(`SUMMARY:${'a'.repeat(before)}${character}bcdefghij`)).title;
      const whole = before + points <= 500;
      expect(title.slice(0, before + character.length)).toBe('a'.repeat(before) + (whole ? character : ''));
      expect(title.isWellFormed()).toBe(true);
    }
  });

  test('by code points, also in a row of emoji, and one endless character is cut after all', async () => {
    expect([...(await one(`SUMMARY:${'\u{1F600}'.repeat(501)}`)).title]).toHaveLength(500);
    expect((await one(`SUMMARY:a${'\u0301'.repeat(5000)}`)).title).toBe(`a${'\u0301'.repeat(499)}`);
    // A space where it is cut says nothing, but a title is cut hard.
    expect((await one(`LOCATION:${'a'.repeat(999)} bcd`)).location).toBe('a'.repeat(999));
    expect((await one(`SUMMARY:${'a'.repeat(499)} bcd`)).title).toBe(`${'a'.repeat(499)} `);
  });

  test('and a title says so, also in each occurrence and behind the answer', async () => {
    expect(await one(`SUMMARY:${'a'.repeat(501)}`)).toMatchObject({ titleCut: true, textCut: true });
    for (const lines of [
      [`SUMMARY:${'a'.repeat(500)}`],
      [`DESCRIPTION:${'a'.repeat(1_100_000)}`],
      ['LOCATION:a'],
    ])
      expect(await one(...lines)).not.toHaveProperty('titleCut');
    const series = feed(
      event('DTSTART:20261124T130000Z', 'RRULE:FREQ=HOURLY;COUNT=3', `SUMMARY:${'a'.repeat(501)}`),
    );
    expect((await list(series, '2026-11-24', 1)).map((e) => e.titleCut)).toEqual([true, true, true]);
    const given = await read(series);
    expect(unpackAnswer(packAnswer(given))).toEqual(given);
  });

  test('after the join link was found in them', async () => {
    const far = `${'palavra '.repeat(5000)}https://zoom.us/j/123`;
    expect(await one(`DESCRIPTION:${far}`)).toMatchObject({ platform: 'zoom', textCut: true });
    expect(await one(`LOCATION:${far}`)).toMatchObject({ platform: 'zoom', textCut: true });
  });

  test.each([
    ['DESCRIPTION', 'https://zoom.us/j/1?x=', 'zoom'],
    ['LOCATION', 'https://zoom.us/j/1?x=', 'zoom'],
    ['CONFERENCE', 'https://example.com/?x=', 'other'],
  ])(
    'but not a link, which is left out when it is longer than 10,000: in %s',
    async (name, start, platform) => {
      const linked = (n: number) =>
        one(`${name}:${start}${'\u00e9'.repeat(1650)}${'a'.repeat(n - 9900 - start.length)}`);
      const whole = await linked(10_000);
      expect(whole).toMatchObject({
        platform,
        joinUrl: `${start}${'%C3%A9'.repeat(1650)}${'a'.repeat(100 - start.length)}`,
      });
      expect('textCut' in whole).toBe(name === 'LOCATION'); // the place itself is cut at 1,000
      const long = await linked(10_001);
      expect(long).not.toHaveProperty('joinUrl');
      expect(long).not.toHaveProperty('platform');
      expect(long).toMatchObject({ title: 'Weekly', textCut: true });
    },
  );

  test('and long texts of an id without UID are hashed once, and tell events apart', async () => {
    const at = (title: string, place: string, hour: number, ...rule: string[]) =>
      feed([
        'BEGIN:VEVENT',
        `DTSTART:20261124T${hour}0000Z`,
        ...rule,
        `SUMMARY:${title}`,
        `LOCATION:${place}`,
        'END:VEVENT',
      ]);
    const idsOf = async (text: string) => (await list(text, '2026-11-24', 1)).map((e) => e.id);
    for (const [title, place] of [
      ['t', 'p'],
      ['t'.repeat(1001), 'p'],
      ['t', 'p'.repeat(1001)],
      ['t'.repeat(2000), 'p'.repeat(2000)],
    ] as const) {
      const series = await idsOf(at(title, place, 13, 'RRULE:FREQ=HOURLY;COUNT=3'));
      const singles = await Promise.all([13, 14, 15].map((h) => idsOf(at(title, place, h))));
      expect(series).toEqual(singles.flat());
      expect(new Set(series).size).toBe(3);
      const short = (text: string) =>
        text.length > 1000 ? createHash('sha256').update(text).digest('hex') : text;
      const [, , last] = await list(at(title, place, 13, 'RRULE:FREQ=HOURLY;COUNT=3'), '2026-11-24', 1);
      const given = {
        uid: '',
        title: short(title),
        location: short(place),
        start: `${last?.start}`,
        end: last?.end,
      };
      expect(last?.id).toBe(
        normalizeIcsEvent({ ...given, recurrenceId: given.start }, `${last?.calendarId}`).id,
      );
      const others = [
        ...(await idsOf(at(`${title}x`, place, 13))),
        ...(await idsOf(at(title, `${place}x`, 13))),
      ];
      expect(new Set([...series, ...others]).size).toBe(5);
    }
    // Those of 1,000 characters are as they were.
    const raw = {
      uid: '',
      start: '2026-11-24T13:00:00+00:00',
      title: 't'.repeat(1000),
      location: 'p'.repeat(1000),
    };
    const kept = (await list(at(raw.title, raw.location, 13), '2026-11-24', 1))[0] as NormalizedEvent;
    expect(kept.id).toBe(normalizeIcsEvent({ ...raw, end: kept.end }, kept.calendarId).id);
  });

  test('and an id without UID is still of the whole title and place', async () => {
    const plain = (title: string) =>
      feed([
        'BEGIN:VEVENT',
        'DTSTART:20261124T130000Z',
        'RRULE:FREQ=HOURLY;COUNT=2',
        `SUMMARY:${title}`,
        'END:VEVENT',
      ]);
    const [a, b] = await list(plain(`${'t'.repeat(600)}a`), '2026-11-24', 1);
    const [c] = await list(plain(`${'t'.repeat(600)}b`), '2026-11-24', 1);
    const single = feed([
      'BEGIN:VEVENT',
      'DTSTART:20261124T140000Z',
      `SUMMARY:${'t'.repeat(600)}a`,
      'END:VEVENT',
    ]);
    expect(a?.title).toBe(c?.title);
    expect(a?.id).not.toBe(c?.id);
    expect((await list(single, '2026-11-24', 1))[0]?.id).toBe(b?.id);
  });
});

test('5,000 events of a feed are listed, those nearest to now', async () => {
  const at = (i: number) =>
    new Date(from.getTime() + i * 10_000).toISOString().slice(0, 19).replace(/[-:]/g, '');
  const text = feed(
    ...Array.from({ length: 6000 }, (_, i) => event(`UID:${i}`, `DTSTART:${at(i)}Z`, 'DURATION:PT1S')),
    event('UID:running', 'DTSTART:20261123T000000Z', 'DTEND:20261126T000000Z'),
  );
  const { ics } = provider([text], { now: () => new Date('2026-11-24T16:00:00Z') }); // event 5760
  const listed = (await ics.listEvents(from, to)).map((e) => e.id.split(':')[0]);
  expect(listed).toHaveLength(5000);
  expect(listed[0]).toBe('running');
  expect(listed[1]).toBe('1001');
  expect(listed.at(-1)).toBe('5999');
  expect(await ics.status()).toMatchObject({
    state: 'error',
    detail: 'feed 1 (cal1.example.com): too many events, some are missing',
  });
});

test('what is asked for is listed, however much of the rest is nearer to now', async () => {
  const nextDay = new Date(to.getTime() + 86_400_000);
  const wide = {
    ...options,
    from: to,
    to: nextDay,
    keepFrom: new Date(0),
    keepTo: nextDay,
    now: new Date(0),
  };
  const early = Array.from({ length: 5100 }, (_, i) =>
    event(`UID:e${i}`, 'DTSTART:19990101T100000Z', 'DURATION:PT1H'),
  );
  const asked = [1, 2, 3].map((i) => event(`UID:a${i}`, 'DTSTART:20261125T100000Z'));
  const { events, later } = await readFeed(feed(...early, ...asked), { ...wide, work: new Work(() => 0) });
  expect([events.length, later.length]).toEqual([3, 4997]);
});

test('what is near the window and not in it is limited too', async () => {
  const keepTo = new Date(to.getTime() + 86_400_000);
  const near = Array.from({ length: 5100 }, (_, i) => event(`UID:${i}`, 'DTSTART:20261125T100000Z'));
  const { events, later } = await readFeed(feed(...near), { ...options, keepTo, work: new Work(() => 0) });
  expect([events.length, later.length]).toEqual([0, 5000]);
});

describe('an answer', () => {
  const text = feed(
    event(
      'DTSTART:20261124T100000Z',
      'DURATION:PT1H',
      'RRULE:FREQ=HOURLY;COUNT=4',
      'DESCRIPTION:Join https://zoom.us/j/123',
      'ORGANIZER;CN=Ana Souza:mailto:ana@example.com',
      'ATTENDEE;CN=Ana Souza:mailto:ana@example.com',
    ),
    event('RECURRENCE-ID:20261124T110000Z', 'DTSTART:20261124T200000Z', 'DTEND:soon', 'SUMMARY:Moved'),
    event('UID:day@example.com', 'DTSTART;VALUE=DATE:20261124'),
    event('UID:zone@example.com', 'DTSTART;TZID=Mars/Olympus:20261124T100000', 'DURATION:PT5M'),
    ['BEGIN:VEVENT', 'DTSTART:20261124T100000Z', 'RRULE:FREQ=HOURLY;COUNT=2', 'SUMMARY:No UID', 'END:VEVENT'],
    event('UID:bad@example.com', 'DTSTART:soon'),
  );

  test('gives the events that were packed', async () => {
    const given = await read(text);
    expect(given.events).toHaveLength(8);
    expect(unpackAnswer(packAnswer(given))).toEqual(given);
    const none: FeedEvents = { events: [], later: [], bad: 3, tooMany: true };
    expect(unpackAnswer(packAnswer(none))).toEqual(none);
    expect(unpackAnswer(packAnswer({ ...given, incomplete: true }))).toEqual({ ...given, incomplete: true });
  });

  test('keeps what is asked for apart from what is later', async () => {
    const given = await read(text);
    const split = { ...given, events: given.events.slice(0, 3), later: given.events.slice(3) };
    expect(unpackAnswer(packAnswer(split))).toEqual(split);
  });

  test('holds what a series shares once, and its events share it', async () => {
    const lines = ['DTSTART:20261124T000000Z', 'RRULE:FREQ=HOURLY', 'ATTENDEE:mailto:ana@example.com'];
    const size = async (more: string) =>
      packAnswer(await read(feed(event(...lines, `DESCRIPTION:b${more}`)))).length;
    expect((await size('a'.repeat(10_000))) - (await size(''))).toBe(10_000);
    const { events } = unpackAnswer(packAnswer(await read(feed(event(...lines)))));
    expect(events).toHaveLength(24);
    expect(events.every((e) => e.attendees === events[0]?.attendees)).toBe(true);
  });

  test('holds a long UID once', async () => {
    const size = async (uid: string) =>
      packAnswer(await read(feed(event(`UID:${uid}`, 'DTSTART:20261124T000000Z', 'RRULE:FREQ=HOURLY'))))
        .length;
    const grown = (await size('u'.repeat(1900))) - (await size('u'));
    expect(grown).toBeGreaterThan(2 * 1890); // in the id and the series of the table
    expect(grown).toBeLessThan(2 * 1900 + 24 * 5); // and for each row a longer number
  });

  const made = (i: number, body: string): NormalizedEvent => ({
    id: `${i}:2026-11-24T10:00:00Z`,
    providerId: 'ics',
    calendarId: 'x',
    title: 'Planning',
    start: '2026-11-24T10:00:00+00:00',
    end: '2026-11-24T11:00:00+00:00',
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'unknown',
    attendees: [],
    attendeesKnown: false,
    ...(body && { bodyText: body }),
  });
  const answer = (events: NormalizedEvent[]): FeedEvents => ({ events, later: [], bad: 0, tooMany: false });

  /** Events with bodies of these lengths. */
  const bodies = (lengths: number[]) => answer(lengths.map((n, i) => made(i, 'a'.repeat(n))));
  const lengthsOf = (bytes: Uint8Array) => unpackAnswer(bytes).events.map((e) => e.bodyText?.length);

  test('of 8 MB leaves out no body, one of more the longest first', () => {
    const lengths = [...Array(400).fill(19_000), 20_000, 18_000];
    const spare = MAX_ANSWER - packAnswer(bodies(lengths)).length;
    expect(spare).toBeGreaterThan(20_000);
    // Filled up with two more bodies, to the byte.
    const base = packAnswer(bodies([...lengths, 1, 1])).length - 2;
    const rest = MAX_ANSWER - base;
    const more = Array(Math.floor(rest / 18_500)).fill(18_500);
    const each = packAnswer(bodies([...lengths, ...more, 1])).length - 1;
    const full = [...lengths, ...more, MAX_ANSWER - each];
    expect(packAnswer(bodies(full))).toHaveLength(MAX_ANSWER);
    expect(lengthsOf(packAnswer(bodies(full)))).toEqual(full);
    full[full.length - 1] += 1;
    const over = unpackAnswer(packAnswer(bodies(full))).events;
    expect(over.map((e) => e.bodyText?.length)).toEqual(full.map((n) => (n === 20_000 ? undefined : n)));
    expect(over.filter((e) => e.textCut).map((e) => e.id[0])).toEqual(['4']); // number 400, the longest
  });

  test('leaves out as many bodies as it takes, counted in bytes', () => {
    const events = Array.from({ length: 5000 }, (_, i) => made(i, '\u20AC'.repeat(600) + i));
    const packed = packAnswer(answer(events));
    expect(packed.length).toBeLessThanOrEqual(MAX_ANSWER);
    expect(packed.length).toBeGreaterThan(MAX_ANSWER - 5000);
    const kept = unpackAnswer(packed).events;
    expect(kept).toHaveLength(5000);
    expect(kept.every((e) => (e.bodyText === undefined) === (e.textCut === true))).toBe(true);
  });

  test('of a shared body leaves it out of all its events, and takes nothing from the events given', () => {
    const origin = made(1, 'b'.repeat(20_000));
    const twin = sharesWith({ ...origin, id: '2:2026-11-24T10:00:00Z' }, origin);
    const others = Array.from({ length: 420 }, (_, i) => made(i + 10, 'a'.repeat(19_000)));
    const [a, b, c] = unpackAnswer(packAnswer(answer([origin, twin, ...others]))).events;
    expect([a?.bodyText, b?.bodyText]).toEqual([undefined, undefined]);
    expect([a?.textCut, b?.textCut, c?.id.slice(0, 2)]).toEqual([true, true, '10']);
    expect(origin.bodyText).toHaveLength(20_000);
  });

  test('that is too large without bodies leaves out the events that share the most, and counts them', () => {
    const titled = (i: number, n: number) => ({ ...made(i, 'body'), title: 't'.repeat(n) });
    const huge = titled(2, MAX_ANSWER);
    const twin = sharesWith({ ...huge, id: '3:2026-11-24T10:00:00Z' }, huge);
    const given: FeedEvents = {
      events: [titled(1, 900), huge, titled(4, 1000), twin],
      later: [titled(5, 10), { ...huge, id: '6:2026-11-24T10:00:00Z' }, titled(7, 11)],
      bad: 2,
      tooMany: true,
    };
    const read = unpackAnswer(packAnswer(given));
    expect(read.events.map((e) => e.id[0])).toEqual(['1', '4']);
    expect(read.later.map((e) => [e.id[0], e.title.length])).toEqual([
      ['5', 10],
      ['7', 11],
    ]);
    expect([read.bad, read.tooMany]).toEqual([5, true]);
    // No more than it takes.
    const three = [3, 4, 5].map((m, i) => titled(i, m * 1_000_000));
    const kept = JSON.parse(new TextDecoder().decode(packAnswer(answer(three))));
    expect(kept.tables.map((t: { shared: { title: string } }) => t.shared.title.length)).toEqual([
      3_000_000, 4_000_000,
    ]);
    expect([kept.rows.map((row: number[]) => row[0]), kept.asked, kept.bad]).toEqual([[0, 1], 2, 1]);
  });

  test('is not too large because of one invitation with many odd occurrences', async () => {
    const guests = Array.from(
      { length: 500 },
      (_, i) => `ATTENDEE;CN=${'\x01'.repeat(200)}:mailto:g${i}@example.com`,
    );
    const on = (i: number) => `202611${10 + i}T100000Z`;
    const invitation = [
      event(`DTSTART:${on(0)}`, 'RRULE:FREQ=DAILY'),
      ...Array.from({ length: 18 }, (_, i) =>
        event(`RECURRENCE-ID:${on(i)}`, `DTSTART:${on(14)}`, ...guests),
      ),
    ];
    const others = Array.from({ length: 50 }, (_, i) => event(`UID:o${i}`, 'DTSTART:20261124T100000Z'));
    const found = await inProcess(() => 0)(
      feed(...invitation, ...others),
      options,
      new AbortController().signal,
    );
    expect(found.events.filter((e) => e.id.startsWith('o'))).toHaveLength(50);
    expect(found.events.length).toBeGreaterThan(55);
    expect(found.bad).toBeGreaterThan(5);
  });

  test('is limited in this process too', async () => {
    const many = feed(
      ...Array.from({ length: 3000 }, (_, i) =>
        event(`UID:${i}`, 'DTSTART:20261124T100000Z', `DESCRIPTION:${i} ${'a'.repeat(4000)}`),
      ),
    );
    const given = await inProcess(() => 0)(many, options, new AbortController().signal);
    expect(given.events).toHaveLength(3000);
    expect(given.events.filter((e) => e.textCut).length).toBeGreaterThan(900);
  });
});

describe('an odd answer is refused', () => {
  const good = async () =>
    JSON.parse(
      new TextDecoder().decode(
        packAnswer(
          await read(
            feed(
              event(
                'DTSTART:20261124T100000Z',
                'RRULE:FREQ=HOURLY;COUNT=2',
                'ATTENDEE:mailto:ana@example.com',
              ),
            ),
          ),
        ),
      ),
    );
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const refuses = (value: unknown) =>
    expect(() => unpackAnswer(value)).toThrow(new FeedError('could not be read'));

  test('but this one is not, with white space up to 8 MB', async () => {
    expect(unpackAnswer(bytes(await good())).events).toHaveLength(2);
    expect(MAX_ANSWER).toBe(8_000_000);
    const padded = async (n: number) => new TextEncoder().encode(JSON.stringify(await good()).padEnd(n, ' '));
    expect(unpackAnswer(await padded(MAX_ANSWER)).events).toHaveLength(2);
    refuses(await padded(MAX_ANSWER + 1));
  });

  test('tables and rows that are texts', async () => {
    refuses(bytes({ ...(await good()), tables: '', rows: [], asked: 0 }));
    refuses(bytes({ ...(await good()), tables: [], rows: '', asked: 0 }));
  });

  test('bytes that are counted in twos', async () => {
    const even = new Uint8Array(new TextEncoder().encode(JSON.stringify(await good()).padEnd(100_000, ' ')));
    expect(unpackAnswer(even).events).toHaveLength(2);
    refuses(new Uint16Array(even.buffer));
  });

  test('one broken byte in a title', async () => {
    const odd = bytes(await good());
    const at = new TextDecoder().decode(odd).indexOf('Weekly');
    expect(at).toBeGreaterThan(0);
    odd[at] = 0xff;
    refuses(odd);
  });

  test.each([
    ['null', null],
    ['nothing', undefined],
    ['a number', 7],
    ['a text', 'a'],
    ['an object', { events: [], later: [], bad: 0, tooMany: false }],
    ['bytes that are no text', new Uint8Array([0xff, 0xfe])],
    ['text that is no JSON', new TextEncoder().encode('{')],
    ['JSON that is null', new TextEncoder().encode('null')],
    ['a list', new TextEncoder().encode('[]')],
    ['plain memory', new ArrayBuffer(8)],
    ['too many bytes', new Uint8Array(MAX_ANSWER + 1).fill(32)],
  ])('%s', (_, value) => refuses(value));

  type Any = Record<string, never> & { tables: Any[]; shared: Any; rows: unknown[][]; attendees: unknown[] };
  test.each<[string, (a: Any) => void]>([
    ['no tables', (a) => Reflect.deleteProperty(a, 'tables')],
    ['no rows', (a) => Reflect.set(a, 'rows', {})],
    ['a count that is none', (a) => Reflect.set(a, 'bad', -1)],
    ['a count with a fraction', (a) => Reflect.set(a, 'bad', 0.5)],
    ['more asked for than there are', (a) => Reflect.set(a, 'asked', 3)],
    ['no tooMany', (a) => Reflect.set(a, 'tooMany', 'yes')],
    ['a mark that it is not complete, as a text', (a) => Reflect.set(a, 'incomplete', 'true')],
    ['more rows than a feed has', (a) => Reflect.set(a, 'rows', Array(5001).fill(a.rows[0]))],
    ['more tables than rows', (a) => Reflect.set(a, 'tables', Array(3).fill(a.tables[0]))],
  ])('with %s', async (_, change) => {
    const odd = await good();
    change(odd);
    refuses(bytes(odd));
  });
});

describe('an odd event of an answer is left out and counted, and the others stay', () => {
  type Any = Record<string, never> & { tables: Any[]; shared: Any; rows: unknown[][]; attendees: unknown[] };
  /** A series of two, and another event after it. */
  const good = async () => {
    const series = event(
      'DTSTART:20261124T100000Z',
      'RRULE:FREQ=HOURLY;COUNT=2',
      'ATTENDEE:mailto:ana@example.com',
    );
    const packed = packAnswer(await read(feed(series, event('UID:other', 'DTSTART:20261124T150000Z'))));
    return JSON.parse(new TextDecoder().decode(packed));
  };
  const given = (value: unknown) => {
    const { events, bad } = unpackAnswer(new TextEncoder().encode(JSON.stringify(value)));
    return [events.map((e) => e.id), bad];
  };
  const [first, second, other] = [
    'weekly@example.com:2026-11-24T10:00:00Z',
    'weekly@example.com:2026-11-24T11:00:00Z',
    'other:2026-11-24T15:00:00Z',
  ];

  test('none of this one', async () => {
    expect(given(await good())).toEqual([[first, second, other], 0]);
  });

  test('also of those that are later, and those asked for stay apart', async () => {
    const odd = await good();
    odd.asked = 2;
    odd.rows[0][3] = 'soon';
    odd.bad = 4;
    const { events, later, bad } = unpackAnswer(new TextEncoder().encode(JSON.stringify(odd)));
    expect([events.map((e) => e.id), later.map((e) => e.id), bad]).toEqual([[second], [other], 5]);
  });

  test.each<[string, (a: Any) => void]>([
    ['a table that is null', (a) => Reflect.set(a.tables, 0, null)],
    ['no id', (a) => Reflect.deleteProperty(a.tables[0] as Any, 'id')],
    ['a series that is a number', (a) => Reflect.set(a.tables[0] as Any, 'seriesId', 5)],
    ['a key nobody knows', (a) => Reflect.set((a.tables[0] as Any).shared, 'extra', 1)],
    ['a key of every object', (a) => Reflect.set((a.tables[0] as Any).shared, 'constructor', 1)],
    ['another provider', (a) => Reflect.set((a.tables[0] as Any).shared, 'providerId', 'graph')],
    ['a title that is a list', (a) => Reflect.set((a.tables[0] as Any).shared, 'title', ['a'])],
    ['a status nobody knows', (a) => Reflect.set((a.tables[0] as Any).shared, 'status', 'maybe')],
    ['a response nobody knows', (a) => Reflect.set((a.tables[0] as Any).shared, 'myResponse', 'maybe')],
    ['no guests', (a) => Reflect.deleteProperty((a.tables[0] as Any).shared, 'attendees')],
    ['501 guests', (a) => Reflect.set((a.tables[0] as Any).shared, 'attendees', Array(501).fill({}))],
    ['a guest that is a text', (a) => Reflect.set((a.tables[0] as Any).shared, 'attendees', ['ana'])],
    ['a guest with more', (a) => Reflect.set((a.tables[0] as Any).shared, 'attendees', [{ phone: '1' }])],
    ['an organizer without an object', (a) => Reflect.set((a.tables[0] as Any).shared, 'organizer', 'ana')],
    ['guests known as a text', (a) => Reflect.set((a.tables[0] as Any).shared, 'attendeesKnown', 'true')],
    ['a title that is too long', (a) => Reflect.set((a.tables[0] as Any).shared, 'title', 'a'.repeat(1001))],
    [
      'a place that is too long',
      (a) => Reflect.set((a.tables[0] as Any).shared, 'location', 'a'.repeat(2001)),
    ],
    [
      'a body that is too long',
      (a) => Reflect.set((a.tables[0] as Any).shared, 'bodyText', 'a'.repeat(40_001)),
    ],
    [
      'a name that is too long',
      (a) => Reflect.set((a.tables[0] as Any).shared, 'attendees', [{ name: 'a'.repeat(401) }]),
    ],
    [
      'a link that is too long',
      (a) => Reflect.set((a.tables[0] as Any).shared, 'joinUrl', `https://${'a'.repeat(10_000)}`),
    ],
    ['an id that is too long', (a) => Reflect.set(a.tables[0] as Any, 'id', 'a'.repeat(4001))],
    ['a body that is a number', (a) => Reflect.set((a.tables[0] as Any).shared, 'bodyText', 5)],
    ['a link that is not https', (a) => Reflect.set((a.tables[0] as Any).shared, 'joinUrl', 'file:///a')],
    ['a platform nobody knows', (a) => Reflect.set((a.tables[0] as Any).shared, 'platform', 'x')],
    ['a mark that is false', (a) => Reflect.set((a.tables[0] as Any).shared, 'textCut', false)],
    ['a title mark that is a text', (a) => Reflect.set((a.tables[0] as Any).shared, 'titleCut', 'true')],
    ['a series that the table does not have', (a) => Reflect.deleteProperty(a.tables[0] as Any, 'seriesId')],
  ])('with %s, all of its events', async (_, change) => {
    const odd = await good();
    change(odd);
    expect(given(odd)).toEqual([[other], 2]);
  });

  test.each<[string, (a: Any) => void]>([
    ['an id of a row that is too long', (a) => Reflect.set(a.rows[0] as unknown[], 2, 'a'.repeat(4001))],
    ['a row without its last mark', (a) => (a.rows[0] as unknown[]).pop()],
    ['a row with one mark more', (a) => (a.rows[0] as unknown[]).push(false)],
    ['a row that is too short', (a) => Reflect.set(a.rows, 0, [0, 0, 'a'])],
    ['a row of another table', (a) => Reflect.set(a.rows[0] as unknown[], 0, 7)],
    ['more in common than there is', (a) => Reflect.set(a.rows[0] as unknown[], 1, 1000)],
    ['an id that is a number', (a) => Reflect.set(a.rows[0] as unknown[], 2, 1)],
    ['a start in another form', (a) => Reflect.set(a.rows[0] as unknown[], 3, 'Nov 24 2026 10:00')],
    ['a start without an offset', (a) => Reflect.set(a.rows[0] as unknown[], 3, '2026-11-24')],
    ['a start that is no time', (a) => Reflect.set(a.rows[0] as unknown[], 3, 'soon')],
    [
      'an end that does not exist',
      (a) => Reflect.set(a.rows[0] as unknown[], 4, '2026-13-24T10:00:00+00:00'),
    ],
    ['a mark that is a number', (a) => Reflect.set(a.rows[0] as unknown[], 5, 1)],
  ])('with %s, that event', async (_, change) => {
    const odd = await good();
    change(odd);
    expect(given(odd)).toEqual([[second, other], 1]);
  });

  test('of a table that nobody has', async () => {
    const odd = await good();
    odd.rows[2][0] = 2;
    expect(given(odd)).toEqual([[first, second], 1]);
  });
});

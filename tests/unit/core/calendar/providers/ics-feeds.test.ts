import { createHash } from 'node:crypto';
import { inspect } from 'node:util';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { NormalizedEvent } from '../../../../../src/core/calendar/event.ts';
import { IcsProvider, inProcess } from '../../../../../src/core/calendar/providers/ics.ts';
import type { FeedEvents } from '../../../../../src/core/calendar/providers/icsEvents.ts';
import { FeedError } from '../../../../../src/core/calendar/providers/icsLimits.ts';
import { day, event, feed, list, NOW, provider, SECRET } from './feeds.ts';

const TODAY = day('2026-11-24');
const GOOD = feed(event('DTSTART:20261124T130000Z', 'DTEND:20261124T140000Z'));
const OTHER = feed(event('UID:other@example.com', 'DTSTART:20261124T150000Z', 'DURATION:PT30M'));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The first 12 hex characters of the SHA-256 of a feed address of `provider`. */
const hash = (i: number) =>
  createHash('sha256').update(`https://cal${i}.example.com/${SECRET}/basic.ics`).digest('hex').slice(0, 12);

const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });

/** A body that gives the same chunk again and again, and says when it was told to stop. */
function endless(chunk: string) {
  const state = { given: 0, cancelled: false };
  const bytes = new TextEncoder().encode(chunk);
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      state.given += bytes.length;
      c.enqueue(bytes);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { state, response: new Response(body) };
}

describe('status', () => {
  test('off without feeds', async () => {
    const { ics } = provider([]);
    expect(await ics.listEvents(...TODAY)).toEqual([]);
    expect(await ics.status()).toEqual({ state: 'off', attendeesKnown: false });
  });

  test('ok when every feed worked, with the time of the given clock', async () => {
    const { ics } = provider([GOOD, OTHER]);
    expect(await ics.status()).toEqual({ state: 'ok', detail: 'not read yet', attendeesKnown: false });
    expect(await ics.listEvents(...TODAY)).toHaveLength(2);
    expect(await ics.status()).toEqual({
      state: 'ok',
      attendeesKnown: false,
      lastSync: '2026-11-24T12:00:00.000Z',
    });
  });

  test('a failing URL yields status error and keeps the other feeds', async () => {
    const { ics } = provider([GOOD, new Response('gone', { status: 404 }), OTHER]);
    const found = await ics.listEvents(...TODAY);
    expect(found.map((e) => [e.id.split('@')[0], e.calendarId])).toEqual([
      ['weekly', `cal1.example.com-${hash(1)}`],
      ['other', `cal3.example.com-${hash(3)}`],
    ]);
    expect(await ics.status()).toEqual({
      state: 'error',
      detail: 'feed 2 (cal2.example.com): HTTP 404',
      attendeesKnown: false,
      lastSync: '2026-11-24T12:00:00.000Z',
    });
  });

  test('the last sync stays when every feed fails, and an error goes away when the feed is back', async () => {
    let reply = GOOD;
    let now = NOW;
    const { ics } = provider([() => new Response(reply, { status: reply ? 200 : 500 })], {
      now: () => new Date(now),
    });
    await ics.listEvents(...TODAY);
    reply = '';
    now = '2026-11-24T12:02:00Z';
    expect(await ics.listEvents(...TODAY)).toHaveLength(1); // the last copy
    expect(await ics.status()).toMatchObject({ state: 'error', lastSync: '2026-11-24T12:00:00.000Z' });
    reply = GOOD;
    await ics.listEvents(...TODAY);
    expect(await ics.status()).toEqual({
      state: 'ok',
      attendeesKnown: false,
      lastSync: '2026-11-24T12:02:00.000Z',
    });
  });

  test('bad events are skipped and counted, and the rest of their feed stays', async () => {
    const text = feed(
      event('UID:a@example.com', 'DTSTART:tomorrow'),
      event('UID:b@example.com', 'DTSTART:20260230T100000Z'),
      event('UID:c@example.com', 'DTSTART:20261124T130000Z', 'DTSTART:20261124T140000Z'),
      event('UID:d@example.com', 'DTSTART:20261124T130000Z', 'RRULE:FREQ=WEEKLY;BYDAY=XX'),
      event('UID:e@example.com', 'DTSTART:20261124T130000Z', 'RRULE:FREQ=WEEKLY;X-NEW=1;RSCALE=HEBREW'),
      event('UID:f@example.com'),
      event('UID:g@example.com', 'DTSTART:20261124T130000Z', 'DTEND:later'),
      event('UID:h@example.com', 'DTSTART:20261124T140000Z', 'DTEND;VALUE=DATE:20261128'),
      event('UID:i@example.com', 'DTSTART:20261101T235000Z', 'DTEND:later', 'RRULE:FREQ=DAILY;COUNT=23'),
      event('DTSTART:20261124T180000Z', 'DTEND:20261124T190000Z'),
    );
    const warn = vi.spyOn(console, 'warn');
    const { ics } = provider([text]);
    expect((await ics.listEvents(...TODAY)).map((e) => [e.id, e.end])).toEqual([
      ['i@example.com:2026-11-23T23:50:00Z', '2026-11-24T00:20:00+00:00'],
      ['g@example.com:2026-11-24T13:00:00Z', '2026-11-24T13:30:00+00:00'],
      ['h@example.com:2026-11-24T14:00:00Z', '2026-11-24T14:30:00+00:00'],
      ['weekly@example.com:2026-11-24T18:00:00Z', '2026-11-24T19:00:00+00:00'],
    ]);
    expect(await ics.status()).toMatchObject({
      state: 'ok',
      detail: 'feed 1 (cal1.example.com): 6 events could not be read',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  test('an excluded date that cannot be read is counted and costs no series', async () => {
    const rule = ['DTSTART:20261101T130000Z', 'RRULE:FREQ=DAILY'];
    const { ics } = provider([feed(event(...rule, 'EXDATE:20261124T130000Z,soon', 'EXDATE:'))]);
    expect(await ics.listEvents(...day('2026-11-24', 2))).toHaveLength(1);
    expect((await ics.status()).detail).toBe('feed 1 (cal1.example.com): 1 event could not be read');
  });

  test('one bad event is counted in the singular', async () => {
    const { ics } = provider([feed(event('DTSTART:tomorrow'))]);
    await ics.listEvents(...TODAY);
    expect((await ics.status()).detail).toBe('feed 1 (cal1.example.com): 1 event could not be read');
  });
});

describe('calendar ids', () => {
  const A = `https://cal1.example.com/${SECRET}-a/basic.ics`;
  const B = `https://cal1.example.com/${SECRET}-b/basic.ics`;
  const C = `https://cal2.example.com/${SECRET}-c/basic.ics`;

  async function read(urls: string[]) {
    const requests: string[] = [];
    const ics = new IcsProvider({
      urls,
      fetch: (async (input: unknown) => {
        requests.push(String(input));
        const uid = `UID:${String(input).split('-').at(-1)?.[0]}@example.com`;
        return new Response(feed(event(uid, 'DTSTART:20261124T130000Z')));
      }) as typeof fetch,
      now: () => new Date(NOW),
      timeZone: 'UTC',
    });
    const events = await ics.listEvents(...TODAY);
    return { requests, events, ids: new Map(events.map((e) => [e.id[0], e.calendarId])), ics };
  }

  test('a link keeps its id when links are put in another order or taken away', async () => {
    const all = (await read([A, B, C])).ids;
    expect([...all.keys()].sort()).toEqual(['a', 'b', 'c']);
    expect((await read([C, B, A])).ids.get('a')).toBe(all.get('a'));
    expect((await read([C, B, A])).ids.get('b')).toBe(all.get('b'));
    expect((await read([B])).ids.get('b')).toBe(all.get('b'));
    expect((await read([C])).ids.get('c')).toBe(all.get('c'));
  });

  test('it is the host and a short hash of the link, and two links on one host differ', async () => {
    const { ids } = await read([A, B, C]);
    const short = (url: string) => createHash('sha256').update(url).digest('hex').slice(0, 12);
    expect(ids.get('a')).toBe(`cal1.example.com-${short(A)}`);
    expect(ids.get('b')).toBe(`cal1.example.com-${short(B)}`);
    expect(ids.get('c')).toBe(`cal2.example.com-${short(C)}`);
    expect(new Set(ids.values()).size).toBe(3);
    expect([...ids.values()].join()).not.toContain(SECRET);
  });

  test.each([
    ['the same', A],
    ['with white space around it', ` ${A}\n`],
    ['with its host in capitals', A.replace('https://cal1', 'HTTPS://CAL1')],
    ['with its port', A.replace('.com/', '.com:443/')],
  ])('a link added twice is read once: %s', async (_, again) => {
    const { requests, events, ids } = await read([A, again, B]);
    expect(requests).toEqual([A, B]);
    expect(events).toHaveLength(2);
    expect(ids).toEqual((await read([A, B])).ids);
  });

  test('a feed is named by its place in the list, a repeated link counted', async () => {
    const { ics } = provider([]);
    expect(await ics.listEvents(...TODAY)).toEqual([]);
    const some = new IcsProvider({
      urls: [A, A, C],
      fetch: (async (input: unknown) =>
        new Response(GOOD, { status: String(input) === C ? 404 : 200 })) as typeof fetch,
      now: () => new Date(NOW),
      timeZone: 'UTC',
    });
    await some.listEvents(...TODAY);
    expect((await some.status()).detail).toBe('feed 3 (cal2.example.com): HTTP 404');
  });
});

describe('the last copy', () => {
  /** A provider with one changing answer, then a steady one, at a clock that can be set. */
  function changing() {
    const state = { reply: (): Promise<Response> | Response => new Response(GOOD), now: NOW };
    const { ics } = provider([() => state.reply(), () => new Response(OTHER)], {
      now: () => new Date(state.now),
    });
    return { ics, state };
  }
  const kinds = (events: { id: string }[]) => events.map((e) => e.id.split('@')[0]).sort();

  test.each<[string, () => Promise<Response> | Response, string]>([
    ['an error', () => new Response('gone', { status: 404 }), 'HTTP 404'],
    ['no connection', () => Promise.reject(new TypeError(`fetch failed ${SECRET}`)), 'could not be reached'],
    ['a sign-in page', () => new Response('<html>Sign in</html>'), 'the answer is not a calendar'],
    ['an empty answer', () => new Response(''), 'the answer is not a calendar'],
    ['a calendar cut short', () => new Response(GOOD.slice(0, -20)), 'the calendar is cut short'],
    [
      'a redirect to http',
      () => redirect('http://cal1.example.com/'),
      'redirected to an address without https',
    ],
  ])('a feed that fails with %s shows its last copy', async (_, fail, reason) => {
    const { ics, state } = changing();
    expect(kinds(await ics.listEvents(...TODAY))).toEqual(['other', 'weekly']);
    state.reply = fail;
    for (const now of ['2026-11-24T12:02:00Z', '2026-11-24T12:04:00Z']) {
      state.now = now;
      expect(kinds(await ics.listEvents(...TODAY))).toEqual(['other', 'weekly']);
      expect(await ics.status()).toMatchObject({
        state: 'error',
        // The time the copy was read, however long the feed fails.
        detail: `feed 1 (cal1.example.com): ${reason}, showing its last copy, from 2026-11-24T12:00:00.000Z`,
        lastSync: new Date(now).toISOString(), // the other feed worked
      });
      expect(JSON.stringify(await ics.status())).not.toContain(SECRET);
    }
  });

  test('the copy is of the window asked for, from one day before it to 14 days after it', async () => {
    const { ics, state } = changing();
    state.reply = () =>
      new Response(feed(event('DTSTART:20261101T130000Z', 'DURATION:PT1H', 'RRULE:FREQ=DAILY')));
    await ics.listEvents(...TODAY); // the 24th
    state.reply = () => new Response('', { status: 500 });
    const at = async (date: string) =>
      (await ics.listEvents(...day(date)))
        .filter((e) => e.id.startsWith('weekly'))
        .map((e) => e.id.slice(19, 29));
    for (const date of ['2026-11-23', '2026-11-24', '2026-11-25', '2026-12-01', '2026-12-08'])
      expect(await at(date)).toEqual([date]);
    for (const date of ['2026-11-22', '2026-12-09']) expect(await at(date)).toEqual([]);
    expect((await ics.listEvents(...day('2026-12-07', 5))).map((e) => e.start.slice(0, 10))).toEqual([
      '2026-12-07',
      '2026-12-08',
    ]);
  });

  test('events of a copy say since when they are one, and stop saying so', async () => {
    const { ics, state } = changing();
    const marks = async () =>
      (await ics.listEvents(...TODAY)).map((e) => [e.id[0], (e as NormalizedEvent).copyFrom]);
    expect(await marks()).toEqual([
      ['w', undefined],
      ['o', undefined],
    ]);
    state.reply = () => new Response('', { status: 500 });
    state.now = '2026-11-24T12:02:00Z';
    expect(await marks()).toEqual([
      ['w', '2026-11-24T12:00:00.000Z'],
      ['o', undefined],
    ]);
    state.reply = () => new Response(GOOD);
    expect(await marks()).toEqual([
      ['w', undefined],
      ['o', undefined],
    ]);
  });

  test.each<[string, () => Promise<FeedEvents>, string]>([
    ['took too long', () => Promise.reject(new FeedError('took too long to read')), 'took too long to read'],
    ['was killed', () => Promise.reject(new FeedError('needs too much memory')), 'needs too much memory'],
    ['has a fault', () => Promise.reject(new Error(SECRET)), 'could not be read'],
  ])('a feed whose reader %s shows its last copy', async (_, fail, reason) => {
    let read = inProcess(() => 0);
    const ics = new IcsProvider({
      urls: ['https://cal1.example.com/a.ics'],
      fetch: (async () => new Response(GOOD)) as typeof fetch,
      now: () => new Date(NOW),
      timeZone: 'UTC',
      read: (...given) => read(...given),
    });
    const good = await ics.listEvents(...TODAY);
    expect(good).toHaveLength(1);
    read = fail;
    expect(await ics.listEvents(...TODAY)).toEqual(
      good.map((e) => ({ ...e, copyFrom: '2026-11-24T12:00:00.000Z' })),
    );
    expect(await ics.status()).toMatchObject({
      state: 'error',
      detail: `feed 1 (cal1.example.com): ${reason}, showing its last copy, from 2026-11-24T12:00:00.000Z`,
    });
  });

  test('an answer that is not complete is shown as that, and replaces only a copy that was not either', async () => {
    const made = (id: string) => ({
      providerId: 'ics' as const,
      calendarId: 'x',
      title: 'Planning',
      isAllDay: false,
      status: 'confirmed' as const,
      myResponse: 'unknown' as const,
      attendees: [],
      attendeesKnown: false,
      id,
      start: '2026-11-24T10:00:00+00:00',
      end: '2026-11-24T11:00:00+00:00',
    });
    const read = async (id: string, incomplete?: true): Promise<FeedEvents> => ({
      events: [made(id)],
      later: [],
      bad: 2,
      tooMany: false,
      ...(incomplete && { incomplete }),
    });
    let answer = () => read('one', true);
    const ics = new IcsProvider({
      urls: ['https://cal1.example.com/a.ics'],
      fetch: (async () => new Response(feed())) as typeof fetch,
      now: () => new Date(NOW),
      timeZone: 'UTC',
      read: () => answer(),
    });
    const fails = () => Promise.reject(new FeedError('was stopped'));
    const listed = async (next: () => Promise<FeedEvents>) => {
      answer = next;
      return (await ics.listEvents(...TODAY)).map((e) => e.id);
    };
    const note = 'feed 1 (cal1.example.com): took too long to read, some events are missing';
    expect(await listed(() => read('one', true))).toEqual(['one']);
    expect(await ics.status()).toMatchObject({ state: 'error', detail: note, lastSync: expect.any(String) });
    expect(await listed(fails)).toEqual(['one']);
    expect((await ics.status()).detail).toContain(note);
    expect(await listed(() => read('two', true))).toEqual(['two']);
    expect(await listed(fails)).toEqual(['two']);
    expect(await listed(() => read('three'))).toEqual(['three']);
    expect(await listed(() => read('four', true))).toEqual(['four']);
    expect(await listed(fails)).toEqual(['three']);
  });

  test('a copy that costs nothing is not read again', async () => {
    let reads = 0;
    let reply = GOOD;
    const read = inProcess(() => 0);
    const ics = new IcsProvider({
      urls: ['https://cal1.example.com/a.ics'],
      fetch: (async () => new Response(reply)) as typeof fetch,
      now: () => new Date(NOW),
      timeZone: 'UTC',
      read: (...given) => {
        reads++;
        return read(...given);
      },
    });
    await ics.listEvents(...TODAY);
    reply = '';
    expect(await ics.listEvents(...TODAY)).toHaveLength(1);
    expect(reads).toBe(1);
  });

  test('a copy holds 5,000 events, those asked for and then the nearest', async () => {
    const { ics, state } = changing();
    const many = Array.from({ length: 30 }, (_, i) =>
      event(`UID:${i}@example.com`, 'DTSTART:20261124T000000Z', 'DURATION:PT1H', 'RRULE:FREQ=HOURLY'),
    );
    state.reply = () => new Response(feed(...many));
    expect(await ics.listEvents(...TODAY)).toHaveLength(30 * 24 + 1);
    expect((await ics.status()).state).toBe('ok');
    state.reply = () => new Response('', { status: 500 });
    const kept = await ics.listEvents(...day('2026-11-24', 14));
    expect(kept).toHaveLength(5000 + 1);
    const last = kept.at(-1)?.start ?? '';
    expect(Date.parse(last)).toBe(Date.parse('2026-11-24T00:00:00Z') + Math.floor(4999 / 30) * 3_600_000);
  });

  test('a feed that never worked has no events', async () => {
    const { ics, state } = changing();
    state.reply = () => new Response('<html>Sign in</html>');
    for (let i = 0; i < 2; i++) {
      expect(kinds(await ics.listEvents(...TODAY))).toEqual(['other']);
      expect((await ics.status()).detail).toBe('feed 1 (cal1.example.com): the answer is not a calendar');
    }
  });

  test.each([
    ['a changed calendar', feed(event('UID:new@example.com', 'DTSTART:20261124T140000Z')), ['new', 'other']],
    ['an empty calendar', feed(), ['other']],
  ])('%s replaces the copy', async (_, text, expected) => {
    const { ics, state } = changing();
    await ics.listEvents(...TODAY);
    state.reply = () => new Response(text);
    state.now = '2026-11-24T12:02:00Z';
    expect(kinds(await ics.listEvents(...TODAY))).toEqual(expected);
    expect((await ics.status()).state).toBe('ok');
    state.reply = () => new Response('', { status: 503 });
    state.now = '2026-11-24T12:04:00Z';
    expect(kinds(await ics.listEvents(...TODAY))).toEqual(expected);
    expect((await ics.status()).detail).toBe(
      'feed 1 (cal1.example.com): HTTP 503, showing its last copy, from 2026-11-24T12:02:00.000Z',
    );
  });

  test('what could not be read in a copy is still counted, and attendees in it are known', async () => {
    const { ics, state } = changing();
    const guest = ['DTSTART:20261124T130000Z', 'ATTENDEE;CN=Ana Souza:mailto:ana@example.com'];
    state.reply = () => new Response(feed(event(...guest), event('UID:x', 'DTSTART:soon')));
    await ics.listEvents(...TODAY);
    state.reply = () => new Response('', { status: 503 });
    await ics.listEvents(...TODAY);
    expect(await ics.status()).toMatchObject({
      attendeesKnown: true,
      detail: [
        'feed 1 (cal1.example.com): HTTP 503, showing its last copy, from 2026-11-24T12:00:00.000Z',
        'feed 1 (cal1.example.com): 1 event could not be read',
      ].join('; '),
    });
  });

  test('a copy belongs to one feed, and a new provider has none', async () => {
    const { ics, state } = changing();
    await ics.listEvents(...TODAY);
    state.reply = () => new Response('', { status: 503 });
    const fresh = changing();
    fresh.state.reply = state.reply;
    expect(kinds(await fresh.ics.listEvents(...TODAY))).toEqual(['other']);
    expect(inspect(ics, { depth: 9 })).not.toMatch(/VEVENT|weekly/);
  });

  test('an answer this app fails on does not replace the copy', async () => {
    let reply = GOOD;
    let fails = 0;
    const faulty = new IcsProvider({
      urls: ['https://cal1.example.com/a.ics'],
      fetch: (async () => new Response(reply)) as typeof fetch,
      now: () => {
        if (--fails === 0) throw new Error(SECRET);
        return new Date(NOW);
      },
      timeZone: 'UTC',
    });
    expect(kinds(await faulty.listEvents(...TODAY))).toEqual(['weekly']);
    reply = OTHER;
    fails = 2; // the first look is for the time of the answer, the second while reading it
    expect(kinds(await faulty.listEvents(...TODAY))).toEqual(['weekly']);
    expect((await faulty.status()).detail).toBe(
      'feed 1 (cal1.example.com): could not be read, showing its last copy, from 2026-11-24T12:00:00.000Z',
    );
  });
});

describe('attendees', () => {
  const guests = [
    'ORGANIZER;CN=Ana Souza:mailto:ana@example.com',
    'ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;CN=Ana Souza;X-NUM-GUESTS=0:mailto:ana@example.com',
    'ATTENDEE;CUTYPE=INDIVIDUAL;PARTSTAT=DECLINED;CN="Lima, Bruno: Sales";X-NUM-GUESTS=0:MAILTO:bruno@example.com',
    'ATTENDEE;CUTYPE=ROOM;PARTSTAT=ACCEPTED;CN=Room 4:mailto:room4@example.com',
  ];
  const times = ['DTSTART:20261124T130000Z', 'DTEND:20261124T140000Z'];

  test('people are read, rooms are not, and the status says attendees are known', async () => {
    const { ics } = provider([feed(event(...times, ...guests)), OTHER]);
    const [first, second] = await ics.listEvents(...TODAY);
    expect(first).toMatchObject({
      organizer: { name: 'Ana Souza', email: 'ana@example.com' },
      attendees: [
        { name: 'Ana Souza', email: 'ana@example.com' },
        { name: 'Lima, Bruno: Sales', email: 'bruno@example.com' },
      ],
      attendeesKnown: true,
      myResponse: 'unknown',
    });
    expect(second).toMatchObject({ attendees: [], attendeesKnown: false });
    expect((await ics.status()).attendeesKnown).toBe(true);
  });

  test('a guest line that cannot be read makes the list unknown', async () => {
    for (const line of ['ATTENDEE;CN="Ana:mailto:ana@example.com', 'ATTENDEE:invalid:nomail'])
      expect(await list(feed(event(...times, ...guests, line)), '2026-11-24', 1)).toMatchObject([
        { attendeesKnown: false },
      ]);
  });

  test('my response is that of the calendar named after me', async () => {
    const named = (name: string) =>
      list(feed([`X-WR-CALNAME:${name}`], event(...times, ...guests)), '2026-11-24', 1);
    expect(await named('Bruno@example.com')).toMatchObject([{ myResponse: 'declined' }]);
    expect(await named('ana@example.com')).toMatchObject([{ myResponse: 'accepted' }]);
    expect(await named('Team calendar')).toMatchObject([{ myResponse: 'unknown' }]);
    expect(await named('room4@example.com')).toMatchObject([{ myResponse: 'unknown' }]);
  });

  test('attendees outside the window do not count', async () => {
    const { ics } = provider([feed(event(...times, ...guests))]);
    await ics.listEvents(...day('2026-11-25'));
    expect((await ics.status()).attendeesKnown).toBe(false);
  });
});

describe('text', () => {
  const times = ['DTSTART:20261124T130000Z', 'DTEND:20261124T140000Z'];
  const one = async (...lines: string[]) => (await list(feed(event(...times, ...lines)), '2026-11-24', 1))[0];

  test('folded lines, escapes, parameters and a byte order mark', async () => {
    const text = feed(
      event(
        ...times,
        'SUMMARY;LANGUAGE=pt-br:Reunião\\, parte 1; final',
        'LOCATION:Sala 4\\, 2º an',
        ' dar',
        'DESCRIPTION:Pauta:\\n- item \\\\ um',
        '\t e dois',
      ),
    );
    for (const given of [text, `\uFEFF${text}`, text.replaceAll('\r\n', '\n')])
      expect(await list(given, '2026-11-24', 1)).toMatchObject([
        {
          title: 'Reunião, parte 1; final',
          location: 'Sala 4, 2º andar',
          bodyText: 'Pauta:\n- item \\ um e dois',
        },
      ]);
  });

  test('a description with odd line separators keeps its link', async () => {
    expect(await one('DESCRIPTION:a\u2028b\u2029c\rhttps://zoom.us/j/123')).toMatchObject({
      platform: 'zoom',
    });
  });

  test('an alarm that never ends does not swallow its event', async () => {
    expect(await one('BEGIN:VALARM', 'ACTION:DISPLAY')).toMatchObject({ title: 'Weekly' });
  });

  test('an end in the year 9999 is an end', async () => {
    const text = feed(event('DTSTART:20261124T130000Z', 'DTEND:99991231T235959Z'));
    const found = await list(text, '2027-11-24', 1);
    expect(found).toHaveLength(1);
    expect(found[0]).not.toHaveProperty('endAssumed');
  });

  test.each([
    ['X-GOOGLE-CONFERENCE', 'X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij', 'meet'],
    [
      'CONFERENCE',
      'CONFERENCE;VALUE=URI;FEATURE=VIDEO;LABEL="Join: video":https://zoom.us/j/123?pwd=a',
      'zoom',
    ],
    [
      'X-MICROSOFT-SKYPETEAMSMEETINGURL',
      'X-MICROSOFT-SKYPETEAMSMEETINGURL:https://teams.microsoft.com/l/meetup-join/19%3ameeting/0',
      'teams',
    ],
    ['LOCATION', 'LOCATION:https://example.webex.com/meet/ana', 'webex'],
    ['DESCRIPTION', 'DESCRIPTION:Join <https://zoom.us/j/123>', 'zoom'],
    ['URL', 'URL;VALUE=URI:https://zoom.us/j/123', 'zoom'],
    ['X-ALT-DESC', 'X-ALT-DESC;FMTTYPE=text/html:<a href="https://zoom.us/j/123">Join</a>', 'zoom'],
  ])('the join link is found in %s', async (_, line, platform) => {
    expect(await one(line)).toMatchObject({ platform });
  });

  test('a phone number listed before the video address is not the join link', async () => {
    expect(
      await one('CONFERENCE;VALUE=URI:tel:+1-555-0100', 'CONFERENCE;VALUE=URI:https://zoom.us/j/123'),
    ).toMatchObject({ joinUrl: 'https://zoom.us/j/123' });
  });

  test('alarms, to-dos and nested blocks are not read as part of an event', async () => {
    const text = feed(
      ['BEGIN:VTODO', 'UID:todo@example.com', 'DTSTART:20261124T130000Z', 'SUMMARY:To do', 'END:VTODO'],
      event(
        'UID:weekly@example.com',
        ...times,
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'UID:alarm@example.com',
        'DTSTART:20261124T100000Z',
        'DESCRIPTION:Alarm text',
        'STATUS:CANCELLED',
        'END:VALARM',
      ),
    );
    const found = await list(text, '2026-11-24', 1);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: 'weekly@example.com:2026-11-24T13:00:00Z', status: 'confirmed' });
    expect(found[0]).not.toHaveProperty('bodyText');
  });

  test('an event without UID, several of them, and UIDs that are special words', async () => {
    const words = ['__proto__', 'constructor', 'type', 'vcalendar', '5', 'TRUE'];
    const text = feed(
      ['BEGIN:VEVENT', ...times, 'SUMMARY:One', 'END:VEVENT'],
      ['BEGIN:VEVENT', ...times, 'SUMMARY:Two', 'END:VEVENT'],
      ...words.map((w) => event(`UID:${w}`, ...times)),
    );
    const found = await list(text, '2026-11-24', 1);
    expect(found.filter((e) => e.id.startsWith('hash-')).map((e) => e.title)).toEqual(['One', 'Two']);
    expect(found.map((e) => e.id)).toEqual(
      expect.arrayContaining(words.map((w) => `${w}:2026-11-24T13:00:00Z`)),
    );
    expect(({} as Record<string, unknown>).start).toBeUndefined();
  });
});

describe('a closed provider', () => {
  const CLOSED = { state: 'off', detail: 'closed', attendeesKnown: false };
  function closable() {
    const state = {
      fetched: 0,
      read: 0,
      signals: [] as (AbortSignal | undefined)[],
      wait: false,
      hold: false,
    };
    const reading = Promise.withResolvers<void>();
    const inside = inProcess(() => 0);
    const ics = new IcsProvider({
      urls: ['https://cal1.example.com/a.ics'],
      fetch: (async (_: unknown, init?: RequestInit) => {
        state.fetched++;
        state.signals.push(init?.signal ?? undefined);
        return state.wait ? new Promise<Response>(() => {}) : new Response(GOOD);
      }) as typeof fetch,
      now: () => new Date(NOW),
      timeZone: 'UTC',
      read: async (text, options, signal) => {
        state.read++;
        state.signals.push(signal);
        if (state.hold) await reading.promise;
        return inside(text, options, new AbortController().signal); // one that does not listen
      },
    });
    return { ics, state, goOn: reading.resolve };
  }
  const turn = () => new Promise((resolve) => setImmediate(resolve));

  test('stops what it downloads, and answers with nothing', async () => {
    const { ics, state } = closable();
    await ics.listEvents(...TODAY);
    state.wait = true;
    const listing = ics.listEvents(...TODAY);
    await turn();
    ics.close();
    expect(state.signals.at(-1)?.aborted).toBe(true);
    expect(await listing).toEqual([]); // not the copy it had
    expect(state.read).toBe(1);
    expect(await ics.status()).toEqual(CLOSED);
  });

  test('answers with nothing also when a reader goes on', async () => {
    const { ics, state, goOn } = closable();
    state.hold = true;
    const listing = ics.listEvents(...TODAY);
    await vi.waitFor(() => expect(state.read).toBe(1));
    ics.close();
    expect(state.signals.at(-1)?.aborted).toBe(true);
    goOn();
    expect(await listing).toEqual([]);
    expect(await ics.status()).toEqual(CLOSED);
  });

  test('fetches nothing again', async () => {
    const { ics, state } = closable();
    expect(await ics.listEvents(...TODAY)).toHaveLength(1);
    ics.close();
    ics.close();
    expect(await ics.listEvents(...TODAY)).toEqual([]);
    expect(await ics.listEvents(...TODAY)).toEqual([]);
    expect([state.fetched, state.read]).toEqual([1, 1]);
    expect(await ics.status()).toEqual(CLOSED);
  });

  test('lets go of the events it kept', async () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    const inside = inProcess(() => 0);
    let kept: WeakRef<NormalizedEvent>[] = [];
    const ics = new IcsProvider({
      urls: ['https://cal1.example.com/a.ics'],
      fetch: (async () => new Response(GOOD)) as typeof fetch,
      now: () => new Date(NOW),
      timeZone: 'UTC',
      read: async (text, options, signal) => {
        const read = await inside(text, options, signal);
        kept = read.events.map((e) => new WeakRef(e));
        return read;
      },
    });
    const held = async () => {
      for (let i = 0; i < 5; i++) {
        await turn();
        gc();
      }
      return kept.filter((r) => r.deref() !== undefined).length;
    };
    await ics.listEvents(...TODAY);
    expect([kept.length, await held()]).toEqual([1, 1]);
    ics.close();
    expect(await held()).toBe(0);
    expect(await ics.status()).toEqual(CLOSED);
  });

  test('reads nothing when it is closed as the answer comes', async () => {
    let reads = 0;
    const ics: IcsProvider = new IcsProvider({
      urls: ['https://cal1.example.com/a.ics', 'https://cal2.example.com/a.ics'],
      fetch: (async (input: unknown) => {
        if (String(input).includes('cal1')) return new Response(GOOD);
        ics.close(); // while the other one has its answer
        return new Response(GOOD);
      }) as typeof fetch,
      now: () => {
        throw new Error('the time is not looked at');
      },
      timeZone: 'UTC',
      read: async () => {
        reads++;
        return { events: [], later: [], bad: 0, tooMany: false };
      },
    });
    expect(await ics.listEvents(...TODAY)).toEqual([]);
    expect(reads).toBe(0);
  });

  test('that was closed before it listed anything never does', async () => {
    const { ics, state } = closable();
    ics.close();
    expect(await ics.listEvents(...TODAY)).toEqual([]);
    expect(state.fetched).toBe(0);
    expect(await ics.status()).toEqual(CLOSED);
  });
});

test('reading in this process stops when the signal says so', async () => {
  const stop = new AbortController();
  const read = inProcess(() => {
    stop.abort(); // at the first look at the clock
    return 0;
  });
  const [from, to] = TODAY;
  const options = { calendarId: 'x', from, to, keepFrom: from, keepTo: to, now: from, timeZone: 'UTC' };
  const text = feed(...Array.from({ length: 100 }, (_, i) => event(`UID:${i}`, 'DTSTART:20261124T130000Z')));
  await expect(read(text, options, stop.signal)).rejects.toThrow(/^was stopped$/);
  await expect(read(text, options, new AbortController().signal)).resolves.toMatchObject({ bad: 0 });
});

test('feeds are read in this process one after the other', async () => {
  const order: string[] = [];
  const signal = (name: string) =>
    ({
      get aborted() {
        order.push(name); // asked at each step of the reading
        return false;
      },
    }) as AbortSignal;
  let ms = 0;
  const read = inProcess(() => {
    ms += 2; // time for others now and then
    return ms;
  });
  const [from, to] = TODAY;
  const options = { calendarId: 'x', from, to, keepFrom: from, keepTo: to, now: from, timeZone: 'UTC' };
  const text = feed(...Array.from({ length: 50 }, (_, i) => event(`UID:${i}`, 'DTSTART:20261124T130000Z')));
  await Promise.all([read(text, options, signal('a')), read(text, options, signal('b'))]);
  expect(order.indexOf('b')).toBeGreaterThan(20);
  expect(order.lastIndexOf('a')).toBeLessThan(order.indexOf('b'));
});

describe('untrusted feeds', () => {
  const failing = async (reply: Parameters<typeof provider>[0][number], url?: string) => {
    const setup = provider([reply]);
    const ics = url
      ? new IcsProvider({
          urls: [url],
          fetch: (async () => {
            throw new Error('must not be fetched');
          }) as typeof fetch,
          now: () => new Date(NOW),
          timeZone: 'UTC',
        })
      : setup.ics;
    expect(await ics.listEvents(...TODAY)).toEqual([]);
    const status = await ics.status();
    expect(status.state).toBe('error');
    expect(JSON.stringify(status)).not.toContain(SECRET);
    return { detail: status.detail, requests: setup.requests };
  };

  test.each([
    [`http://cal1.example.com/${SECRET}`, 'feed 1 (cal1.example.com): the address must start with https://'],
    [
      `webcal://cal1.example.com/${SECRET}`,
      'feed 1 (cal1.example.com): the address must start with https://',
    ],
    [`file:///home/ana/${SECRET}.ics`, 'feed 1: the address must start with https://'],
    [`not an address ${SECRET}`, 'feed 1: the address is not valid'],
    [
      `https://ana:${SECRET}@cal1.example.com/a.ics`,
      'feed 1 (cal1.example.com): the address must not hold a password',
    ],
  ])('%s is refused without a request', async (url, detail) => {
    expect((await failing(GOOD, url)).detail).toBe(detail);
  });

  test('redirects are followed to https only, and not forever', async () => {
    const text = provider([
      () => redirect('https://cal2.example.com/secret-9f8e7d/basic.ics'),
      () => new Response(GOOD),
    ]);
    expect(await text.ics.listEvents(...TODAY)).toHaveLength(2);

    expect((await failing(redirect(`http://cal1.example.com/${SECRET}/x`))).detail).toBe(
      'feed 1 (cal1.example.com): redirected to an address without https',
    );
    expect((await failing(redirect(`file:///${SECRET}`))).detail).toContain('without https');
    const loop = await failing(() => redirect('basic.ics'));
    expect(loop.detail).toBe('feed 1 (cal1.example.com): too many redirects');
    expect(loop.requests).toHaveLength(6);
    expect((await failing(new Response(null, { status: 302 }))).detail).toBe(
      'feed 1 (cal1.example.com): HTTP 302',
    );
  });

  test('redirects are never followed by fetch itself', async () => {
    const seen: (RequestInit | undefined)[] = [];
    const ics = new IcsProvider({
      urls: ['https://cal1.example.com/a.ics'],
      fetch: (async (_: unknown, init?: RequestInit) => {
        seen.push(init);
        return new Response(GOOD);
      }) as typeof fetch,
      now: () => new Date(NOW),
      timeZone: 'UTC',
    });
    await ics.listEvents(...TODAY);
    expect(seen).toMatchObject([{ redirect: 'manual', credentials: 'omit' }]);
    expect(seen[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  test.each([
    ['a sign-in page', '<!DOCTYPE html><html><title>Sign in</title>BEGIN:VCALENDAR</html>'],
    ['an empty answer', ''],
    ['JSON', '{"error":"BEGIN:VCALENDAR"}'],
  ])('%s is not a calendar', async (_, text) => {
    expect((await failing(text)).detail).toBe('feed 1 (cal1.example.com): the answer is not a calendar');
  });

  test('a calendar that stops in the middle is an error', async () => {
    expect((await failing(GOOD.slice(0, GOOD.indexOf('END:VCALENDAR')))).detail).toBe(
      'feed 1 (cal1.example.com): the calendar is cut short',
    );
  });

  test('reading stops at 25 MB', async () => {
    const { state, response } = endless(`X-JUNK:${'a'.repeat(1 << 16)}\r\n`);
    expect((await failing(response)).detail).toBe('feed 1 (cal1.example.com): larger than 25 MB');
    expect(state.cancelled).toBe(true);
    expect(state.given).toBeGreaterThan(25 * 1024 * 1024);
    expect(state.given).toBeLessThan(26 * 1024 * 1024);
  });

  test('a feed of almost 25 MB is read', async () => {
    const line = `X-JUNK:${'a'.repeat(1000)}`;
    const text = feed(Array(25_000).fill(line), event('DTSTART:20261124T130000Z'));
    expect(text.length).toBeGreaterThan(25_000_000);
    expect(await list(text, '2026-11-24', 1)).toHaveLength(1);
  });

  test.each([
    ['the connection', () => new Promise<Response>(() => {})],
    ['the body', () => new Response(new ReadableStream({ start: (c) => c.enqueue(new Uint8Array([66])) }))],
  ])('a feed that stalls in %s is given up after 15 s, and others go on', async (_, stalled) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let signal: AbortSignal | undefined;
    const { ics } = provider([
      (s) => {
        signal = s;
        return stalled();
      },
      GOOD,
    ]);
    let found: unknown[] | undefined;
    const listing = ics.listEvents(...TODAY).then((events) => {
      found = events;
    });
    await vi.advanceTimersByTimeAsync(14_900);
    expect(signal?.aborted).toBe(false);
    expect(found).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    await listing;
    expect(signal?.aborted).toBe(true);
    expect(found).toHaveLength(1);
    expect((await ics.status()).detail).toBe('feed 1 (cal1.example.com): no answer in 15 seconds');
    expect(vi.getTimerCount()).toBe(0);
  });

  test('no timer is left behind when the answer comes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { ics } = provider([GOOD, () => redirect('http://cal1.example.com/')]);
    await ics.listEvents(...TODAY);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('a fault of this app in one feed leaves the others', async () => {
    let looks = 0;
    const now = () => {
      looks++;
      if (looks === 2) throw new Error(SECRET);
      return new Date(NOW);
    };
    const { ics } = provider([GOOD, OTHER], { now });
    expect(await ics.listEvents(...TODAY)).toHaveLength(1);
    expect(await ics.status()).toMatchObject({
      state: 'error',
      detail: 'feed 1 (cal1.example.com): could not be read',
    });
  });

  test('feed addresses never appear in errors, the status or the log', async () => {
    const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
    const { ics } = provider([
      () => {
        throw new TypeError(`fetch failed for https://cal1.example.com/${SECRET}/basic.ics`);
      },
      new Response(null, { status: 500, statusText: SECRET }),
      redirect(`http://${SECRET}.example.com/`),
      feed(
        event('UID:x', `DTSTART:${SECRET}`, `RRULE:FREQ=${SECRET}`),
        event('DTSTART:20261124T130000Z', `DURATION:${SECRET}`),
      ),
    ]);
    const found = await ics.listEvents(...TODAY);
    expect(JSON.stringify([found, await ics.status()])).not.toContain(SECRET);
    expect((await ics.status()).detail).toBe(
      [
        'feed 1 (cal1.example.com): could not be reached',
        'feed 2 (cal2.example.com): HTTP 500',
        'feed 3 (cal3.example.com): redirected to an address without https',
        'feed 4 (cal4.example.com): 1 event could not be read',
      ].join('; '),
    );
    expect(inspect(ics, { depth: 9 })).not.toContain(SECRET);
    for (const spy of logged) expect(spy).not.toHaveBeenCalled();
  });

  test('at most 5,000 occurrences come from one feed', async () => {
    const one = (i: number) =>
      event(`UID:${i}@example.com`, 'DTSTART:20261124T130000Z', 'DTEND:20261124T140000Z').join('\r\n');
    const text = feed(Array.from({ length: 5001 }, (_, i) => one(i)));
    const { ics } = provider([text, OTHER]);
    expect(await ics.listEvents(...TODAY)).toHaveLength(5001);
    expect(await ics.status()).toMatchObject({
      state: 'error',
      detail: 'feed 1 (cal1.example.com): too many events, some are missing',
    });
    const exact = provider([feed(Array.from({ length: 5000 }, (_, i) => one(i)))]);
    expect(await exact.ics.listEvents(...TODAY)).toHaveLength(5000);
    expect((await exact.ics.status()).state).toBe('ok');
  });

  test.each([
    'FREQ=SECONDLY',
    'FREQ=MINUTELY',
    'FREQ=DAILY;BYHOUR=0,1,2,3,4,5,6,7,8,9,10,11;BYMINUTE=0,5,10,15,20,25,30,35,40,45,50,55;BYSECOND=0,1,2,3',
    'FREQ=DAILY;COUNT=999999999',
    'FREQ=DAILY;INTERVAL=0',
    'FREQ=DAILY;INTERVAL=99999999999999999999',
    'FREQ=DAILY;FREQ=WEEKLY',
    'FREQ=DAILY;SKIP=FORWARD',
    'FREQ=DAILY;BYDAY',
    `FREQ=DAILY;BYMONTHDAY=${Array(5000).fill('1').join(',')}`,
    'COUNT=4',
    '',
  ])('a hostile or broken rule is skipped and counted: %s', async (rule) => {
    const { ics } = provider([
      feed(
        event('UID:x', 'DTSTART:20200101T000000Z', 'DURATION:PT1H', `RRULE:${rule}`),
        event('DTSTART:20261124T130000Z'),
      ),
    ]);
    expect(await ics.listEvents(...TODAY)).toHaveLength(1);
    expect((await ics.status()).detail).toBe('feed 1 (cal1.example.com): 1 event could not be read');
  });

  test.each([
    ['one that lasts for years', ['DTSTART:20200101T000000Z', 'DURATION:P9999D', 'RRULE:FREQ=DAILY']],
    [
      'one node-ical gives up on',
      ['DTSTART:20200101T000000Z', 'DURATION:PT1H', 'RRULE:FREQ=HOURLY;BYSETPOS=2;COUNT=5000'],
    ],
    ['one that never began', ['DTSTART:20200101T000000Z', 'RRULE:FREQ=DAILY;UNTIL=20260231']],
  ])('a series that cannot be expanded is skipped and counted: %s', async (_, lines) => {
    const { ics } = provider([feed(event('UID:x', ...lines), event('DTSTART:20261124T130000Z'))]);
    expect(await ics.listEvents(...TODAY)).toHaveLength(1);
    expect((await ics.status()).detail).toBe('feed 1 (cal1.example.com): 1 event could not be read');
  });

  test('a rule with a trailing semicolon or a private part still is a series', async () => {
    for (const rule of [
      'FREQ=DAILY;',
      'FREQ=DAILY;X-COLOR=RED',
      'freq=daily;interval=1',
      'RSCALE=GREGORIAN;FREQ=DAILY',
    ])
      expect(
        await list(feed(event('DTSTART:20200101T130000Z', `RRULE:${rule}`)), '2026-11-24', 3),
      ).toHaveLength(3);
  });

  test('a rule that matches nothing, and the dearest rules allowed, take little time', async () => {
    const rules = [
      'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30',
      'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30',
      'FREQ=YEARLY;BYWEEKNO=53;BYDAY=MO;BYMONTH=6',
      'FREQ=HOURLY;COUNT=5000',
      'FREQ=YEARLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYHOUR=0,6,12,18;BYSETPOS=-1;COUNT=5000',
      'FREQ=YEARLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;BYHOUR=0,6,12,18;COUNT=5000',
    ];
    const text = feed(
      ...rules.map((r, i) => event(`UID:${i}`, 'DTSTART:19000101T000000Z', 'DURATION:PT1H', `RRULE:${r}`)),
      event('DTSTART:20261124T130000Z'),
    );
    const started = performance.now();
    expect((await list(text, '2026-11-24', 1)).map((e) => e.seriesId ?? e.id)).toContain(
      'weekly@example.com:2026-11-24T13:00:00Z',
    );
    expect(performance.now() - started).toBeLessThan(5000);
  });

  test('a feed that takes too long is stopped, and the app gets a turn meanwhile', async () => {
    let ms = Date.parse(NOW);
    let step = 0;
    const now = () => {
      ms += step; // every look at the clock costs this much
      return new Date(ms);
    };
    const many = (uid: string) =>
      feed(...Array.from({ length: 600 }, (_, i) => event(`UID:${uid}${i}`, 'DTSTART:20261124T130000Z')));
    let text = many('a');
    const { ics } = provider([() => new Response(text)], { now });
    expect(await ics.listEvents(...TODAY)).toHaveLength(600);
    text = many('b');
    step = 10;
    let turns = 0;
    let done = false;
    const turn = () => {
      turns++;
      if (!done) setImmediate(turn);
    };
    setImmediate(turn);
    const found = await ics.listEvents(...TODAY);
    done = true;
    expect(turns).toBeGreaterThan(8);
    // What was read in its time is shown, and the copy of all of it stays.
    expect(found.length).toBeGreaterThan(5);
    expect(found.length).toBeLessThan(600);
    expect(new Set(found.map((e) => e.id[0]))).toEqual(new Set('b'));
    expect(await ics.status()).toMatchObject({
      state: 'error',
      detail: 'feed 1 (cal1.example.com): took too long to read, some events are missing',
    });
    step = 0;
    text = '';
    expect((await ics.listEvents(...TODAY)).map((e) => e.id[0])).toEqual(Array(600).fill('a'));
  });

  test.each([
    ['excluded dates', [`EXDATE:${Array(5001).fill('20261124T130000Z').join(',')}`]],
    ['added dates', Array(51).fill(`RDATE:${Array(100).fill('20261124T130000Z').join(',')}`)],
    ['a list that was cut', [`EXDATE:${' '.repeat(999_990)},20261124T130000Z`]],
  ])('a series with too many dates is skipped and counted: %s', async (_, lines) => {
    const { ics } = provider([feed(event('DTSTART:20200101T130000Z', 'RRULE:FREQ=DAILY', ...lines))]);
    expect(await ics.listEvents(...TODAY)).toEqual([]);
    expect((await ics.status()).detail).toContain('1 event could not be read');
  });

  test('a zone with hostile rules takes little time', async () => {
    const block = [
      'BEGIN:STANDARD',
      'DTSTART:16010101T020000',
      'TZOFFSETFROM:+0500',
      'TZOFFSETTO:+0400',
      'RRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=11',
      'END:STANDARD',
    ];
    const zone = (name: string, blocks: number) => [
      'BEGIN:VTIMEZONE',
      `TZID:${name}`,
      ...Array.from({ length: blocks }, () => block).flat(),
      'END:VTIMEZONE',
    ];
    const names = Array.from({ length: 400 }, (_, i) => `Zone ${i}`);
    const text = feed(
      zone('Many', 20_000),
      ...names.slice(0, 200).map((n) => zone(n, 100)),
      ...names.map((n) => event(`UID:${n}`, `DTSTART;TZID=${n}:20261124T100000`)),
      event('DTSTART;TZID=Many:20261124T100000'),
    );
    const started = performance.now();
    const found = await list(text, '2026-11-24', 1);
    expect(performance.now() - started).toBeLessThan(5000);
    // Ten zones of a hundred blocks, then no more rules are read.
    expect(found.filter((e) => !('unknownZone' in e))).toHaveLength(10);
    expect(found.filter((e) => 'unknownZone' in e && e.unknownZone === 'Many')).toHaveLength(1);
  });

  test('odd lines, a very long line and unbalanced blocks do no harm', async () => {
    const text = feed(
      ['no colon here', ':', ';=:', 'END:VEVENT', 'END:VTIMEZONE', 'BEGIN:VEVENT', 'BEGIN:VEVENT'],
      ['END:NOTHING', ' folded', '\u0000', 'END:VEVENT', 'END:VEVENT'],
      event(
        'DTSTART:20261124T130000Z',
        `DESCRIPTION:${'a'.repeat(4_000_000)}`,
        `ATTENDEE;CN=${'b;'.repeat(500_000)}:x`,
      ),
    );
    const started = performance.now();
    expect(await list(text, '2026-11-24', 1)).toMatchObject([{ title: 'Weekly', attendeesKnown: false }]);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});

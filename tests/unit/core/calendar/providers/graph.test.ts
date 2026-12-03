import { afterEach, expect, test, vi } from 'vitest';
import {
  normalizeEventKitEvent,
  normalizeGraphEvent,
  normalizeIcsEvent,
  type RawGraphEvent,
} from '../../../../../src/core/calendar/event.ts';
import { SignInError } from '../../../../../src/core/calendar/graphAuth.ts';
import { GraphProvider } from '../../../../../src/core/calendar/providers/graph.ts';

const TOKEN = 'not-a-real-token';
const FROM = new Date('2026-11-24T03:00:00Z');
const TO = new Date('2026-11-26T03:00:00Z');
const NOW = new Date('2026-11-24T12:00:00Z');
const MB = 1024 * 1024;

const utcTime = (dateTime: string) => ({ dateTime, timeZone: 'UTC' });

/** Written by hand from the Graph documentation: no real answer exists yet. */
const raw = (over: Partial<RawGraphEvent> = {}): RawGraphEvent => ({
  id: 'AAMk1',
  iCalUId: 'U1',
  type: 'singleInstance',
  subject: 'Planning',
  start: utcTime('2026-11-24T18:00:00.0000000'),
  end: utcTime('2026-11-24T18:30:00.0000000'),
  isAllDay: false,
  isCancelled: false,
  isOrganizer: false,
  hideAttendees: false,
  responseStatus: { response: 'accepted' },
  organizer: { emailAddress: { name: 'Ana Souza', address: 'ana@example.com' } },
  attendees: [{ type: 'required', emailAddress: { name: 'Bia Lima', address: 'bia@example.com' } }],
  location: { displayName: '' },
  body: { contentType: 'text', content: '' },
  onlineMeeting: null,
  onlineMeetingUrl: null,
  ...over,
});

const page = (value: unknown, next?: unknown) =>
  Response.json({ value, ...(next !== undefined && { '@odata.nextLink': next }) });

type Asked = { url: URL; init: RequestInit; headers: Headers };
type Answer = (asked: Asked) => Response | Promise<Response>;

/** Calls are answered in turn, the last answer for all calls after it. */
function setup(answers: Answer[], over: Partial<ConstructorParameters<typeof GraphProvider>[0]> = {}) {
  const asked: Asked[] = [];
  const clock = { now: NOW };
  const get = async (url: unknown, init: RequestInit = {}) => {
    const request = { url: new URL(String(url)), init, headers: new Headers(init.headers) };
    asked.push(request);
    const answer = answers[Math.min(asked.length, answers.length) - 1];
    if (!answer) throw new Error('no answer');
    return answer(request);
  };
  const provider = new GraphProvider({
    getToken: async () => TOKEN,
    fetch: get as typeof fetch,
    now: () => clock.now,
    ...over,
  });
  const list = () => provider.listEvents(FROM, TO);
  return { provider, asked, clock, list };
}

const status = (code: number, headers: Record<string, string> = {}): Answer => {
  return () => new Response('{"error":{"message":"private words"}}', { status: code, headers });
};
const broken: Answer = () => {
  throw new TypeError(`fetch failed for ${TOKEN}`);
};
const titles = (events: { title: string }[]) => events.map((e) => e.title);
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

afterEach(() => {
  vi.useRealTimers();
});

// ---- What is asked ----

test('follows @odata.nextLink', async () => {
  const next = 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=100';
  const { provider, asked, list } = setup([
    () => page([raw({ subject: 'One' })], next),
    () => page([], `${next}0`),
    () => page([raw({ subject: 'Two', start: utcTime('2026-11-24T19:00:00') })]),
  ]);
  expect(titles(await list())).toEqual(['One', 'Two']);
  expect(asked.slice(1).map((a) => a.url.href)).toEqual([next, `${next}0`]);
  expect(asked.map((a) => a.headers.get('authorization'))).toEqual(Array(3).fill(`Bearer ${TOKEN}`));
  expect(await provider.status()).toEqual({
    state: 'ok',
    attendeesKnown: true,
    lastSync: NOW.toISOString(),
  });
});

test('sends the Prefer time zone header', async () => {
  const next = 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=100';
  const { asked, list } = setup([() => page([], next), () => page([])]);
  await list();
  const prefer = 'outlook.timezone="UTC", outlook.body-content-type="text"';
  expect(asked.map((a) => a.headers.get('prefer'))).toEqual([prefer, prefer]);
});

test('asks for the window in UTC, 100 events a page, without cookies, cache or redirects', async () => {
  const { asked, list } = setup([() => page([])]);
  await list();
  const [first] = asked;
  expect(first?.url.origin).toBe('https://graph.microsoft.com');
  expect(first?.url.pathname).toBe('/v1.0/me/calendarView');
  expect(first?.url.searchParams.get('startDateTime')).toBe('2026-11-24T03:00:00.000Z');
  expect(first?.url.searchParams.get('endDateTime')).toBe('2026-11-26T03:00:00.000Z');
  expect(first?.url.searchParams.get('$top')).toBe('100');
  expect(first?.url.search).toContain('%24select=');
  expect(first?.init).toMatchObject({ redirect: 'manual', credentials: 'omit', cache: 'no-store' });
  expect(first?.init.method ?? 'GET').toBe('GET');
});

test('selects exactly the fields the normalizer reads', async () => {
  const { asked, list } = setup([() => page([])]);
  await list();
  const read = new Set<string>();
  for (const type of ['singleInstance', 'occurrence', 'exception'])
    for (const isAllDay of [true, false])
      for (const over of [{}, { iCalUId: '', isOrganizer: true }, { hideAttendees: true }])
        normalizeGraphEvent(
          new Proxy(raw({ type, isAllDay, originalStart: '2026-11-24T18:00:00Z', ...over }), {
            get(target, key) {
              read.add(String(key));
              return Reflect.get(target, key);
            },
          }),
        );
  read.delete('calendarId'); // set by the provider
  const selected = asked[0]?.url.searchParams.get('$select')?.split(',') ?? [];
  expect(selected.toSorted()).toEqual([...read].sort());
});

test('a window that is not valid is the fault of the caller', async () => {
  const { provider, asked } = setup([() => page([])]);
  await expect(provider.listEvents(new Date('x'), TO)).rejects.toThrow(RangeError);
  expect(asked).toEqual([]);
});

// ---- Sign-in ----

test('401 gives needs-auth without throwing', async () => {
  const { provider, list } = setup([status(401)]);
  expect(await list()).toEqual([]);
  expect(await provider.status()).toMatchObject({ state: 'needs-auth', attendeesKnown: false });
});

test('without a token nothing is asked', async () => {
  const { provider, asked, list } = setup([() => page([])], { getToken: async () => undefined });
  expect(await list()).toEqual([]);
  expect(asked).toEqual([]);
  expect(await provider.status()).toEqual({
    state: 'needs-auth',
    detail: 'sign in to Microsoft',
    attendeesKnown: false,
  });
});

test('a sign-in that cannot be checked is an error, not needs-auth, and says nothing private', async () => {
  const { provider, asked, list } = setup([() => page([])], {
    getToken: async () => {
      throw new Error(`ana@example.com ${TOKEN}`);
    },
  });
  expect(await list()).toEqual([]);
  expect(asked).toEqual([]);
  expect(await provider.status()).toEqual({
    state: 'error',
    detail: 'the sign-in could not be checked',
    attendeesKnown: false,
  });
});

test('401 wins over another error', async () => {
  const { provider, list } = setup([status(401), status(500)], { calendarIds: ['AAMkA='] });
  await list();
  expect((await provider.status()).state).toBe('needs-auth');
});

test('401 wins over missing events too', async () => {
  let n = 0;
  const next = () => `https://graph.microsoft.com/v1.0/me/calendars/A1/calendarView?$skip=${++n}`;
  const { provider, list } = setup(
    [(a) => (a.url.pathname === '/v1.0/me/calendarView' ? status(401)(a) : page([], next()))],
    { calendarIds: ['A1'] },
  );
  await list();
  expect(await provider.status()).toMatchObject({
    state: 'needs-auth',
    detail: 'default calendar: sign in to Microsoft again; calendar 2: too many events, some are missing',
  });
});

test('a token with a line break reaches no message', async () => {
  const { provider, list } = setup([() => page([])], {
    getToken: async () => `${TOKEN}\n`,
    fetch: (async (url: string, init: RequestInit) => {
      new Request(url, init);
      return page([]);
    }) as typeof fetch,
  });
  await list();
  expect(JSON.stringify(await provider.status())).not.toContain(TOKEN);
});

// ---- Where the token may go ----

test.each([
  'https://example.com/v1.0/me/calendarView?$skip=100',
  'http://graph.microsoft.com/v1.0/me/calendarView?$skip=100',
  'https://graph.microsoft.com.example.com/v1.0/me',
  'https://graph.microsoft.com:8443/v1.0/me',
  'https://graph.microsoft.com@example.com/v1.0/me',
  'https://ana:pass@graph.microsoft.com/v1.0/me',
  'https://graph.microsoft.us/v1.0/me',
  '//example.com/v1.0/me',
  '/v1.0/me/calendarView?$skip=100',
  'file:///etc/hosts',
  '',
  'x',
  7,
  {},
])('a next page elsewhere is refused and gets no token: %j', async (next) => {
  const { provider, asked, list } = setup([() => page([raw()], next), () => page([raw()])]);
  expect(await list()).toEqual([]);
  expect(asked).toHaveLength(1);
  expect(await provider.status()).toEqual({
    state: 'error',
    detail: 'default calendar: the next page is at an address that is not allowed',
    attendeesKnown: false,
  });
});

test('a null next link is the last page', async () => {
  const { asked, list } = setup([() => page([raw()], null)]);
  expect(await list()).toHaveLength(1);
  expect(asked).toHaveLength(1);
});

test.each([301, 302, 303, 307, 308])('a redirect is never followed: %i', async (code) => {
  const location = 'https://graph.microsoft.com/v1.0/me/other';
  const { provider, asked, list } = setup([status(code, { location }), () => page([raw()])]);
  expect(await list()).toEqual([]);
  expect(asked).toHaveLength(1);
  expect(await provider.status()).toMatchObject({
    state: 'error',
    detail: 'default calendar: answered with a redirect',
  });
});

test('a redirect hidden by the fetch is an error too', async () => {
  // What a browser-like fetch makes of `redirect: manual`.
  const hidden = Object.defineProperties(new Response(null), {
    type: { value: 'opaqueredirect' },
    status: { value: 0 },
    ok: { value: false },
  });
  const { provider, list } = setup([() => hidden]);
  await list();
  expect((await provider.status()).detail).toBe('default calendar: answered with a redirect');
});

// ---- Failures ----

const FAILURES: [string, Answer, string][] = [
  ['403', status(403), 'HTTP 403'],
  ['404', status(404), 'HTTP 404'],
  ['429', status(429), 'HTTP 429'],
  ['500', status(500), 'HTTP 500'],
  ['503', status(503), 'HTTP 503'],
  ['network', broken, 'could not be reached'],
  ['not JSON', () => new Response('private words'), 'the answer could not be read'],
  ['no body', () => new Response(null), 'the answer could not be read'],
  ['null', () => Response.json(null), 'the answer could not be read'],
  ['no list', () => Response.json({ value: 'private words' }), 'the answer could not be read'],
];

test.each(FAILURES)('gives a status error and says nothing private: %s', async (_, answer, reason) => {
  const { provider, list } = setup([answer]);
  expect(await list()).toEqual([]);
  expect(await provider.status()).toEqual({
    state: 'error',
    detail: `default calendar: ${reason}`,
    attendeesKnown: false,
  });
});

test.each(FAILURES)('a failing poll keeps the last good events: %s', async (_, answer, reason) => {
  const { provider, clock, list } = setup([() => page([raw()]), answer]);
  const good = await list();
  clock.now = later(2);
  expect(await list()).toEqual(good);
  expect(await provider.status()).toEqual({
    state: 'error',
    detail: `default calendar: ${reason}, showing its last copy, from ${NOW.toISOString()}`,
    attendeesKnown: true,
    lastSync: NOW.toISOString(),
  });
});

test('the last good events are kept when the sign-in ends', async () => {
  let token: string | undefined = TOKEN;
  const { provider, list } = setup([() => page([raw()]), status(401)], { getToken: async () => token });
  const good = await list();
  expect(await list()).toEqual(good);
  expect(await provider.status()).toMatchObject({
    state: 'needs-auth',
    detail: `default calendar: sign in to Microsoft again, showing its last copy, from ${NOW.toISOString()}`,
  });
  token = undefined;
  expect(await list()).toEqual(good);
  expect((await provider.status()).detail).toBe(
    `sign in to Microsoft, showing the last copy, from ${NOW.toISOString()}`,
  );
});

test('a failure on a later page keeps the whole last copy', async () => {
  const next = 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=100';
  const { list } = setup([
    () => page([raw({ subject: 'Old' })]),
    () => page([raw({ subject: 'New' })], next),
    status(500),
  ]);
  await list();
  expect(titles(await list())).toEqual(['Old']);
});

test('a good poll replaces the last copy and clears the error', async () => {
  const { provider, clock, list } = setup([
    () => page([raw({ subject: 'Old' })]),
    status(500),
    () => page([]),
    status(500),
  ]);
  await list();
  await list();
  clock.now = later(4);
  expect(await list()).toEqual([]);
  expect(await provider.status()).toEqual({
    state: 'ok',
    attendeesKnown: true,
    lastSync: later(4).toISOString(),
  });
  expect(await list()).toEqual([]);
});

test('a last copy shows only what is in the window asked for', async () => {
  const { provider } = setup([
    () =>
      page([
        raw({ subject: 'Past', iCalUId: 'U1' }),
        raw({
          subject: 'Day before',
          isAllDay: true,
          start: utcTime('2026-11-24T00:00:00'),
          end: utcTime('2026-11-25T00:00:00'),
        }),
        raw({
          subject: 'Day',
          isAllDay: true,
          start: utcTime('2026-11-25T00:00:00'),
          end: utcTime('2026-11-26T00:00:00'),
        }),
        raw({
          subject: 'Running',
          start: utcTime('2026-11-25T14:30:00'),
          end: utcTime('2026-11-25T15:30:00'),
        }),
        raw({
          subject: 'Day after', // has begun at 14 hours east of UTC
          isAllDay: true,
          start: utcTime('2026-11-26T00:00:00'),
          end: utcTime('2026-11-27T00:00:00'),
        }),
        raw({ subject: 'Next', start: utcTime('2026-11-25T16:00:00'), end: utcTime('2026-11-25T16:30:00') }),
        raw({ subject: 'Late', start: utcTime('2026-11-25T17:00:00'), end: utcTime('2026-11-25T17:30:00') }),
      ]),
    broken,
  ]);
  await provider.listEvents(FROM, TO);
  const now = await provider.listEvents(new Date('2026-11-25T15:00:00Z'), new Date('2026-11-25T17:00:00Z'));
  expect(titles(now)).toEqual(['Day', 'Running', 'Next', 'Day after']);
});

test('sign-out forgets the events, also those of a poll still running', async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { provider, list } = setup([
    () => page([raw()]),
    async () => {
      await held;
      return page([raw()]);
    },
    broken,
  ]);
  await list();
  const running = list();
  await new Promise((resolve) => setImmediate(resolve)); // it has asked by now
  provider.forget();
  release();
  expect(await running).toEqual([]);
  expect(await list()).toEqual([]);
  expect(await provider.status()).toEqual({
    state: 'error',
    detail: 'default calendar: could not be reached',
    attendeesKnown: false,
  });
});

/** A fetch whose answers wait until they are let go. */
function heldAnswers() {
  const waiting: (() => void)[] = [];
  let running = 0;
  let most = 0;
  const hold =
    (answer: Answer): Answer =>
    async (a) => {
      most = Math.max(most, ++running);
      await new Promise<void>((resolve) => waiting.push(resolve));
      running--;
      return answer(a);
    };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const release = async () => {
    for (const go of waiting.splice(0)) go();
    await settle();
  };
  return { hold, release, settle, most: () => most };
}

test('a call during a poll of the same window gets the same answer', async () => {
  const held = heldAnswers();
  const { asked, provider, list } = setup([held.hold(() => page([raw()]))]);
  const first = list();
  const second = provider.listEvents(new Date(FROM), new Date(TO));
  await held.settle();
  await held.release();
  const [a, b] = await Promise.all([first, second]);
  expect(a).toEqual(b);
  expect(a).not.toBe(b); // each caller may change its own list
  expect(asked).toHaveLength(1);
  const third = list();
  await held.settle();
  await held.release();
  await third;
  expect(asked).toHaveLength(2);
});

test('a call for another window waits until the poll has ended', async () => {
  const held = heldAnswers();
  const { asked, provider, list } = setup([
    held.hold(() => page([raw({ subject: 'One' })])),
    held.hold(() => page([raw({ subject: 'Two' })])),
  ]);
  const first = list();
  const others = [1, 2].map(() => provider.listEvents(NOW, TO));
  await held.settle();
  expect(asked).toHaveLength(1);
  await held.release();
  expect(titles(await first)).toEqual(['One']);
  expect(asked).toHaveLength(2); // the two others share one
  await held.release();
  for (const other of others) expect(titles(await other)).toEqual(['Two']);
  expect(held.most()).toBe(1);
});

test('a window that the caller changes later is the one asked for', async () => {
  const held = heldAnswers();
  const { asked, provider } = setup([held.hold(() => page([]))]);
  const from = new Date(FROM);
  const first = provider.listEvents(from, TO);
  from.setTime(0);
  const second = provider.listEvents(FROM, TO);
  await held.settle();
  await held.release();
  await Promise.all([first, second]);
  expect(asked).toHaveLength(1);
});

test('calls for many calendars and windows never make more than four requests at once', async () => {
  const held = heldAnswers();
  const { provider, asked } = setup([held.hold(() => page([]))], {
    calendarIds: Array.from({ length: 5 }, (_, i) => `A${i}`),
  });
  const all = Promise.all([1, 2, 3].map((h) => provider.listEvents(FROM, later(h))));
  let ended = false;
  const done = all.then(() => {
    ended = true;
  });
  while (!ended) {
    await held.settle();
    await held.release();
  }
  await done;
  expect([asked.length, held.most()]).toEqual([18, 4]);
});

test('forget ends a poll under way, and what comes after it starts anew', async () => {
  let token = TOKEN;
  const { provider, asked, list } = setup([never, () => page([raw()])], { getToken: async () => token });
  const running = list();
  await new Promise((resolve) => setImmediate(resolve));
  provider.forget();
  token = 'another';
  const next = list();
  expect(await running).toEqual([]);
  expect(asked[0]?.init.signal?.aborted).toBe(true);
  expect(await next).toHaveLength(1);
  expect(asked.map((a) => a.headers.get('authorization'))).toEqual([`Bearer ${TOKEN}`, 'Bearer another']);
  expect((await provider.status()).state).toBe('ok');
});

test('after forget nothing more is asked with the token', async () => {
  const { provider, asked, list } = setup([never], { calendarIds: ['A1', 'A2', 'A3', 'A4', 'A5'] });
  const running = list();
  await new Promise((resolve) => setImmediate(resolve));
  provider.forget();
  expect(await running).toEqual([]);
  expect(asked).toHaveLength(4);
});

test('forget ends a poll that waits for a token, and one that reads an answer', async () => {
  for (const [answers, over] of [
    [[never], { getToken: never }],
    [[() => new Response(new ReadableStream({ pull: never }))], {}],
  ] as const) {
    const { provider, list } = setup([...answers], over);
    const running = list();
    await new Promise((resolve) => setImmediate(resolve));
    provider.forget();
    expect(await running).toEqual([]);
    expect(await provider.status()).toMatchObject({ state: 'needs-auth', detail: 'sign in to Microsoft' });
  }
});

// ---- A refused token ----

/** Graph takes only the tokens named. */
const takes =
  (...good: string[]): Answer =>
  (a) =>
    good.includes(a.headers.get('authorization')?.slice(7) ?? '')
      ? page([raw()])
      : new Response('', { status: 401 });

test('a token that Graph refuses is refreshed once, and the page asked for again', async () => {
  const forced: (boolean | undefined)[] = [];
  const { provider, asked, list } = setup([takes('fresh')], {
    calendarIds: ['A1', 'A2'],
    getToken: async (force) => {
      forced.push(force);
      return force ? 'fresh' : TOKEN;
    },
  });
  expect(await list()).toHaveLength(3);
  expect(forced).toEqual([false, true]);
  expect(asked).toHaveLength(6);
  expect((await provider.status()).state).toBe('ok');
});

test('a fresh token is used for what comes after it', async () => {
  let refreshes = 0;
  const next = 'https://graph.microsoft.com/v1.0/me/x?$skip=';
  const { asked, list } = setup(
    [
      (a) => {
        if (a.headers.get('authorization') !== 'Bearer fresh') return new Response('', { status: 401 });
        const n = Number(a.url.searchParams.get('$skip') ?? 0);
        return page([raw()], n < 2 ? `${next}${n + 1}` : undefined);
      },
    ],
    {
      getToken: async (force) => {
        if (force) refreshes++;
        return force ? 'fresh' : TOKEN;
      },
    },
  );
  expect(await list()).toHaveLength(3);
  expect([asked.length, refreshes]).toEqual([4, 1]);
});

test('a fresh token that is refused too ends it, until the next poll', async () => {
  let refreshes = 0;
  const { provider, asked, list } = setup([takes()], {
    calendarIds: ['A1'],
    getToken: async (force) => (force ? `fresh ${++refreshes}` : TOKEN),
  });
  await list();
  expect([asked.length, refreshes]).toEqual([4, 1]);
  expect(await provider.status()).toMatchObject({
    state: 'needs-auth',
    detail: 'default calendar: sign in to Microsoft again; calendar 2: sign in to Microsoft again',
  });
  await list();
  expect(refreshes).toBe(2);
});

test('the same token again is not tried again', async () => {
  const { asked, list } = setup([takes()]);
  await list();
  expect(asked).toHaveLength(1);
});

test.each<[string, () => Promise<string | undefined>, string, string]>([
  ['no account', async () => undefined, 'needs-auth', 'sign in to Microsoft'],
  [
    'something private',
    async () => Promise.reject(new Error('segredo-zulu')),
    'error',
    'the sign-in could not be checked',
  ],
  [
    'a reason of its own',
    async () => Promise.reject(new SignInError({ kind: 'blocked', number: '53003' })),
    'needs-auth',
    'the rules of your organization do not allow this sign-in (53003)',
  ],
])('a refresh that gives no token is told: %s', async (_, refresh, state, text) => {
  const { provider, list } = setup([takes()], {
    getToken: async (force) => (force ? refresh() : TOKEN),
  });
  await list();
  expect(await provider.status()).toMatchObject({ state, detail: `default calendar: ${text}` });
});

test.each(['sign-in', 'admin', 'blocked', 'account', 'settings', 'network', 'locked', 'unknown'] as const)(
  'the status says why there is no token: %s',
  async (kind) => {
    const error = new SignInError({ kind, number: '50076' });
    const { provider, asked, list } = setup([takes()], { getToken: () => Promise.reject(error) });
    await list();
    expect(asked).toEqual([]);
    expect(await provider.status()).toEqual({
      state: error.state,
      detail: error.message,
      attendeesKnown: false,
    });
  },
);

// ---- A calendar that is gone ----

test('a calendar not found in two polls in a row loses its last copy and is told gone', async () => {
  let answer: Answer = () => page([raw()]);
  const { provider, list } = setup([(a) => (/calendars/.test(a.url.pathname) ? answer(a) : page([]))], {
    calendarIds: ['A1'],
  });
  const poll = async (next: Answer) => {
    answer = next;
    return (await list()).length;
  };
  const detail = async () => (await provider.status()).detail;
  expect(await poll(() => page([raw()]))).toBe(1);
  expect(await poll(status(404))).toBe(1);
  expect(await detail()).toContain('calendar 2: HTTP 404, showing its last copy');
  // Not in a row: another answer lies between.
  expect(await poll(status(500))).toBe(1);
  expect(await poll(status(404))).toBe(1);
  expect(await poll(() => page([raw()]))).toBe(1);
  expect(await poll(status(404))).toBe(1);
  expect(await poll(status(404))).toBe(0);
  expect(await detail()).toBe('calendar 2: not found, it may have been deleted');
  expect((await provider.status()).state).toBe('error');
  expect(await poll(status(404))).toBe(0);
  expect(await detail()).toBe('calendar 2: not found, it may have been deleted');
  expect(await poll(() => page([raw()]))).toBe(1);
  expect(await detail()).toBeUndefined();
  expect(await poll(status(404))).toBe(1);
});

test('only a first page that is not found counts: a later one is a failure like any other', async () => {
  const next = 'https://graph.microsoft.com/v1.0/me/x?$skip=1';
  let good = true;
  const { provider, list } = setup([
    (a) => {
      if (a.url.searchParams.has('$skip')) return new Response('', { status: 404 });
      return page([raw()], good ? undefined : next);
    },
  ]);
  await list();
  good = false;
  for (let i = 0; i < 3; i++) expect(await list()).toHaveLength(1);
  expect((await provider.status()).detail).toBe(
    `default calendar: HTTP 404, showing its last copy, from ${NOW.toISOString()}`,
  );
});

test('a poll that asks nothing does not count', async () => {
  let token: string | undefined = TOKEN;
  const { provider, list } = setup([() => page([raw()]), status(404), status(404)], {
    getToken: async () => token,
  });
  await list();
  await list();
  token = undefined;
  expect(await list()).toHaveLength(1);
  token = TOKEN;
  expect(await list()).toEqual([]);
  expect((await provider.status()).detail).toContain('it may have been deleted');
});

test('sign-out forgets what was not found', async () => {
  const { provider, list } = setup([status(404)]);
  await list();
  provider.forget();
  await list();
  expect((await provider.status()).detail).toBe('default calendar: HTTP 404');
});

// ---- Waiting when asked to ----

test.each([
  ['60', 1],
  ['Tue, 24 Nov 2026 12:05:00 GMT', 5],
  ['86400', 15],
  ['9'.repeat(400), 15],
  ['Wed, 25 Nov 2026 12:00:00 GMT', 15],
])('Retry-After %s is honoured by the next polls, at most 15 minutes', async (value, minutes) => {
  const { provider, asked, clock, list } = setup([
    () => page([raw()]),
    status(429, { 'retry-after': value }),
    () => page([]),
  ]);
  const good = await list();
  await list();
  const until = later(minutes).toISOString();
  clock.now = new Date(later(minutes).getTime() - 1000);
  expect(await list()).toEqual(good);
  expect(asked).toHaveLength(2);
  expect(await provider.status()).toEqual({
    state: 'error',
    detail: `Microsoft asked to wait until ${until}, showing the last copy, from ${NOW.toISOString()}`,
    attendeesKnown: true,
    lastSync: NOW.toISOString(),
  });
  clock.now = later(minutes);
  expect(await list()).toEqual([]);
  expect(asked).toHaveLength(3);
  expect((await provider.status()).state).toBe('ok');
});

test.each([
  '',
  '-5',
  '0',
  'soon',
  '1e3',
  '60 seconds',
  '2026-11-24T13:00:00',
  'Tue, 24 Nov 2026 11:00:00 GMT',
])('a Retry-After that cannot be used does not stop the next poll: %j', async (value) => {
  const { asked, list } = setup([status(429, { 'retry-after': value }), () => page([])]);
  await list();
  await list();
  expect(asked).toHaveLength(2);
});

test('a busy service is waited for too', async () => {
  const { asked, list } = setup([status(503, { 'retry-after': '60' }), () => page([])]);
  await list();
  await list();
  expect(asked).toHaveLength(1);
});

test('no token is asked for while waiting, and no page after the answer 429', async () => {
  let tokens = 0;
  const { asked, list } = setup([status(429, { 'retry-after': '60' })], {
    calendarIds: ['A1', 'A2', 'A3', 'A4', 'A5'],
    getToken: async () => {
      tokens++;
      return TOKEN;
    },
  });
  await list();
  expect(asked).toHaveLength(4); // the four that run at once
  await list();
  expect([asked.length, tokens]).toEqual([4, 1]);
});

test('a clock set back does not make the wait longer than 15 minutes', async () => {
  const { asked, clock, list } = setup([status(429, { 'retry-after': '60' }), () => page([])]);
  await list();
  clock.now = later(-60);
  await list();
  expect(asked).toHaveLength(2);
});

test('the wait ends with the account', async () => {
  const { provider, asked, list } = setup([status(429, { 'retry-after': '60' }), () => page([])]);
  await list();
  provider.forget();
  await list();
  expect(asked).toHaveLength(2);
});

test('a wait asked for after sign-out is not kept', async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { provider, asked, list } = setup([
    async (a) => {
      await held;
      return status(429, { 'retry-after': '60' })(a);
    },
    () => page([]),
  ]);
  const running = list();
  await new Promise((resolve) => setImmediate(resolve));
  provider.forget();
  release();
  await running;
  await list();
  expect(asked).toHaveLength(2);
});

test('of several copies shown, the oldest is the one told', async () => {
  let token: string | undefined = TOKEN;
  let failing = false;
  const { provider, clock, list } = setup(
    [(a) => (failing && a.url.pathname === '/v1.0/me/calendarView' ? status(500)(a) : page([raw()]))],
    { calendarIds: ['A1'], getToken: async () => token },
  );
  await list();
  failing = true;
  clock.now = later(2);
  await list(); // a newer copy of one of the two
  token = undefined;
  await list();
  expect((await provider.status()).detail).toBe(
    `sign in to Microsoft, showing the last copy, from ${NOW.toISOString()}`,
  );
});

// ---- Limits ----

const never = () => new Promise<never>(() => {});

test.each<[string, Answer[], (() => Promise<string>) | undefined, string]>([
  ['no answer', [never], undefined, 'default calendar: no answer in 15 seconds'],
  [
    'an answer that stops',
    [() => new Response(new ReadableStream({ pull: never }))],
    undefined,
    'default calendar: no answer in 15 seconds',
  ],
  ['a sign-in that hangs', [never], never, 'the sign-in could not be checked'],
])('%s is given up after 15 seconds', async (_, answers, getToken, detail) => {
  vi.useFakeTimers();
  const { provider, asked, list } = setup(answers, getToken && { getToken });
  let done = false;
  const running = list().then(() => {
    done = true;
  });
  await vi.advanceTimersByTimeAsync(14_999);
  expect(done).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await running;
  expect(await provider.status()).toMatchObject({ state: 'error', detail });
  for (const a of asked) expect(a.init.signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test('each page has its own 15 seconds', async () => {
  vi.useFakeTimers();
  const next = 'https://graph.microsoft.com/v1.0/me/calendarView?$skip=100';
  const slow =
    (more: boolean): Answer =>
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      return page([raw()], more ? next : undefined);
    };
  const { provider, list } = setup([slow(true), slow(false)]);
  const running = list();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await running).toHaveLength(2);
  expect((await provider.status()).state).toBe('ok');
});

test.each([
  [10 * MB, true],
  [10 * MB + 1, false],
])('reads an answer up to 10 MB: %i bytes', async (size, fits) => {
  const text = JSON.stringify({ value: [raw()] });
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const left = size - pulled;
      if (left === 0) return controller.close();
      const chunk = new Uint8Array(Math.min(left, 65_536)).fill(32);
      if (pulled === 0) chunk.set(new TextEncoder().encode(text));
      pulled += chunk.length;
      controller.enqueue(chunk);
    },
  });
  const { provider, list } = setup([() => new Response(body)]);
  expect(await list()).toHaveLength(fits ? 1 : 0);
  expect((await provider.status()).detail).toBe(fits ? undefined : 'default calendar: larger than 10 MB');
});

test('stops reading an endless answer', async () => {
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true;
    },
    pull(controller) {
      pulled += MB;
      controller.enqueue(new Uint8Array(MB).fill(32));
    },
  });
  const { list } = setup([() => new Response(body)]);
  expect(await list()).toEqual([]);
  expect(pulled).toBeLessThan(15 * MB);
  expect(cancelled).toBe(true);
});

test('lets go of an answer that stops, and leaves no timer behind', async () => {
  vi.useFakeTimers();
  let cancelled = false;
  const body = new ReadableStream({
    pull: never,
    cancel() {
      cancelled = true;
    },
  });
  const { list } = setup([() => new Response(body), () => page([])]);
  const running = list();
  await vi.advanceTimersByTimeAsync(15_000);
  await running;
  expect(cancelled).toBe(true);
  await list();
  expect(vi.getTimerCount()).toBe(0);
});

test('letters cut by the network are put together, and an answer cut in a letter is not read', async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ value: [raw({ subject: 'Reunião' })] }));
  const inPieces = (all: Uint8Array) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const byte of all) controller.enqueue(Uint8Array.of(byte));
          controller.close();
        },
      }),
    );
  const { provider, list } = setup([() => inPieces(bytes), () => inPieces(Uint8Array.of(...bytes, 0xe2))]);
  expect(titles(await list())).toEqual(['Reunião']);
  await list();
  expect((await provider.status()).state).toBe('error');
});

test.each([
  ['the same page', (n: number) => 'x'.repeat(Math.min(n, 1))],
  ['a page before it', (n: number) => String(n % 3)],
])('pages that repeat end it, and the last good events stay: %s', async (_, name) => {
  let n = 0;
  let good = true;
  const { provider, asked, list } = setup([
    () =>
      good
        ? page([raw({ subject: 'Good' })])
        : page([raw()], `https://graph.microsoft.com/v1.0/me/x?$skiptoken=${name(++n)}`),
  ]);
  await list();
  good = false;
  expect(titles(await list())).toEqual(['Good']);
  expect(asked.length).toBeLessThan(6);
  expect(await provider.status()).toMatchObject({
    state: 'error',
    detail: `default calendar: the pages repeat, showing its last copy, from ${NOW.toISOString()}`,
  });
});

test('a next page that is the first one is a repeat', async () => {
  const { asked, list } = setup([(a) => page([raw()], a.url.href)]);
  expect(await list()).toEqual([]);
  expect(asked).toHaveLength(1);
});

test.each([
  ['50 MB', 6, undefined],
  ['more than 50 MB', 7, 'larger than 50 MB in all'],
])('reads %s of one calendar in one poll', async (_, pages, problem) => {
  const size = Math.floor((50 * MB) / 6);
  let n = 0;
  const filled = (text: string) => {
    let left = size - text.length;
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text));
      },
      pull(controller) {
        if (left === 0) return controller.close();
        const chunk = new Uint8Array(Math.min(left, MB)).fill(32);
        left -= chunk.length;
        controller.enqueue(chunk);
      },
    });
  };
  const { provider, list } = setup([
    () => {
      n++;
      const next = n < pages ? { '@odata.nextLink': `https://graph.microsoft.com/v1.0/me/x?n=${n}` } : {};
      return new Response(filled(JSON.stringify({ value: [raw()], ...next })));
    },
  ]);
  expect(await list()).toHaveLength(problem ? 0 : 6);
  expect((await provider.status()).detail).toBe(problem && `default calendar: ${problem}`);
});

test('each calendar and each poll has its own 50 MB', async () => {
  const size = 9 * MB;
  const { provider, list } = setup(
    [() => new Response(`${JSON.stringify({ value: [raw()] })}${' '.repeat(size)}`)],
    { calendarIds: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'] },
  );
  expect(await list()).toHaveLength(7);
  expect(await list()).toHaveLength(7);
  expect((await provider.status()).state).toBe('ok');
});

test('reads at most 50 pages and says that some events are missing', async () => {
  let n = 0;
  const { provider, asked, list } = setup([
    () => page([raw({ iCalUId: `U${++n}` })], `https://graph.microsoft.com/v1.0/me/calendarView?$skip=${n}`),
  ]);
  expect(await list()).toHaveLength(50);
  expect(asked).toHaveLength(50);
  expect(await provider.status()).toMatchObject({
    state: 'error',
    detail: 'default calendar: too many events, some are missing',
  });
});

test('exactly 50 pages are all of it', async () => {
  let n = 0;
  const { provider, list } = setup([
    () => page([raw()], ++n < 50 ? `https://graph.microsoft.com/v1.0/me/x?n=${n}` : undefined),
  ]);
  await list();
  expect((await provider.status()).state).toBe('ok');
});

// ---- Events ----

test.each([
  [1, '1 event could not be read'],
  [2, '2 events could not be read'],
])('one bad event is skipped and counted: %i', async (count, text) => {
  const bad = [{ ...raw(), start: utcTime('private words') }, null].slice(0, count);
  const { provider, list } = setup([() => page([...bad, raw()])]);
  expect(titles(await list())).toEqual(['Planning']);
  expect(await provider.status()).toEqual({
    state: 'ok',
    detail: `default calendar: ${text}`,
    attendeesKnown: true,
    lastSync: NOW.toISOString(),
  });
});

test('says when Graph names a time zone this app does not know', async () => {
  const at = { dateTime: '2026-11-24T18:00:00', timeZone: 'Ana Standard Time' };
  const { provider, list } = setup([() => page([raw({ start: at, end: at })])]);
  expect(await list()).toHaveLength(1);
  expect((await provider.status()).detail).toBe('default calendar: 1 event with an unknown time zone');
});

test('events come sorted by start', async () => {
  const { list } = setup([
    () => page([raw({ subject: 'B' }), raw({ subject: 'A', start: utcTime('2026-11-24T09:00:00') })]),
  ]);
  expect(titles(await list())).toEqual(['A', 'B']);
});

test('finds the join link in a text body, where Outlook writes links in angle brackets', async () => {
  const content = 'Hello\r\n\r\nJoin the meeting now<https://teams.microsoft.com/meet/1?p=2>\r\nBye';
  const { list } = setup([() => page([raw({ body: { contentType: 'text', content } })])]);
  expect((await list())[0]).toMatchObject({
    joinUrl: 'https://teams.microsoft.com/meet/1?p=2',
    platform: 'teams',
    bodyText: content,
  });
});

// The same meetings as EventKit and ICS give them. `originalStart` is always UTC by the documentation,
// and `originalStartTimeZone` is the zone of the series, which the Prefer header does not change.
const SERIES = 'E. South America Standard Time';
const day = (date: string) => utcTime(`${date}T00:00:00.0000000`);
const eventKit = (over: object) =>
  normalizeEventKitEvent({
    externalId: 'U1',
    isRecurring: false,
    isAllDay: false,
    status: 'none',
    calendarId: 'c',
    calendarName: 'c',
    ...over,
  });

test.each<[string, Partial<RawGraphEvent>, { id: string }, { id: string }]>([
  [
    'a single meeting',
    {},
    eventKit({
      occurrenceStart: '2026-11-24T15:00:00-03:00',
      start: '2026-11-24T15:00:00-03:00',
      end: '2026-11-24T15:30:00-03:00',
    }),
    normalizeIcsEvent({ uid: 'U1', start: '2026-11-24T15:00:00-03:00' }, 'c'),
  ],
  [
    'an occurrence moved to another day',
    {
      type: 'exception',
      seriesMasterId: 'AAMk0',
      originalStart: '2026-11-23T18:00:00Z',
      originalStartTimeZone: SERIES,
    },
    eventKit({
      isRecurring: true,
      occurrenceStart: '2026-11-23T15:00:00-03:00',
      start: '2026-11-24T15:00:00-03:00',
      end: '2026-11-24T15:30:00-03:00',
    }),
    normalizeIcsEvent(
      { uid: 'U1', recurrenceId: '2026-11-23T15:00:00-03:00', start: '2026-11-24T15:00:00-03:00' },
      'c',
    ),
  ],
  [
    'an occurrence that starts at midnight',
    {
      type: 'occurrence',
      seriesMasterId: 'AAMk0',
      originalStart: '2026-11-25T03:00:00Z',
      originalStartTimeZone: SERIES,
      start: utcTime('2026-11-25T03:00:00.0000000'),
      end: utcTime('2026-11-25T03:30:00.0000000'),
    },
    eventKit({
      isRecurring: true,
      occurrenceStart: '2026-11-25T00:00:00-03:00',
      start: '2026-11-25T00:00:00-03:00',
      end: '2026-11-25T00:30:00-03:00',
    }),
    normalizeIcsEvent(
      { uid: 'U1', recurrenceId: '2026-11-25T00:00:00-03:00', start: '2026-11-25T00:00:00-03:00' },
      'c',
    ),
  ],
  [
    'an all-day event',
    { isAllDay: true, start: day('2026-11-24'), end: day('2026-11-25'), originalStartTimeZone: 'UTC' },
    eventKit({
      isAllDay: true,
      occurrenceStart: '2026-11-24T00:00:00-03:00',
      start: '2026-11-24T00:00:00-03:00',
      end: '2026-11-24T23:59:59-03:00',
    }),
    normalizeIcsEvent({ uid: 'U1', start: '2026-11-24', end: '2026-11-25' }, 'c'),
  ],
  [
    'an all-day occurrence',
    {
      type: 'occurrence',
      seriesMasterId: 'AAMk0',
      isAllDay: true,
      originalStart: '2026-11-24T00:00:00Z',
      originalStartTimeZone: 'UTC',
      start: day('2026-11-24'),
      end: day('2026-11-25'),
    },
    eventKit({
      isRecurring: true,
      isAllDay: true,
      occurrenceStart: '2026-11-24T00:00:00-03:00',
      start: '2026-11-24T00:00:00-03:00',
      end: '2026-11-24T23:59:59-03:00',
    }),
    normalizeIcsEvent({ uid: 'U1', recurrenceId: '2026-11-24', start: '2026-11-24', end: '2026-11-25' }, 'c'),
  ],
  [
    'an all-day occurrence moved to another day',
    {
      type: 'exception',
      seriesMasterId: 'AAMk0',
      isAllDay: true,
      originalStart: '2026-11-23T00:00:00Z',
      originalStartTimeZone: 'UTC',
      start: day('2026-11-24'),
      end: day('2026-11-25'),
    },
    eventKit({
      isRecurring: true,
      isAllDay: true,
      occurrenceStart: '2026-11-23T00:00:00-03:00',
      start: '2026-11-24T00:00:00-03:00',
      end: '2026-11-24T23:59:59-03:00',
    }),
    normalizeIcsEvent({ uid: 'U1', recurrenceId: '2026-11-23', start: '2026-11-24', end: '2026-11-25' }, 'c'),
  ],
])('the UTC answer gives %s the id of EventKit and ICS', async (_, over, fromEventKit, fromIcs) => {
  const { list } = setup([() => page([raw(over)])]);
  const [event] = await list();
  expect([event?.id, fromIcs.id]).toEqual([fromEventKit.id, fromEventKit.id]);
});

// ---- Calendars ----

test('reads the default calendar and the calendars of the settings, each once', async () => {
  const { provider, asked, list } = setup([() => page([raw()])], {
    calendarIds: ['AAMk+/A=', ' AAMk+/A= ', 'AAMkB_-='], // one written twice
  });
  expect((await list()).map((e) => e.calendarId)).toEqual(['graph', 'AAMk+/A=', 'AAMkB_-=']);
  expect(asked.map((a) => a.url.pathname)).toEqual([
    '/v1.0/me/calendarView',
    '/v1.0/me/calendars/AAMk%2B%2FA%3D/calendarView',
    '/v1.0/me/calendars/AAMkB_-%3D/calendarView',
  ]);
  expect((await provider.status()).state).toBe('ok');
});

test.each(['', ' ', '..', '.', 'a b', 'a?b', 'a#b', 'a%2e', 'é', 'a'.repeat(1025)])(
  'a calendar id that cannot be one is not asked for: %j',
  async (id) => {
    const { provider, asked, list } = setup([() => page([raw()])], { calendarIds: [id] });
    expect(await list()).toHaveLength(1);
    expect(asked).toHaveLength(1);
    expect(await provider.status()).toMatchObject({
      state: 'error',
      detail: 'calendar 2: the calendar id is not valid',
    });
  },
);

test('one failing calendar does not cost the others, and its id is not shown', async () => {
  const { provider, list } = setup(
    [(a) => (/calendars/.test(a.url.pathname) ? status(404)(a) : page([raw()]))],
    {
      calendarIds: ['AAMkSecret='],
    },
  );
  expect(await list()).toHaveLength(1);
  expect(await provider.status()).toEqual({
    state: 'error',
    detail: 'calendar 2: HTTP 404',
    attendeesKnown: true,
    lastSync: NOW.toISOString(),
  });
});

test('never more than four requests at once', async () => {
  let running = 0;
  let most = 0;
  const { asked, list } = setup(
    [
      async () => {
        most = Math.max(most, ++running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        return page([]);
      },
    ],
    { calendarIds: Array.from({ length: 9 }, (_, i) => `A${i}`) },
  );
  await list();
  expect([asked.length, most]).toEqual([10, 4]);
});

test('before the first poll', async () => {
  const { provider } = setup([]);
  expect(provider.id).toBe('graph');
  expect(await provider.status()).toEqual({ state: 'ok', detail: 'not read yet', attendeesKnown: false });
});

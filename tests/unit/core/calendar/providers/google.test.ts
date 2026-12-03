import { expect, test } from 'vitest';
import { normalizeGoogleEvent, type RawGoogleEvent } from '../../../../../src/core/calendar/event.ts';
import { GoogleProvider, NOT_SIGNED_IN_GOOGLE } from '../../../../../src/core/calendar/providers/google.ts';

// What the Google reader adds to the shared one. The limits, the one poll at a time and the last good copy are
// held by the tests of the Microsoft reader, which runs on the same code (providers/paged.ts).

const TOKEN = 'not-a-real-token';
const FROM = new Date('2026-11-24T03:00:00Z');
const TO = new Date('2026-11-26T03:00:00Z');
const NOW = new Date('2026-11-24T12:00:00Z');

/** Written by hand from the Google Calendar reference: no real answer exists yet. */
const raw = (over: Partial<RawGoogleEvent> = {}): RawGoogleEvent => ({
  id: 'abc123',
  iCalUID: 'abc123@google.com',
  status: 'confirmed',
  summary: 'Planning',
  start: { dateTime: '2026-11-24T15:00:00-03:00' },
  end: { dateTime: '2026-11-24T15:30:00-03:00' },
  organizer: { email: 'ana@example.com' },
  attendees: [{ email: 'bia@example.com', self: true, responseStatus: 'accepted' }],
  eventType: 'default',
  ...over,
});

const page = (items: unknown, nextPageToken?: string) =>
  Response.json({ items, ...(nextPageToken !== undefined && { nextPageToken }) });

type Asked = { url: URL; init: RequestInit; headers: Headers };
type Answer = (asked: Asked) => Response;

function setup(answers: Answer[], over: Partial<ConstructorParameters<typeof GoogleProvider>[0]> = {}) {
  const asked: Asked[] = [];
  const get = async (url: unknown, init: RequestInit = {}) => {
    const request = { url: new URL(String(url)), init, headers: new Headers(init.headers) };
    asked.push(request);
    const answer = answers[Math.min(asked.length, answers.length) - 1];
    if (!answer) throw new Error('no answer');
    return answer(request);
  };
  const provider = new GoogleProvider({
    getToken: async () => TOKEN,
    fetch: get as typeof fetch,
    now: () => NOW,
    ...over,
  });
  return { provider, asked, list: () => provider.listEvents(FROM, TO) };
}

test('asks for the occurrences of the primary calendar in the window, with the token, and nothing else', async () => {
  const { asked, list, provider } = setup([() => page([raw()])]);
  const events = await list();
  expect(provider.id).toBe('google');
  expect(events.map((e) => e.title)).toEqual(['Planning']);
  expect(events[0]?.providerId).toBe('google');
  const [first] = asked;
  expect(first?.url.origin).toBe('https://www.googleapis.com');
  expect(first?.url.pathname).toBe('/calendar/v3/calendars/primary/events');
  const q = first?.url.searchParams;
  expect(q?.get('timeMin')).toBe('2026-11-24T03:00:00.000Z');
  expect(q?.get('timeMax')).toBe('2026-11-26T03:00:00.000Z');
  expect(q?.get('singleEvents')).toBe('true'); // Google gives the occurrences of a series itself
  expect(q?.get('maxResults')).toBe('250');
  expect(q?.get('showDeleted')).toBeNull();
  expect(first?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  expect(first?.init).toMatchObject({ redirect: 'manual', credentials: 'omit', cache: 'no-store' });
  expect(await provider.status()).toMatchObject({ state: 'ok', attendeesKnown: true });
});

test('asks for exactly the fields the normalizer reads, and for the mark of the next page', async () => {
  const { asked, list } = setup([() => page([])]);
  await list();
  const read = new Set<string>();
  const watched = (value: RawGoogleEvent) =>
    new Proxy(value, {
      get(target, key) {
        read.add(String(key));
        return Reflect.get(target, key);
      },
    });
  for (const over of [
    {},
    { start: { date: '2026-11-24' }, end: { date: '2026-11-25' } },
    { recurringEventId: 'abc', originalStartTime: { dateTime: '2026-11-24T15:00:00-03:00' } },
    { organizer: { self: true }, attendees: undefined },
    { iCalUID: undefined },
  ])
    normalizeGoogleEvent(watched(raw(over)));
  read.delete('calendarId'); // set by the provider
  const fields = asked[0]?.url.searchParams.get('fields') ?? '';
  const inner = /^items\((.*)\),nextPageToken$/.exec(fields)?.[1] ?? '';
  expect(inner.split(',').toSorted()).toEqual([...read, 'eventType'].toSorted());
});

test('the next page is asked for with its mark, at the same address', async () => {
  const { asked, list } = setup([
    () => page([raw()], 'mark-2'),
    () => page([raw({ id: 'b', iCalUID: 'b@google.com', summary: 'Review' })], 'mark-3'),
    () => page([]),
  ]);
  const events = await list();
  expect(events.map((e) => e.title).toSorted()).toEqual(['Planning', 'Review']);
  expect(asked.map((a) => a.url.searchParams.get('pageToken'))).toEqual([null, 'mark-2', 'mark-3']);
  for (const a of asked) {
    expect(a.url.origin + a.url.pathname).toBe(
      'https://www.googleapis.com/calendar/v3/calendars/primary/events',
    );
    expect(a.url.searchParams.get('timeMin')).toBe('2026-11-24T03:00:00.000Z');
  }
});

test('a mark that comes again is a repeat, not an endless read', async () => {
  const { asked, list, provider } = setup([() => page([raw()], 'same')]);
  await list();
  expect(asked).toHaveLength(2);
  expect(await provider.status()).toMatchObject({ state: 'error' });
});

test('a mark that is not text ends the pages', async () => {
  const { asked, list } = setup([() => Response.json({ items: [raw()], nextPageToken: 7 })]);
  expect(await list()).toHaveLength(1);
  expect(asked).toHaveLength(1);
});

test('where the owner works and birthdays are not meetings', async () => {
  const { list } = setup([
    () =>
      page([
        raw({ id: 'w', iCalUID: 'w@google.com', summary: 'Home', eventType: 'workingLocation' }),
        raw({ id: 'b', iCalUID: 'b@google.com', summary: 'Birthday of Bia', eventType: 'birthday' }),
        raw({ id: 'f', iCalUID: 'f@google.com', summary: 'Focus', eventType: 'focusTime' }),
        raw(),
      ]),
  ]);
  expect((await list()).map((e) => e.title).toSorted()).toEqual(['Focus', 'Planning']);
});

test('an event that cannot be read is counted and does not hide the others', async () => {
  const { list, provider } = setup([() => page([raw(), { ...raw(), start: {} }])]);
  expect(await list()).toHaveLength(1);
  expect((await provider.status()).detail).toBe('primary calendar: 1 event could not be read');
});

test('an answer that is not a list of events could not be read', async () => {
  const { list, provider } = setup([() => Response.json({ error: { message: 'private words' } })]);
  expect(await list()).toEqual([]);
  expect(await provider.status()).toMatchObject({
    state: 'error',
    detail: 'primary calendar: the answer could not be read',
  });
});

test('a token that Google refuses asks the owner to sign in again', async () => {
  const { list, provider } = setup([
    () => new Response('{"error":{"message":"private words"}}', { status: 401 }),
  ]);
  expect(await list()).toEqual([]);
  expect(await provider.status()).toMatchObject({
    state: 'needs-auth',
    detail: 'primary calendar: sign in to Google again',
  });
});

test('without an account nothing is asked', async () => {
  const { asked, list, provider } = setup([() => page([])], { getToken: async () => undefined });
  await list();
  expect(asked).toHaveLength(0);
  expect(await provider.status()).toMatchObject({ state: 'needs-auth', detail: NOT_SIGNED_IN_GOOGLE });
  expect(NOT_SIGNED_IN_GOOGLE).toBe('sign in to Google');
});

test('Google asking to wait is kept to', async () => {
  const { asked, list, provider } = setup([
    () => new Response('{}', { status: 429, headers: { 'retry-after': '120' } }),
    () => page([raw()]),
  ]);
  await list();
  await list();
  expect(asked).toHaveLength(1);
  expect((await provider.status()).detail).toBe('Google asked to wait until 2026-11-24T12:02:00.000Z');
});

test('the test build reads from an address of its own, and the token goes nowhere else', async () => {
  const { asked, list, provider } = setup([() => page([raw()], 'x'), () => page([])], {
    origin: 'http://127.0.0.1:4010',
  });
  await list();
  expect(asked.every((a) => a.url.origin === 'http://127.0.0.1:4010')).toBe(true);
  expect(await provider.status()).toMatchObject({ state: 'ok' });
});

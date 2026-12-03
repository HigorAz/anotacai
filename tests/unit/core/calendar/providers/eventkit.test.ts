import { expect, test } from 'vitest';
import { EventKitError, EventKitProvider } from '../../../../../src/core/calendar/providers/eventkit.ts';

const FROM = new Date('2026-11-24T03:00:00Z');
const TO = new Date('2026-11-25T03:00:00Z');

const event = (over: Record<string, unknown> = {}) => ({
  externalId: 'U1',
  eventId: 'CAL:U1',
  isRecurring: false,
  occurrenceStart: '2026-11-24T15:00:00-03:00',
  title: 'Standup',
  start: '2026-11-24T15:00:00-03:00',
  end: '2026-11-24T15:30:00-03:00',
  isAllDay: false,
  status: 'confirmed',
  myStatus: 'accepted',
  iAmOrganizer: false,
  organizer: { name: 'Ana Souza', email: 'ana@example.com' },
  attendees: [{ name: 'Rui Lima', email: 'rui@example.com' }, { name: 'Bea Reis' }],
  location: 'https://example.zoom.us/j/123456789',
  notes: null,
  url: null,
  calendarId: 'cal-1',
  calendarName: 'Work',
  ...over,
});
const events = (...list: unknown[]) => JSON.stringify({ version: 1, events: list });
const OK = JSON.stringify({ state: 'ok', calendars: 6, sources: ['exchange', 'local'] });

/** A helper that answers each command with a fixed text, or fails with the given value. */
function fake(answers: { status?: string | Error; events?: string | Error }) {
  const calls: string[][] = [];
  const helper = {
    answers,
    async run(args: string[]): Promise<string> {
      calls.push(args);
      const answer = args[1] === 'status' ? (answers.status ?? OK) : (answers.events ?? events());
      if (typeof answer !== 'string') throw answer;
      return answer;
    },
  };
  return { calls, answers, provider: new EventKitProvider(helper, () => new Date('2026-11-24T12:00:00Z')) };
}
const failure = (code: string) => Object.assign(new Error('spawn failed'), { code });
const listing = (answer: string | Error) =>
  fake({ events: answer })
    .provider.listEvents(FROM, TO)
    .then(
      () => 'resolved',
      (e: unknown) => (e instanceof EventKitError ? e.state : e),
    );

test('maps helper JSON to CalendarEvent', async () => {
  const { provider, calls } = fake({ events: events(event()) });
  expect(await provider.listEvents(FROM, TO)).toEqual([
    {
      id: 'U1:2026-11-24T18:00:00Z',
      providerId: 'eventkit',
      calendarId: 'cal-1',
      title: 'Standup',
      start: '2026-11-24T15:00:00-03:00',
      end: '2026-11-24T15:30:00-03:00',
      isAllDay: false,
      status: 'confirmed',
      myResponse: 'accepted',
      organizer: { name: 'Ana Souza', email: 'ana@example.com' },
      attendees: [{ name: 'Rui Lima', email: 'rui@example.com' }, { name: 'Bea Reis' }],
      attendeesKnown: true,
      location: 'https://example.zoom.us/j/123456789',
      joinUrl: 'https://example.zoom.us/j/123456789',
      platform: 'zoom',
    },
  ]);
  expect(calls).toEqual([
    ['calendar', 'events', '--from', '2026-11-24T03:00:00.000Z', '--to', '2026-11-25T03:00:00.000Z'],
  ]);
});

test('an all-day event comes as dates with an exclusive end', async () => {
  const { provider } = fake({
    events: events(
      event({ isAllDay: true, start: '2026-11-24', end: '2026-11-26', occurrenceStart: '2026-11-24' }),
    ),
  });
  expect((await provider.listEvents(FROM, TO))[0]).toMatchObject({
    id: 'U1:2026-11-24',
    start: '2026-11-24T00:00:00+00:00',
    end: '2026-11-26T00:00:00+00:00',
    isAllDay: true,
  });
});

test('the id of a moved occurrence keeps the original start in the zone of the series', async () => {
  const { provider } = fake({
    events: events(event({ isRecurring: true, occurrenceStart: '2026-11-23T00:00:00-03:00' })),
  });
  expect((await provider.listEvents(FROM, TO))[0]).toMatchObject({
    id: 'U1:2026-11-23T00:00',
    seriesId: 'U1',
  });
});

test('an event without a list of guests is not known to have none', async () => {
  const { provider } = fake({ events: events(event({ attendees: null }), event({ attendees: [] })) });
  expect((await provider.listEvents(FROM, TO)).map((e) => e.attendeesKnown)).toEqual([false, true]);
});

test('ok', async () => {
  const { provider, calls } = fake({});
  expect(await provider.status()).toEqual({ state: 'ok', attendeesKnown: true });
  expect(calls).toEqual([['calendar', 'status']]);
  expect(provider.id).toBe('eventkit');
});

test.each([
  ['needs-auth', 'calendar access not granted yet'],
  ['denied', 'calendar access denied in System Settings'],
  ['restricted', 'calendar access restricted on this Mac'],
])('permission denied gives needs-auth: %s', async (state, detail) => {
  const { provider } = fake({ status: JSON.stringify({ state, calendars: 0, sources: [] }) });
  expect(await provider.status()).toEqual({ state: 'needs-auth', detail, attendeesKnown: false });
});

test('permission denied gives needs-auth when listing', async () => {
  expect(await listing(JSON.stringify({ error: 'needs-auth' }))).toBe('needs-auth');
});

test('helper missing gives off', async () => {
  const { provider } = fake({ status: failure('ENOENT'), events: failure('ENOENT') });
  expect(await provider.status()).toEqual({
    state: 'off',
    detail: 'calendar helper not found',
    attendeesKnown: false,
  });
  expect(await listing(failure('ENOENT'))).toBe('off');
});

const UNREADABLE = [
  '',
  'not json',
  'null',
  '[]',
  '"ok"',
  '{}',
  '{"state":1}',
  '{"state":"maybe"}',
  '{"state":"toString"}',
  '{"error":7}',
];
test.each(UNREADABLE)('unreadable status gives error: %s', async (text) => {
  const { provider } = fake({ status: text });
  expect(await provider.status()).toEqual({
    state: 'error',
    detail: 'calendar helper gave an unreadable answer',
    attendeesKnown: false,
  });
});

test.each([
  ...UNREADABLE,
  '{"version":1}',
  '{"version":1,"events":{}}',
  '{"version":2,"events":[]}',
  '{"events":[]}',
])('an unreadable listing is an error, never an empty day: %s', async (text) => {
  expect(await listing(text)).toBe('error');
});

test('a timeout gives error', async () => {
  const { provider } = fake({ status: failure('timeout') });
  expect(await provider.status()).toEqual({
    state: 'error',
    detail: 'calendar helper timed out',
    attendeesKnown: false,
  });
  expect(await listing(failure('timeout'))).toBe('error');
});

test.each([failure('EACCES'), new Error('x'), failure('crashed')])(
  'any other failure gives error',
  async (e) => {
    expect(await fake({ status: e }).provider.status()).toMatchObject({
      state: 'error',
      detail: 'calendar helper failed',
    });
  },
);

test.each(['bad-arguments', 'unknown-command', 'window-too-long'])(
  'a helper error is reported as an error: %s',
  async (code) => {
    expect(await fake({ status: JSON.stringify({ error: code }) }).provider.status()).toMatchObject({
      state: 'error',
      detail: 'calendar helper failed',
    });
    expect(await listing(JSON.stringify({ error: code }))).toBe('error');
  },
);

test('errors carry no content of the answer', async () => {
  const { provider } = fake({ status: 'private words', events: 'private words' });
  const detail = (await provider.status()).detail;
  const error = await provider.listEvents(FROM, TO).catch((e: unknown) => e);
  expect(`${detail} ${error} ${JSON.stringify(error)}`).not.toContain('private');
  expect((error as Error).cause).toBeUndefined();
});

// What the helper prints must never be shown: it may hold anything from an invite.
test.each([
  { detail: 'private words' },
  { state: 'ok', detail: 'private words' },
  { state: 'error', detail: 'private words' },
  { state: 'private words', detail: 'private words' },
  { error: 'private words', detail: 'private words' },
  { error: 'private words' },
  { version: 1, state: 'off', detail: 'private words', events: 'private words' },
])('text the helper prints never becomes a status or an error: %j', async (answer) => {
  const text = JSON.stringify(answer);
  const { provider } = fake({ status: text, events: text });
  const before = await provider.status();
  const error = await provider.listEvents(FROM, TO).catch((e: unknown) => e);
  const after = await provider.status();
  expect(error).toBeInstanceOf(EventKitError);
  expect(after.state).toBe('error');
  expect(before.state).toBe(answer.state === 'ok' ? 'ok' : 'error');
  const seen = `${JSON.stringify([before, after])} ${(error as Error).message} ${(error as EventKitError).state}`;
  expect(seen).not.toContain('private');
});

test.each([
  [new Date(Number.NaN), TO],
  [FROM, new Date(Number.NaN)],
])('an invalid date is an error and never reaches the helper', async (from, to) => {
  const { provider, calls } = fake({});
  const error = await provider.listEvents(from, to).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(EventKitError);
  expect((error as EventKitError).state).toBe('error');
  expect(calls).toEqual([]);
  // The caller was wrong, not the helper.
  expect((await provider.status()).state).toBe('ok');
});

test('a bad event is skipped and counted, the rest stay', async () => {
  const { provider, answers } = fake({
    events: events(event({ start: 'soon' }), null, 7, event({ externalId: 'U2' })),
  });
  expect((await provider.listEvents(FROM, TO)).map((e) => e.id)).toEqual(['U2:2026-11-24T18:00:00Z']);
  expect(await provider.status()).toMatchObject({ state: 'ok', detail: '3 events skipped' });
  answers.events = events(event({ start: null }), event());
  await provider.listEvents(FROM, TO);
  expect((await provider.status()).detail).toBe('1 event skipped');
  answers.events = events(event());
  await provider.listEvents(FROM, TO);
  expect((await provider.status()).detail).toBeUndefined();
});

// Whether the large one is kept depends on the link search; the other one must not be lost with it.
test('one event too large to read does not hide the others', async () => {
  const url = `https://zoom.us/j/1?${'a'.repeat(8_000_000)}`;
  const { provider } = fake({
    events: events(event({ location: null, url }), event({ externalId: 'U2' })),
  });
  expect((await provider.listEvents(FROM, TO)).map((e) => e.id)).toContain('U2:2026-11-24T18:00:00Z');
});

test('a failed listing shows in the status until one works', async () => {
  const { provider, answers } = fake({ events: 'not json' });
  await provider.listEvents(FROM, TO).catch(() => {});
  expect(await provider.status()).toMatchObject({
    state: 'error',
    detail: 'calendar helper gave an unreadable answer',
  });
  answers.events = events();
  await provider.listEvents(FROM, TO);
  expect((await provider.status()).state).toBe('ok');
});

test('a listing refused before access was granted does not outlive the grant', async () => {
  const { provider } = fake({ events: JSON.stringify({ error: 'needs-auth' }) });
  await provider.listEvents(FROM, TO).catch(() => {});
  expect((await provider.status()).state).toBe('ok');
});

test('the time of the last good listing is kept', async () => {
  const { provider, answers } = fake({});
  expect((await provider.status()).lastSync).toBeUndefined();
  await provider.listEvents(FROM, TO);
  answers.events = 'not json';
  await provider.listEvents(FROM, TO).catch(() => {});
  expect((await provider.status()).lastSync).toBe('2026-11-24T12:00:00.000Z');
});

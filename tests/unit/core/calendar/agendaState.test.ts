import { expect, test } from 'vitest';
import {
  type AgendaAction,
  type AgendaState,
  agendaView,
  EMPTY_AGENDA_STATE,
  reduceAgenda,
} from '../../../../src/core/calendar/agendaState.ts';
import type { CalendarEvent, ProviderId } from '../../../../src/shared/types.ts';
import { event } from './make.ts';
import { pick, seeded } from './random.ts';

const T = (minute: number) => `2026-11-24T15:${String(minute).padStart(2, '0')}:00Z`;
const meeting = (title: string, over: Partial<CalendarEvent> = {}) =>
  event(title, '2026-11-24T16:00:00Z', '2026-11-24T16:30:00Z', over);
const ok = (
  request: number,
  events: CalendarEvent[],
  providerId: ProviderId = 'eventkit',
  attendeesKnown = true,
): AgendaAction => ({ type: 'ok', providerId, request, at: T(request), events, attendeesKnown });
const failed = (request: number, providerId: ProviderId = 'eventkit', reason = 'offline'): AgendaAction => ({
  type: 'failed',
  providerId,
  request,
  at: T(request),
  state: 'error',
  reason,
});
const off = (request: number, providerId: ProviderId = 'eventkit'): AgendaAction => ({
  type: 'off',
  providerId,
  request,
});
const removed = (request: number, providerId: ProviderId = 'eventkit'): AgendaAction => ({
  type: 'removed',
  providerId,
  request,
});
const run = (...actions: AgendaAction[]): AgendaState => actions.reduce(reduceAgenda, EMPTY_AGENDA_STATE);
const view = (...actions: AgendaAction[]) => agendaView(run(...actions));
const titles = (...actions: AgendaAction[]) => view(...actions).events.map((e) => e.title);

test('starts empty and not stale', () => {
  expect(view()).toEqual({ events: [], stale: false, providers: [] });
});

test('a result gives its events and an ok status', () => {
  expect(view(ok(1, [meeting('Standup')]))).toEqual({
    events: [meeting('Standup')],
    stale: false,
    providers: [{ id: 'eventkit', state: 'ok', attendeesKnown: true, lastSync: T(1) }],
  });
});

test('a new result replaces the events of that provider only', () => {
  expect(titles(ok(1, [meeting('A')]), ok(2, [meeting('B')], 'graph'), ok(3, [meeting('C')]))).toEqual([
    'B',
    'C',
  ]);
  expect(titles(ok(1, [meeting('A')]), ok(2, []))).toEqual([]);
});

test('offline keeps the last agenda and sets stale', () => {
  expect(view(ok(1, [meeting('Standup')]), failed(2))).toEqual({
    events: [meeting('Standup')],
    stale: true,
    staleSince: T(2),
    providers: [
      {
        id: 'eventkit',
        state: 'error',
        detail: 'offline',
        attendeesKnown: true,
        lastSync: T(1),
        staleSince: T(2),
      },
    ],
  });
});

test('stale since the first failure in a row, with the latest reason', () => {
  const seen = view(ok(1, []), failed(2), failed(3, 'eventkit', 'timeout'));
  expect(seen).toMatchObject({ staleSince: T(2), providers: [{ detail: 'timeout', staleSince: T(2) }] });
});

test('a good result ends stale, and a later failure counts from its own time', () => {
  const good = view(ok(1, []), failed(2), ok(3, []));
  expect(good).toEqual({
    events: [],
    stale: false,
    providers: [{ id: 'eventkit', state: 'ok', attendeesKnown: true, lastSync: T(3) }],
  });
  expect(view(ok(1, []), failed(2), ok(3, []), failed(4)).staleSince).toBe(T(4));
});

test('a failure that answers late does not set stale back before the last sync', () => {
  const late = { ...failed(3), at: T(1) } as AgendaAction;
  expect(view(ok(2, []), late)).toMatchObject({ stale: true, staleSince: T(2) });
  expect(view(ok(2, []), { ...late, at: '2026-11-24T12:01:00-03:00' } as AgendaAction).staleSince).toBe(T(2));
  expect(view(ok(2, []), { ...late, at: '2026-11-24T16:01:00+01:00' } as AgendaAction).staleSince).toBe(T(2));
  expect(view(ok(2, []), failed(3), { ...failed(4), at: T(1) } as AgendaAction).staleSince).toBe(T(3));
  expect(view({ ...failed(2), at: T(1) } as AgendaAction).staleSince).toBe(T(1)); // never synced
});

test('stale while any provider is, since the earliest', () => {
  const seen = view(failed(3, 'graph'), failed(2), ok(4, [meeting('A')], 'ics'));
  expect(seen).toMatchObject({ stale: true, staleSince: T(2) });
  expect(agendaView(reduceAgenda(run(failed(3, 'graph'), failed(2)), ok(5, [])))).toMatchObject({
    stale: true,
    staleSince: T(3),
  });
});

test('the earliest is by instant, not by how it is written', () => {
  const at = (action: AgendaAction, time: string) => ({ ...action, at: time }) as AgendaAction;
  const seen = view(
    at(failed(1), '2026-11-24T12:30:00-03:00'),
    at(failed(1, 'graph'), '2026-11-24T14:00:00+00:00'),
  );
  expect(seen.staleSince).toBe('2026-11-24T14:00:00+00:00');
});

test('a provider that never worked is stale and knows no attendees', () => {
  expect(view(failed(1))).toEqual({
    events: [],
    stale: true,
    staleSince: T(1),
    providers: [
      { id: 'eventkit', state: 'error', detail: 'offline', attendeesKnown: false, staleSince: T(1) },
    ],
  });
});

test('needs-auth is reported as such and keeps the events', () => {
  const action: AgendaAction = {
    type: 'failed',
    providerId: 'graph',
    request: 2,
    at: T(2),
    state: 'needs-auth',
    reason: 'sign in again',
  };
  expect(view(ok(1, [meeting('A')], 'graph'), action)).toMatchObject({
    events: [{ title: 'A' }],
    stale: true,
    providers: [{ id: 'graph', state: 'needs-auth', detail: 'sign in again' }],
  });
});

test('degraded provider reports attendeesKnown false', () => {
  const [status] = view(ok(1, [meeting('A', { attendeesKnown: false })], 'graph', false)).providers;
  expect(status).toEqual({ id: 'graph', state: 'ok', attendeesKnown: false, lastSync: T(1) });
  const later = view(ok(1, [], 'graph', false), failed(2, 'graph'));
  expect(later.providers).toMatchObject([{ attendeesKnown: false }]);
});

test('a provider set to off drops its events and is not stale', () => {
  expect(view(ok(1, [meeting('A')]), ok(2, [meeting('B')], 'graph'), failed(3), off(4))).toEqual({
    events: [meeting('B')],
    stale: false,
    providers: [
      { id: 'eventkit', state: 'off', attendeesKnown: false },
      { id: 'graph', state: 'ok', attendeesKnown: true, lastSync: T(2) },
    ],
  });
});

test('a removed provider drops its events and its status', () => {
  expect(view(ok(1, [meeting('A')]), failed(2), removed(3))).toEqual({
    events: [],
    stale: false,
    providers: [],
  });
});

test.each([
  ['off', off],
  ['removed', removed],
])('%s: an answer that was under way brings nothing back, a new request does', (_, gone) => {
  expect(titles(ok(1, [meeting('A')]), gone(2), ok(2, [meeting('A')]))).toEqual([]);
  expect(view(ok(1, [meeting('A')]), gone(2), failed(2)).stale).toBe(false);
  expect(titles(ok(1, [meeting('A')]), gone(2), ok(3, [meeting('B')]))).toEqual(['B']);
});

test('off counts even when a later answer already came', () => {
  expect(titles(ok(5, [meeting('A')]), off(4))).toEqual([]);
  expect(titles(ok(5, [meeting('A')]), off(4), ok(5, [meeting('A')]))).toEqual([]);
});

test('an older request that finishes later is ignored', () => {
  expect(titles(ok(2, [meeting('New')]), ok(1, [meeting('Old')]))).toEqual(['New']);
  expect(view(ok(2, [meeting('New')]), failed(1)).stale).toBe(false);
  expect(view(ok(1, []), failed(3), ok(2, [meeting('Old')]))).toMatchObject({ stale: true, events: [] });
  expect(titles(ok(2, [meeting('First')]), ok(2, [meeting('Again')]))).toEqual(['First']);
  expect(titles(ok(1, [meeting('A')]), ok(Number.NaN, [meeting('B')]))).toEqual(['A']);
});

test('request numbers of one provider say nothing about another', () => {
  expect(titles(ok(9, [meeting('A')]), ok(1, [meeting('B')], 'graph'))).toEqual(['A', 'B']);
});

test('an ignored result gives the same state object', () => {
  const state = run(ok(2, [meeting('A')]));
  expect(reduceAgenda(state, ok(1, []))).toBe(state);
  expect(reduceAgenda(state, failed(2))).toBe(state);
});

test('the same meeting from two providers is shown once', () => {
  const seen = view(
    ok(1, [meeting('Standup', { providerId: 'eventkit' })]),
    ok(1, [meeting('Standup', { providerId: 'graph', id: 'other' })], 'graph'),
  );
  expect(seen.events).toHaveLength(1);
});

test('a copy of a failed provider keeps its meeting merged', () => {
  const seen = view(
    ok(1, [meeting('Standup', { providerId: 'eventkit' })]),
    ok(1, [meeting('Standup', { providerId: 'graph', myResponse: 'declined' })], 'graph'),
    failed(2, 'graph'),
  );
  expect(seen).toMatchObject({ events: [{ title: 'Standup' }], stale: true });
});

test('providers are listed in a fixed order', () => {
  const seen = view(ok(1, [], 'ics'), ok(1, [], 'graph'), ok(1, [], 'eventkit'));
  expect(seen.providers.map((p) => p.id)).toEqual(['eventkit', 'graph', 'ics']);
});

test('changes neither the state nor the action given', () => {
  const state = Object.freeze(run(ok(1, [meeting('A')]), ok(1, [meeting('B')], 'graph')));
  const before = structuredClone(state);
  for (const action of [ok(2, []), failed(2), off(2), removed(2)]) reduceAgenda(state, Object.freeze(action));
  expect(state).toEqual(before);
  expect(EMPTY_AGENDA_STATE).toEqual({});
});

test('property: arrival order does not matter as long as the newest request arrives', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const random = seeded(seed);
    const actions = Array.from({ length: 6 }, (_, i): AgendaAction => {
      const kind = pick(random, ['ok', 'failed'] as const);
      return kind === 'ok' ? ok(i + 1, [meeting(`M${i}`)]) : failed(i + 1);
    });
    actions.push(ok(7, [meeting('Newest')]));
    const shuffled = actions
      .map((a) => ({ a, key: random() }))
      .sort((x, y) => x.key - y.key)
      .map((x) => x.a);
    expect(view(...shuffled), `seed ${seed}`).toEqual(view(...actions));
  }
});

test('a failure may come with what there still is, which takes the place of the last events', () => {
  const partly: AgendaAction = {
    ...failed(2),
    events: [meeting('New')],
    attendeesKnown: false,
  } as AgendaAction;
  const state = view(ok(1, [meeting('Old')]), partly);
  expect(state.events.map((e) => e.title)).toEqual(['New']);
  expect(state).toMatchObject({ stale: true, staleSince: T(2) });
  expect(state.providers).toEqual([
    {
      id: 'eventkit',
      state: 'error',
      detail: 'offline',
      attendeesKnown: false,
      lastSync: T(1),
      staleSince: T(2),
    },
  ]);
  const later = { ...partly, request: 3, at: T(3) } as AgendaAction;
  expect(view(ok(1, []), partly, later)).toMatchObject({ staleSince: T(2) });
  expect(view(partly)).toMatchObject({ stale: true });
});

test('a failure that says when it last worked in part moves the last sync, never back', () => {
  const partly = (request: number, lastSync: string) =>
    ({ ...failed(request), events: [], lastSync }) as AgendaAction;
  expect(view(ok(1, []), partly(2, T(2))).providers).toMatchObject([{ lastSync: T(2) }]);
  expect(view(ok(3, []), partly(4, T(2))).providers).toMatchObject([{ lastSync: T(3) }]);
});

test('a good answer may come with a remark', () => {
  const state = view({ ...ok(1, []), detail: '1 event skipped' } as AgendaAction);
  expect(state).toMatchObject({ stale: false, providers: [{ state: 'ok', detail: '1 event skipped' }] });
  expect(view(ok(1, [])).providers[0]).not.toHaveProperty('detail');
});

test('forgotten calendars lose their events, other ones and other providers do not', () => {
  const state = run(
    ok(1, [meeting('A', { calendarId: 'a' }), meeting('B', { calendarId: 'b' })], 'ics'),
    ok(1, [meeting('C', { calendarId: 'a' })], 'graph'),
  );
  const next = reduceAgenda(state, { type: 'forgotten', providerId: 'ics', request: 1, calendarId: 'a' });
  expect(agendaView(next).events.map((e) => e.title)).toEqual(['B', 'C']);
  expect(
    reduceAgenda(EMPTY_AGENDA_STATE, { type: 'forgotten', providerId: 'ics', request: 1, calendarId: 'a' }),
  ).toBe(EMPTY_AGENDA_STATE);
});

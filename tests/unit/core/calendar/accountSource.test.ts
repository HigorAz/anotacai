import { expect, test } from 'vitest';
import { type AccountSession, AccountSource } from '../../../../src/core/calendar/accountSource.ts';
import { Timers } from '../../../../src/core/timers.ts';
import { event } from './make.ts';
import { FakeProvider, settle } from './serviceWorld.ts';

// The accounts of one service as one provider: each with its own session, reader and calendar id.

const FROM = new Date('2026-11-24T03:00:00Z');
const TO = new Date('2026-11-28T03:00:00Z');
const meeting = (title: string) =>
  event(title, '2026-11-25T15:00:00-03:00', '2026-11-25T15:30:00-03:00', {
    providerId: 'google',
    calendarId: 'google',
  });
const main = { id: 'main', name: 'ana@example.com' };
const work = { id: 'w1', name: 'bia@example.org' };

function setUp() {
  const providers = new Map<string, FakeProvider>();
  const sessions: { id: string; calendarId: string; closed: boolean; opened: number }[] = [];
  const timers: (() => void)[] = [];
  const provider = (id: string) => {
    const found = providers.get(id) ?? new FakeProvider('google');
    providers.set(id, found);
    return found;
  };
  const source = new AccountSource({
    service: 'google',
    open: ({ id, calendarId }): AccountSession => {
      const session = { id, calendarId, closed: false, opened: 0 };
      sessions.push(session);
      return {
        open: () => {
          session.opened++;
          return provider(id).source(60_000);
        },
        signOut: async () => ({ deleted: true }),
        identity: async () => undefined,
        close: () => {
          session.closed = true;
        },
      };
    },
    timers: new Timers((fn) => {
      timers.push(fn);
      return () => timers.splice(timers.indexOf(fn), 1);
    }),
  });
  const list = () => source.listEvents(FROM, TO);
  const late = async () => {
    await settle();
    for (const fn of [...timers]) fn();
    await settle();
  };
  return { source, provider, sessions, list, late };
}

test('the events of each account carry its calendar id, and the first account keeps the id of its service', async () => {
  const { source, provider, list } = setUp();
  source.set([main, work]);
  provider('main').answer = [meeting('Standup')];
  provider('w1').answer = [meeting('Review')];
  const events = await list();
  expect(events.map((e) => [e.title, e.calendarId])).toEqual([
    ['Standup', 'google'],
    ['Review', 'google-w1'],
  ]);
  expect(await source.status()).toMatchObject({ state: 'ok', attendeesKnown: true });
});

test('an account that needs a sign-in costs the other nothing, and says so under its name', async () => {
  const { source, provider, list } = setUp();
  source.set([main, work]);
  provider('main').answer = [meeting('Standup')];
  provider('w1').said = { state: 'needs-auth', detail: 'sign in to Google again', attendeesKnown: false };
  expect((await list()).map((e) => e.title)).toEqual(['Standup']);
  expect(await source.status()).toMatchObject({
    state: 'needs-auth',
    detail: 'bia@example.org: sign in to Google again',
  });
  expect(source.lines()).toEqual([
    { id: 'main', name: 'ana@example.com', calendarId: 'google', state: 'ok' },
    {
      id: 'w1',
      name: 'bia@example.org',
      calendarId: 'google-w1',
      state: 'needs-auth',
      detail: 'sign in to Google again',
    },
  ]);
});

test('one account alone says what is wrong without its name in front', async () => {
  const { source, provider, list } = setUp();
  source.set([{ id: 'main', name: '' }]);
  provider('main').said = { state: 'needs-auth', detail: 'sign in to Google', attendeesKnown: false };
  await list();
  expect((await source.status()).detail).toBe('sign in to Google');
  expect(source.lines()[0]?.name).toBe('Google account');
});

test('an account that fails after it worked keeps what it last gave', async () => {
  const { source, provider, list } = setUp();
  source.set([main, work]);
  provider('w1').answer = [meeting('Review')];
  await list();
  provider('w1').answer = new Error('boom');
  expect((await list()).map((e) => e.title)).toEqual(['Review']);
  expect(await source.status()).toMatchObject({
    state: 'error',
    detail: 'bia@example.org: could not be read',
  });
});

test('an account that never answers is left behind, and is opened again at the next look', async () => {
  const { source, provider, sessions, list, late } = setUp();
  source.set([main, work]);
  provider('main').answer = [meeting('Standup')];
  provider('w1').answer = 'hang';
  const asked = list();
  await late();
  expect((await asked).map((e) => e.title)).toEqual(['Standup']);
  expect((await source.status()).detail).toBe('bia@example.org: did not answer in time');
  expect(provider('w1').closed).toBe(1);
  provider('w1').answer = [meeting('Review')];
  expect((await list()).map((e) => e.title)).toEqual(['Standup', 'Review']);
  expect(sessions.find((s) => s.id === 'w1')?.opened).toBe(2);
});

test('an account that is taken away is closed, and its calendar id is given', async () => {
  const { source, provider, sessions, list } = setUp();
  source.set([main, work]);
  provider('main').answer = [meeting('Standup')];
  provider('w1').answer = [meeting('Review')];
  await list();
  expect(source.set([main])).toEqual(['google-w1']);
  expect(sessions.find((s) => s.id === 'w1')?.closed).toBe(true);
  expect(sessions.find((s) => s.id === 'main')?.closed).toBe(false);
  expect((await list()).map((e) => e.title)).toEqual(['Standup']);
  expect(source.ids()).toEqual(['main']);
});

test('an account that goes while it is asked says nothing any more', async () => {
  const { source, provider, list } = setUp();
  source.set([main, work]);
  provider('w1').answer = 'hang';
  const asked = list();
  await settle();
  source.set([main]);
  provider('w1').waiting[0]?.resolve([meeting('Review')]);
  expect(await asked).toEqual([]);
});

test('a new sign-in takes the place of the saved one after the old session ended, and before a new one opens', async () => {
  const { source, provider, sessions, list } = setUp();
  source.set([main]);
  provider('main').answer = [meeting('Standup')];
  await list();
  const order: string[] = [];
  const saved = await source.replace('main', async () => {
    order.push(`write closed=${sessions[0]?.closed} sessions=${sessions.length}`);
    return true;
  });
  expect(saved).toBe(true);
  expect(order).toEqual(['write closed=true sessions=1']);
  expect(sessions).toHaveLength(2);
  // What it gave before stays until the new session has answered.
  provider('main').said = { state: 'needs-auth', detail: 'sign in to Google', attendeesKnown: false };
  expect((await list()).map((e) => e.title)).toEqual(['Standup']);
});

test('a sign-in that could not be saved says so, and the account is opened again all the same', async () => {
  const { source, sessions } = setUp();
  source.set([main]);
  expect(await source.replace('main', async () => false)).toBe(false);
  expect(await source.replace('gone', async () => true)).toBe(false);
  expect(sessions).toHaveLength(2);
  expect(source.session('main')).toBeDefined();
});

test('a session that cannot be opened says so and costs the others nothing', async () => {
  const provider = new FakeProvider('graph');
  provider.answer = [meeting('Standup')];
  const source = new AccountSource({
    service: 'graph',
    open: ({ id }) => {
      if (id === 'bad') throw new Error('no');
      return {
        open: () => provider.source(60_000),
        signOut: async () => ({ deleted: true }),
        identity: async () => undefined,
        close() {},
      };
    },
    timers: new Timers(() => () => {}),
  });
  source.set([
    { id: 'main', name: '' },
    { id: 'bad', name: '' },
  ]);
  const events = await source.listEvents(FROM, TO);
  expect(events.map((e) => e.calendarId)).toEqual(['graph']);
  expect(await source.status()).toMatchObject({
    state: 'error',
    detail: 'Microsoft account 2: could not be read',
  });
});

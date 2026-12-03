import { expect, test } from 'vitest';
import { FEED, FeedSource } from '../../../../src/core/calendar/feeds.ts';
import { IcsProvider } from '../../../../src/core/calendar/providers/ics.ts';
import type { SecretRead } from '../../../../src/core/secrets.ts';
import { Timers } from '../../../../src/core/timers.ts';
import { event } from './make.ts';
import { day, feed, NOW, event as vevent } from './providers/feeds.ts';
import { FakeProvider, settle } from './serviceWorld.ts';

const FROM = new Date('2026-11-24T03:00:00Z');
const TO = new Date('2026-11-28T03:00:00Z');
const meeting = (title: string) =>
  event(title, '2026-11-25T15:00:00-03:00', '2026-11-25T15:30:00-03:00', { calendarId: 'host-hash' });
const work = { id: 'work', name: 'Work' };
const home = { id: 'home', name: 'Home' };

function setUp() {
  const providers = new Map<string, FakeProvider>();
  const opened: string[] = [];
  const timers: (() => void)[] = [];
  const secrets = new Map<string, SecretRead | 'hang'>([
    ['work', { state: 'found', text: 'https://a.example.com/w' }],
    ['home', { state: 'found', text: 'https://a.example.com/h' }],
  ]);
  let reads = 0;
  const provider = (address: string) => {
    const found = providers.get(address) ?? new FakeProvider('ics');
    providers.set(address, found);
    return found;
  };
  const source = new FeedSource({
    address: (id) => {
      reads++;
      const found = secrets.get(id) ?? { state: 'absent' };
      return found === 'hang' ? new Promise(() => {}) : Promise.resolve(found);
    },
    open: (address) => {
      opened.push(address);
      const fake = provider(address);
      return { provider: fake, close: () => fake.closed++ };
    },
    timers: new Timers((fn) => {
      timers.push(fn);
      return () => timers.splice(timers.indexOf(fn), 1);
    }),
  });
  source.set([work, home]);
  const list = () => source.listEvents(FROM, TO);
  const late = async () => {
    await settle();
    for (const fn of [...timers]) fn();
    await settle();
  };
  return {
    source,
    secrets,
    opened,
    list,
    late,
    reads: () => reads,
    work: provider('https://a.example.com/w'),
    home: provider('https://a.example.com/h'),
  };
}
const titles = async (events: Promise<{ title: string }[]>) => (await events).map((e) => e.title);

test('events carry the id of their feed', async () => {
  const w = setUp();
  w.work.answer = [meeting('A')];
  expect((await w.list()).map((e) => [e.title, e.calendarId])).toEqual([['A', 'work']]);
});

test('a feed is opened once', async () => {
  const w = setUp();
  await w.list();
  await w.list();
  expect(w.opened).toEqual(['https://a.example.com/w', 'https://a.example.com/h']);
  expect(w.reads()).toBe(2);
});

test('a problem is said with the name the owner gave', async () => {
  const w = setUp();
  w.work.said = {
    state: 'error',
    detail: 'feed: HTTP 404; feed: 2 events could not be read',
    attendeesKnown: false,
  };
  w.home.said = { state: 'ok', attendeesKnown: true, lastSync: '2026-11-25T12:00:00Z' };
  await w.list();
  expect(await w.source.status()).toEqual({
    state: 'error',
    detail: 'Work: HTTP 404; 2 events could not be read',
    attendeesKnown: true,
    lastSync: '2026-11-25T12:00:00Z',
  });
  w.source.set([{ id: 'work', name: 'Office' }, home]);
  expect((await w.source.status()).detail).toMatch(/^Office: /);
});

test('the last sync is the latest', async () => {
  const w = setUp();
  w.work.said = { state: 'ok', attendeesKnown: true, lastSync: '2026-11-25T12:00:00Z' };
  w.home.said = { state: 'ok', attendeesKnown: true, lastSync: '2026-11-25T11:00:00Z' };
  await w.list();
  expect(await w.source.status()).toEqual({
    state: 'ok',
    attendeesKnown: true,
    lastSync: '2026-11-25T12:00:00Z',
  });
});

test.each<[SecretRead['state'], string]>([
  ['absent', 'Work: its address is not saved on this computer'],
  ['unavailable', 'Work: its address cannot be opened now, unlock the Keychain or restart Anotaçaí'],
  ['unreadable', 'Work: its address cannot be opened now, unlock the Keychain or restart Anotaçaí'],
])('an address that is %s costs only its feed, until it is there', async (state, detail) => {
  const w = setUp();
  w.home.answer = [meeting('B')];
  w.work.answer = [meeting('A')];
  w.secrets.set('work', { state } as SecretRead);
  expect(await titles(w.list())).toEqual(['B']);
  expect(await w.source.status()).toMatchObject({ state: 'error', detail });
  w.secrets.set('work', { state: 'found', text: 'https://a.example.com/w' });
  expect(await titles(w.list())).toEqual(['A', 'B']);
  expect((await w.source.status()).state).toBe('ok');
});

test('a Keychain that waits for the owner is asked once, and costs only its feeds', async () => {
  const w = setUp();
  w.home.answer = [meeting('B')];
  w.secrets.set('work', 'hang');
  for (let i = 0; i < 3; i++) {
    const listing = titles(w.list());
    await w.late();
    expect(await listing).toEqual(['B']);
  }
  expect(w.reads()).toBe(2);
  expect((await w.source.status()).detail).toMatch(/^Work: its address cannot be opened now/);
});

test('a feed that never answers is closed, keeps its events and is opened anew', async () => {
  const w = setUp();
  w.work.answer = [meeting('A')];
  await w.list();
  w.work.answer = 'hang';
  const listing = titles(w.list());
  await w.late();
  expect(await listing).toEqual(['A']);
  expect(w.work.closed).toBe(1);
  expect((await w.source.status()).detail).toBe('Work: did not answer in time');
  // Opened anew it has no copy of its own yet.
  w.work.answer = [];
  w.work.said = { state: 'error', detail: 'feed: could not be reached', attendeesKnown: false };
  expect(await titles(w.list())).toEqual(['A']);
  w.work.said = { state: 'ok', attendeesKnown: true, lastSync: '2026-11-25T12:00:00Z' };
  expect(await titles(w.list())).toEqual([]);
  expect(w.opened.filter((a) => a.endsWith('/w'))).toHaveLength(2);
});

test('a provider that throws costs only its feed, and its words are not shown', async () => {
  const w = setUp();
  w.home.answer = [meeting('B')];
  w.work.answer = new Error('https://a.example.com/w');
  expect(await titles(w.list())).toEqual(['B']);
  expect((await w.source.status()).detail).toBe('Work: could not be read');
});

test('another address shows nothing of the one before, also while it fails', async () => {
  const w = setUp();
  w.work.answer = [meeting('A')];
  await w.list();
  w.secrets.set('work', { state: 'absent' });
  w.source.reopen('work');
  expect(w.work.closed).toBe(1);
  expect(await titles(w.list())).toEqual([]);
});

test('a feed that cannot be opened costs no other', async () => {
  const home = new FakeProvider('ics');
  home.answer = [meeting('B')];
  const source = new FeedSource({
    address: async (id) => ({ state: 'found', text: id }),
    open(address) {
      if (address === 'work') throw new Error('https://a.example.com/w');
      return { provider: home, close() {} };
    },
    timers: new Timers(() => () => {}),
  });
  source.set([work, { id: 'home', name: 'Home' }]);
  await expect(titles(source.listEvents(FROM, TO))).resolves.toEqual(['B']);
  expect((await source.status()).detail).toBe('Work: could not be read');
});

test('a feed removed while its address is read is not opened', async () => {
  const w = setUp();
  let found: (read: SecretRead) => void = () => {};
  const source = new FeedSource({
    address: () =>
      new Promise((resolve) => {
        found = resolve;
      }),
    open: (address) => {
      w.opened.push(address);
      return { provider: w.work, close() {} };
    },
    timers: new Timers(() => () => {}),
  });
  source.set([work]);
  const listing = source.listEvents(FROM, TO);
  await settle();
  expect(source.set([])).toEqual(['work']);
  found({ state: 'found', text: 'https://a.example.com/w' });
  expect(await listing).toEqual([]);
  expect(w.opened).toEqual([]);
  expect(await source.status()).toEqual({ state: 'ok', attendeesKnown: false });
});

test('closed, every feed is closed and nothing is listed', async () => {
  const w = setUp();
  await w.list();
  w.work.answer = 'hang';
  const listing = w.list();
  await settle();
  w.source.close();
  expect([w.work.closed, w.home.closed]).toEqual([1, 1]);
  w.work.waiting[0]?.resolve([meeting('Late')]);
  expect(await listing).toEqual([]);
});

test('with the real provider no message holds the address, and the zone is the one of now', async () => {
  const [from, to] = day('2026-11-24');
  let text = feed(vevent('DTSTART:20261124T090000', 'DTEND:20261124T093000'));
  let zone = 'America/Sao_Paulo';
  let online = true;
  const source = new FeedSource({
    address: async () => ({ state: 'found', text: 'https://cal1.example.com/private-x.ics' }),
    open(address) {
      const provider = new IcsProvider({
        urls: [address],
        names: [FEED],
        fetch: (async () => {
          if (!online) throw new Error('offline');
          return new Response(text);
        }) as typeof fetch,
        now: () => new Date(NOW),
        get timeZone() {
          return zone;
        },
      });
      return { provider, close: () => provider.close() };
    },
    timers: new Timers((fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    }),
  });
  source.set([work]);
  const list = async () => (await source.listEvents(from, to)).map((e) => e.start);
  expect(await list()).toEqual(['2026-11-24T09:00:00-03:00']);
  zone = 'UTC';
  expect(await list()).toEqual(['2026-11-24T09:00:00+00:00']);
  online = false;
  expect(await list()).toEqual(['2026-11-24T09:00:00+00:00']);
  expect((await source.status()).detail).toMatch(
    /^Work: could not be reached, showing its last copy, from 2026-11-24T/,
  );
  online = true;
  text = 'no calendar';
  await list();
  expect((await source.status()).detail).toMatch(/^Work: the answer is not a calendar, showing/);
  source.close();
});

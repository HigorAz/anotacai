import { expect, test } from 'vitest';
import type { SignInResult } from '../../../../src/core/calendar/graphAuth.ts';
import { EventKitError } from '../../../../src/core/calendar/providers/eventkit.ts';
import type { CalendarEvent } from '../../../../src/shared/types.ts';
import { event } from './make.ts';
import { CLIENT_ID, FakeProvider, settle, World } from './serviceWorld.ts';

const at = (title: string, hour: number, over: Partial<CalendarEvent> = {}) =>
  event(title, `2026-11-25T${hour}:00:00-03:00`, `2026-11-25T${hour}:30:00-03:00`, {
    providerId: 'eventkit',
    ...over,
  });
const noAccess = () => new EventKitError({ state: 'needs-auth', detail: 'calendar access not granted yet' });
const broken = () => new EventKitError({ state: 'error', detail: 'calendar helper failed' });

async function started(setUp: (w: World) => void = () => {}): Promise<World> {
  const w = new World();
  setUp(w);
  await w.start();
  return w;
}

// ---- The names of the brief ----

test('dedupes across providers', async () => {
  const link = 'https://zoom.us/j/123';
  const w = await started((world) => {
    world.settings.calendars.graph = { clientId: CLIENT_ID };
    world.eventkit.answer = [at('Standup', 15, { id: 'a', joinUrl: link })];
    world.graph.answer = [at('Standup (copy)', 15, { id: 'b', providerId: 'graph', joinUrl: link })];
  });
  expect(w.titles()).toHaveLength(1);
  expect(w.service.providers().map((p) => p.id)).toEqual(['eventkit', 'graph']);
});

test('offline keeps the last agenda and sets stale', async () => {
  const w = await started((world) => {
    world.eventkit.answer = [at('Standup', 15)];
  });
  expect(w.service.agenda(w.now()).stale).toBe(false);
  w.eventkit.answer = broken();
  await w.pass(120_000);
  expect(w.titles()).toEqual(['Standup']);
  expect(w.service.agenda(w.now()).stale).toBe(true);
  expect(w.service.providers()).toMatchObject([
    {
      id: 'eventkit',
      state: 'error',
      detail: 'calendar helper failed',
      lastSync: '2026-11-25T12:00:00.000Z',
    },
  ]);
});

test('degraded provider reports attendeesKnown false', async () => {
  const w = await started((world) => {
    world.eventkit.said = { state: 'ok', attendeesKnown: false };
  });
  expect(w.service.providers()).toMatchObject([{ state: 'ok', attendeesKnown: false }]);
});

test('how many events come with their whole attendee list is logged per provider, numbers only', async () => {
  const w = await started((world) => {
    world.eventkit.answer = [
      at('Standup', 15),
      at('Planning', 16, { attendeesKnown: false }),
      at('Review', 17, { attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }] }),
    ];
  });
  expect(w.log).toContain('calendar eventkit: attendee lists 2 whole, 1 not');
  // Told again only when it changes.
  await w.pass(120_000);
  expect(w.log.filter((l) => l.includes('attendee lists'))).toHaveLength(1);
  w.eventkit.answer = [at('Standup', 15, { attendeesKnown: false })];
  await w.pass(120_000);
  expect(w.log).toContain('calendar eventkit: attendee lists 0 whole, 1 not');
  expect(w.log.join()).not.toMatch(/Standup|Planning|Review|Ana|example/);
});

// ---- Offline and recovery ----

test('offline and recovery', async () => {
  const w = await started((world) => {
    world.eventkit.answer = [at('Standup', 15)];
  });
  w.eventkit.answer = broken();
  await w.pass(240_000);
  expect(w.service.windowView(w.now()).staleSince).toBe('2026-11-25T12:02:00.000Z');
  w.eventkit.answer = [at('Review', 16)];
  await w.pass(120_000);
  expect(w.titles()).toEqual(['Review']);
  expect(w.service.agenda(w.now()).stale).toBe(false);
  expect(w.service.windowView(w.now()).staleSince).toBeUndefined();
  expect(w.log.filter((l) => !l.includes('attendee lists'))).toEqual([
    'calendar eventkit: ok',
    'calendar eventkit: error',
    'calendar eventkit: ok',
  ]);
});

test('a provider that fails in part shows what there is, stale since its first failure', async () => {
  const w = await started((world) => {
    world.eventkit.answer = [at('Old', 15)];
  });
  w.eventkit.answer = [at('New', 15)];
  // It says that a part of it worked at this poll.
  w.eventkit.said = {
    state: 'error',
    detail: 'too many events, some are missing',
    attendeesKnown: true,
    lastSync: '2026-11-25T12:02:00.000Z',
  };
  await w.pass(240_000);
  expect(w.titles()).toEqual(['New']);
  expect(w.service.windowView(w.now()).staleSince).toBe('2026-11-25T12:02:00.000Z');
  expect(w.labels()).toContain('Calendar of this Mac: too many events, some are missing');
});

test('an error that is not one of ours is a sentence without its words', async () => {
  const w = await started((world) => {
    world.eventkit.answer = new Error('secret title https://cal.example.com/private');
  });
  expect(w.labels()).toContain('Calendar of this Mac: could not be read');
  const said = JSON.stringify([w.log, w.labels(), w.service.windowView(w.now())]);
  expect(said).not.toMatch(/secret|example/);
});

test('a helper that is not there is an error, not an empty calendar', async () => {
  const w = await started((world) => {
    world.eventkit.answer = new EventKitError({ state: 'off', detail: 'calendar helper not found' });
  });
  expect(w.service.providers()).toMatchObject([{ state: 'error', detail: 'calendar helper not found' }]);
});

test('an event that was left out is a remark, and nothing is stale', async () => {
  const w = await started((world) => {
    world.eventkit.said = { state: 'ok', detail: '1 event skipped', attendeesKnown: true };
  });
  expect(w.labels()).toContain('Calendar of this Mac: 1 event skipped');
  expect(w.service.agenda(w.now()).stale).toBe(false);
});

// ---- One provider hanging for ever ----

test('one provider hanging for ever hides no other, and is asked again anew', async () => {
  const w = await started((world) => {
    world.settings.calendars.graph = { clientId: CLIENT_ID };
    world.eventkit.answer = 'hang';
    world.graph.answer = [at('Review', 16, { providerId: 'graph' })];
  });
  expect(w.titles()).toEqual(['Review']); // at once
  const hung = w.eventkit;
  w.eventkit = new FakeProvider('eventkit');
  w.eventkit.answer = [at('Standup', 15)];
  await w.pass(29_999);
  expect(w.polled).toBe(0);
  await w.pass(1);
  expect(w.polled).toBe(1);
  expect(hung.closed).toBe(1);
  expect(w.service.providers()).toMatchObject([{ state: 'error', detail: 'did not answer in time' }, {}]);
  await w.pass(90_000);
  expect(w.titles()).toEqual(['Standup', 'Review']);
  hung.waiting[0]?.resolve([at('Late', 17)]);
  await settle();
  expect(w.titles()).toEqual(['Standup', 'Review']);
  expect(w.graph.asked).toHaveLength(2);
});

test('a provider that hangs each time is polled each time, and the others every 120 s', async () => {
  const w = await started((world) => {
    world.settings.calendars.graph = { clientId: CLIENT_ID };
    world.eventkit.answer = 'hang';
  });
  await w.pass(600_000);
  expect(w.graph.asked).toHaveLength(6);
  expect(w.eventkit.asked).toHaveLength(6);
  expect(w.service.agenda(w.now()).stale).toBe(true);
});

test('a provider that hung and was turned off is not opened again', async () => {
  const w = await started((world) => {
    world.eventkit.answer = 'hang';
  });
  w.calendars({ eventkit: false });
  await w.pass(30_000);
  expect(w.eventkits).toHaveLength(1);
  expect(w.service.providers()).toEqual([]);
});

test('a status that never comes is a provider that hangs', async () => {
  const w = new World();
  w.eventkit.status = () => new Promise(() => {});
  await w.start();
  await w.pass(30_000);
  expect(w.service.providers()).toMatchObject([{ state: 'error', detail: 'did not answer in time' }]);
});

// ---- How often ----

test('polls every 120 s, and as often as the settings say', async () => {
  const w = await started();
  await w.pass(600_000);
  expect(w.eventkit.asked).toHaveLength(6);
  w.settings = { ...w.settings, calendarPollSec: 30 };
  w.service.settingsChanged();
  await w.pass(60_000);
  expect(w.eventkit.asked).toHaveLength(8);
});

test('20 refreshes at once make at most 2 polls', async () => {
  const w = await started();
  w.eventkit.answer = 'hang';
  const all = Array.from({ length: 20 }, (_, i) => w.service.refresh(i % 2 === 1));
  await settle();
  expect(w.eventkit.waiting).toHaveLength(1);
  w.eventkit.waiting[0]?.resolve([]);
  await settle();
  expect(w.eventkit.waiting).toHaveLength(2);
  w.eventkit.waiting[1]?.resolve([at('Standup', 15)]);
  await Promise.all(all);
  expect(w.eventkit.asked).toHaveLength(3);
  expect(w.titles()).toEqual(['Standup']);
});

test('refreshes for the same window join one poll', async () => {
  const w = await started();
  w.eventkit.answer = 'hang';
  const all = Array.from({ length: 20 }, () => w.service.refresh());
  await settle();
  w.eventkit.waiting[0]?.resolve([]);
  await Promise.all(all);
  expect(w.eventkit.asked).toHaveLength(2);
});

test('a refresh for another window makes one more poll, after the one under way', async () => {
  const w = await started();
  w.eventkit.answer = 'hang';
  const first = w.service.refresh();
  await settle();
  w.zone = 'Asia/Tokyo';
  const more = [w.service.refresh(), w.service.refresh()];
  await settle();
  expect(w.eventkit.waiting).toHaveLength(1);
  w.eventkit.waiting[0]?.resolve([]);
  await first;
  await settle();
  expect(w.eventkit.waiting).toHaveLength(2);
  w.eventkit.waiting[1]?.resolve([]);
  await Promise.all(more);
  expect(w.eventkit.asked).toHaveLength(3);
  expect(w.eventkit.asked[2]).not.toEqual(w.eventkit.asked[1]);
});

test('the timer goes on when it fires during a poll', async () => {
  const w = await started((world) => {
    world.settings = { ...world.settings, calendarPollSec: 30 };
    world.settings.calendars.graph = { clientId: CLIENT_ID };
    world.graph.answer = 'hang';
  });
  await w.pass(60_000); // its time is over
  w.graph.answer = [];
  await w.pass(60_000);
  expect(w.graph.asked.length).toBeGreaterThanOrEqual(3);
  expect(w.timers.size).toBe(1);
});

test('a listener that throws ends no poll', async () => {
  let calls = 0;
  const w = new World({
    onChange: () => {
      calls++;
      throw new Error('window is gone');
    },
    onPolled: () => {
      throw new Error('disk');
    },
  });
  await w.start();
  await w.pass(120_000);
  expect(w.eventkit.asked).toHaveLength(2);
  expect(calls).toBeGreaterThan(0);
  expect(w.log).toContain('calendar: a change was not told');
});

// ---- Sleep, wake, zone and day ----

test('sleep and wake: an answer from before the sleep is asked for again', async () => {
  const w = await started();
  w.eventkit.answer = 'hang';
  await w.pass(120_000);
  expect(w.eventkit.waiting).toHaveLength(1);
  w.nowMs += 5 * 3_600_000; // timers do not run while it sleeps
  w.service.wake();
  w.service.wake();
  void w.service.refresh(); // the screen unlocks
  await settle();
  expect(w.eventkit.waiting).toHaveLength(1);
  w.eventkit.waiting[0]?.resolve([at('Before', 15)]);
  await settle();
  expect(w.eventkit.waiting).toHaveLength(2);
  w.eventkit.waiting[1]?.resolve([at('After', 19)]);
  await settle();
  expect(w.titles()).toEqual(['After']);
  expect(w.eventkit.asked).toHaveLength(3);
});

test('a wake with nothing under way polls at once', async () => {
  const w = await started();
  w.nowMs += 3_600_000;
  w.service.wake();
  await settle();
  expect(w.eventkit.asked).toHaveLength(2);
});

test('zone change: the days of the new zone are asked for at the next display tick', async () => {
  const w = await started();
  expect(w.eventkit.asked).toEqual([{ from: '2026-11-24T03:00:00.000Z', to: '2026-11-28T03:00:00.000Z' }]);
  w.service.tick(w.now());
  await settle();
  expect(w.eventkit.asked).toHaveLength(1);
  w.zone = 'Asia/Tokyo';
  w.service.tick(w.now());
  w.service.tick(w.now());
  await settle();
  expect(w.eventkit.asked.slice(1)).toEqual([
    { from: '2026-11-23T15:00:00.000Z', to: '2026-11-27T15:00:00.000Z' },
  ]);
});

test('a zone change during a poll asks once more, not once a tick', async () => {
  const w = await started();
  w.eventkit.answer = 'hang';
  void w.service.refresh();
  await settle();
  w.zone = 'Asia/Tokyo';
  for (let i = 0; i < 10; i++) w.service.tick(w.now());
  w.eventkit.answer = [];
  w.eventkit.waiting[0]?.resolve([]);
  await settle();
  expect(w.eventkit.asked).toHaveLength(3);
});

test('a new local day asks for its window', async () => {
  const w = await started();
  w.settings = { ...w.settings, calendarPollSec: 3600 };
  w.nowMs = Date.parse('2026-11-26T02:59:59Z');
  w.service.tick(w.now());
  await settle();
  expect(w.eventkit.asked).toHaveLength(1);
  w.nowMs += 1000;
  w.service.tick(w.now());
  await settle();
  expect(w.eventkit.asked[1]).toEqual({ from: '2026-11-25T03:00:00.000Z', to: '2026-11-29T03:00:00.000Z' });
});

// ---- Order: merge, filters, agenda ----

test('copies merge before the filters: a declined copy hides the meeting', async () => {
  const w = await started((world) => {
    world.eventkit.answer = [
      at('Standup', 15, { id: 'same', myResponse: 'unknown' }),
      at('Standup', 15, { id: 'same', calendarId: 'other', myResponse: 'declined' }),
    ];
  });
  expect(w.titles()).toEqual([]);
  expect(w.service.events()).toHaveLength(1);
});

test('a meeting is hidden when every calendar it was seen in is', async () => {
  const w = await started((world) => {
    world.eventkit.answer = [
      at('Both', 15, { id: 'same', calendarId: 'a' }),
      at('Both', 15, { id: 'same', calendarId: 'b' }),
      at('Only a', 16, { calendarId: 'a' }),
    ];
  });
  w.calendars({ hiddenIds: ['a'] });
  expect(w.titles()).toEqual(['Both']);
  expect(w.eventkit.asked).toHaveLength(1); // nothing new has to be asked
  w.calendars({ hiddenIds: ['a', 'b'] });
  expect(w.titles()).toEqual([]);
  expect(w.service.events()).toHaveLength(2); // rules still get whole events
  w.calendars({ hiddenIds: [] });
  expect(w.titles()).toEqual(['Both', 'Only a']);
});

test('a change of the filters shows without a poll', async () => {
  const w = await started((world) => {
    world.eventkit.answer = [at('Maybe', 15, { status: 'tentative' })];
  });
  w.settings = { ...w.settings, filters: { ...w.settings.filters, hideTentative: true } };
  const { changes } = w;
  w.service.settingsChanged();
  expect(w.changes).toBeGreaterThan(changes);
  expect(w.titles()).toEqual([]);
  expect(w.eventkit.asked).toHaveLength(1);
});

// ---- Settings ----

test('without a word of the owner no calendar is read', async () => {
  const w = await started((world) => {
    world.settings.calendars = { hiddenIds: [], feeds: [], graph: {}, google: {} };
  });
  expect(w.eventkits).toEqual([]);
  expect(w.sessions).toEqual([]);
  expect(w.service.providers()).toEqual([]);
  expect(w.polled).toBe(1);
});

test('a calendar that is turned off during a poll is gone, and its late answer too', async () => {
  const w = await started((world) => {
    world.eventkit.answer = [at('Standup', 15)];
  });
  w.eventkit.answer = 'hang';
  void w.service.refresh();
  await settle();
  w.calendars({ eventkit: false });
  expect(w.titles()).toEqual([]);
  expect(w.eventkit.closed).toBe(1);
  w.eventkit.waiting[0]?.resolve([at('Late', 16)]);
  await settle();
  expect(w.titles()).toEqual([]);
  expect(w.service.providers()).toEqual([]);
});

test('turned off and on during a poll, only the new answer counts', async () => {
  const w = await started();
  w.eventkit.answer = 'hang';
  void w.service.refresh();
  await settle();
  const old = w.eventkit;
  w.calendars({ eventkit: false });
  w.eventkit = new FakeProvider('eventkit');
  w.eventkit.answer = [at('New', 15)];
  w.calendars({ eventkit: true });
  old.waiting[0]?.resolve([at('Old', 16)]);
  await settle();
  expect(w.titles()).toEqual(['New']);
});

test.each(['file', 'missing'])(
  'settings that cannot be used now (%s) change no calendar',
  async (problem) => {
    const w = await started((world) => {
      world.eventkit.answer = [at('Standup', 15)];
    });
    const good = w.settings;
    w.settings = { ...good, calendars: { eventkit: false, hiddenIds: [], feeds: [], graph: {}, google: {} } };
    w.problems = [problem];
    await w.pass(120_000);
    expect(w.titles()).toEqual(['Standup']);
    expect(w.eventkit.closed).toBe(0);
    w.problems = [];
    await w.pass(120_000);
    expect(w.titles()).toEqual([]);
  },
);

test('settings that could not be used at the start are used when they can be', async () => {
  const w = await started((world) => {
    world.settings.calendars = { eventkit: false, hiddenIds: [], feeds: [], graph: {}, google: {} };
    world.problems = ['file'];
    world.eventkit.answer = [at('Standup', 15)];
  });
  expect(w.labels()).toEqual(['Refresh now']);
  w.settings.calendars = { eventkit: true, hiddenIds: [], feeds: [], graph: {}, google: {} };
  w.problems = [];
  await w.pass(120_000);
  expect(w.titles()).toEqual(['Standup']);
});

test('calendar settings that could not be read are said in the menu', async () => {
  const line = 'Some calendar settings could not be read, so what they are about is off';
  const w = await started((world) => {
    world.problems = ['calendars.feeds'];
  });
  expect(w.labels()).toContain(line);
  w.problems = ['filters.hideDeclined'];
  await w.pass(120_000);
  expect(w.labels()).not.toContain(line);
});

test('a provider that cannot be opened costs no other', async () => {
  const w = new World({
    eventkit: {
      open: () => {
        throw new Error('no path');
      },
      request: async () => {},
    },
  });
  w.settings.calendars.graph = { clientId: CLIENT_ID };
  w.graph.answer = [at('Review', 16, { providerId: 'graph' })];
  await w.start();
  expect(w.titles()).toEqual(['Review']);
  expect(w.labels()).toContain('Calendar of this Mac: could not be read');
});

// ---- Feeds ----

const work = { id: 'work', name: 'Work' };
const home = { id: 'home', name: 'Home' };
const WORK = 'https://cal.example.com/private-work';
const HOME = 'https://cal.example.com/private-home';
const inFeed = (title: string, hour: number) =>
  at(title, hour, { providerId: 'ics', calendarId: 'host-hash' });

const withFeeds = (world: World) => {
  world.settings.calendars = { eventkit: false, hiddenIds: [], feeds: [work, home], graph: {}, google: {} };
  world.addresses.set('work', WORK).set('home', HOME);
  world.feed(WORK).answer = [inFeed('Standup', 15)];
  world.feed(HOME).answer = [inFeed('Dinner', 19)];
};

test('a removed feed is gone at once, and its late answer never shows', async () => {
  const w = await started(withFeeds);
  expect(w.titles()).toEqual(['Standup', 'Dinner']);
  w.feed(WORK).answer = 'hang';
  const poll = w.service.refresh();
  await settle();
  w.calendars({ feeds: [home] });
  expect(w.titles()).toEqual(['Dinner']);
  expect(w.feed(WORK).closed).toBe(1);
  w.feed(WORK).waiting[0]?.resolve([inFeed('Late', 16)]);
  await poll;
  await settle();
  expect(w.titles()).toEqual(['Dinner']);
  expect(w.feed(HOME).asked).toHaveLength(3); // one more poll after it
  expect(w.feed(HOME).closed).toBe(0);
});

test('the last feed that is removed takes the provider with it', async () => {
  const w = await started(withFeeds);
  w.calendars({ feeds: [] });
  expect(w.titles()).toEqual([]);
  expect(w.service.providers()).toEqual([]);
  expect([w.feed(WORK).closed, w.feed(HOME).closed]).toEqual([1, 1]);
});

test('a feed with another address shows nothing of the one before', async () => {
  const w = await started(withFeeds);
  const next = 'https://cal.example.com/private-next';
  w.feed(WORK).answer = 'hang';
  const poll = w.service.refresh();
  await settle();
  w.addresses.set('work', next);
  w.feed(next).answer = 'hang';
  w.service.feedChanged('work');
  expect(w.titles()).toEqual(['Dinner']);
  w.feed(WORK).waiting[0]?.resolve([inFeed('Late', 16)]);
  await poll;
  await settle();
  expect(w.titles()).toEqual(['Dinner']);
  w.feed(next).waiting[0]?.resolve([inFeed('New', 17)]);
  await settle();
  expect(w.titles()).toEqual(['New', 'Dinner']);
});

test('a new feed costs the others nothing', async () => {
  const w = await started((world) => {
    withFeeds(world);
    world.settings.calendars.feeds = [work];
  });
  w.calendars({ feeds: [work, home] });
  expect(w.titles()).toEqual(['Standup']);
  await settle();
  expect(w.titles()).toEqual(['Standup', 'Dinner']);
  expect(w.feed(WORK).closed).toBe(0);
});

test('feeds that hang for ever are left behind, with their events kept', async () => {
  const w = await started(withFeeds);
  w.feed(WORK).answer = 'hang';
  await w.pass(120_000 + 45_000);
  expect(w.titles()).toEqual(['Standup', 'Dinner']);
  expect(w.labels()).toContain('Calendar links: Work: did not answer in time');
  w.feed(WORK).answer = [inFeed('Retro', 15)];
  await w.pass(120_000);
  expect(w.titles()).toEqual(['Retro', 'Dinner']);
});

test('what the service says never holds the address of a feed', async () => {
  const w = await started(withFeeds);
  w.feed(WORK).answer = new Error(`cannot reach ${WORK}`);
  await w.pass(120_000);
  const said = JSON.stringify([
    w.log,
    w.labels(),
    w.service.windowView(w.now()),
    w.service.snapshot(w.now()),
  ]);
  expect(said).toContain('Standup');
  expect(said).not.toMatch(/private|cal\.example/);
  expect(w.log.join()).not.toContain('Work');
});

// ---- Access to the calendar of the Mac ----

test('a poll never asks for access, and the line is there while it is needed', async () => {
  const w = await started((world) => {
    world.eventkit.answer = noAccess();
  });
  await w.pass(600_000);
  w.service.wake();
  await settle();
  expect(w.requests).toBe(0);
  expect(w.labels()).toContain('Allow calendar...');
  expect(w.labels()).toContain('Calendar of this Mac: calendar access not granted yet');
  w.eventkit.answer = [at('Standup', 15)];
  await w.service.allow();
  expect(w.requests).toBe(1);
  expect(w.labels()).not.toContain('Allow calendar...');
  expect(w.titles()).toEqual(['Standup']);
});

test('the first click turns the calendar on, then asks', async () => {
  const w = await started((world) => {
    world.settings.calendars = { hiddenIds: [], feeds: [], graph: {}, google: {} };
    world.eventkit.answer = noAccess();
    world.request = async () => {
      world.eventkit.answer = [at('Standup', 15)];
    };
  });
  expect(w.labels()).toContain('Allow calendar...');
  await w.service.allow();
  expect(w.settings.calendars.eventkit).toBe(true);
  expect(w.requests).toBe(1);
  expect(w.titles()).toEqual(['Standup']);
});

test('without settings that can be saved nothing is asked, and the menu says so', async () => {
  const w = await started((world) => {
    world.settings.calendars = { hiddenIds: [], feeds: [], graph: {}, google: {} };
    world.refuse = ['disk'];
  });
  await w.service.allow();
  expect(w.requests).toBe(0);
  expect(w.labels()).toContain('The settings could not be saved, so the calendar was not turned on');
  w.refuse = [];
  await w.service.allow();
  expect(w.requests).toBe(1);
  expect(w.labels()).not.toContain('The settings could not be saved, so the calendar was not turned on');
});

test.each<[string, (w: World) => void]>([
  ['it was turned off', (w) => w.calendars({ eventkit: false })],
  ['it can be read', () => {}],
])('there is nothing to allow when %s', async (_, change) => {
  const w = await started();
  change(w);
  expect(w.labels()).not.toContain('Allow calendar...');
  await w.service.allow();
  expect(w.requests).toBe(0);
});

test('a second click while the owner is asked does nothing', async () => {
  const w = await started((world) => {
    world.eventkit.answer = noAccess();
  });
  let answer = () => {};
  w.request = () =>
    new Promise<void>((resolve) => {
      answer = resolve;
    });
  const first = w.service.allow();
  let second = false;
  void w.service.allow().then(() => {
    second = true;
  });
  await settle();
  expect(second).toBe(true); // it did not wait for the owner either
  expect(w.requests).toBe(1);
  answer();
  await first;
  w.request = async () => Promise.reject(new Error('timeout'));
  await w.service.allow();
  expect(w.requests).toBe(2);
  expect(w.log).toContain('calendar eventkit: request failed');
});

test('where there is no calendar of the Mac there is no line for it', async () => {
  const w = new World({ eventkit: undefined });
  w.settings.calendars = { hiddenIds: [], feeds: [], graph: {}, google: {} };
  await w.start();
  expect(w.labels()).toEqual(['Refresh now']);
  w.calendars({ eventkit: true });
  await settle();
  expect(w.service.providers()).toEqual([]);
});

// ---- Microsoft ----

const withGraph = (world: World) => {
  world.settings.calendars = {
    eventkit: false,
    hiddenIds: [],
    feeds: [],
    graph: { clientId: CLIENT_ID },
    google: {},
  };
  world.graph.said = { state: 'needs-auth', detail: 'sign in to Microsoft', attendeesKnown: false };
  // Nothing is saved of it yet: a sign-in that is asked for it is its own.
  world.identities.set('graph:main', 'none');
};
const AGAIN = 'Sign in to Microsoft again (Microsoft account)...';
const signedIn = (world: World) => {
  world.graph.said = { state: 'ok', attendeesKnown: true };
  world.graph.answer = [at('Review', 16, { providerId: 'graph' })];
};

test('a sign-in again is offered for an account that needs one, and the menu never signs out', async () => {
  const none = await started();
  expect(none.labels().join()).not.toContain('Microsoft');
  const w = await started(withGraph);
  expect(w.labels()).toContain(AGAIN);
  signedIn(w);
  await w.pass(120_000);
  expect(w.labels()).not.toContain(AGAIN);
  w.graph.said = { state: 'needs-auth', detail: 'sign in to Microsoft again', attendeesKnown: false };
  await w.pass(120_000);
  expect(w.labels()).toContain(AGAIN);
  expect(w.labels().join()).not.toContain('Sign out');
});

test('the events of an account are gone when it is disconnected, and so is an answer under way', async () => {
  const w = await started((world) => {
    withGraph(world);
    signedIn(world);
  });
  expect(w.titles()).toEqual(['Review']);
  const old = w.graph;
  old.answer = 'hang';
  void w.service.refresh();
  await settle();
  await w.service.disconnect('graph', 'main');
  expect(w.titles()).toEqual([]);
  expect(old.closed).toBe(1);
  old.waiting[0]?.resolve([at('Of another account', 17, { providerId: 'graph' })]);
  await settle();
  expect(w.titles()).toEqual([]);
  expect(w.service.providers()).toEqual([]);
  expect(w.accounts('graph')).toEqual([]);
});

test('another client id ends the sessions before, and what they read is gone', async () => {
  const w = await started((world) => {
    withGraph(world);
    signedIn(world);
  });
  w.graph = new FakeProvider('graph');
  w.calendars({ graph: { clientId: CLIENT_ID.replace('1', '2') } });
  expect(w.titles()).toEqual([]);
  expect(w.sessions.map((s) => s.closed)).toEqual([true, false]);
  w.calendars({ graph: {} });
  expect(w.sessions.map((s) => s.closed)).toEqual([true, true]);
  expect(w.service.providers()).toEqual([]);
});

test('a client id that is none is said, and nobody is asked', async () => {
  const w = await started((world) => {
    world.settings.calendars = {
      eventkit: false,
      hiddenIds: [],
      feeds: [],
      graph: { clientId: 'abc' },
      google: {},
    };
  });
  expect(w.sessions).toEqual([]);
  expect(w.labels()).toContain('Microsoft 365: the client id or the tenant in the settings is not valid');
  expect(w.labels().join()).not.toContain('Sign in');
});

test.each<[SignInResult, string | undefined]>([
  [{ state: 'signed-in', remembered: true }, undefined],
  [{ state: 'cancelled', text: 'the sign-in was cancelled' }, undefined],
  [
    { state: 'admin', text: 'an administrator of your organization has to approve Anotaçaí' },
    'Microsoft 365: an administrator of your organization has to approve Anotaçaí',
  ],
])('a sign-in that ends in %o says %s', async (result, line) => {
  const w = await started(withGraph);
  w.signInResult = async () => result;
  await w.service.connect('graph', 'main');
  const said = w
    .labels()
    .filter((l) => l.startsWith('Microsoft 365: ') && !l.endsWith('sign in to Microsoft'));
  expect(said).toEqual(line === undefined ? [] : [line]);
  w.signOutResult = async () => ({ deleted: true });
  await w.service.disconnect('graph', 'main');
  expect(w.labels()).not.toContain(line);
});

test('a sign-out that could not delete says so', async () => {
  const w = await started((world) => {
    withGraph(world);
    signedIn(world);
  });
  w.signOutResult = async () => ({ deleted: false, warning: 'an earlier sign-in is still saved' });
  await w.service.disconnect('graph', 'main');
  expect(w.labels()).toContain('Microsoft 365: an earlier sign-in is still saved');
});

test('what a click came to is not told after another click', async () => {
  const w = await started(withGraph);
  let finish: (result: SignInResult) => void = () => {};
  w.signInResult = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const first = w.service.connect('graph', 'main');
  await w.service.disconnect('graph', 'main');
  finish({ state: 'unknown', text: 'the sign-in failed' });
  await first;
  expect(w.labels()).not.toContain('Microsoft 365: the sign-in failed');
});

// ---- Quit ----

test('quit during a poll leaves no process, worker or timer', async () => {
  const w = await started((world) => {
    withFeeds(world);
    world.settings.calendars.eventkit = true;
    world.settings.calendars.graph = { clientId: CLIENT_ID };
  });
  for (const p of [w.eventkit, w.graph, w.feed(WORK)]) p.answer = 'hang';
  const poll = w.service.refresh();
  void w.service.refresh(true);
  await settle();
  const { changes, polled } = w;
  w.service.close();
  w.service.close();
  expect(w.timers.size).toBe(0);
  expect([w.eventkit, w.graph, w.feed(WORK), w.feed(HOME)].map((p) => p.closed)).toEqual([1, 1, 1, 1]);
  expect(w.sessions.map((s) => s.closed)).toEqual([true]);
  for (const p of [w.eventkit, w.graph, w.feed(WORK)]) p.waiting[0]?.resolve([at('Late', 17)]);
  await poll;
  await settle();
  w.service.wake();
  w.service.tick(w.now());
  w.service.settingsChanged();
  w.service.feedChanged('work');
  await w.service.allow();
  await w.service.connect('graph', 'main');
  await w.service.disconnect('graph', 'main');
  await w.service.refresh();
  await w.pass(600_000);
  expect([w.changes, w.polled, w.timers.size]).toEqual([changes, polled, 0]);
  expect(w.eventkit.asked).toHaveLength(2);
});

// ---- What goes to windows ----

test('what goes to a window has no guests of copies, no text of invites and no field of its own accord', async () => {
  const w = await started((world) => {
    world.eventkit.answer = [
      at('Standup', 15, {
        id: 'same',
        attendees: [{ email: 'ana@example.com' }],
        bodyText: 'the invite',
        ...{ unknownZone: 'Nowhere', copyFrom: 'then' },
      }),
      at('Standup', 15, {
        id: 'same',
        calendarId: 'other',
        attendees: [{ email: 'hidden@realcompany.com' }],
        attendeesKnown: false,
        joinUrl: 'http://insecure.example.com/x',
      }),
    ];
  });
  // Rules do see them.
  expect(JSON.stringify(w.service.agenda(w.now()))).toContain('hidden@realcompany.com');
  const payload = structuredClone(w.service.windowView(w.now()));
  const text = JSON.stringify(payload);
  expect(text).toContain('ana@example.com');
  expect(text).not.toMatch(/copies|hidden@realcompany|the invite|bodyText|Nowhere|copyFrom|insecure/);
  expect(payload.agenda.today).toHaveLength(1);
});

test('a link that may not be opened does not go to a window', async () => {
  const w = await started((world) => {
    world.eventkit.answer = [
      at('Plain', 15, { joinUrl: 'http://zoom.us/j/1' }),
      at('Good', 16, { joinUrl: 'https://zoom.us/j/2' }),
    ];
  });
  const { today } = w.service.windowView(w.now()).agenda;
  expect(today.map((e) => e.joinUrl)).toEqual([undefined, 'https://zoom.us/j/2']);
});

test('the snapshot says when all of it was last fresh', async () => {
  const w = new World();
  expect(w.service.snapshot(w.now())).toBeUndefined();
  w.eventkit.answer = [at('Standup', 15), at('Gone', 16, { myResponse: 'declined' })];
  await w.start();
  expect(w.service.snapshot(w.now())).toMatchObject({
    version: 1,
    writtenAt: '2026-11-25T12:00:00.000Z',
    until: '2026-11-28T03:00:00.000Z',
    events: [{ title: 'Standup' }],
  });
  w.eventkit.answer = broken();
  await w.pass(360_000);
  expect(w.service.snapshot(w.now())).toMatchObject({ writtenAt: '2026-11-25T12:00:00.000Z' });
});

// ---- Fix round 1 ----

test.each<[string, (w: World) => Promise<void>]>([
  ['a poll that took too long', (w) => w.pass(60_000)],
  [
    'a sleep during a poll',
    async (w) => {
      w.nowMs += 3_600_000;
      w.service.wake();
      await w.pass(60_000);
    },
  ],
])('after %s and a failure the last meetings of Microsoft stay', async (_, happen) => {
  const w = await started((world) => {
    withGraph(world);
    signedIn(world);
    world.settings.calendars.eventkit = false;
  });
  expect(w.titles()).toEqual(['Review']);
  w.graph.answer = 'hang';
  void w.service.refresh(true);
  await settle();
  const renewed = new FakeProvider('graph');
  w.graph = renewed;
  renewed.answer = [];
  renewed.said = { state: 'error', detail: 'could not be reached', attendeesKnown: false };
  await happen(w);
  await w.pass(120_000);
  expect(renewed.asked.length).toBeGreaterThan(0);
  expect(w.titles()).toEqual(['Review']);
  expect(w.service.agenda(w.now()).stale).toBe(true);
});

const ODD_ANSWERS: [string, () => unknown][] = [
  ['null', () => null],
  ['a list with null', () => [null]],
  ['an object', () => ({})],
  ['a title that is a number', () => [{ ...at('x', 15), title: 15 }]],
  ['a start that is no time', () => [{ ...at('x', 15), start: 'soon' }]],
  ['no attendees', () => [{ ...at('x', 15), attendees: undefined }]],
  ['a string', () => 'events'],
];

test.each(ODD_ANSWERS)('an answer that is %s fails that provider only, and polls go on', async (_, odd) => {
  const w = await started((world) => {
    world.settings.calendars.graph = { clientId: CLIENT_ID };
    world.graph.answer = [at('Review', 16, { providerId: 'graph' })];
  });
  w.eventkit.answer = odd() as CalendarEvent[];
  await w.pass(120_000);
  expect(w.titles()).toEqual(['Review']);
  expect(w.service.providers()).toMatchObject([
    { id: 'eventkit', state: 'error', detail: 'gave an answer that could not be read' },
    { id: 'graph', state: 'ok' },
  ]);
  w.eventkit.answer = [at('Standup', 15)];
  await w.pass(120_000);
  expect(w.titles()).toEqual(['Standup', 'Review']);
});

test('a status that is no status fails that provider only', async () => {
  const w = await started();
  w.eventkit.said = null as never;
  await w.pass(120_000);
  w.eventkit.said = { state: 'ok', attendeesKnown: true };
  w.eventkit.answer = [at('Standup', 15)];
  await w.pass(120_000);
  expect(w.titles()).toEqual(['Standup']);
});

test('a close that throws stops nothing', async () => {
  const w = await started();
  w.eventkit.answer = 'hang';
  void w.service.refresh(true);
  await settle();
  const hung = w.eventkit;
  Object.defineProperty(hung, 'closed', {
    get: () => 0,
    set: () => {
      throw new Error('gone');
    },
  });
  w.eventkit = new FakeProvider('eventkit');
  expect(() => w.calendars({ eventkit: false })).not.toThrow();
  w.calendars({ eventkit: true });
  w.eventkit.answer = [at('Standup', 15)];
  await w.pass(120_000);
  expect(w.titles()).toEqual(['Standup']);
  w.service.close();
});

test('in 2,000 orders of odd answers, failures and hangs, polls go on and good providers stay', async () => {
  let seed = 7;
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  for (let order = 0; order < 2000; order++) {
    const w = await started((world) => {
      world.settings.calendars.graph = { clientId: CLIENT_ID };
      world.graph.answer = [at('Review', 16, { providerId: 'graph' })];
    });
    for (let step = 0; step < 4; step++) {
      const pick = Math.floor(random() * (ODD_ANSWERS.length + 3));
      const odd = ODD_ANSWERS[pick];
      w.eventkit.answer = odd
        ? (odd[1]() as CalendarEvent[])
        : pick === ODD_ANSWERS.length
          ? 'hang'
          : pick === ODD_ANSWERS.length + 1
            ? new Error('x')
            : [at('Standup', 15)];
      await w.pass(120_000);
    }
    w.eventkit.answer = [at('Standup', 15)];
    for (const p of w.eventkit.waiting.splice(0)) p.resolve([]);
    await w.pass(240_000);
    expect(w.titles(), `order ${order}`).toEqual(['Standup', 'Review']);
    w.service.close();
  }
}, 30_000);

const lastWritten = (w: World) => w.written.at(-1);

test.each<[string, (w: World) => void | Promise<void>]>([
  ['a calendar is hidden', (w) => w.calendars({ hiddenIds: ['work'] })],
  ['a feed is removed', (w) => w.calendars({ feeds: [] })],
  ['the account is disconnected', (w) => w.service.disconnect('graph', 'main')],
  ['the settings start fresh', (w) => w.calendars({ eventkit: undefined, feeds: [], graph: {}, google: {} })],
  [
    'a filter hides it',
    (w) => {
      w.settings = { ...w.settings, filters: { ...w.settings.filters, hideTentative: true } };
      w.service.settingsChanged();
    },
  ],
])('the agenda file loses a meeting at once when %s', async (_, change) => {
  const w = await started((world) => {
    world.settings.calendars = {
      eventkit: true,
      hiddenIds: [],
      feeds: [work],
      graph: { clientId: CLIENT_ID },
      google: {},
    };
    world.addresses.set('work', WORK);
    world.feed(WORK).answer = [inFeed('Feed', 15)];
    world.eventkit.answer = [at('Mac', 16, { calendarId: 'work', status: 'tentative' })];
    signedIn(world);
  });
  // Hidden by the calendar id of the Mac, the feed or by the filter, each change takes one or more.
  expect(lastWritten(w)?.titles).toEqual(['Feed', 'Mac', 'Review']);
  w.feed(WORK).answer = 'hang';
  w.eventkit.answer = 'hang';
  w.graph.answer = 'hang';
  void w.service.refresh(true);
  await settle();
  const count = w.written.length;
  await change(w);
  expect(w.written.length).toBeGreaterThan(count);
  expect(lastWritten(w)?.titles.length).toBeLessThan(3);
  expect(lastWritten(w)?.now).toBe(false);
  w.service.close();
});

test('nothing is written again while what is shown stays the same, but after each poll', async () => {
  const w = await started((world) => {
    world.eventkit.answer = [at('Standup', 15)];
  });
  const count = w.written.length;
  w.service.settingsChanged();
  w.service.tick(w.now());
  expect(w.written).toHaveLength(count);
  await w.pass(120_000);
  expect(w.written).toHaveLength(count + 1);
});

test('at quit the agenda is written at once, and nothing after it', async () => {
  const w = await started((world) => {
    world.eventkit.answer = [at('Standup', 15)];
  });
  w.service.close();
  expect(lastWritten(w)).toEqual({ titles: ['Standup'], now: true });
  const count = w.written.length;
  w.service.close();
  expect(w.written).toHaveLength(count);
});

test('a quit before anything was asked writes nothing', () => {
  const w = new World();
  w.service.close();
  expect(w.written).toEqual([]);
});

test('the calendars count as known once one of them has answered', async () => {
  const w = new World();
  w.eventkit.answer = noAccess();
  expect(w.service.known()).toBe(false);
  await w.start();
  expect(w.service.known()).toBe(false);
  w.eventkit.answer = [];
  await w.pass(120_000);
  expect(w.service.known()).toBe(true);
  w.eventkit.answer = broken();
  await w.pass(120_000);
  expect(w.service.known()).toBe(true);
});

test('a removed feed is gone from the menu at once', async () => {
  const w = await started(withFeeds);
  w.feed(WORK).answer = new Error('x');
  await w.pass(120_000);
  expect(w.labels()).toContain('Calendar links: Work: could not be read');
  w.feed(HOME).answer = 'hang';
  void w.service.refresh();
  await settle();
  w.calendars({ feeds: [home] });
  expect(w.labels().join()).not.toContain('Work');
  w.service.close();
});

test('with 5,000 events the agenda, the menu and what windows get cost little', async () => {
  const many = Array.from({ length: 5000 }, (_, i) =>
    at(`M${i}`, 10 + (i % 12), { id: `m${i}`, joinUrl: 'https://zoom.us/j/1', calendarId: `c${i % 7}` }),
  );
  const w = await started((world) => {
    world.eventkit.answer = many;
  });
  for (const [name, work] of [
    ['agenda', () => w.service.agenda(w.now())],
    ['menu', () => w.service.menu(w.now())],
    ['window', () => w.service.windowView(w.now())],
  ] as const) {
    work();
    const before = performance.now();
    for (let i = 0; i < 5; i++) work();
    expect((performance.now() - before) / 5, name).toBeLessThan(100);
  }
});

test('the agenda is made again only when what it is made of changed, or the clock went on', async () => {
  const w = await started((world) => {
    world.eventkit.answer = [at('Standup', 15)];
  });
  const first = w.service.agenda(w.now());
  expect(w.service.agenda(w.now())).toBe(first);
  w.nowMs += 1000;
  expect(w.service.agenda(w.now())).not.toBe(first);
  const second = w.service.agenda(w.now());
  w.calendars({ hiddenIds: ['work'] });
  expect(w.service.agenda(w.now())).not.toBe(second);
  expect(w.titles()).toEqual([]);
  w.calendars({ hiddenIds: [] });
  w.settings = { ...w.settings, filters: { ...w.settings.filters, hideDeclined: false } };
  expect(w.titles()).toEqual(['Standup']);
  w.zone = 'UTC';
  expect(w.service.agenda(w.now()).today[0]?.start).toBe('2026-11-25T18:00:00+00:00');
});

test('a quit before any calendar answered leaves the agenda file of the last run as it is', async () => {
  const w = await started((world) => {
    world.eventkit.answer = noAccess();
  });
  const count = w.written.length;
  w.service.close();
  expect(w.written.slice(count).filter((x) => x.now)).toEqual([]);
});

test('a click on a Teams meeting opens the desktop app only when that setting is on', async () => {
  const teams = 'https://teams.microsoft.com/l/meetup-join/abc';
  const w = await started((world) => {
    world.eventkit.answer = [at('Standup', 15, { id: 't', joinUrl: teams, platform: 'teams' })];
  });
  expect(w.service.joinAddress('t', w.now())).toBe(teams);
  w.settings.teamsDesktop = true;
  expect(w.service.joinAddress('t', w.now())).toBe(teams.replace('https:', 'msteams:'));
});

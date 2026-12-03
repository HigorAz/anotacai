import { expect, test } from 'vitest';
import { MAX_ACCOUNTS } from '../../../../src/core/calendar/accounts.ts';
import { NOT_SIGNED_IN } from '../../../../src/core/calendar/providers/graph.ts';
import type { CalendarEvent } from '../../../../src/shared/types.ts';
import { event } from './make.ts';
import { CLIENT_ID, World } from './serviceWorld.ts';

// The accounts the owner connects with a click: several of Google and several of Microsoft at once, each
// through the registration of this build or through one of the owner's own.

const BUILT_IN = '99999999-2222-4333-8444-555555555555';
const OWN_GOOGLE = '123456789012-abcdefgh12345678.apps.googleusercontent.com';
const at = (title: string, hour: number, over: Partial<CalendarEvent> = {}) =>
  event(title, `2026-11-25T${hour}:00:00-03:00`, `2026-11-25T${hour}:30:00-03:00`, over);
const ANA = { key: 'key-ana', name: 'ana@example.com' };
const BIA = { key: 'key-bia', name: 'bia@example.org' };

async function started(setUp: (w: World) => void = () => {}): Promise<World> {
  const w = new World();
  w.settings.calendars = { ...w.settings.calendars, eventkit: false };
  setUp(w);
  await w.start();
  return w;
}

const accounts = (w: World) => w.service.actions().accounts;
const google = (w: World) => accounts(w).google.list.map((a) => [a.id, a.name, a.calendarId, a.state]);
const said = (w: World, name: string) => w.labels().filter((l) => l.startsWith(`${name}: `));

/** Google with the registration of the build and two accounts, each with a meeting. */
async function two(): Promise<World> {
  const w = await started((world) => {
    world.builtIn = { google: true };
  });
  w.reader('google', 'a1').answer = [at('Standup', 15, { providerId: 'google' })];
  w.reader('google', 'a2').answer = [at('Review', 16, { providerId: 'google' })];
  w.brings = ANA;
  await w.service.connect('google');
  w.brings = BIA;
  await w.service.connect('google');
  return w;
}

// ---- Before anything is connected ----

test('nothing is asked of a service no account was connected of, and nothing is said of it', async () => {
  const w = await started((world) => {
    world.builtIn = { graph: BUILT_IN, google: true };
  });
  expect(w.sessions).toEqual([]);
  expect(w.googleSessions).toEqual([]);
  expect(w.service.providers()).toEqual([]);
  expect(w.labels().join()).not.toMatch(/Google|Microsoft/);
  expect(accounts(w).google).toEqual({ connect: true, own: false, full: false, list: [] });
  expect(accounts(w).graph).toEqual({ connect: true, own: false, full: false, list: [] });
});

test('a build with no registration of its own offers no click, and a click does nothing', async () => {
  const w = await started();
  expect(accounts(w).google.connect).toBe(false);
  expect(accounts(w).graph.connect).toBe(false);
  await w.service.connect('google');
  await w.service.connect('graph');
  expect(w.asked).toEqual([]);
  expect(w.settings.calendars.google).toEqual({});
});

// ---- Settings from before there could be several ----

test('the account that was connected before is the first one, with the secret and the calendar id it had', async () => {
  const w = await started((world) => {
    world.builtIn = { google: true };
    world.settings.calendars.google = { connected: true };
    world.google.answer = [at('Standup', 15, { providerId: 'google', calendarId: 'google' })];
  });
  expect(w.googleSessions.map((s) => s.account)).toEqual(['main']);
  expect(google(w)).toEqual([['main', 'Google account', 'google', 'ok']]);
  expect(w.service.events().map((e) => [e.title, e.calendarId])).toEqual([['Standup', 'google']]);
  // Nothing was written: the settings stay as the build before wrote them.
  expect(w.accounts('google')).toBeUndefined();
});

test('what the service calls the first account is filled in once its saved sign-in was read', async () => {
  const w = await started((world) => {
    world.builtIn = { graph: BUILT_IN };
    world.settings.calendars.graph = { connected: true };
    world.identities.set('graph:main', ANA);
  });
  expect(w.accounts('graph')).toEqual([{ id: 'main', name: 'ana@example.com', key: 'key-ana' }]);
  expect(accounts(w).graph.list[0]?.name).toBe('ana@example.com');
  // The same sessions go on.
  expect(w.sessions.map((s) => s.closed)).toEqual([false]);
});

test('a name the owner gave is not replaced by the address', async () => {
  const w = await started((world) => {
    world.builtIn = { google: true };
    world.settings.calendars.accounts = { google: [{ id: 'main', name: 'Home' }] };
    world.identities.set('google:main', ANA);
  });
  expect(w.accounts('google')).toEqual([{ id: 'main', name: 'Home', key: 'key-ana' }]);
});

// ---- Connecting ----

test('a click connects the first account under the secret and the calendar id of its service', async () => {
  const w = await started((world) => {
    world.builtIn = { google: true };
  });
  w.brings = ANA;
  await w.service.connect('google');
  expect(w.asked).toEqual(['sign-in google']);
  expect(w.kept).toEqual(['google:a1']);
  expect(w.accounts('google')).toEqual([{ id: 'a1', name: 'ana@example.com', key: 'key-ana' }]);
  expect(w.googleSessions.map((s) => [s.clientId, s.account])).toEqual([[undefined, 'a1']]);
  expect(w.service.providers().map((p) => p.id)).toEqual(['google']);
  expect(said(w, 'Google Calendar')).toEqual([]);
});

test('two accounts of one service are read side by side, each under its calendar id', async () => {
  const w = await two();
  expect(google(w)).toEqual([
    ['a1', 'ana@example.com', 'google-a1', 'ok'],
    ['a2', 'bia@example.org', 'google-a2', 'ok'],
  ]);
  expect(w.googleSessions.map((s) => [s.account, s.closed])).toEqual([
    ['a1', false],
    ['a2', false],
  ]);
  expect(w.asked).toEqual(['sign-in google', 'sign-in google']);
});

test('the same meeting seen from two accounts shows once, and two meetings of one account stay two', async () => {
  const w = await started((world) => {
    world.builtIn = { google: true };
    world.settings.calendars.accounts = {
      google: [
        { id: 'main', name: 'ana@example.com', key: 'key-ana' },
        { id: 'w1', name: 'bia@example.org', key: 'key-bia' },
      ],
    };
    const shared = at('Planning', 15, { id: 'uid-1:x', providerId: 'google' });
    world.google.answer = [shared, at('Lunch', 17, { providerId: 'google' })];
    world.reader('google', 'w1').answer = [shared, at('Lunch', 17, { id: 'other', providerId: 'google' })];
  });
  expect(w.titles()).toEqual(['Planning', 'Lunch']);
  const planning = w.service.events().find((e) => e.title === 'Planning');
  expect([planning?.calendarId, ...(planning?.copies ?? []).map((c) => c.calendarId)].sort()).toEqual([
    'google',
    'google-w1',
  ]);
});

test('a calendar that is hidden takes the meetings of its account only', async () => {
  const w = await two();
  expect(w.titles()).toEqual(['Standup', 'Review']);
  w.calendars({ hiddenIds: ['google-a2'] });
  expect(w.titles()).toEqual(['Standup']);
});

test.each([
  [{ state: 'cancelled', text: 'the sign-in was cancelled' } as const, undefined],
  [
    { state: 'admin', text: 'an administrator of your organization has to allow Anotaçaí' } as const,
    'Google Calendar: an administrator of your organization has to allow Anotaçaí',
  ],
])('a sign-in that ends in %o connects nothing, and says %s', async (result, line) => {
  const w = await started((world) => {
    world.builtIn = { google: true };
    world.signInResult = async () => result;
  });
  await w.service.connect('google');
  expect(w.accounts('google')).toBeUndefined();
  expect(w.service.providers()).toEqual([]);
  expect(w.kept).toEqual([]);
  expect(said(w, 'Google Calendar')).toEqual(line === undefined ? [] : [line]);
  expect(accounts(w).google.connect).toBe(true);
});

test('a second click while the browser is open opens the page again, and one account is placed', async () => {
  const w = await started((world) => {
    world.builtIn = { google: true };
  });
  const waiting: (() => void)[] = [];
  w.signInResult = () =>
    new Promise((resolve) => {
      waiting.push(() => resolve({ state: 'signed-in', remembered: true }));
    });
  const first = w.service.connect('google');
  const second = w.service.connect('google');
  expect(w.asked).toEqual(['sign-in google', 'sign-in google']);
  expect(w.hints).toHaveLength(1);
  for (const finish of waiting) finish();
  await Promise.all([first, second]);
  expect(w.accounts('google')).toHaveLength(1);
});

test('the same account signed in a second time is renewed, not added', async () => {
  const w = await two();
  w.brings = ANA;
  await w.service.connect('google');
  expect(w.accounts('google')?.map((a) => a.id)).toEqual(['a1', 'a2']);
  expect(w.kept).toEqual(['google:a1', 'google:a2', 'google:a1']);
  // Its session before is ended before the new sign-in is read; the other account is not touched.
  expect(w.googleSessions.map((s) => [s.account, s.closed])).toEqual([
    ['a1', true],
    ['a2', false],
    ['a1', false],
  ]);
  expect(said(w, 'Google Calendar')).toEqual([
    'Google Calendar: this account was already connected: its sign-in was renewed',
  ]);
  expect(w.titles()).toEqual(['Standup', 'Review']);
});

test('a sign-in again goes to the account that needs it, with its address as the hint', async () => {
  const w = await two();
  w.reader('google', 'a2').said = {
    state: 'needs-auth',
    detail: 'sign in to Google again',
    attendeesKnown: false,
  };
  await w.pass(120_000);
  expect(w.labels()).toContain('Sign in to Google again (bia@example.org)...');
  expect(w.labels().join()).not.toContain('Sign in to Google again (ana@example.com)');
  const line = w.service.menu(w.now()).find((l) => l.label.startsWith('Sign in to Google again'));
  expect(line?.action).toEqual({ type: 'sign-in', account: 'google', id: 'a2' });
  w.brings = BIA;
  await w.service.connect('google', 'a2');
  expect(w.hints.at(-1)).toBe('bia@example.org');
  expect(w.kept.at(-1)).toBe('google:a2');
  expect(said(w, 'Google Calendar').join()).not.toContain('already connected');
});

test('another account chosen in the browser for a sign-in again is added, and the first still asks', async () => {
  const w = await two();
  w.brings = { key: 'key-caio', name: 'caio@example.net' };
  await w.service.connect('google', 'a2');
  expect(w.accounts('google')?.map((a) => [a.id, a.key])).toEqual([
    ['a1', 'key-ana'],
    ['a2', 'key-bia'],
    ['a3', 'key-caio'],
  ]);
  expect(said(w, 'Google Calendar')).toEqual([
    'Google Calendar: caio@example.net was added; bia@example.org still needs a sign-in',
  ]);
  w.brings = ANA;
  await w.service.connect('google', 'a2');
  expect(said(w, 'Google Calendar')).toEqual([
    'Google Calendar: ana@example.com was signed in to; bia@example.org still needs a sign-in',
  ]);
  expect(w.kept.at(-1)).toBe('google:a1');
});

test('an account with nothing saved of it takes the sign-in that was asked for it', async () => {
  const w = await started((world) => {
    world.builtIn = { graph: BUILT_IN };
    world.settings.calendars.graph = { clientId: CLIENT_ID };
    world.graph.said = { state: 'needs-auth', detail: NOT_SIGNED_IN, attendeesKnown: false };
    world.identities.set('graph:main', 'none');
  });
  expect(accounts(w).graph).toMatchObject({ own: true, list: [{ id: 'main', state: 'needs-auth' }] });
  await w.service.connect('graph', 'main');
  expect(w.kept).toEqual(['graph:main']);
  expect(w.accounts('graph')).toEqual([{ id: 'main', name: 'ana@example.com', key: 'key-ana' }]);
});

test('an account whose saved sign-in cannot be read now is never written over by another account', async () => {
  const w = await started((world) => {
    world.builtIn = { google: true };
    world.settings.calendars.google = { connected: true };
  });
  w.brings = BIA;
  await w.service.connect('google', 'main');
  expect(w.kept).toEqual(['google:a1']);
  expect(w.accounts('google')?.map((a) => a.id)).toEqual(['main', 'a1']);
});

test(`no more than ${MAX_ACCOUNTS} accounts: the click is not offered, and a sign-in over the limit is dropped`, async () => {
  const w = await started((world) => {
    world.builtIn = { google: true };
    world.settings.calendars.accounts = {
      google: Array.from({ length: MAX_ACCOUNTS }, (_, i) => ({ id: `g${i}`, name: '', key: `key-${i}` })),
    };
  });
  expect(accounts(w).google).toMatchObject({ connect: false, full: true });
  await w.service.connect('google');
  expect(w.asked).toEqual([]);
  expect(said(w, 'Google Calendar').join()).toContain(`no more than ${MAX_ACCOUNTS} accounts`);
  // A sign-in again that brings a new account finds the list full.
  w.brings = { key: 'key-new' };
  await w.service.connect('google', 'g0');
  expect(w.dropped).toBe(1);
  expect(w.accounts('google')).toHaveLength(MAX_ACCOUNTS);
  expect(accounts(w).google.list[1]?.name).toBe('Google account 2');
});

test('a sign-in that cannot be kept encrypted connects nothing', async () => {
  const w = await started((world) => {
    world.builtIn = { google: true };
    world.keeps = false;
  });
  await w.service.connect('google');
  expect(w.accounts('google')).toBeUndefined();
  expect(said(w, 'Google Calendar')).toEqual([
    'Google Calendar: the sign-in could not be kept encrypted on this computer, so the account was not connected',
  ]);
});

test('settings that could not be saved are said, and nothing stays saved of the account', async () => {
  const w = await started((world) => {
    world.builtIn = { google: true };
    world.refuse = ['file'];
  });
  await w.service.connect('google');
  expect(w.asked).toEqual(['sign-in google', 'sign-out google a1']);
  expect(w.labels()).toContain(
    'Google Calendar: the settings could not be saved, so the account was not connected',
  );
  expect(w.service.providers()).toEqual([]);
});

// ---- Disconnecting and renaming ----

test('disconnecting one account leaves the other as it was', async () => {
  const w = await two();
  await w.service.disconnect('google', 'a1');
  expect(w.asked.at(-1)).toBe('sign-out google a1');
  expect(w.accounts('google')).toEqual([{ id: 'a2', name: 'bia@example.org', key: 'key-bia' }]);
  expect(w.googleSessions.map((s) => [s.account, s.closed])).toEqual([
    ['a1', true],
    ['a2', false],
  ]);
  expect(w.titles()).toEqual(['Review']);
  expect(w.service.providers().map((p) => [p.id, p.state])).toEqual([['google', 'ok']]);
});

test('disconnecting the last account takes the service away, and it can be connected again', async () => {
  const w = await started((world) => {
    world.builtIn = { google: true };
    world.settings.calendars.google = { connected: true };
  });
  await w.service.disconnect('google', 'main');
  expect(w.asked).toEqual(['sign-out google main']);
  expect(w.settings.calendars.google).toEqual({ connected: false });
  expect(w.accounts('google')).toEqual([]);
  expect(w.service.providers()).toEqual([]);
  expect(accounts(w).google).toEqual({ connect: true, own: false, full: false, list: [] });
});

test('a sign-out that could not delete says so, though the account is off the list', async () => {
  const w = await started((world) => {
    world.builtIn = { google: true };
    world.settings.calendars.google = { connected: true };
    world.signOutResult = async () => ({ deleted: false, warning: 'an earlier sign-in is still saved' });
  });
  await w.service.disconnect('google', 'main');
  expect(w.labels()).toContain('Google Calendar: an earlier sign-in is still saved');
  expect(w.accounts('google')).toEqual([]);
});

test('an account is given another name, and an address of a calendar is refused as one', async () => {
  const w = await two();
  w.service.rename('google', 'a2', '  Work   account ');
  expect(w.accounts('google')?.[1]).toEqual({ id: 'a2', name: 'Work account', key: 'key-bia' });
  expect(accounts(w).google.list[1]?.name).toBe('Work account');
  w.service.rename('google', 'a2', 'https://example.com/secret');
  expect(w.accounts('google')?.[1]?.name).toBe('Work account');
  expect(said(w, 'Google Calendar')).toEqual(['Google Calendar: this cannot be the name of an account']);
  // The sessions were not touched by a name.
  expect(w.googleSessions.map((s) => s.closed)).toEqual([false, false]);
});

// ---- Registrations ----

test('the client of the owner is used in place of the one of the build, and a build without one needs it', async () => {
  const w = await started((world) => {
    world.settings.calendars.google = { clientId: OWN_GOOGLE };
  });
  expect(accounts(w).google).toMatchObject({ connect: true, own: true });
  await w.service.connect('google');
  expect(w.googleSessions.map((s) => s.clientId)).toEqual([OWN_GOOGLE]);
  expect(w.settings.calendars.google).toEqual({ clientId: OWN_GOOGLE, connected: false });
});

test('a client id of Google that is none is said, and nobody is asked', async () => {
  const w = await started((world) => {
    world.builtIn = { google: true };
    world.settings.calendars.google = { clientId: 'my client', connected: true };
  });
  expect(w.googleSessions).toEqual([]);
  expect(w.labels()).toContain('Google Calendar: the client id in the settings is not valid');
  expect(accounts(w).google).toMatchObject({ connect: false, list: [{ id: 'main', state: 'error' }] });
});

test('another registration is another sign-in for every account of the service', async () => {
  const w = await two();
  w.calendars({ google: { clientId: OWN_GOOGLE } });
  expect(w.googleSessions.map((s) => [s.clientId, s.account, s.closed])).toEqual([
    [undefined, 'a1', true],
    [undefined, 'a2', true],
    [OWN_GOOGLE, 'a1', false],
    [OWN_GOOGLE, 'a2', false],
  ]);
});

test('every account of a service is disconnected when its registration goes', async () => {
  const w = await two();
  await w.service.disconnectAll('google');
  expect(w.asked.slice(-2)).toEqual(['sign-out google a1', 'sign-out google a2']);
  expect(w.accounts('google')).toEqual([]);
});

test('a click on Connect Microsoft uses the registration of the build, for work and personal accounts', async () => {
  const w = await started((world) => {
    world.builtIn = { graph: BUILT_IN };
  });
  await w.service.connect('graph');
  expect(w.sessions.map((s) => [s.clientId, s.authority])).toEqual([
    [BUILT_IN, 'https://login.microsoftonline.com/common'],
  ]);
  expect(w.asked).toEqual(['sign-in graph']);
  await w.service.disconnect('graph', 'a1');
  expect(w.service.providers()).toEqual([]);
});

test('an app of the owner at Microsoft wins over the one of the build, in its own tenant', async () => {
  const w = await started((world) => {
    world.builtIn = { graph: BUILT_IN };
    world.settings.calendars.graph = { clientId: CLIENT_ID };
    world.graph.said = { state: 'needs-auth', detail: NOT_SIGNED_IN, attendeesKnown: false };
  });
  expect(w.sessions.map((s) => [s.clientId, s.authority])).toEqual([
    [CLIENT_ID, 'https://login.microsoftonline.com/organizations'],
  ]);
  expect(accounts(w).graph).toMatchObject({ connect: true, own: true });
});

test('each service has its own notice and its own clicks', async () => {
  const w = await started((world) => {
    world.builtIn = { graph: BUILT_IN, google: true };
    world.settings.calendars.google = { connected: true };
    world.settings.calendars.graph = { connected: true };
  });
  w.signOutResult = async () => ({ deleted: false, warning: 'an earlier sign-in is still saved' });
  await w.service.disconnect('google', 'main');
  w.signOutResult = async () => ({ deleted: true });
  await w.service.disconnect('graph', 'main');
  expect(w.labels()).toContain('Google Calendar: an earlier sign-in is still saved');
  expect(w.asked).toEqual(['sign-out google main', 'sign-out graph main']);
});

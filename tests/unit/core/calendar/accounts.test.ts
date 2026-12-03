import { expect, test } from 'vitest';
import {
  accountCalendarId,
  accountLabel,
  accountNameOf,
  accountSecret,
  accountsOf,
  addressIn,
  googleConfig,
  MAX_ACCOUNTS,
} from '../../../../src/core/calendar/accounts.ts';
import { windowPatchProblems } from '../../../../src/core/calendar/feedBook.ts';
import { graphIdentity } from '../../../../src/core/calendar/graphAuth.ts';
import { CalendarsSchema } from '../../../../src/core/settings/schema.ts';

// Several accounts of one service: how settings from before are read, and what each account is called.

const NONE = { graph: {}, google: {} };

test('settings from before there could be several hold one account, the first, when it was connected', () => {
  expect(accountsOf(NONE, 'google')).toEqual([]);
  expect(accountsOf({ ...NONE, google: { connected: true } }, 'google')).toEqual([{ id: 'main', name: '' }]);
  expect(accountsOf({ ...NONE, google: { connected: false } }, 'google')).toEqual([]);
  expect(accountsOf({ ...NONE, graph: { connected: true } }, 'graph')).toEqual([{ id: 'main', name: '' }]);
  // Microsoft with an app of the owner's own was on as long as its id was there.
  expect(accountsOf({ ...NONE, graph: { clientId: ' abc ' } }, 'graph')).toEqual([{ id: 'main', name: '' }]);
  expect(accountsOf({ ...NONE, graph: { clientId: '  ' } }, 'graph')).toEqual([]);
});

test('once there is a list it is the list, also when it is empty', () => {
  const list = [{ id: 'w1', name: 'bia@example.org', key: 'k' }];
  const calendars = {
    graph: { clientId: 'abc' },
    google: { connected: true },
    accounts: { google: list, graph: [] },
  };
  expect(accountsOf(calendars, 'google')).toBe(list);
  expect(accountsOf(calendars, 'graph')).toEqual([]);
  // A list of one service says nothing of the other.
  expect(accountsOf({ ...calendars, accounts: { google: list } }, 'graph')).toEqual([
    { id: 'main', name: '' },
  ]);
});

test('the first account keeps the secret and the calendar id of its service, the others have their own', () => {
  expect([accountSecret('google', 'main'), accountCalendarId('google', 'main')]).toEqual([
    'google-tokens',
    'google',
  ]);
  expect([accountSecret('graph', 'main'), accountCalendarId('graph', 'main')]).toEqual([
    'graph-tokens',
    'graph',
  ]);
  expect([accountSecret('google', 'k3f9x2ab'), accountCalendarId('google', 'k3f9x2ab')]).toEqual([
    'google-tokens-k3f9x2ab',
    'google-k3f9x2ab',
  ]);
  // The longest id still makes a name the secrets take.
  expect(accountSecret('google', 'a'.repeat(40))).toMatch(/^[a-z][a-z0-9-]{0,63}$/);
});

test('an account is called by its name, or by which account of its service it is', () => {
  const ana = { id: 'main', name: ' ana@example.com ' };
  const one = { id: 'a', name: '' };
  const two = { id: 'b', name: '  ' };
  expect(accountLabel('google', ana, [ana, one])).toBe('ana@example.com');
  expect(accountLabel('google', one, [ana, one])).toBe('Google account');
  expect(accountLabel('graph', two, [one, ana, two])).toBe('Microsoft account 2');
});

test('only a name that is an address is given to the service as a hint', () => {
  expect(addressIn(' ana@example.com ')).toBe('ana@example.com');
  for (const name of ['', 'Work', 'ana@', 'a b@example.com', 'Ana <ana@example.com>'])
    expect(addressIn(name)).toBeUndefined();
});

test('a name the owner types is trimmed, may be empty, and is never an address of a calendar', () => {
  expect(accountNameOf('  Work   account ')).toBe('Work account');
  expect(accountNameOf('')).toBe('');
  expect(accountNameOf('https://example.com/x')).toBeUndefined();
  expect(accountNameOf('x'.repeat(101))).toBeUndefined();
});

test('the registration of Google does not depend on whether an account is connected', () => {
  expect(googleConfig({}, true)).toEqual({});
  expect(googleConfig({ connected: true }, false)).toBe('off');
  expect(googleConfig({ clientId: 'mine' }, true)).toBe('invalid');
});

test('the settings take a list of accounts by service, and refuse what cannot be one', () => {
  const accounts = (value: unknown) => CalendarsSchema.shape.accounts.safeParse(value).success;
  expect(accounts(undefined)).toBe(true);
  expect(
    accounts({ google: [{ id: 'main', name: '' }], graph: [{ id: 'w1', name: 'a@b.co', key: 'k' }] }),
  ).toBe(true);
  expect(
    accounts({
      google: [
        { id: 'main', name: '' },
        { id: 'main', name: 'x' },
      ],
    }),
  ).toBe(false);
  expect(accounts({ google: [{ id: 'Main', name: '' }] })).toBe(false);
  expect(accounts({ google: [{ id: 'a', name: 'https://example.com' }] })).toBe(false);
  expect(accounts({ google: [{ id: 'a', name: '', token: 'x' }] })).toBe(false);
  expect(accounts({ ics: [] })).toBe(false);
  const many = Array.from({ length: MAX_ACCOUNTS + 1 }, (_, i) => ({ id: `a${i}`, name: '' }));
  expect(accounts({ google: many })).toBe(false);
  expect(accounts({ google: many.slice(1) })).toBe(true);
});

test('a window may not change the accounts: their sign-ins would be left behind', () => {
  expect(windowPatchProblems({ calendars: { accounts: { google: [] } } })).toEqual(['calendars.accounts']);
  expect(windowPatchProblems({ calendars: { graph: { clientId: 'x' } } })).toEqual([]);
});

test('a cache of MSAL says whose it is, with the address Microsoft gave', () => {
  const cache = (accounts: Record<string, unknown>) => JSON.stringify({ Account: accounts });
  expect(graphIdentity(cache({ a: { home_account_id: 'oid.tid', username: 'ana@example.com' } }))).toEqual({
    key: 'oid.tid',
    name: 'ana@example.com',
  });
  expect(graphIdentity(cache({ a: { home_account_id: 'oid.tid', username: 'no address' } }))).toEqual({
    key: 'oid.tid',
  });
  // None, or more than one: it cannot be told whose it is.
  expect(graphIdentity(cache({}))).toBeUndefined();
  expect(graphIdentity(cache({ a: { home_account_id: 'x' }, b: { home_account_id: 'y' } }))).toBeUndefined();
  expect(graphIdentity('not json')).toBeUndefined();
});

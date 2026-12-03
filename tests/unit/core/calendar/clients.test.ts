import { expect, test } from 'vitest';
import { adminConsentUrl, MICROSOFT_CLIENT_ID } from '../../../../src/core/calendar/clients.ts';
import { graphConfig } from '../../../../src/core/calendar/graphAuth.ts';

test('the registration of the build at Microsoft is a client id, or none', () => {
  if (MICROSOFT_CLIENT_ID === '') return;
  expect(graphConfig({ connected: true }, MICROSOFT_CLIENT_ID)).toEqual({
    clientId: MICROSOFT_CLIENT_ID,
    authority: 'https://login.microsoftonline.com/common',
  });
});

test('it is the registration when the owner has none, and an app of their own wins', () => {
  const builtIn = '99999999-2222-4333-8444-555555555555';
  const own = '11111111-2222-4333-8444-555555555555';
  // Whether an account is connected is not asked here: that is the list of accounts.
  expect(graphConfig({}, builtIn)).toEqual({
    clientId: builtIn,
    authority: 'https://login.microsoftonline.com/common',
  });
  expect(graphConfig({}, undefined)).toBe('off');
  expect(graphConfig({}, 'not an id')).toBe('invalid');
  expect(graphConfig({ clientId: own, connected: false }, builtIn)).toEqual({
    clientId: own,
    authority: 'https://login.microsoftonline.com/organizations',
  });
});

test('the address for an administrator names the app and the one permission, at Microsoft', () => {
  const url = new URL(adminConsentUrl('11111111-2222-4333-8444-555555555555') ?? '');
  expect(url.origin + url.pathname).toBe('https://login.microsoftonline.com/organizations/v2.0/adminconsent');
  expect(Object.fromEntries(url.searchParams)).toEqual({
    client_id: '11111111-2222-4333-8444-555555555555',
    scope: 'https://graph.microsoft.com/Calendars.Read',
    redirect_uri: 'http://localhost',
  });
  expect(adminConsentUrl('')).toBeUndefined();
  expect(adminConsentUrl('x&scope=Mail.Read')).toBeUndefined();
});

import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { type AccountActions, NO_ACCOUNTS } from '../../../src/core/calendar/accounts.ts';
import { GOOGLE_STEPS, MICROSOFT_STEPS } from '../../../src/core/calendar/ownRegistration.ts';
import type { CalendarView } from '../../../src/core/calendar/view.ts';
import { defaultSettings, type Settings } from '../../../src/core/settings/schema.ts';
import { accountCard } from '../../../src/renderer/settings/model.ts';
import { SettingsPage } from '../../../src/renderer/settings/SettingsPage.tsx';

const INFO = { version: '0.1.0', commit: '0123456789abcdef', platform: 'win32' };
const OFF: AccountActions = { connect: false, own: false, full: false, list: [] };
const ANA = { id: 'main', name: 'ana@example.com', calendarId: 'google', state: 'ok' as const };
const BIA = {
  id: 'w1',
  name: 'bia@example.org',
  calendarId: 'google-w1',
  state: 'needs-auth' as const,
  detail: 'sign in to Google again',
};

const view = (google: Partial<AccountActions> = {}, graph: Partial<AccountActions> = {}): CalendarView => ({
  agenda: { current: [], next: [], today: [], tomorrow: [], stale: false },
  providers: [],
  actions: {
    allow: false,
    accounts: { ...NO_ACCOUNTS, google: { ...OFF, ...google }, graph: { ...OFF, ...graph } },
  },
});

const page = (calendar: CalendarView, settings: Settings = defaultSettings()) =>
  renderToStaticMarkup(
    <SettingsPage
      page="calendars"
      settings={settings}
      calendar={calendar}
      info={INFO}
      folders={undefined}
      claude={undefined}
      problems={[]}
      hotkeyProblems={[]}
      onPage={() => {}}
      actions={{
        set: () => {},
        saveFeed: async () => ({ problems: [] }),
        preview: async () => ({ matches: [], unsure: [] }),
        list: async () => ({ settings: defaultSettings(), problems: [], revision: 'r' }),
        removeFeed: () => {},
        allow: () => {},
        refresh: () => {},
        claude: {
          saveKey: async () => ({ keySet: true, cliFound: false }),
          removeKey: () => {},
          findCli: () => {},
          chooseCli: () => {},
        },
      }}
    />,
  );

test('a service that can be connected has one button for it, and says where the sign-in goes', () => {
  const shown = page(view({ connect: true }, { connect: true }));
  expect(shown).toContain('>Connect Google Calendar<');
  expect(shown).toContain('>Connect Microsoft<');
  expect(shown).toContain('nothing passes through a server of Anotaçaí');
  expect(shown).not.toContain('>Disconnect<');
});

test('each connected account has its own row: its name, how it is doing, its calendar id and what can be done', () => {
  const calendar = view({ connect: true, list: [ANA, BIA] });
  expect(accountCard(calendar, 'google')).toEqual({
    connect: 'Add another Google account',
    signInAgain: 'Sign in to Google again',
    rows: [
      { id: 'main', name: 'ana@example.com', calendarId: 'google', state: 'Connected.', signIn: false },
      {
        id: 'w1',
        name: 'bia@example.org',
        calendarId: 'google-w1',
        state: 'sign in to Google again',
        signIn: true,
      },
    ],
  });
  const shown = page(calendar);
  expect(shown).toContain('<strong>ana@example.com</strong>');
  expect(shown).toContain('<strong>bia@example.org</strong>');
  expect(shown).toContain('its calendar id is google-w1');
  expect(shown.match(/>Disconnect</g)).toHaveLength(2);
  expect(shown.match(/>Rename</g)).toHaveLength(2);
  // Only the account that needs it is offered a sign-in again.
  expect(shown.match(/>Sign in to Google again</g)).toHaveLength(1);
  expect(shown).toContain('>Add another Google account<');
  expect(shown).not.toContain('>Connect Google Calendar<');
});

test('at the limit no more accounts are offered, and the card says so', () => {
  const card = accountCard(view({ connect: false, full: true, list: [ANA] }), 'google');
  expect(card.line).toBe('No more Google accounts can be connected.');
  expect(card.connect).toBeUndefined();
  expect(page(view({ connect: false, full: true, list: [ANA] }))).not.toContain('>Add another');
});

test('an account that was not asked yet says so', () => {
  const card = accountCard(
    view({}, { connect: true, list: [{ ...ANA, calendarId: 'graph', state: 'waiting' }] }),
    'graph',
  );
  expect(card.rows[0]?.state).toBe('Not read yet.');
  expect(card.connect).toBe('Add another Microsoft account');
});

test('a build with no registration of its own says so, and points to the two other ways', () => {
  const card = accountCard(view(), 'google');
  expect(card.line).toBe(
    'This build has no registration of its own for Google. Use your own below, or a calendar link.',
  );
  expect(card.connect).toBeUndefined();
  expect(page(view())).not.toContain('>Connect Google Calendar<');
});

test('with a registration of the owner the card says which one is in use', () => {
  expect(accountCard(view({ connect: true, own: true }), 'google').line).toBe(
    'Not connected. Your own registration is in use.',
  );
  expect(accountCard(view({ connect: true }), 'google').line).toBe('Not connected.');
});

test('the steps to register the app oneself are on the page, for both, with their fields', () => {
  const shown = page(view({ connect: true }, { connect: true }));
  const text = shown.replace(/<[^>]+>/g, ' ');
  for (const step of [...GOOGLE_STEPS, ...MICROSOFT_STEPS]) expect(text).toContain(step);
  expect(shown.match(/Use your own registration/g)).toHaveLength(2);
  for (const field of ['googleClientId', 'googleClientSecret', 'clientId', 'tenant'])
    expect(shown).toContain(`name="${field}"`);
  // A secret is typed, never shown back.
  expect(shown).toMatch(/<input[^>]*type="password"[^>]*name="googleClientSecret"[^>]*value=""/);
});

test("the owner's own client id is shown, and its secret never", () => {
  const settings = defaultSettings();
  settings.calendars.google = { clientId: '123456789012-abcdefgh12345678.apps.googleusercontent.com' };
  const shown = page(view({ connect: true, own: true }), settings);
  expect(shown).toContain('value="123456789012-abcdefgh12345678.apps.googleusercontent.com"');
  expect(shown).toContain('>Remove my client<');
});

test('Microsoft offers the link for an administrator', () => {
  const shown = page(view({}, { connect: true }));
  expect(shown).toContain('Does your organization ask for an administrator to approve?');
  expect(shown).toContain('>Copy a link for your administrator<');
});

test('the guide prints the same steps', () => {
  const readme = readFileSync('docs/guide.md', 'utf8').replace(/\s+/g, ' ');
  for (const step of [...GOOGLE_STEPS, ...MICROSOFT_STEPS]) expect(readme).toContain(step);
});

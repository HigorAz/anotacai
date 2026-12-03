import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { orUnpacked } from './unpacked.ts';

// The sign-in to Google from a click to the meetings in the popover, in the test build (`npm run dist:e2e`).
// Google is a server of this test on 127.0.0.1: its sign-in page, its token endpoint and its calendar. In place
// of the browser the test build fetches the sign-in address, and this server sends that request on to the app's
// own page on this computer, as Google sends the browser. Nothing here reaches Google.
//
// Two people have an account at this Google, so that two accounts are connected side by side.
//
// Not here: that a sign-in outlives a restart (the test build keeps its secrets in memory; the unit tests hold
// it), and the sign-in to Microsoft, which the test build does not have (unit tests with the real MSAL).
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};

type Hook = { anotacaiTray?: { emit(event: string): void } };

// Mid-morning, so the meeting of the test is today.
const NOW = new Date(2026, 10, 24, 10, 0, 0);
const MIN = 60_000;

const base64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

function bodyOf(request: IncomingMessage): Promise<URLSearchParams> {
  return new Promise((resolve) => {
    let text = '';
    request.on('data', (chunk) => {
      text += chunk;
    });
    request.on('end', () => resolve(new URLSearchParams(text)));
  });
}

type Person = 'bia' | 'caio';
const PEOPLE: Record<Person, { sub: string; email: string; name: string }> = {
  bia: { sub: 'sub-bia', email: 'bia@example.com', name: 'Bia Lima' },
  caio: { sub: 'sub-caio', email: 'caio@example.net', name: 'Caio Reis' },
};

/** Google, as far as the app meets it, with two people who each have an account. */
async function fakeGoogle() {
  const seen = {
    auth: [] as URLSearchParams[],
    token: [] as URLSearchParams[],
    revoked: [] as string[],
    events: [] as { authorization: string | undefined; query: URLSearchParams }[],
  };
  const state = {
    /** Who picks their account on the sign-in page next. */
    next: 'bia' as Person,
    count: 0,
    codes: new Map<string, Person>(),
    refresh: new Map<string, Person>(),
    access: new Map<string, Person>(),
    withdrawn: new Set<Person>(),
  };
  const meeting = (id: string, summary: string, minutes: number, self: Person) => {
    const start = new Date(NOW.getTime() + minutes * MIN);
    return {
      id,
      iCalUID: `${id}@google.com`,
      status: 'confirmed',
      summary,
      start: { dateTime: start.toISOString() },
      end: { dateTime: new Date(start.getTime() + 30 * MIN).toISOString() },
      organizer: { email: 'ana@example.com', displayName: 'Ana Souza' },
      attendees: [
        { email: 'ana@example.com', displayName: 'Ana Souza', organizer: true, responseStatus: 'accepted' },
        { email: PEOPLE[self].email, displayName: PEOPLE[self].name, self: true, responseStatus: 'accepted' },
      ],
      eventType: 'default',
    };
  };
  // Both are invited to the planning; each has one meeting the other does not.
  const items = (who: Person) => [
    meeting('abc123', 'Planning with Google', 20, who),
    who === 'bia' ? meeting('bia1', 'Bia alone', 80, who) : meeting('caio1', 'Caio alone', 140, who),
  ];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const json = (status: number, body: object) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (url.pathname === '/auth') {
      seen.auth.push(url.searchParams);
      const code = `code-${++state.count}`;
      state.codes.set(code, state.next);
      const back = new URL(url.searchParams.get('redirect_uri') ?? '');
      back.pathname = '/';
      back.search = new URLSearchParams({ code, state: url.searchParams.get('state') ?? '' }).toString();
      response.writeHead(302, { location: back.href });
      return response.end();
    }
    if (url.pathname === '/token') {
      const form = await bodyOf(request);
      seen.token.push(form);
      const first = form.get('grant_type') === 'authorization_code';
      const who = first
        ? state.codes.get(form.get('code') ?? '')
        : state.refresh.get(form.get('refresh_token') ?? '');
      if (!who || (!first && state.withdrawn.has(who)))
        return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      const access = `access-${++state.count}`;
      state.access.set(access, who);
      const refresh = `refresh-${state.count}`;
      if (first) state.refresh.set(refresh, who);
      const { sub, email } = PEOPLE[who];
      return json(200, {
        access_token: access,
        expires_in: 3600,
        token_type: 'Bearer',
        ...(first && {
          refresh_token: refresh,
          id_token: `${base64({ alg: 'RS256' })}.${base64({ sub, email })}.x`,
        }),
      });
    }
    if (url.pathname === '/revoke') {
      seen.revoked.push((await bodyOf(request)).get('token') ?? '');
      return json(200, {});
    }
    if (url.pathname === '/calendar/v3/calendars/primary/events') {
      const authorization = request.headers.authorization;
      seen.events.push({ authorization, query: url.searchParams });
      const who = state.access.get(authorization?.replace(/^Bearer /, '') ?? '');
      if (!who) return json(401, { error: { code: 401, message: 'Invalid Credentials' } });
      return json(200, { items: items(who) });
    }
    return json(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    seen,
    /** Who signs in at the next click. */
    next(who: Person) {
      state.next = who;
    },
    /** Whose refresh token it is. */
    owner: (refresh: string) => state.refresh.get(refresh),
    /** Someone took the access away in their Google account: every token given to them so far is refused. */
    withdraw(who: Person) {
      for (const [access, whose] of state.access) if (whose === who) state.access.delete(access);
      state.withdrawn.add(who);
    },
    /** A new sign-in is allowed again. */
    allow(who: Person) {
      state.withdrawn.delete(who);
    },
    close: () => server.close(),
  };
}

async function launch(origin: string) {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-google-'));
  const file = join(dir, 'events.json');
  writeFileSync(file, '[]');
  // A meetings folder of the test's own: nothing is written to the owner's notes.
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ meetingsFolder: dir, dailyFolder: dir }));
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: file,
    ANOTACAI_E2E_NOW: NOW.toISOString(),
    ANOTACAI_E2E_GOOGLE: origin,
  };
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  if (process.env.ANOTACAI_E2E_UNPACKED !== '1')
    expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
  return _electron.launch({ ...orUnpacked(executablePath), env: env as Record<string, string> });
}

async function pageOf(app: ElectronApplication, kind: string): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(() => {
      found = app.windows().find((p) => p.url().endsWith(`/${kind}/index.html`));
      return found !== undefined;
    })
    .toBe(true);
  return found as Page;
}

/** A click on the icon, while the popover is hidden, until it shows (as windows.spec.ts does). */
async function clickTray(app: ElectronApplication): Promise<Page> {
  await expect.poll(() => app.evaluate(() => Boolean((globalThis as Hook).anotacaiTray))).toBe(true);
  const visible = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some(
        (w) => w.webContents.getURL().endsWith('/popover/index.html') && w.isVisible(),
      ),
    );
  await expect
    .poll(
      async () => {
        if (!(await visible())) await app.evaluate(() => (globalThis as Hook).anotacaiTray?.emit('click'));
        return visible();
      },
      { intervals: [400], timeout: 5000 },
    )
    .toBe(true);
  return pageOf(app, 'popover');
}

test('two Google accounts side by side: each is connected, read, signed in to again and disconnected on its own', async () => {
  const google = await fakeGoogle();
  const app = await launch(google.origin);
  try {
    const popover = await clickTray(app);
    await expect(popover.getByText('Planning with Google')).toHaveCount(0);
    await popover.getByRole('button', { name: 'Settings' }).click();
    const settings = await pageOf(app, 'settings');
    await settings.getByRole('button', { name: 'Calendars' }).click();
    const rows = settings.locator('li.account');
    const row = (address: string) => settings.locator('li.account', { hasText: address });

    // One click, and the sign-in runs: the browser's part is played by the fetch of the test build.
    const connect = settings.getByRole('button', { name: 'Connect Google Calendar', exact: true });
    await expect(connect).toBeVisible();
    await expect(settings.getByText('Use your own registration')).toHaveCount(2);
    await connect.click();
    await expect(row('bia@example.com')).toBeVisible();
    await expect(connect).toHaveCount(0);

    // What Google was asked: a proof with the code, the three scopes, and the calendar with the token it gave.
    const [auth] = google.seen.auth;
    expect(auth?.get('scope')).toBe('openid email https://www.googleapis.com/auth/calendar.events.readonly');
    expect(auth?.get('code_challenge_method')).toBe('S256');
    expect(auth?.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(auth?.has('login_hint')).toBe(false);
    expect(google.seen.token[0]?.get('grant_type')).toBe('authorization_code');
    expect(google.seen.token[0]?.get('code_verifier')?.length).toBeGreaterThanOrEqual(43);
    await expect.poll(() => google.seen.events.at(-1)?.authorization).toMatch(/^Bearer access-\d+$/);
    expect(google.seen.events[0]?.query.get('singleEvents')).toBe('true');
    const first = await clickTray(app);
    await expect(first.getByText('Bia alone')).toBeVisible();

    // A second account beside the first: the first is not asked anything.
    google.next('caio');
    await settings.getByRole('button', { name: 'Add another Google account' }).click();
    await expect(row('caio@example.net')).toBeVisible();
    await expect(rows).toHaveCount(2);
    await expect(row('bia@example.com').getByText('Connected.')).toBeVisible();
    await expect(row('caio@example.net').getByText('Connected.')).toBeVisible();

    // The meetings of both are in the popover, and the one both are invited to shows once.
    const both = await clickTray(app);
    await expect(both.getByText('Caio alone')).toBeVisible();
    await expect(both.getByText('Bia alone')).toBeVisible();
    await expect(both.getByText('Planning with Google')).toHaveCount(1);

    // The same account signed in a second time is renewed, not added.
    google.next('bia');
    const tokens = google.seen.token.length;
    await settings.getByRole('button', { name: 'Add another Google account' }).click();
    await expect.poll(() => google.seen.token.length).toBeGreaterThan(tokens);
    await settings.getByRole('button', { name: 'Refresh now' }).click();
    await expect(rows).toHaveCount(2);
    await expect(row('bia@example.com').getByText('Connected.')).toBeVisible();

    // Caio takes the access away at Google: only his account says so, and offers the sign-in again.
    google.withdraw('caio');
    await settings.getByRole('button', { name: 'Refresh now' }).click();
    const again = settings.getByRole('button', { name: 'Sign in to Google again' });
    await expect(again).toHaveCount(1);
    await expect(row('caio@example.net').locator('.state')).toContainText('sign in to Google again');
    await expect(row('bia@example.com').getByText('Connected.')).toBeVisible();
    google.allow('caio');
    google.next('caio');
    await row('caio@example.net').getByRole('button', { name: 'Sign in to Google again' }).click();
    await expect(again).toHaveCount(0);
    // Google was told which account is meant.
    expect(google.seen.auth.at(-1)?.get('login_hint')).toBe('caio@example.net');
    await expect(rows).toHaveCount(2);

    // A disconnect of one ends its sign-in at Google, and only its meetings go.
    await row('caio@example.net').getByRole('button', { name: 'Disconnect' }).click();
    await expect(rows).toHaveCount(1);
    await expect.poll(() => google.seen.revoked.length).toBe(1);
    expect(google.owner(google.seen.revoked[0] ?? '')).toBe('caio');
    const one = await clickTray(app);
    await expect(one.getByText('Caio alone')).toHaveCount(0);
    await expect(one.getByText('Bia alone')).toBeVisible();
    await expect(one.getByText('Planning with Google')).toHaveCount(1);

    // The last one: Google is as it was before the first click.
    await row('bia@example.com').getByRole('button', { name: 'Disconnect' }).click();
    await expect(
      settings.getByRole('button', { name: 'Connect Google Calendar', exact: true }),
    ).toBeVisible();
    await expect.poll(() => google.seen.revoked.length).toBe(2);
    expect(google.owner(google.seen.revoked[1] ?? '')).toBe('bia');
    const after = await clickTray(app);
    await expect(after.getByText('Planning with Google')).toHaveCount(0);
  } finally {
    await app.close();
    google.close();
  }
});

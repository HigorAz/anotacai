import { request as httpRequest } from 'node:http';
import { beforeEach, expect, test, vi } from 'vitest';
import { GOOGLE_ENDPOINTS } from '../../../src/core/calendar/googleAuth.ts';
import type { SecretRead, SecretWrite, Turn } from '../../../src/core/secrets.ts';
import { createGoogleAuth } from '../../../src/main/services/googleAuth.ts';

// The real page on this computer and a browser played by the test. Nothing here reaches Google.
const electron = vi.hoisted(() => ({ openExternal: vi.fn<(url: string) => Promise<void>>() }));
vi.mock('electron', () => ({ shell: { openExternal: electron.openExternal } }));

const CLIENT = '1234-abc.apps.googleusercontent.com';
const base64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const idToken = `${base64({ alg: 'RS256' })}.${base64({ sub: 'sub-ana' })}.x`;

type Got = { status: number; headers: Record<string, unknown>; text: string };

/** A request as a browser or another program on this computer would make it. */
function ask(
  url: string,
  options: { method?: string; host?: string; body?: string; path?: string } = {},
): Promise<Got> {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port: target.port,
        path: options.path ?? target.pathname + target.search,
        method: options.method ?? 'GET',
        headers: {
          host: options.host ?? target.host,
          ...(options.body !== undefined && { 'content-type': 'application/x-www-form-urlencoded' }),
        },
      },
      (response) => {
        let text = '';
        response.on('data', (chunk) => {
          text += chunk;
        });
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, text }),
        );
      },
    );
    request.on('error', reject);
    request.end(options.body);
  });
}

function setup() {
  const held = new Map<string, string>();
  const secrets = {
    async read(name: string, seen?: (there: boolean) => void): Promise<SecretRead> {
      const text = held.get(name);
      seen?.(text !== undefined);
      return text === undefined ? { state: 'absent' } : { state: 'found', text };
    },
    async write(name: string, text: string, turn?: Turn): Promise<SecretWrite> {
      if (turn?.ready && !turn.ready()) return 'dropped';
      held.set(name, text);
      await turn?.done?.(async () => held.delete(name));
      return 'saved';
    },
    async remove(name: string, turn?: Turn): Promise<boolean> {
      if (turn?.ready && !turn.ready()) return false;
      held.delete(name);
      await turn?.done?.(async () => false);
      return true;
    },
  };
  const asked: { url: string; body: URLSearchParams }[] = [];
  const google = { answer: undefined as Response | undefined };
  const get = (async (url: unknown, init: RequestInit = {}) => {
    asked.push({ url: String(url), body: new URLSearchParams(String(init.body ?? '')) });
    if (google.answer) return google.answer;
    return Response.json({
      access_token: 'access-1',
      expires_in: 3600,
      refresh_token: 'refresh-1',
      id_token: idToken,
    });
  }) as typeof fetch;
  const changes: number[] = [];
  const auth = createGoogleAuth({
    config: { clientId: CLIENT, clientSecret: 'not-so-secret' },
    secrets,
    name: 'google-tokens',
    onAccountChange: () => void changes.push(1),
    fetch: get,
  });
  /** The address the browser was sent to, once it was. */
  const opened = async (): Promise<URL> => {
    await expect.poll(() => electron.openExternal.mock.calls.length).toBeGreaterThan(0);
    return new URL(electron.openExternal.mock.calls.at(-1)?.[0] ?? '');
  };
  /** Where Google sends the browser back to, with what it brings. */
  const back = (url: URL, brought: Record<string, string>) =>
    `${url.searchParams.get('redirect_uri')}/?${new URLSearchParams({
      state: url.searchParams.get('state') ?? '',
      ...brought,
    })}`;
  return { auth, held, asked, google, changes, opened, back };
}

beforeEach(() => {
  electron.openExternal.mockReset();
  electron.openExternal.mockResolvedValue();
});

test('a sign-in through the page on this computer gives a token and is saved encrypted', async () => {
  const s = setup();
  const result = s.auth.signIn();
  const url = await s.opened();
  expect(url.origin + url.pathname).toBe(GOOGLE_ENDPOINTS.auth);
  expect(url.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  const page = await ask(s.back(url, { code: 'code-1' }));
  expect(page.status).toBe(200);
  expect(page.text).toContain('You can close this page and go back to Anotaçaí.');
  expect(await result).toEqual({ state: 'signed-in', remembered: true });
  expect(await s.auth.getToken()).toBe('access-1');
  expect(s.asked.map((a) => a.url)).toEqual([GOOGLE_ENDPOINTS.token]);
  expect(s.asked[0]?.body.get('code')).toBe('code-1');
  expect([...s.held.keys()]).toEqual(['google-tokens']);
  expect(s.changes).toHaveLength(1);
});

test('the page says nothing of what it was given, is not kept by the browser, and loads nothing', async () => {
  const s = setup();
  const result = s.auth.signIn();
  const url = await s.opened();
  const page = await ask(s.back(url, { code: 'segredo-zulu' }));
  await result;
  expect(page.text).not.toMatch(/segredo-zulu|state|code/);
  expect(page.headers['cache-control']).toBe('no-store');
  expect(page.headers['content-security-policy']).toBe("default-src 'none'");
  expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
  expect(page.headers['referrer-policy']).toBe('no-referrer');
});

test('the page is gone once it has its answer', async () => {
  const s = setup();
  const result = s.auth.signIn();
  const url = await s.opened();
  await ask(s.back(url, { code: 'code-1' }));
  await result;
  await expect(ask(s.back(url, { code: 'code-2' }))).rejects.toThrow();
  expect(s.asked).toHaveLength(1);
});

test('what is not the answer does not end the wait: another path, another host name, a request with nothing', async () => {
  const s = setup();
  const result = s.auth.signIn();
  const url = await s.opened();
  const redirect = url.searchParams.get('redirect_uri') ?? '';
  expect((await ask(redirect, { path: '/favicon.ico' })).status).toBe(404);
  // A page of another site that points a name of its own at this computer.
  expect((await ask(s.back(url, { code: 'theirs' }), { host: 'evil.example.com' })).status).toBe(400);
  expect((await ask(redirect, { path: '/' })).status).toBe(400);
  expect((await ask(redirect, { method: 'PUT', path: '/?code=x&state=y' })).status).toBe(405);
  await ask(s.back(url, { code: 'code-1' }));
  expect(await result).toEqual({ state: 'signed-in', remembered: true });
  expect(s.asked[0]?.body.get('code')).toBe('code-1');
});

test('a refusal in the browser shows that the sign-in did not finish', async () => {
  const s = setup();
  const result = s.auth.signIn();
  const url = await s.opened();
  const page = await ask(s.back(url, { error: 'access_denied' }));
  expect(page.text).toContain('The sign-in did not finish. You can close this page.');
  expect((await result).state).toBe('cancelled');
  expect(s.asked).toHaveLength(0);
});

test('a sign-out while the browser is open ends the wait and closes the page', async () => {
  const s = setup();
  const result = s.auth.signIn();
  const url = await s.opened();
  await s.auth.signOut();
  expect((await result).state).toBe('cancelled');
  await expect
    .poll(() =>
      ask(s.back(url, { code: 'late' })).then(
        () => 'open',
        () => 'closed',
      ),
    )
    .toBe('closed');
  expect(s.asked).toHaveLength(0);
});

test('a second click while the page waits opens the same address again', async () => {
  const s = setup();
  const first = s.auth.signIn();
  const url = await s.opened();
  void s.auth.signIn();
  await expect.poll(() => electron.openExternal.mock.calls.length).toBe(2);
  expect(electron.openExternal.mock.calls[1]?.[0]).toBe(url.href);
  await ask(s.back(url, { code: 'code-1' }));
  expect((await first).state).toBe('signed-in');
});

test('an answer of Google that is a redirect or not JSON is a network problem, and its words are not shown', async () => {
  for (const answer of [
    new Response(null, { status: 302, headers: { location: 'https://example.com/' } }),
    new Response('<html>segredo-zulu</html>', { status: 200 }),
  ]) {
    electron.openExternal.mockClear();
    const s = setup();
    s.google.answer = answer;
    const result = s.auth.signIn();
    const url = await s.opened();
    await ask(s.back(url, { code: 'code-1' }));
    const got = await result;
    expect(got.state).toBe('network');
    expect(JSON.stringify(got)).not.toContain('segredo-zulu');
    expect(s.held.size).toBe(0);
  }
});

test('an error of the token endpoint is told by its code', async () => {
  const s = setup();
  s.google.answer = Response.json(
    { error: 'invalid_client', error_description: 'segredo-zulu' },
    { status: 401 },
  );
  const result = s.auth.signIn();
  const url = await s.opened();
  await ask(s.back(url, { code: 'code-1' }));
  const got = await result;
  expect(got).toMatchObject({ state: 'settings' });
  expect(JSON.stringify(got)).not.toContain('segredo-zulu');
});

test('a sign-out tells Google, at its revocation address only', async () => {
  const s = setup();
  const result = s.auth.signIn();
  await ask(s.back(await s.opened(), { code: 'code-1' }));
  await result;
  await s.auth.signOut();
  expect(s.asked.map((a) => a.url)).toEqual([GOOGLE_ENDPOINTS.token, GOOGLE_ENDPOINTS.revoke]);
  expect(s.asked[1]?.body.get('token')).toBe('refresh-1');
  expect(s.held.size).toBe(0);
});

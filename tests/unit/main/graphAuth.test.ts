import type { INetworkModule, NetworkResponse } from '@azure/msal-node';
import { beforeEach, expect, test, vi } from 'vitest';
import { type GraphConfig, SignInError } from '../../../src/core/calendar/graphAuth.ts';
import type { SecretRead, SecretWrite, Turn } from '../../../src/core/secrets.ts';
import { createGraphAuth } from '../../../src/main/services/graphAuth.ts';

// Real MSAL, its real listening page on this computer, and no network: nothing here reaches Microsoft.
const electron = vi.hoisted(() => ({ openExternal: vi.fn<(url: string) => Promise<void>>() }));
vi.mock('electron', () => ({ shell: { openExternal: electron.openExternal } }));

const CLIENT = '00000000-1111-2222-3333-444444444444';
const TENANT = '99999999-1111-2222-3333-444444444444';
const CONFIG: GraphConfig = {
  clientId: CLIENT,
  authority: 'https://login.microsoftonline.com/organizations',
};
const BASE = 'https://login.microsoftonline.com/organizations/oauth2/v2.0';

const base64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);

function idToken(user: string): string {
  const claims = {
    aud: CLIENT,
    iss: `https://login.microsoftonline.com/${TENANT}/v2.0`,
    iat: now(),
    exp: now() + 3600,
    oid: user,
    sub: user,
    tid: TENANT,
    preferred_username: `${user}@example.com`,
  };
  return `${base64({ alg: 'none' })}.${base64(claims)}.x`;
}

type Post = { url: string; body: URLSearchParams };

function setup(config: GraphConfig = CONFIG, saved?: string) {
  const posts: Post[] = [];
  const file = { text: saved };
  const answer = {
    user: 'ana',
    expires: 3600,
    error: undefined as string | undefined,
    more: {} as object,
    token: {} as object, // in place of what the answer holds
    status: 200,
    authorize: `${BASE}/authorize`,
  };
  const reply = <T>(body: object, status = 200) => ({ headers: {}, body: body as T, status });
  const network: INetworkModule = {
    async sendGetRequestAsync<T>(url: string): Promise<NetworkResponse<T>> {
      if (url.includes('/discovery/instance'))
        return reply({ tenant_discovery_endpoint: `${BASE}/.well-known/openid-configuration`, metadata: [] });
      if (!url.includes('/.well-known/openid-configuration')) throw new Error(`asked for ${url}`);
      return reply({
        authorization_endpoint: answer.authorize,
        token_endpoint: `${BASE}/token`,
        issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
        jwks_uri: `${BASE}/keys`,
      });
    },
    async sendPostRequestAsync<T>(url: string, options?: { body?: string }): Promise<NetworkResponse<T>> {
      posts.push({ url, body: new URLSearchParams(options?.body) });
      if (answer.error)
        return reply(
          { error: answer.error, error_description: 'segredo-zulu', ...answer.more },
          answer.status,
        );
      return reply({
        token_type: 'Bearer',
        scope: 'Calendars.Read openid profile',
        expires_in: answer.expires,
        access_token: `access ${answer.user} ${posts.length}`,
        refresh_token: `refresh ${answer.user}`,
        id_token: idToken(answer.user),
        client_info: base64({ uid: answer.user, utid: TENANT }),
        ...answer.token,
      });
    },
  };
  const changed = vi.fn();
  const saving = { ok: true, waits: false, held: undefined as Promise<void> | undefined };
  const removing = { ok: true };
  const options = {
    config,
    name: 'graph-tokens',
    network,
    onAccountChange: changed,
    secrets: {
      read: async (_: string, seen?: (there: boolean) => void): Promise<SecretRead> => {
        seen?.(file.text !== undefined);
        return file.text === undefined ? { state: 'absent' } : { state: 'found', text: file.text };
      },
      write: async (_: string, text: string, turn?: Turn): Promise<SecretWrite> => {
        if (!saving.ok) return 'failed';
        if (turn?.ready?.() === false) return 'dropped';
        saving.waits = saving.held !== undefined;
        await saving.held;
        file.text = text;
        await turn?.done?.(async () => {
          file.text = undefined;
          return true;
        });
        return 'saved';
      },
      remove: async (_: string, turn?: Turn) => {
        if (!removing.ok || turn?.ready?.() === false) return false;
        file.text = undefined;
        await turn?.done?.(async () => true);
        return true;
      },
    },
  };
  const another = () => createGraphAuth(options);
  const auth = another();
  return { auth, another, posts, file, answer, changed, saving, removing };
}

/** The owner finishes in the browser, which sends the form to the page on this computer. */
async function finish(url: string, over: Record<string, string> = {}): Promise<Response> {
  const asked = new URL(url).searchParams;
  const port = new URL(asked.get('redirect_uri') ?? '').port;
  const form = { code: 'a-code', state: asked.get('state') ?? '', ...over };
  return fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body: new URLSearchParams(form) });
}

const opened = () => electron.openExternal.mock.calls.map(([url]) => new URL(url));

beforeEach(() => {
  electron.openExternal.mockReset();
  electron.openExternal.mockImplementation(async (url) => {
    await finish(url);
  });
});

test('signs in with MSAL in the system browser, asking only to read calendars', async () => {
  const { auth, posts, file, changed } = setup();
  expect(await auth.signIn()).toEqual({ state: 'signed-in', remembered: true });
  const [url] = opened();
  expect(url?.origin).toBe('https://login.microsoftonline.com');
  expect(url?.pathname).toBe('/organizations/oauth2/v2.0/authorize');
  expect(url?.searchParams.get('client_id')).toBe(CLIENT);
  expect(url?.searchParams.get('scope')?.split(' ').sort()).toEqual([
    'Calendars.Read',
    'offline_access',
    'openid',
    'profile',
  ]);
  expect(url?.searchParams.get('code_challenge_method')).toBe('S256');
  expect(url?.searchParams.get('prompt')).toBe('select_account');
  expect(url?.searchParams.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+$/);
  expect(posts.map((p) => [p.url.split('?')[0], p.body.get('grant_type')])).toEqual([
    [`${BASE}/token`, 'authorization_code'],
  ]);
  expect(posts[0]?.body.has('client_secret')).toBe(false);
  expect(await auth.getToken()).toBe('access ana 1');
  expect(posts).toHaveLength(1);
  expect(file.text).toContain('refresh ana');
  expect(changed).toHaveBeenCalledTimes(1);
});

test('a saved sign-in is used by the next start, and refreshed without the browser', async () => {
  const first = setup();
  first.answer.expires = 0;
  await first.auth.signIn();
  electron.openExternal.mockClear();
  const next = setup(CONFIG, first.file.text);
  expect(await next.auth.getToken()).toBe('access ana 1');
  expect(next.posts.map((p) => p.body.get('grant_type'))).toEqual(['refresh_token']);
  expect(next.file.text).toContain('access ana 1');
  expect(electron.openExternal).not.toHaveBeenCalled();
});

const errorOf = async (work: Promise<unknown>): Promise<SignInError> => {
  const error = await work.then(() => undefined).catch((e) => e);
  expect(error).toBeInstanceOf(SignInError);
  expect(`${error.message} ${error.stack} ${JSON.stringify(error)}`).not.toMatch(
    /segredo-zulu|ana@example|access ana|refresh ana|00000000-1111/,
  );
  return error;
};

// The answers are written by hand from the documentation of Microsoft.
test.each([
  ['interaction_required', {}, 'sign in to Microsoft again'],
  ['invalid_grant', {}, 'sign in to Microsoft again'],
  ['consent_required', {}, 'an administrator of your organization has to approve Anotaçaí'],
  [
    'invalid_grant',
    { error_codes: [53003], suberror: 'message_only', error_description: 'AADSTS53003: segredo-zulu' },
    'the rules of your organization do not allow this sign-in (53003)',
  ],
  [
    'interaction_required',
    { error_codes: [50076], error_description: 'AADSTS50076: segredo-zulu' },
    'sign in to Microsoft again (50076)',
  ],
  ['invalid_grant', { error_codes: [700082] }, 'sign in to Microsoft again (700082)'],
])('a refresh that Microsoft refuses is told, and opens nothing: %s %j', async (error, more, text) => {
  const { auth, answer } = setup();
  answer.expires = 0;
  await auth.signIn();
  electron.openExternal.mockClear();
  Object.assign(answer, { error, more, status: 400 });
  const refused = await errorOf(auth.getToken());
  expect(refused).toMatchObject({ message: text, state: 'needs-auth' });
  expect(electron.openExternal).not.toHaveBeenCalled();
});

test('a token that Graph refused is refreshed though it has not expired', async () => {
  const { auth, posts } = setup();
  await auth.signIn();
  expect(await auth.getToken()).toBe('access ana 1');
  expect(await auth.getToken(true)).toBe('access ana 2');
  expect(posts.map((p) => p.body.get('grant_type'))).toEqual(['authorization_code', 'refresh_token']);
  expect(await auth.getToken()).toBe('access ana 2');
});

test('a refresh that cannot be made now is an error', async () => {
  const { auth, answer } = setup();
  answer.expires = 0;
  await auth.signIn();
  Object.assign(answer, { error: 'temporarily_unavailable', status: 503 });
  expect(await errorOf(auth.getToken())).toMatchObject({ kind: 'network', state: 'error' });
});

test('signing in as another person leaves nothing of the first', async () => {
  const { auth, answer, file } = setup();
  await auth.signIn();
  answer.user = 'bia';
  await auth.signIn();
  expect(await auth.getToken()).toMatch(/^access bia/);
  expect(file.text).toContain('refresh bia');
  expect(file.text).not.toContain('refresh ana');
});

test.each<[string, object]>([
  ['an account', { id_token: undefined, client_info: undefined }],
  ['a token', { access_token: undefined }],
  ['a token that is one', { access_token: '' }],
  [
    'anything',
    { access_token: undefined, refresh_token: undefined, id_token: undefined, client_info: undefined },
  ],
])('an answer without %s is no sign-in, and the first person stays signed in', async (_, token) => {
  const { auth, answer, file, changed } = setup();
  await auth.signIn();
  const before = file.text;
  answer.user = 'bia';
  answer.token = token;
  expect(await auth.signIn()).toEqual({ state: 'unknown', text: 'the sign-in failed' });
  expect(file.text).toBe(before);
  expect(changed).toHaveBeenCalledTimes(1);
  expect(await auth.getToken()).toBe('access ana 1');
});

test('close while a sign-in is saved removes only what it wrote over another person', async () => {
  for (const [user, kept] of [
    ['ana', true],
    ['bia', false],
  ] as const) {
    const { auth, answer, file, saving } = setup();
    await auth.signIn();
    answer.user = user;
    let release = () => {};
    saving.held = new Promise((resolve) => {
      release = resolve;
    });
    const result = auth.signIn();
    await vi.waitFor(() => expect(saving.waits).toBe(true));
    auth.close();
    release();
    expect((await result).state).toBe('cancelled');
    await vi.waitFor(() => expect(file.text !== undefined).toBe(kept));
  }
});

test('a saved file that was read is known to be there', async () => {
  const first = setup();
  await first.auth.signIn();
  const next = setup(CONFIG, first.file.text);
  await next.auth.getToken();
  next.removing.ok = false;
  expect(await next.auth.signOut()).toEqual({
    deleted: false,
    warning: 'an earlier sign-in is still saved and may come back when Anotaçaí restarts',
  });
});

test('what is known of the saved file outlives a change of settings', async () => {
  const first = setup();
  await first.auth.signIn();
  first.answer.user = 'bia';
  first.saving.ok = false;
  first.removing.ok = false;
  expect(await first.auth.signIn()).toMatchObject({ remembered: false, warning: expect.any(String) });
  first.auth.close();
  const next = first.another();
  expect(await next.getToken()).toBeUndefined();
  expect(await next.signOut()).toEqual({
    deleted: false,
    warning: 'an earlier sign-in is still saved and may come back when Anotaçaí restarts',
  });
  first.removing.ok = true;
  expect(await next.signOut()).toEqual({ deleted: true });
  expect(await next.signIn()).not.toHaveProperty('warning'); // not saved, and nothing is left
});

test('sign-out leaves no token', async () => {
  const { auth, file } = setup();
  await auth.signIn();
  expect(await auth.signOut()).toEqual({ deleted: true });
  expect(file.text).toBeUndefined();
  expect(await auth.getToken()).toBeUndefined();
});

test('a refusal in the browser is told, and the first person stays signed in', async () => {
  const { auth } = setup();
  await auth.signIn();
  electron.openExternal.mockImplementation(async (url) => {
    await finish(url, { code: '', error: 'access_denied', error_description: 'segredo-zulu' });
  });
  expect(await auth.signIn()).toEqual({ state: 'cancelled', text: 'the sign-in was cancelled' });
  expect(await auth.getToken()).toBe('access ana 1');
});

test.each([
  ['AADSTS65004: segredo-zulu', 'cancelled', 'the sign-in was cancelled (65004)'],
  [
    'AADSTS90094: segredo-zulu',
    'admin',
    'an administrator of your organization has to approve Anotaçaí (90094)',
  ],
  [
    'AADSTS53003: segredo-zulu',
    'blocked',
    'the rules of your organization do not allow this sign-in (53003)',
  ],
])('why the browser brought nothing is told: %s', async (error_description, state, text) => {
  const { auth } = setup();
  electron.openExternal.mockImplementation(async (url) => {
    await finish(url, { code: '', error: 'access_denied', error_description });
  });
  expect(await auth.signIn()).toEqual({ state, text });
});

test('the page in the browser sends the owner back', async () => {
  const { auth } = setup();
  let text = '';
  electron.openExternal.mockImplementation(async (url) => {
    text = await (await finish(url)).text();
  });
  await auth.signIn();
  expect(text).toContain('You can close this page and go back to Anotaçaí.');
});

test('a save that fails keeps the file of the same person, and not that of another', async () => {
  for (const [user, kept] of [
    ['ana', true],
    ['bia', false],
  ] as const) {
    const first = setup();
    await first.auth.signIn();
    const next = setup(CONFIG, first.file.text);
    next.answer.user = user;
    next.saving.ok = false;
    expect(await next.auth.signIn()).toMatchObject({ state: 'signed-in', remembered: false });
    expect(next.file.text).toBe(kept ? first.file.text : undefined);
  }
});

test('without another network every request of MSAL has its limits', async () => {
  const asked: RequestInit[] = [];
  const real = fetch;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (String(url).startsWith('http://127.0.0.1')) return real(url, init);
    asked.push(init);
    return Response.json({ error: 'invalid_grant', error_codes: [53003] }, { status: 400 });
  });
  const auth = createGraphAuth({
    config: CONFIG,
    name: 'graph-tokens',
    onAccountChange: () => {},
    secrets: {
      read: async () => ({ state: 'absent' }),
      write: async () => 'saved',
      remove: async () => true,
    },
  });
  electron.openExternal.mockImplementation(async (url) => {
    const asked = new URL(url).searchParams;
    const form = { code: 'a-code', state: asked.get('state') ?? '' };
    const { port } = new URL(asked.get('redirect_uri') ?? '');
    await real(`http://127.0.0.1:${port}/`, { method: 'POST', body: new URLSearchParams(form) });
  });
  expect((await auth.signIn()).state).toBe('blocked');
  vi.unstubAllGlobals();
  expect(asked.map((i) => [i.method, i.redirect])).toEqual([['POST', 'error']]);
});

test('the page in the browser shows nothing that came with the request', async () => {
  const { auth } = setup();
  let text = '';
  electron.openExternal.mockImplementation(async (url) => {
    const response = await finish(url, {
      code: '',
      error: 'segredo-zulu',
      error_description: 'segredo-zulu',
    });
    text = await response.text();
  });
  expect(await auth.signIn()).toEqual({ state: 'unknown', text: 'the sign-in failed' });
  expect(text).toContain('The sign-in did not finish');
  expect(text).not.toContain('segredo-zulu');
});

test.each([
  '',
  'x',
  '"x"',
  '7',
  'null',
  '[]',
  '{"Account":7}',
  '{"Account":{"a":null}}',
  '{"RefreshToken":{"a":7}}',
])('a saved sign-in that is broken only asks for a new one: %j', async (saved) => {
  const { auth, file } = setup(CONFIG, saved);
  expect(await auth.getToken()).toBeUndefined();
  expect(await auth.signIn()).toEqual({ state: 'signed-in', remembered: true });
  expect(await auth.getToken()).toBe('access ana 1');
  expect(file.text).toContain('refresh ana');
});

test('an answer with another state is not taken', async () => {
  const { auth, posts } = setup();
  let status = 0;
  electron.openExternal.mockImplementation(async (url) => {
    status = (await finish(url, { state: 'another' })).status;
    await finish(url, { code: '', error: 'access_denied' });
  });
  expect((await auth.signIn()).state).toBe('cancelled');
  expect(status).toBe(400);
  expect(posts).toEqual([]);
});

test('a sign-in left alone can be ended, and the page on this computer closes', async () => {
  const { auth } = setup();
  electron.openExternal.mockImplementation(async () => {});
  const result = auth.signIn();
  await vi.waitFor(() => expect(opened()).toHaveLength(1));
  const url = opened()[0]?.href ?? '';
  await auth.signOut();
  expect((await result).state).toBe('cancelled');
  const { port } = new URL(new URL(url).searchParams.get('redirect_uri') ?? '');
  await vi.waitFor(() => expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow());
});

test('the sign-in page must be the one of Microsoft', async () => {
  const { auth, file, answer } = setup({ ...CONFIG, authority: 'https://login.example.com/organizations' });
  answer.authorize = 'https://login.example.com/authorize';
  expect((await auth.signIn()).state).not.toBe('signed-in');
  expect(electron.openExternal).not.toHaveBeenCalled();
  expect(file.text).toBeUndefined();
});

test('nothing is written to the console', async () => {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
  const { auth, answer } = setup();
  answer.expires = 0;
  await auth.signIn();
  Object.assign(answer, { error: 'invalid_grant', status: 400 });
  await auth.getToken().catch(() => {});
  for (const spy of spies) {
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  }
});

import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import {
  GOOGLE_ENDPOINTS,
  GOOGLE_SCOPES,
  GoogleAuth,
  GoogleAuthError,
  type GoogleNet,
  googleAccountsIn,
  googleCancelAnswer,
  googleClient,
  googleIdentity,
  googleProblem,
  googleSignInUrl,
  type Listener,
} from '../../../../src/core/calendar/googleAuth.ts';
import { SignInFailure, type TokenStore } from '../../../../src/core/calendar/signIn.ts';

const CLIENT_ID = '1234-abc.apps.googleusercontent.com';
const REDIRECT = 'http://127.0.0.1:49152';

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
/** An id token as Google gives it, with a signature nobody reads. */
const idToken = (sub: string, email?: unknown) =>
  `${b64({ alg: 'RS256' })}.${b64({ sub, iss: 'https://accounts.google.com', ...(email !== undefined && { email }) })}.sig`;

/** A saved sign-in in memory, with the turns of `SecretStore`. */
function memoryStore(text?: string) {
  const file = { text, removed: 0 };
  const store: TokenStore = {
    async read(seen) {
      seen?.(file.text !== undefined);
      return file.text === undefined ? { state: 'absent' } : { state: 'found', text: file.text };
    },
    async write(next, turn) {
      if (turn?.ready && !turn.ready()) return 'dropped';
      const before = file.text;
      file.text = next;
      await turn?.done?.(async () => {
        file.text = before;
        return true;
      });
      return 'saved';
    },
    async remove(turn) {
      if (turn?.ready && !turn.ready()) return false;
      file.text = undefined;
      file.removed++;
      await turn?.done?.(async () => false);
      return true;
    },
  };
  return { file, store };
}

type Form = Record<string, string>;
type TokenAnswer = { status: number; body: Record<string, unknown> };

/** Google as the app meets it: the token endpoint, the browser and the page on this computer. */
function world(options: { secret?: string; saved?: string; hint?: string } = {}) {
  const { file, store } = memoryStore(options.saved);
  const posts: { url: string; form: Form }[] = [];
  const opened: string[] = [];
  const listeners: { closed: boolean }[] = [];
  const clock = { now: 1_000_000 };
  const google = {
    sub: 'sub-ana',
    /** The address in the id token, as the `email` scope gives it. */
    email: undefined as unknown,
    refresh: 'refresh-1' as string | undefined,
    idToken: true,
    access: 0,
    /** What the token endpoint says next, instead of a token. */
    next: undefined as TokenAnswer | undefined,
    /** What the browser brings back: the default is a code with the state it was sent. */
    browser: (url: URL): Form => ({ code: 'code-1', state: url.searchParams.get('state') ?? '' }),
    revoked: [] as string[],
    revokeFails: false,
  };
  const net: GoogleNet = {
    async post(url, form) {
      posts.push({ url, form });
      if (url === GOOGLE_ENDPOINTS.revoke) {
        if (google.revokeFails) throw new GoogleAuthError('network');
        google.revoked.push(form.token ?? '');
        return { status: 200, body: {} };
      }
      if (google.next) {
        const answer = google.next;
        google.next = undefined;
        return answer;
      }
      const first = form.grant_type === 'authorization_code';
      return {
        status: 200,
        body: {
          access_token: `access-${++google.access}`,
          expires_in: 3600,
          ...(first && google.refresh !== undefined && { refresh_token: google.refresh }),
          ...(first && google.idToken && { id_token: idToken(google.sub, google.email) }),
        },
      };
    },
  };
  const changes: number[] = [];
  const create = () =>
    new GoogleAuth({
      config: { clientId: CLIENT_ID, ...(options.secret !== undefined && { clientSecret: options.secret }) },
      net,
      async listen(): Promise<Listener> {
        const state = { closed: false };
        listeners.push(state);
        let answer: (form: URLSearchParams) => void = () => {};
        const answered = new Promise<URLSearchParams>((resolve) => {
          answer = resolve;
        });
        pending.answer = answer;
        return {
          redirectUri: REDIRECT,
          answer: answered,
          close() {
            state.closed = true;
          },
        };
      },
      now: () => clock.now,
      hint: options.hint,
      store,
      async open(url) {
        opened.push(url);
        if (pending.auto) pending.answer(new URLSearchParams(google.browser(new URL(url))));
      },
      async post() {},
      onAccountChange: () => void changes.push(1),
    });
  const pending = { auto: true, answer: (_form: URLSearchParams) => {} };
  return { auth: create(), create, file, posts, opened, listeners, clock, google, changes, pending };
}

const tokenPosts = (w: ReturnType<typeof world>) => w.posts.filter((p) => p.url === GOOGLE_ENDPOINTS.token);

test('the browser is sent to Google with the client, the page on this computer, the scopes and a challenge', async () => {
  const w = world();
  await w.auth.signIn();
  const url = new URL(w.opened[0] ?? '');
  expect(url.origin + url.pathname).toBe(GOOGLE_ENDPOINTS.auth);
  const q = url.searchParams;
  expect(q.get('client_id')).toBe(CLIENT_ID);
  expect(q.get('redirect_uri')).toBe(REDIRECT);
  expect(q.get('response_type')).toBe('code');
  expect(q.get('scope')).toBe(GOOGLE_SCOPES.join(' '));
  expect(GOOGLE_SCOPES).toEqual([
    'openid',
    'email',
    'https://www.googleapis.com/auth/calendar.events.readonly',
  ]);
  // Nobody is meant: Google's page offers every account.
  expect(q.has('login_hint')).toBe(false);
  expect(q.get('access_type')).toBe('offline');
  expect(q.get('code_challenge_method')).toBe('S256');
  expect(q.get('state')?.length).toBeGreaterThanOrEqual(20);
  // The verifier sent with the code is the one the challenge was made of.
  const verifier = tokenPosts(w)[0]?.form.code_verifier ?? '';
  expect(verifier.length).toBeGreaterThanOrEqual(43);
  expect(createHash('sha256').update(verifier).digest('base64url')).toBe(q.get('code_challenge'));
});

test('the address Google gives is saved with the sign-in, and is how the account is shown', async () => {
  const w = world();
  w.google.email = 'ana@example.com';
  await w.auth.signIn();
  expect(googleIdentity(w.file.text ?? '')).toEqual({ key: 'sub-ana', name: 'ana@example.com' });
  // It stays through a refresh, which brings no id token.
  w.clock.now += 2 * 3600_000;
  await w.auth.getToken();
  expect(googleIdentity(w.file.text ?? '')).toEqual({ key: 'sub-ana', name: 'ana@example.com' });
});

test.each([[undefined], [7], ['no address'], ['a b@example.com'], [`${'x'.repeat(70)}@example.com`]])(
  'an address that is none (%o) is not kept, and the account is known all the same',
  async (email) => {
    const w = world();
    w.google.email = email;
    expect(await w.auth.signIn()).toEqual({ state: 'signed-in', remembered: true });
    expect(googleIdentity(w.file.text ?? '')).toEqual({ key: 'sub-ana' });
  },
);

test('a sign-in saved before the address was asked for has an account and no name; no sign-in has neither', () => {
  expect(googleIdentity(JSON.stringify({ v: 1, account: 'sub-1', refresh: 'r' }))).toEqual({ key: 'sub-1' });
  expect(googleIdentity('{}')).toBeUndefined();
  expect(googleIdentity('not json')).toBeUndefined();
});

test('a sign-in again tells Google which account is meant', async () => {
  const w = world({ hint: 'bia@example.org' });
  await w.auth.signIn();
  expect(new URL(w.opened[0] ?? '').searchParams.get('login_hint')).toBe('bia@example.org');
});

test('a sign-in changes the code for tokens, gives one, and saves the account', async () => {
  const w = world({ secret: 'not-so-secret' });
  expect(await w.auth.signIn()).toEqual({ state: 'signed-in', remembered: true });
  expect(tokenPosts(w)[0]?.form).toMatchObject({
    grant_type: 'authorization_code',
    code: 'code-1',
    client_id: CLIENT_ID,
    client_secret: 'not-so-secret',
    redirect_uri: REDIRECT,
  });
  expect(await w.auth.getToken()).toBe('access-1');
  expect(googleAccountsIn(w.file.text ?? '')).toEqual(new Set(['sub-ana']));
  expect(w.listeners.every((l) => l.closed)).toBe(true);
  expect(w.changes).toHaveLength(1);
});

test('a client without a secret sends none', async () => {
  const w = world();
  await w.auth.signIn();
  expect(tokenPosts(w)[0]?.form).not.toHaveProperty('client_secret');
});

test('every sign-in has a state and a verifier of its own', async () => {
  const w = world();
  await w.auth.signIn();
  await w.auth.signIn();
  const states = w.opened.map((u) => new URL(u).searchParams.get('state'));
  const verifiers = tokenPosts(w).map((p) => p.form.code_verifier);
  expect(new Set(states).size).toBe(2);
  expect(new Set(verifiers).size).toBe(2);
});

test('an answer with another state is no sign-in, and its code is never sent', async () => {
  const w = world();
  w.google.browser = () => ({ code: 'code-of-someone-else', state: 'guessed' });
  const result = await w.auth.signIn();
  expect(result.state).toBe('unknown');
  expect(tokenPosts(w)).toHaveLength(0);
  expect(w.file.text).toBeUndefined();
  expect(w.listeners[0]?.closed).toBe(true);
});

test('the owner saying no in the browser is a cancelled sign-in', async () => {
  const w = world();
  w.google.browser = (url) => ({ error: 'access_denied', state: url.searchParams.get('state') ?? '' });
  expect((await w.auth.signIn()).state).toBe('cancelled');
  expect(tokenPosts(w)).toHaveLength(0);
  expect(w.listeners[0]?.closed).toBe(true);
});

test('an organization that does not allow the app is told as that', async () => {
  const w = world();
  w.google.browser = (url) => ({
    error: 'admin_policy_enforced',
    state: url.searchParams.get('state') ?? '',
  });
  const result = await w.auth.signIn();
  expect(result).toMatchObject({ state: 'admin' });
  expect('text' in result && result.text).toMatch(/administrator/);
});

test.each([
  ['no refresh token', { refresh: undefined }],
  ['no id token', { idToken: false }],
])('an answer with %s is no sign-in and nothing is saved', async (_name, change) => {
  const w = world();
  Object.assign(w.google, change);
  expect((await w.auth.signIn()).state).toBe('unknown');
  expect(w.file.text).toBeUndefined();
  expect(await w.auth.getToken()).toBeUndefined();
});

test('a token that is still good is given again without asking Google', async () => {
  const w = world();
  await w.auth.signIn();
  w.clock.now += 30 * 60_000;
  expect(await w.auth.getToken()).toBe('access-1');
  expect(tokenPosts(w)).toHaveLength(1);
});

test('a token near its end is refreshed, and the refresh token that was not given again is kept', async () => {
  const w = world({ secret: 's' });
  await w.auth.signIn();
  w.clock.now += 3600_000 - 30_000;
  expect(await w.auth.getToken()).toBe('access-2');
  expect(tokenPosts(w)[1]?.form).toEqual({
    grant_type: 'refresh_token',
    refresh_token: 'refresh-1',
    client_id: CLIENT_ID,
    client_secret: 's',
  });
  w.clock.now += 3600_000;
  expect(await w.auth.getToken()).toBe('access-3');
  expect(tokenPosts(w)[2]?.form.refresh_token).toBe('refresh-1');
});

test('a token that the calendar refused is not given again', async () => {
  const w = world();
  await w.auth.signIn();
  expect(await w.auth.getToken(true)).toBe('access-2');
});

test('two questions at once make one refresh', async () => {
  const w = world();
  await w.auth.signIn();
  w.clock.now += 2 * 3600_000;
  const [a, b] = await Promise.all([w.auth.getToken(), w.auth.getToken()]);
  expect([a, b]).toEqual(['access-2', 'access-2']);
  expect(tokenPosts(w)).toHaveLength(2);
});

test('after a restart the saved sign-in gives a token, with no browser', async () => {
  const w = world();
  await w.auth.signIn();
  const again = w.create();
  w.clock.now += 2 * 3600_000;
  expect(await again.getToken()).toBe('access-2');
  expect(w.opened).toHaveLength(1);
});

test('the saved sign-in holds no access token that outlives a restart check and names no person', async () => {
  const w = world();
  w.google.sub = '1093847';
  await w.auth.signIn();
  const saved = JSON.parse(w.file.text ?? '{}');
  expect(Object.keys(saved).sort()).toEqual(['access', 'account', 'expires', 'refresh', 'v']);
  expect(saved.account).toBe('1093847');
});

test('consent that was taken back asks the owner to sign in again', async () => {
  const w = world();
  await w.auth.signIn();
  w.clock.now += 2 * 3600_000;
  w.google.next = {
    status: 400,
    body: { error: 'invalid_grant', error_description: 'ana@example.com revoked' },
  };
  const error = await w.auth.getToken().catch((e: unknown) => e);
  expect(error).toBeInstanceOf(SignInFailure);
  expect(error).toMatchObject({ kind: 'sign-in', state: 'needs-auth', message: 'sign in to Google again' });
});

test('no account, no token and no question to Google', async () => {
  const w = world();
  expect(await w.auth.getToken()).toBeUndefined();
  expect(w.posts).toHaveLength(0);
});

test('a sign-out asks Google to revoke the refresh token and deletes what is saved', async () => {
  const w = world();
  await w.auth.signIn();
  expect(await w.auth.signOut()).toEqual({ deleted: true });
  expect(w.google.revoked).toEqual(['refresh-1']);
  expect(w.file.text).toBeUndefined();
  expect(await w.auth.getToken()).toBeUndefined();
});

test('a revocation that fails does not keep the sign-in', async () => {
  const w = world();
  await w.auth.signIn();
  w.google.revokeFails = true;
  expect(await w.auth.signOut()).toEqual({ deleted: true });
  expect(w.file.text).toBeUndefined();
});

test('a sign-out with nothing saved asks Google nothing', async () => {
  const w = world();
  await w.auth.signOut();
  expect(w.posts).toHaveLength(0);
});

test('only the sign-in page of Google is opened', () => {
  expect(googleSignInUrl('https://accounts.google.com/o/oauth2/v2/auth?x=1')).toBe(
    'https://accounts.google.com/o/oauth2/v2/auth?x=1',
  );
  for (const bad of [
    'http://accounts.google.com/o/oauth2/v2/auth',
    'https://accounts.google.com.example.com/o/oauth2/v2/auth',
    'https://user@accounts.google.com/o/oauth2/v2/auth',
    'https://example.com/',
    'file:///c:/windows',
    'not an address',
  ])
    expect(googleSignInUrl(bad)).toBeUndefined();
});

test.each([
  ['access_denied', 'cancelled'],
  ['admin_policy_enforced', 'admin'],
  ['org_internal', 'admin'],
  ['disallowed_useragent', 'blocked'],
  ['policy_enforced', 'blocked'],
  ['invalid_grant', 'sign-in'],
  ['invalid_client', 'settings'],
  ['unauthorized_client', 'settings'],
  ['redirect_uri_mismatch', 'settings'],
  ['deleted_client', 'settings'],
  ['invalid_scope', 'settings'],
  ['network', 'network'],
  ['server_error', 'network'],
  ['temporarily_unavailable', 'network'],
  ['state', 'unknown'],
  ['something_new', 'unknown'],
] as const)('the error %s of Google is told as %s', (code, kind) => {
  expect(googleProblem(new GoogleAuthError(code))).toEqual({ kind });
});

test('an error that is not of the sign-in is unknown, and its words are never taken', () => {
  expect(googleProblem(new Error('ana@example.com'))).toEqual({ kind: 'unknown' });
  expect(googleProblem(undefined)).toEqual({ kind: 'unknown' });
  expect(new GoogleAuthError('invalid_grant').message).toBe('invalid_grant');
  // A code that is not a plain word may be anything Google or a proxy wrote.
  expect(new GoogleAuthError('ana@example.com said no').code).toBe('unknown');
});

test('the accounts of a saved text', () => {
  expect(googleAccountsIn(JSON.stringify({ v: 1, account: 'sub-1', refresh: 'r' }))).toEqual(
    new Set(['sub-1']),
  );
  for (const none of ['', 'not json', '{}', '{"account":""}', '{"account":7}', 'null', '[]'])
    expect(googleAccountsIn(none)).toEqual(new Set());
});

test('a waiting page on this computer can be told that the sign-in was cancelled', () => {
  const url = `${GOOGLE_ENDPOINTS.auth}?redirect_uri=${encodeURIComponent(REDIRECT)}&state=abc`;
  expect(googleCancelAnswer(url)).toEqual({ url: `${REDIRECT}/`, body: 'error=access_denied&state=abc' });
  expect(
    googleCancelAnswer(`${GOOGLE_ENDPOINTS.auth}?redirect_uri=https%3A%2F%2Fexample.com&state=abc`),
  ).toBeUndefined();
  expect(
    googleCancelAnswer(`${GOOGLE_ENDPOINTS.auth}?redirect_uri=${encodeURIComponent(REDIRECT)}`),
  ).toBeUndefined();
});

test('a sign-in that is ended while the browser is open closes the page on this computer', async () => {
  const w = world();
  w.pending.auto = false;
  const result = w.auth.signIn();
  await expect.poll(() => w.opened.length).toBe(1);
  // What `SignIn` posts to the page comes back to the client as the browser's answer.
  const cancel = googleCancelAnswer(w.opened[0] ?? '');
  w.pending.answer(new URLSearchParams(cancel?.body));
  expect((await result).state).toBe('cancelled');
  expect(w.listeners[0]?.closed).toBe(true);
});

test('the client alone: a refresh that Google answers oddly is an error of the sign-in, not a token', async () => {
  const { store } = memoryStore();
  const net: GoogleNet = { post: async () => ({ status: 200, body: { access_token: 7 } }) };
  let text = JSON.stringify({ v: 1, account: 'a', refresh: 'r', access: 'old', expires: 0 });
  const client = googleClient(
    {
      config: { clientId: CLIENT_ID },
      net,
      listen: async () => Promise.reject(new Error('unused')),
      now: () => 10,
    },
    {
      beforeCacheAccess: async ({ tokenCache }) => tokenCache.deserialize(text),
      afterCacheAccess: async ({ tokenCache }) => {
        text = tokenCache.serialize();
      },
    },
  );
  await expect(client.silent(false)).rejects.toMatchObject({ code: 'invalid_answer' });
  expect(store).toBeDefined();
});

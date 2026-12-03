import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import {
  type AuthClient,
  GRAPH_SCOPES,
  GraphAuth,
  type GraphAuthOptions,
  type GraphConfig,
  type GraphSettings,
  graphConfig,
  type SignedIn,
  SignInError,
  type SignInKind,
  type SignInResult,
  signInProblem,
  signInUrl,
  type TokenCacheContext,
  type TokenCachePlugin,
  type TokenStore,
} from '../../../../src/core/calendar/graphAuth.ts';
import { type SecretRead, SecretStore, type SecretWrite } from '../../../../src/core/secrets.ts';

const CLIENT = '00000000-1111-2222-3333-444444444444';
// Words that no path of a stack trace holds.
const PRIVATE = /ana@example\.com|segredo-zulu|00000000-1111/;
const AUTH_URL =
  'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?client_id=x&redirect_uri=http%3A%2F%2Flocalhost%3A49152&state=s%2F1';

const msal = (errorCode: string, over: object = {}) =>
  Object.assign(new Error(`${errorCode}: ana@example.com segredo-zulu`), {
    errorCode,
    subError: '',
    ...over,
  });

afterEach(() => {
  vi.useRealTimers();
});

// ---- Settings ----

test('asks for nothing but reading calendars', () => {
  expect(GRAPH_SCOPES).toEqual(['Calendars.Read']);
});

test.each<[GraphSettings, GraphConfig | 'off' | 'invalid']>([
  [{}, 'off'],
  [{ clientId: ' ' }, 'off'],
  [{ clientId: CLIENT }, { clientId: CLIENT, authority: 'https://login.microsoftonline.com/organizations' }],
  [
    { clientId: ` ${CLIENT} `, tenant: ' ' },
    { clientId: CLIENT, authority: 'https://login.microsoftonline.com/organizations' },
  ],
  [
    { clientId: CLIENT, tenant: 'common' },
    { clientId: CLIENT, authority: 'https://login.microsoftonline.com/common' },
  ],
  [
    { clientId: CLIENT, tenant: 'realcompany.example.com' },
    { clientId: CLIENT, authority: 'https://login.microsoftonline.com/realcompany.example.com' },
  ],
  [
    { clientId: CLIENT, tenant: CLIENT },
    { clientId: CLIENT, authority: `https://login.microsoftonline.com/${CLIENT}` },
  ],
  [{ clientId: 'x' }, 'invalid'],
  [{ clientId: `${CLIENT}0` }, 'invalid'],
  ...[
    '..',
    'a/b',
    'a?b',
    'a#b',
    'a b',
    'a@b',
    '@example.com',
    'a\\b',
    'organizations/..',
    'a%2fb',
    'single',
    '.a.b',
  ].map((tenant): [GraphSettings, 'invalid'] => [{ clientId: CLIENT, tenant }, 'invalid']),
])('reads the client id and the tenant of the settings: %j', (settings, config) => {
  expect(graphConfig(settings)).toEqual(config);
});

// ---- The address that is opened ----

test('opens the sign-in page of Microsoft', () => {
  expect(signInUrl(AUTH_URL)).toBe(AUTH_URL);
});

test.each([
  'http://login.microsoftonline.com/x',
  'https://login.microsoftonline.com.example.com/x',
  'https://example.com/login.microsoftonline.com',
  'https://login.microsoftonline.com@example.com/',
  'https://ana@login.microsoftonline.com/',
  'https://:p@login.microsoftonline.com/',
  'https://login.microsoftonline.com:8443/',
  'https://login.microsoftonline.us/',
  'https://sub.login.microsoftonline.com/',
  'javascript:alert(1)//login.microsoftonline.com',
  'file:///login.microsoftonline.com',
  'ms-settings:https://login.microsoftonline.com',
  '//login.microsoftonline.com/',
  '',
])('never opens %j', (url) => {
  expect(signInUrl(url)).toBeUndefined();
});

test('what is opened is the address as it was checked', () => {
  expect(signInUrl('https://LOGIN.microsoftonline.com\\@example.com/')).toBe(
    'https://login.microsoftonline.com/@example.com/',
  );
});

// ---- What an error of MSAL means ----

test.each([
  ['interaction_required', 'sign-in'],
  ['login_required', 'sign-in'],
  ['bad_token', 'sign-in'],
  ['no_tokens_found', 'sign-in'],
  ['refresh_token_expired', 'sign-in'],
  ['invalid_grant', 'sign-in'],
  ['no_account_found', 'sign-in'],
  ['no_account_in_silent_request', 'sign-in'],
  ['consent_required', 'admin'],
  ['access_denied', 'cancelled'],
  ['user_canceled', 'cancelled'],
  ['network_error', 'network'],
  ['no_network_connectivity', 'network'],
  ['endpoints_resolution_error', 'network'],
  ['openid_config_error', 'network'],
  ['temporarily_unavailable', 'network'],
  ['server_error', 'network'],
  ['request_cannot_be_made', 'network'],
  ['unauthorized_client', 'settings'],
  ['invalid_client', 'settings'],
  ['invalid_request', 'settings'],
  ['invalid_scope', 'settings'],
  ['invalid_resource', 'settings'],
  ['no_auth_code_in_response', 'unknown'],
  ['', 'unknown'],
  ['constructor', 'unknown'],
])('MSAL %s means %s', (code, problem) => {
  expect(signInProblem(msal(code))).toEqual({ kind: problem });
});

test.each<[string, unknown, string]>([
  ['the class of MSAL', msal('x', { name: 'InteractionRequiredAuthError' }), 'sign-in'],
  ['consent in the sub error', msal('invalid_grant', { subError: 'consent_required' }), 'admin'],
  ['a network error by name', msal('x', { name: 'NetworkError' }), 'network'],
  ['HTTP 500', msal('x', { status: 500 }), 'network'],
  ['HTTP 429', msal('x', { status: 429 }), 'network'],
  ['HTTP 400', msal('x', { status: 400 }), 'unknown'],
  ['not an MSAL error', new Error('x'), 'unknown'],
  ['undefined', undefined, 'unknown'],
  ['a text', 'interaction_required', 'unknown'],
])('%s', (_, error, problem) => {
  expect(signInProblem(error)).toEqual({ kind: problem });
});

// Which of them Microsoft really sends is not known: no answer was ever seen.
test.each([
  ['access_denied', 65004, 'cancelled'],
  ['access_denied', 90094, 'admin'],
  ['access_denied', 90095, 'admin'],
  ['access_denied', 50105, 'admin'],
  ['access_denied', 53003, 'blocked'],
  ['access_denied', 50002, 'blocked'],
  ['access_denied', 500021, 'blocked'],
  ['access_denied', 500022, 'blocked'],
  ['access_denied', 530035, 'blocked'],
  ['invalid_grant', 135011, 'blocked'],
  ['invalid_grant', 90099, 'admin'],
  ['interaction_required', 53000, 'blocked'],
  ['invalid_grant', 53003, 'blocked'],
  ['invalid_request', 50020, 'account'],
  ['interaction_required', 16000, 'account'],
  ['invalid_grant', 50057, 'account'],
  ['unauthorized_client', 700016, 'settings'],
  ['invalid_request', 90002, 'settings'],
  ['invalid_client', 7000218, 'settings'],
  ['invalid_grant', 700082, 'sign-in'],
  ['invalid_grant', 50173, 'sign-in'],
  ['interaction_required', 50076, 'sign-in'],
  ['consent_required', 65001, 'sign-in'], // with the page for consent
  ['server_error', 90033, 'network'],
  ['unauthorized_client', 7000112, 'admin'],
  ['access_denied', 1234567, 'unknown'], // not the owner, for all we know
  ['interaction_required', 1234567, 'sign-in'],
  ['x', 1234567, 'unknown'],
])('MSAL %s with the number %i means %s', (code, number, kind) => {
  const said = `${number} - ana@example.com`;
  const problem = { kind, number: String(number) };
  // As the token address answers, and as the browser brings it.
  expect(signInProblem(msal(code, { errorNo: number, errorMessage: 'AADSTS65004: x' }))).toEqual(problem);
  expect(signInProblem(msal(code, { errorNo: String(number) }))).toEqual(problem);
  expect(signInProblem(msal(code, { errorMessage: `AADSTS${number}: ${said}` }))).toEqual(problem);
});

test.each(['', 'segredo-zulu', '123', '123456789', '53003 x', {}, null, Number.NaN, -53003, 5.5])(
  'what is not a number of Microsoft is not shown: %j',
  (errorNo) => {
    const error = msal('access_denied', { errorNo, errorMessage: 'XAADSTS53003 AADSTS12: segredo-zulu' });
    expect(signInProblem(error)).toEqual({ kind: 'cancelled' });
  },
);

test('every kind has one sentence of its own, with the number behind it', () => {
  const kinds = [
    'cancelled',
    'admin',
    'blocked',
    'account',
    'settings',
    'sign-in',
    'network',
    'locked',
    'unknown',
  ] as const;
  const sentences = kinds.map((kind) => new SignInError({ kind }).message);
  expect(new Set(sentences).size).toBe(kinds.length);
  expect(new SignInError({ kind: 'blocked', number: '53003' }).message).toBe(
    'the rules of your organization do not allow this sign-in (53003)',
  );
  expect(new SignInError({ kind: 'locked' }).message).toMatch(/Keychain.*restart Anotaçaí/);
});

test('only what the owner can settle by signing in asks for it', () => {
  const state = (kind: SignInKind) => new SignInError({ kind }).state;
  for (const kind of ['sign-in', 'admin', 'blocked', 'account'] as const)
    expect(state(kind)).toBe('needs-auth');
  for (const kind of ['cancelled', 'settings', 'network', 'locked', 'unknown'] as const)
    expect(state(kind)).toBe('error');
});

// ---- Sign-in, tokens, sign-out ----

/** The cache of MSAL as text. */
const cacheOf = (account: string) =>
  JSON.stringify({ Account: account === '' ? {} : { [account]: { home_account_id: account } } });

/** A saved file, and clients that behave like MSAL: one cache in memory, read and written by the plugin. */
function setup(saved?: string, store?: TokenStore) {
  const file = {
    text: saved,
    write: 'saved' as SecretWrite,
    read: undefined as SecretRead | undefined,
    locked: false,
    writes: 0,
    reads: 0,
    held: undefined as Promise<void> | undefined,
    heldRename: undefined as Promise<void> | undefined,
    heldRead: undefined as Promise<void> | undefined,
    heldRemove: undefined as Promise<void> | undefined,
    results: [] as SecretWrite[], // of the next writes
    after: undefined as (() => void) | undefined, // in the turn, when a write has landed
    rejects: undefined as 'read' | 'write' | undefined,
    removeError: undefined as Error | undefined,
  };
  const log: string[] = []; // what was asked for, in that order
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const result = last.then(work, work); // as `SecretStore` does it
    last = result;
    return result;
  };
  const opened: string[] = [];
  const posted: { url: string; body: string }[] = [];
  const clients: FakeClient[] = [];
  let changes = 0;
  const listener = {
    error: undefined as Error | undefined,
    call: undefined as (() => void) | undefined,
    rejects: false,
  };

  class FakeClient implements AuthClient {
    memory = '';
    changed = false;
    plugin: TokenCachePlugin;
    silentAnswer: () => Promise<string | undefined> = async () => this.memory && `token of ${this.memory}`;
    url = AUTH_URL;
    openError: unknown;
    end: { resolve(): void; reject(e: unknown): void } = { resolve() {}, reject() {} };
    constructor(plugin: TokenCachePlugin) {
      this.plugin = plugin;
      clients.push(this);
    }
    get context(): TokenCacheContext {
      return {
        cacheHasChanged: this.changed,
        tokenCache: {
          serialize: () => cacheOf(this.memory),
          deserialize: (text) => {
            this.memory = Object.keys(JSON.parse(text).Account ?? fail())[0] ?? '';
          },
        },
      };
    }
    async access(change?: string): Promise<void> {
      this.changed = false;
      await this.plugin.beforeCacheAccess(this.context);
      if (change !== undefined) this.memory = change;
      this.changed = change !== undefined;
      await this.plugin.afterCacheAccess(this.context);
    }
    forced: boolean[] = [];
    async silent(forceRefresh: boolean): Promise<string | undefined> {
      this.forced.push(forceRefresh);
      this.memory = ''; // MSAL empties its memory and takes what the plugin gives
      await this.access();
      return (await this.silentAnswer()) || undefined;
    }
    cached = 'ana@example.com';
    brought: SignedIn = { account: 'ana@example.com', token: 'x' };
    async interactive(open: (url: string) => Promise<void>): Promise<SignedIn> {
      const answered = new Promise<void>((resolve, reject) => {
        this.end = { resolve, reject };
      });
      answered.catch(() => {});
      await Promise.resolve(); // MSAL asks for the addresses of the tenant first
      await open(this.url);
      await answered;
      await this.access(this.cached);
      return this.brought;
    }
  }
  const fail = () => {
    throw new Error('segredo-zulu');
  };
  const options: GraphAuthOptions = {
    createClient: (plugin) => new FakeClient(plugin),
    store: {
      // As `SecretStore` does it: what waits for the Keychain is outside of the turns.
      read: async (seen) => {
        file.reads++;
        const there = await inTurn(async () => {
          seen?.(file.text !== undefined);
          return file.text;
        });
        await file.heldRead;
        if (file.rejects === 'read') throw new Error('segredo-zulu');
        if (file.read) return file.read;
        return there === undefined ? { state: 'absent' } : { state: 'found', text: there };
      },
      write: async (text, turn) => {
        file.writes++;
        log.push('write');
        await file.held;
        if (file.rejects === 'write') throw new Error('segredo-zulu');
        const result = file.results.shift() ?? file.write;
        if (result !== 'saved') return result;
        return inTurn(async () => {
          if (turn?.ready?.() === false) return 'dropped';
          log.push('rename');
          await file.heldRename;
          file.text = text;
          await turn?.done?.(async () => {
            if (!file.locked) file.text = undefined;
            return !file.locked;
          });
          file.after?.();
          return 'saved';
        });
      },
      remove: (turn) => {
        log.push('remove');
        return inTurn(async () => {
          await file.heldRemove;
          if (file.removeError) throw file.removeError;
          if (turn?.ready?.() === false || file.locked) return false;
          file.text = undefined;
          await turn?.done?.(async () => true);
          return true;
        });
      },
    },
    open: async (url) => {
      opened.push(url);
      const error = clients.at(-1)?.openError;
      if (error) throw error;
    },
    post: async (url, body) => {
      posted.push({ url, body });
    },
    onAccountChange: () => {
      changes++;
      log.push('told');
      listener.call?.();
      if (listener.error) throw listener.error;
      return listener.rejects ? Promise.reject(new Error('segredo-zulu')) : undefined;
    },
  };
  if (store) options.store = store;
  const another = () => new GraphAuth(options);
  let auth = another();
  const use = (other: GraphAuth) => {
    auth = other;
  };
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 1000 && !done(); i++) await Promise.resolve();
    expect(done()).toBe(true);
  };
  const client = () => clients.at(-1) as FakeClient;
  /** Clicks sign in, and the owner finishes in the browser. */
  const signIn = async () => {
    const n = opened.length;
    const result = auth.signIn();
    await until(() => opened.length > n);
    client().end.resolve();
    return result;
  };
  return {
    auth,
    use,
    another,
    file,
    log,
    listener,
    opened,
    posted,
    clients,
    client,
    signIn,
    until,
    changes: () => changes,
  };
}

const UNTOLD = 'it could not be told whether an earlier sign-in is still saved';
const WARNING = 'an earlier sign-in is still saved and may come back when Anotaçaí restarts';
const saved = cacheOf('bia@example.com');
const texts = (r: SignInResult) => ('text' in r ? r.text : '');

test('a background token never opens the browser, whatever happens', async () => {
  for (const code of ['interaction_required', 'consent_required', 'login_required', 'network_error', 'x']) {
    const t = setup(saved);
    t.client().silentAnswer = async () => {
      throw msal(code);
    };
    await t.auth.getToken().catch(() => {});
    expect(t.opened).toEqual([]);
  }
});

test.each([
  ['interaction_required', 'sign-in'],
  ['consent_required', 'admin'],
  ['invalid_grant', 'sign-in'],
  ['no_tokens_found', 'sign-in'],
  ['bad_token', 'sign-in'],
])('a poll is told when the owner has to act, and nothing private: %s', async (code, kind) => {
  const t = setup(saved);
  t.client().silentAnswer = async () => {
    throw msal(code);
  };
  const error = await t.auth.getToken().catch((e) => e);
  expect(error).toBeInstanceOf(SignInError);
  expect(error).toMatchObject({ kind, state: 'needs-auth' });
  expect(`${error.message} ${error.stack} ${JSON.stringify(error)} ${error.cause}`).not.toMatch(PRIVATE);
});

test.each([
  ['network_error', 'network'],
  ['server_error', 'network'],
  ['unauthorized_client', 'settings'],
  ['x', 'unknown'],
])('a poll is told why there is no token now, and nothing private: %s', async (code, kind) => {
  const t = setup(saved);
  t.client().silentAnswer = async () => {
    throw msal(code);
  };
  const error = await t.auth.getToken().catch((e) => e);
  expect(error).toBeInstanceOf(SignInError);
  expect(error).toMatchObject({ kind, state: 'error' });
  expect(`${error.message} ${error.stack} ${JSON.stringify(error)} ${error.cause}`).not.toMatch(PRIVATE);
});

test('a refused token can be refreshed at once', async () => {
  const t = setup(saved);
  await t.auth.getToken();
  await t.auth.getToken(true);
  expect(t.client().forced).toEqual([false, true]);
});

test('uses the saved sign-in', async () => {
  const t = setup(saved);
  expect(await t.auth.getToken()).toBe('token of bia@example.com');
  expect(t.file.writes).toBe(0);
});

test('without a saved sign-in there is no token', async () => {
  const t = setup();
  expect(await t.auth.getToken()).toBeUndefined();
});

test.each(['', 'x', 'null', '[]', '7', '{}'])(
  'a saved sign-in that is broken is ignored: %j',
  async (text) => {
    const t = setup(text);
    expect(await t.auth.getToken()).toBeUndefined();
    expect(await t.signIn()).toEqual({ state: 'signed-in', remembered: true });
  },
);

test.each(['unavailable', 'unreadable'] as const)(
  'a saved sign-in that cannot be read now is kept, told and read again, once a poll: %s',
  async (state) => {
    const t = setup(saved);
    t.file.read = { state };
    for (const poll of [1, 2]) {
      const error = await t.auth.getToken().catch((e) => e);
      expect(error).toMatchObject({ kind: 'locked', state: 'error' });
      expect(t.file.reads).toBe(poll);
    }
    expect([t.opened, t.file.text, t.log]).toEqual([[], saved, []]);
    t.file.read = undefined;
    expect(await t.auth.getToken()).toBe('token of bia@example.com');
    expect(await t.auth.getToken()).toBe('token of bia@example.com');
    expect(t.file.reads).toBe(3);
  },
);

test('sign-out is the end of a sign-in that cannot be read now', async () => {
  const t = setup(saved);
  t.file.read = { state: 'unavailable' };
  await t.auth.getToken().catch(() => {});
  expect(await t.auth.signOut()).toEqual({ deleted: true });
  expect(await t.auth.getToken()).toBeUndefined();
});

test('a read that ends after the sign-out brings nothing back', async () => {
  const t = setup(saved);
  let release = () => {};
  t.file.heldRead = new Promise((resolve) => {
    release = resolve;
  });
  const asked = t.auth.getToken();
  const before = t.client();
  t.file.read = { state: 'found', text: saved };
  const out = t.auth.signOut();
  release();
  await out;
  expect(await asked).toBeUndefined();
  await before.access();
  expect(before.memory).toBe('');
});

test('signs in through the browser and remembers it', async () => {
  const t = setup();
  expect(await t.signIn()).toEqual({ state: 'signed-in', remembered: true });
  expect(t.opened).toEqual([AUTH_URL]);
  expect(t.file.text).toBe(cacheOf('ana@example.com'));
  expect(await t.auth.getToken()).toBe('token of ana@example.com');
  expect(t.changes()).toBe(1);
  // MSAL still busy with the account before.
  await t.clients[0]?.access('late');
  expect(t.file.text).toBe(cacheOf('ana@example.com'));
});

test('a refreshed token is saved', async () => {
  const t = setup(saved);
  await t.client().access('bia@example.com, refreshed');
  await t.until(() => t.file.text?.includes('refreshed') === true);
});

const NOT_SAVED = 'the sign-in could not be saved: you may have to sign in again when Anotaçaí restarts';
const notSaved = (warning?: string) => ({
  state: 'signed-in',
  remembered: false,
  text: NOT_SAVED,
  ...(warning && { warning }),
});

test.each<SecretWrite>(['unavailable', 'failed'])(
  'a sign-in that cannot be saved works until the app ends, and is told: %s',
  async (write) => {
    const t = setup(saved);
    t.file.write = write;
    expect(await t.signIn()).toEqual(notSaved());
    expect(await t.auth.getToken()).toBe('token of ana@example.com');
    expect(t.file.text).toBeUndefined(); // the account before must not come back
  },
);

test('a sign-in that cannot be saved keeps the file of the same account', async () => {
  const same = cacheOf('ana@example.com');
  const t = setup(same);
  t.file.write = 'failed';
  expect(await t.signIn()).toEqual(notSaved());
  expect(t.file.text).toBe(same);
});

test('a sign-in that cannot be saved keeps a file nobody can read now, and says so', async () => {
  const t = setup(saved);
  t.file.read = { state: 'unavailable' };
  t.file.write = 'failed';
  expect(await t.signIn()).toEqual(notSaved(WARNING));
  expect(t.file.text).toBe(saved);
});

test.each([true, false])(
  'a file of another account that cannot be removed is told, rejecting %s',
  async (rejecting) => {
    const t = setup(saved);
    t.file.write = 'failed';
    if (rejecting) t.file.removeError = new Error('segredo-zulu');
    else t.file.locked = true;
    expect(await t.signIn()).toEqual(notSaved(WARNING));
  },
);

test('a file that sign-out could not delete goes with the next sign-in that cannot be saved', async () => {
  const t = setup(saved);
  t.file.locked = true;
  expect(await t.auth.signOut()).toEqual({ deleted: false, warning: UNTOLD });
  t.file.locked = false;
  t.file.write = 'failed';
  expect(await t.signIn()).toEqual(notSaved());
  expect(t.file.text).toBeUndefined();
});

test('a file that cannot be read now stays after a refresh that cannot be saved', async () => {
  const t = setup(saved);
  t.file.write = 'failed';
  await t.auth.getToken();
  await t.client().access('bia@example.com');
  expect(t.file.text).toBe(saved);
});

test('an address that is not the sign-in page is not opened', async () => {
  const t = setup(saved);
  const result = t.auth.signIn();
  t.client().url = 'https://example.com/ana@example.com';
  expect(await result).toMatchObject({ state: 'unknown' });
  expect(t.opened).toEqual([]);
});

test('a browser that does not open is told', async () => {
  const t = setup();
  const result = t.auth.signIn();
  t.client().openError = new Error('segredo-zulu');
  expect(await result).toEqual({ state: 'unknown', text: 'the browser could not be opened' });
});

test.each([
  ['access_denied', 'cancelled'],
  ['consent_required', 'admin'],
  ['unauthorized_client', 'settings'],
  ['network_error', 'network'],
  ['interaction_required', 'sign-in'],
  ['x', 'unknown'],
])('a sign-in that ends with %s is told as %s, and the account before stays', async (code, state) => {
  const t = setup(saved);
  const result = t.auth.signIn();
  await t.until(() => t.opened.length > 0);
  t.client().end.reject(msal(code));
  const r = await result;
  expect(r.state).toBe(state);
  expect(texts(r)).not.toBe('');
  expect(JSON.stringify(r)).not.toMatch(PRIVATE);
  expect(await t.auth.getToken()).toBe('token of bia@example.com');
  expect(t.file.text).toBe(saved);
  expect(t.changes()).toBe(0);
});

test('a second click opens the same page again', async () => {
  const t = setup();
  const first = t.auth.signIn();
  await t.until(() => t.opened.length === 1);
  const second = t.auth.signIn();
  await t.until(() => t.opened.length === 2);
  t.client().end.resolve();
  expect(await first).toEqual(await second);
  expect(t.opened).toEqual([AUTH_URL, AUTH_URL]);
  expect(t.clients).toHaveLength(2);
});

test('a sign-in left alone ends after 5 minutes and closes the page that listens for it', async () => {
  vi.useFakeTimers();
  const t = setup(saved);
  const result = t.auth.signIn();
  await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
  expect(t.posted).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(await result).toMatchObject({ state: 'cancelled' });
  expect(t.posted).toEqual([{ url: 'http://127.0.0.1:49152/', body: 'error=access_denied&state=s%2F1' }]);
  expect(vi.getTimerCount()).toBe(0);
  // Finished too late: the account before stays.
  t.client().end.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(await t.auth.getToken()).toBe('token of bia@example.com');
  expect(t.file.text).toBe(saved);
});

test('a sign-in that ended leaves no timer', async () => {
  vi.useFakeTimers();
  const t = setup();
  await t.signIn();
  expect(vi.getTimerCount()).toBe(0);
});

test.each([
  ['no redirect', 'state=s'],
  ['another host', 'state=s&redirect_uri=http%3A%2F%2Fexample.com%3A8080'],
  ['https', 'state=s&redirect_uri=https%3A%2F%2Flocalhost%3A1'],
  ['no port', 'state=s&redirect_uri=http%3A%2F%2Flocalhost'],
  ['no state', 'redirect_uri=http%3A%2F%2Flocalhost%3A1'],
])('nothing is sent to what is not the page of this app: %s', async (_, query) => {
  const t = setup();
  const result = t.auth.signIn();
  t.client().url = `https://login.microsoftonline.com/x?${query}`;
  await t.until(() => t.opened.length > 0);
  await t.auth.signOut();
  expect(await result).toMatchObject({ state: 'cancelled' });
  expect(t.posted).toEqual([]);
});

test('sign-out deletes the saved sign-in and the tokens in memory', async () => {
  const t = setup();
  await t.signIn();
  const before = t.client();
  expect(await t.auth.signOut()).toEqual({ deleted: true });
  expect(t.file.text).toBeUndefined();
  expect(await t.auth.getToken()).toBeUndefined();
  expect(t.changes()).toBe(2);
  // MSAL still busy with the account that signed out.
  await before.access('ana@example.com, refreshed');
  expect(t.file.text).toBeUndefined();
  expect(await t.auth.getToken()).toBeUndefined();
});

test('sign-out that cannot delete the file is told, and still forgets the account', async () => {
  const t = setup(saved);
  await t.auth.getToken();
  t.file.locked = true;
  expect(await t.auth.signOut()).toEqual({ deleted: false, warning: WARNING });
  expect(await t.auth.getToken()).toBeUndefined();
});

test('sign-out ends a sign-in under way', async () => {
  const t = setup();
  const result = t.auth.signIn();
  await t.until(() => t.opened.length > 0);
  await t.auth.signOut();
  expect(await result).toMatchObject({ state: 'cancelled' });
  expect(t.posted).toHaveLength(1);
  t.client().end.resolve();
  expect(await t.auth.getToken()).toBeUndefined();
  expect(t.file.text).toBeUndefined();
});

test('a sign-in ended before its page is known opens nothing', async () => {
  const t = setup();
  const result = t.auth.signIn();
  await t.auth.signOut();
  expect(await result).toMatchObject({ state: 'cancelled' });
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(t.opened).toEqual([]);
});

test('a token of the account before is never given after a sign-out or another sign-in', async () => {
  const t = setup(saved);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const slow = async () => {
    await held;
    return 'token of bia@example.com';
  };
  t.client().silentAnswer = slow;
  const asked = t.auth.getToken();
  await t.signIn();
  release();
  expect(await asked).toBe('token of ana@example.com');
});

test('an error of the account before is not told after a sign-out', async () => {
  const t = setup(saved);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.client().silentAnswer = async () => {
    await held;
    throw msal('network_error');
  };
  const asked = t.auth.getToken();
  await t.auth.signOut();
  release();
  expect(await asked).toBeUndefined();
});

test('closing for other settings keeps the saved sign-in, and writes nothing more', async () => {
  const t = setup(saved);
  const result = t.auth.signIn();
  await t.until(() => t.opened.length > 0);
  t.auth.close();
  expect(await result).toMatchObject({ state: 'cancelled' });
  expect(t.file.text).toBe(saved);
  for (const c of t.clients) await c.access('late');
  expect(t.file.text).toBe(saved);
  expect(await t.auth.getToken()).toBeUndefined();
  expect(await t.auth.signIn()).toMatchObject({ state: 'cancelled' });
});

// ---- While a sign-in is being saved ----

function heldRename(t: ReturnType<typeof setup>) {
  let release = () => {};
  t.file.heldRename = new Promise((resolve) => {
    release = resolve;
  });
  return () => {
    release();
    t.file.heldRename = undefined;
  };
}

function heldSave(t: ReturnType<typeof setup>) {
  let release = () => {};
  t.file.held = new Promise((resolve) => {
    release = resolve;
  });
  return () => {
    release();
    t.file.held = undefined;
  };
}

test('the 5 minutes are those of the browser, and the saving has 30 seconds of its own', async () => {
  vi.useFakeTimers();
  const t = setup(saved);
  heldSave(t); // a Keychain that nobody answers
  const result = t.signIn();
  let done = false;
  result.then(() => {
    done = true;
  });
  await vi.advanceTimersByTimeAsync(29_999);
  expect([done, t.log]).toEqual([false, ['write']]);
  expect(await t.auth.getToken()).toBe('token of bia@example.com');
  await vi.advanceTimersByTimeAsync(1);
  // It counts, unsaved. The file of the account before goes.
  expect(await result).toEqual(notSaved());
  expect(t.log).toEqual(['write', 'told', 'remove']);
  expect(await t.auth.getToken()).toBe('token of ana@example.com');
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(t.posted).toEqual([]);
  expect(vi.getTimerCount()).toBe(0);
});

test('a write that comes back after the 30 seconds is dropped', async () => {
  vi.useFakeTimers();
  const t = setup(saved);
  const release = heldSave(t);
  const result = t.signIn();
  await vi.advanceTimersByTimeAsync(30_000);
  await result;
  release();
  await vi.advanceTimersByTimeAsync(1);
  expect(t.file.text).toBeUndefined();
  expect(t.log).not.toContain('rename');
  // What MSAL refreshes later is saved.
  await t.client().access('ana@example.com');
  await vi.advanceTimersByTimeAsync(1);
  expect(t.file.text).toBe(cacheOf('ana@example.com'));
});

test('a look at the old file that hangs is part of the 30 seconds', async () => {
  vi.useFakeTimers();
  const t = setup(saved);
  t.file.heldRead = new Promise(() => {});
  const result = t.signIn();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await result).toEqual({ state: 'signed-in', remembered: true });
});

test.each(['signOut', 'close'] as const)(
  '%s ends a sign-in that waits for the Keychain at once',
  async (end) => {
    vi.useFakeTimers();
    const t = setup(saved);
    heldSave(t);
    const result = t.signIn();
    await vi.advanceTimersByTimeAsync(1);
    t.auth[end]();
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toEqual({ state: 'cancelled', text: 'the sign-in was cancelled' });
  },
);

test('a new sign-in does not wait for one whose Keychain nobody answers', async () => {
  vi.useFakeTimers();
  const t = setup(saved);
  heldSave(t);
  t.signIn();
  await vi.advanceTimersByTimeAsync(1);
  await t.auth.signOut();
  t.file.held = undefined;
  expect(await t.signIn()).toEqual({ state: 'signed-in', remembered: true });
});

test('a poll does not wait for the Keychain longer than 10 seconds, and takes its answer when it comes', async () => {
  vi.useFakeTimers();
  const t = setup(saved);
  let release = () => {};
  t.file.heldRead = new Promise((resolve) => {
    release = resolve;
  });
  const error = t.auth.getToken().catch((e) => e);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await error).toMatchObject({ kind: 'locked', state: 'error' });
  const again = t.auth.getToken();
  release();
  expect(await again).toBe('token of bia@example.com');
  expect(t.file.reads).toBe(1); // the owner is asked once
});

test('a poll does not wait for the saving of what it refreshed', async () => {
  const t = setup(saved);
  heldSave(t);
  await t.client().access('bia@example.com');
  expect(t.log).toEqual(['write']);
});

test('a second click while a sign-in is saved opens nothing and gets the same answer', async () => {
  const t = setup();
  const release = heldSave(t);
  const first = t.signIn();
  await t.until(() => t.log.includes('write'));
  const second = t.auth.signIn();
  release();
  expect(await second).toBe(await first);
  expect(t.opened).toHaveLength(1);
  expect(t.clients).toHaveLength(2);
});

test.each(['signOut', 'close'] as const)('%s while a sign-in is saved leaves nothing of it', async (end) => {
  const t = setup(saved);
  const release = heldSave(t);
  const result = t.signIn();
  await t.until(() => t.log.includes('write'));
  const ended = t.auth[end]();
  release();
  await ended;
  expect(await result).toEqual({ state: 'cancelled', text: 'the sign-in was cancelled' });
  const left = end === 'close' ? saved : undefined;
  expect(t.file.text).toBe(left);
  expect(t.log).not.toContain('rename');
  expect(await t.auth.getToken()).toBeUndefined();
  for (const c of t.clients) await c.access('late');
  expect(t.file.text).toBe(left);
});

test('a sign-in is cancelled at once, though the saved one cannot be read yet', async () => {
  const t = setup(saved);
  vi.useFakeTimers();
  t.file.heldRead = new Promise(() => {});
  const result = t.auth.signIn();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(await result).toMatchObject({ state: 'cancelled' });
});

test.each([
  'x',
  '{}',
  JSON.stringify({ Account: { a: { home_account_id: 'a' }, b: { home_account_id: 'b' } } }),
])(
  'a file whose account cannot be told does not stop a sign-in, and is kept with a warning: %s',
  async (text) => {
    const t = setup(text);
    expect(await t.signIn()).toEqual({ state: 'signed-in', remembered: true });
    const other = setup(text);
    other.file.write = 'failed';
    expect(await other.signIn()).toEqual(notSaved(WARNING));
    expect(other.file.text).toBe(text);
  },
);

test('a listener that signs out at once gets its way', async () => {
  const t = setup(saved);
  t.listener.call = () => {
    t.listener.call = undefined;
    t.auth.signOut();
  };
  expect(await t.signIn()).toMatchObject({ state: 'cancelled' });
  for (const c of t.clients) await c.access('late');
  expect(t.file.text).toBeUndefined();
});

test('sign-out while the file of a sign-in is renamed leaves nothing of it', async () => {
  const t = setup(saved);
  const release = heldRename(t);
  const result = t.signIn();
  await t.until(() => t.log.includes('rename'));
  const out = t.auth.signOut();
  release();
  expect(await out).toEqual({ deleted: true });
  expect(await result).toMatchObject({ state: 'cancelled' });
  expect(t.file.text).toBeUndefined();
  expect(await t.auth.getToken()).toBeUndefined();
});

test('close lets go of the client, which keeps tokens in memory', async () => {
  const t = setup(saved);
  t.auth.close();
  expect(t.clients).toHaveLength(2);
});

test('an account that signed out long ago is no reason to delete', async () => {
  const t = setup(saved);
  await t.auth.signOut();
  await t.signIn();
  const file = t.file.text;
  t.file.write = 'failed';
  expect(await t.signIn()).toEqual(notSaved());
  expect(t.file.text).toBe(file);
});

test('sign-out before a finished sign-in is saved writes nothing', async () => {
  const t = setup(saved);
  let release = () => {};
  t.file.heldRead = new Promise((resolve) => {
    release = resolve;
  });
  const result = t.signIn();
  await t.until(() => t.file.reads > 0);
  const out = t.auth.signOut();
  release();
  await out;
  expect(await result).toMatchObject({ state: 'cancelled' });
  expect(t.file.writes).toBe(0);
  expect(t.changes()).toBe(1); // only the sign-out
  expect(await t.auth.getToken()).toBeUndefined();
});

test('sign-out while an old file is removed cancels the sign-in', async () => {
  const t = setup(saved);
  t.file.write = 'failed';
  const release = heldSave(t);
  const result = t.signIn();
  await t.until(() => t.log.includes('write'));
  release();
  await t.until(() => t.log.includes('remove'));
  await t.auth.signOut();
  expect(await result).toMatchObject({ state: 'cancelled' });
});

// ---- The listener ----

test('sign-out deletes first and tells then', async () => {
  const t = setup(saved);
  await t.auth.signOut();
  expect(t.log).toEqual(['remove', 'told']);
});

test('a listener that fails changes no result', async () => {
  const t = setup(saved);
  t.listener.error = new Error('segredo-zulu');
  expect(await t.signIn()).toEqual({ state: 'signed-in', remembered: true });
  expect(await t.auth.getToken()).toBe('token of ana@example.com');
  expect(await t.auth.signOut()).toEqual({ deleted: true });
  expect(t.file.text).toBeUndefined();
  t.file.locked = true;
  expect((await t.auth.signOut()).deleted).toBe(false);
});

test('a removal that rejects is a sign-out that could not delete', async () => {
  const t = setup(saved);
  t.file.removeError = new Error('segredo-zulu');
  expect(await t.auth.signOut()).toEqual({ deleted: false, warning: UNTOLD });
  expect(t.changes()).toBe(1);
});

test('signing in right after signing out starts a new sign-in', async () => {
  const t = setup(saved);
  const first = t.auth.signIn();
  await t.until(() => t.opened.length === 1);
  const out = t.auth.signOut();
  const second = t.signIn();
  expect(await out).toEqual({ deleted: true });
  expect(await first).toMatchObject({ state: 'cancelled' });
  expect(await second).toEqual({ state: 'signed-in', remembered: true });
  expect(t.opened).toHaveLength(2);
  expect(await t.auth.getToken()).toBe('token of ana@example.com');
});

test('a sign-in that ended does not end the one after it', async () => {
  const t = setup();
  const first = t.auth.signIn();
  await t.until(() => t.opened.length === 1);
  const out = t.auth.signOut();
  const second = t.auth.signIn();
  await Promise.all([first, out]);
  await t.until(() => t.opened.length === 2);
  expect(t.auth.signIn()).toBe(second);
  t.client().end.resolve();
  expect(await second).toEqual({ state: 'signed-in', remembered: true });
});

// ---- The saved file may hold another account ----

test('the warning stays until the file is gone or written, and every sign-in tries to remove it', async () => {
  const t = setup(saved);
  t.file.write = 'failed';
  t.file.locked = true;
  const removals = () => t.log.filter((l) => l === 'remove').length;
  expect(await t.signIn()).toEqual(notSaved(WARNING));
  expect(removals()).toBe(1);
  expect(await t.signIn()).toEqual(notSaved(WARNING)); // the same account again
  expect(removals()).toBe(2);
  const refused = t.auth.signIn();
  await t.until(() => t.opened.length === 3);
  t.client().end.reject(msal('access_denied'));
  expect(await refused).toEqual({ state: 'cancelled', text: 'the sign-in was cancelled', warning: WARNING });
  expect(removals()).toBe(3);
  expect(await t.auth.signOut()).toEqual({ deleted: false, warning: WARNING });
  expect(await t.signIn()).toEqual(notSaved(WARNING));
  expect(t.file.text).toBe(saved);
  t.file.locked = false;
  expect(await t.signIn()).toEqual(notSaved());
  expect(t.file.text).toBeUndefined();
  expect(await t.signIn()).toEqual(notSaved());
});

test('a sign-in that is saved ends the warning', async () => {
  const t = setup(saved);
  t.file.write = 'failed';
  t.file.locked = true;
  await t.signIn();
  t.file.write = 'saved';
  expect(await t.signIn()).toEqual({ state: 'signed-in', remembered: true });
  t.file.write = 'failed';
  expect(await t.signIn()).toEqual(notSaved());
});

test('a refresh that is saved ends the warning', async () => {
  const t = setup(saved);
  t.file.write = 'failed';
  t.file.locked = true;
  await t.signIn();
  t.file.write = 'saved';
  await t.client().access('ana@example.com');
  t.file.write = 'failed';
  expect(await t.signIn()).toEqual(notSaved());
});

test('a file nobody can read is never removed by a sign-in, and the warning stays', async () => {
  const t = setup(saved);
  t.file.read = { state: 'unavailable' };
  t.file.write = 'failed';
  for (let i = 0; i < 3; i++) expect(await t.signIn()).toEqual(notSaved(WARNING));
  expect(t.log).not.toContain('remove');
  expect(await t.auth.signOut()).toEqual({ deleted: true });
});

test('a file of another account that can be read again is removed', async () => {
  const t = setup(saved);
  t.file.read = { state: 'unavailable' };
  t.file.write = 'failed';
  expect(await t.signIn()).toEqual(notSaved(WARNING));
  t.file.read = undefined;
  expect(await t.signIn()).toEqual(notSaved());
  expect(t.file.text).toBeUndefined();
});

test('a sign-out that could not delete a file nobody can read has it removed by the next sign-in', async () => {
  const t = setup(saved);
  t.file.read = { state: 'unavailable' };
  t.file.write = 'failed';
  t.file.locked = true;
  await t.auth.signOut();
  t.file.locked = false;
  expect(await t.signIn()).toEqual(notSaved());
  expect(t.file.text).toBeUndefined();
});

test('a refresh that is saved before the removal of the other account is not removed', async () => {
  const t = setup(saved);
  t.file.locked = true;
  t.file.results = ['failed'];
  expect(await t.signIn()).toEqual(notSaved(WARNING));
  const refresh = t.client();
  const release = heldRename(t);
  await refresh.access('ana@example.com');
  await t.until(() => t.log.includes('rename'));
  // A sign-in that is refused asks for the removal again, after the refresh.
  const refused = t.auth.signIn();
  await t.until(() => t.opened.length === 2);
  t.client().end.reject(msal('access_denied'));
  await t.until(() => t.log.filter((l) => l === 'remove').length === 2);
  t.file.locked = false;
  release();
  expect(await refused).toEqual({ state: 'cancelled', text: 'the sign-in was cancelled' });
  expect(t.file.text).toBe(cacheOf('ana@example.com'));
});

test('close at the moment a sign-in has landed does not take it back', async () => {
  const t = setup(saved);
  t.file.after = () => t.auth.close();
  expect(await t.signIn()).toEqual({ state: 'signed-in', remembered: true });
  expect(t.file.text).toBe(cacheOf('ana@example.com'));
});

test('a listener that closes as a sign-in counts leaves the old file alone', async () => {
  const t = setup(saved);
  t.file.write = 'failed';
  t.listener.call = () => t.auth.close();
  expect(await t.signIn()).toEqual(notSaved(WARNING));
  expect(t.log).not.toContain('remove');
});

test.each(['signOut', 'close'] as const)(
  '%s does not let a sign-in wait long for the removal of an old file',
  async (end) => {
    vi.useFakeTimers();
    const t = setup(saved);
    t.file.write = 'failed';
    t.file.heldRemove = new Promise(() => {});
    const result = t.signIn();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.log).toContain('remove');
    t.auth[end]();
    await vi.advanceTimersByTimeAsync(end === 'close' ? 0 : 5000);
    expect((await result).state).toBe(end === 'close' ? 'signed-in' : 'cancelled');
  },
);

test('a sign-in taken back leaves nothing to warn of', async () => {
  const t = setup(saved);
  const release = heldRename(t);
  const result = t.signIn();
  await t.until(() => t.log.includes('rename'));
  t.auth.close();
  release();
  await result;
  await t.until(() => t.file.text === undefined);
  t.use(t.another());
  t.file.write = 'failed';
  expect(await t.signIn()).toEqual(notSaved());
});

test('the same with the real store, where the removal comes first', async () => {
  const held: (() => void)[] = [];
  let mode: 'go' | 'fail' | 'hold' = 'go';
  const secrets = new SecretStore({
    dir: mkdtempSync(join(tmpdir(), 'anotacai-auth-')),
    cipher: {
      available: async () => true,
      decrypt: async (data) => ({ text: data.toString(), stale: false }),
      encrypt: async (text) => {
        if (mode === 'fail') throw new Error('segredo-zulu');
        if (mode === 'hold') await new Promise<void>((resolve) => held.push(resolve));
        return Buffer.from(text);
      },
    },
  });
  await secrets.write('t', saved);
  const t = setup(undefined, {
    read: (seen) => secrets.read('t', seen),
    write: (text, turn) => secrets.write('t', text, turn),
    remove: (turn) => secrets.remove('t', turn),
  });
  mode = 'fail';
  t.listener.call = () => {
    mode = 'hold';
    t.client().access('ana@example.com'); // what MSAL refreshes as the sign-in counts
  };
  expect(await t.signIn()).toEqual(notSaved());
  expect(await secrets.read('t')).toEqual({ state: 'absent' });
  for (const go of held) go();
  const there = { state: 'found', text: cacheOf('ana@example.com') };
  await vi.waitFor(async () => expect(await secrets.read('t')).toEqual(there));
});

test('other settings do not bring the other account back', async () => {
  const t = setup(saved);
  t.file.write = 'failed';
  t.file.locked = true;
  await t.signIn();
  t.auth.close();
  const next = t.another();
  expect(await next.getToken()).toBeUndefined();
  expect(await next.signOut()).toEqual({ deleted: false, warning: WARNING });
});

test.each([undefined, { state: 'unavailable' } as const])(
  'a file that sign-out could not delete is warned of and not used, read as %j',
  async (read) => {
    const t = setup(saved);
    t.file.read = read;
    t.file.locked = true;
    await t.auth.getToken().catch(() => {});
    expect(await t.auth.signOut()).toEqual({ deleted: false, warning: WARNING });
    const result = t.auth.signIn();
    await t.until(() => t.opened.length > 0);
    t.client().end.reject(msal('access_denied'));
    expect(await result).toMatchObject({ state: 'cancelled', warning: WARNING });
    t.auth.close();
    const reads = t.file.reads;
    expect(await t.another().getToken()).toBeUndefined();
    expect(t.file.reads).toBe(reads);
  },
);

test('a saved sign-in ends what a sign-out could not delete', async () => {
  const t = setup(saved);
  t.file.locked = true;
  await t.auth.signOut();
  t.file.locked = false;
  expect(await t.signIn()).toEqual({ state: 'signed-in', remembered: true });
  const file = cacheOf('ana@example.com');
  t.file.write = 'failed';
  expect(await t.signIn()).toEqual(notSaved());
  expect(t.file.text).toBe(file);
});

test('a saved sign-in ends the warning of one that was cancelled while it was saved', async () => {
  const t = setup(saved);
  t.file.read = { state: 'unavailable' };
  const release = heldRename(t);
  const result = t.signIn();
  await t.until(() => t.log.includes('rename'));
  t.auth.close();
  release();
  expect(await result).toMatchObject({ warning: WARNING });
  t.use(t.another());
  expect(await t.signIn()).toEqual({ state: 'signed-in', remembered: true });
});

test('close leaves a file of another account alone', async () => {
  const t = setup(saved);
  t.file.write = 'failed';
  t.file.locked = true;
  await t.signIn();
  t.file.locked = false;
  const removals = t.log.length;
  const result = t.auth.signIn();
  await t.until(() => t.opened.length === 2);
  t.auth.close();
  expect(await result).toMatchObject({ state: 'cancelled', warning: WARNING });
  expect(t.log).toHaveLength(removals);
  expect(t.file.text).toBe(saved);
});

test.each(['read', 'write'] as const)('a store that rejects a %s does not end a sign-in', async (what) => {
  const t = setup(saved);
  t.file.rejects = what;
  expect(await t.signIn()).toMatchObject({ state: 'signed-in', remembered: what === 'read' });
  expect(await t.auth.getToken()).toBe('token of ana@example.com');
});

test('other settings keep the account that is saved', async () => {
  const t = setup(saved);
  await t.signIn();
  t.auth.close();
  expect(await t.another().getToken()).toBe('token of ana@example.com');
});

test('a sign-in refused because all is closed warns too', async () => {
  const t = setup(saved);
  t.file.write = 'failed';
  t.file.locked = true;
  await t.signIn();
  t.auth.close();
  expect(await t.auth.signIn()).toMatchObject({ state: 'cancelled', warning: WARNING });
});

// ---- What is no sign-in ----

test.each<[string, SignedIn, string]>([
  ['no account', { token: 'x' }, 'ana@example.com'],
  ['an empty account', { account: '', token: 'x' }, 'ana@example.com'],
  ['no token', { account: 'ana@example.com' }, 'ana@example.com'],
  ['an empty token', { account: 'ana@example.com', token: '' }, 'ana@example.com'],
  ['a blank token', { account: 'ana@example.com', token: '  ' }, 'ana@example.com'],
  ['a token with a line break', { account: 'ana@example.com', token: 'x\ny' }, 'ana@example.com'],
  ['no account in the cache', { account: 'ana@example.com', token: 'x' }, ''],
])('%s: the sign-in failed, and the account before stays as it was', async (_, brought, cached) => {
  const t = setup(saved);
  const before = t.client();
  const result = t.auth.signIn();
  Object.assign(t.client(), { brought, cached });
  await t.until(() => t.opened.length === 1);
  t.client().end.resolve();
  expect(await result).toEqual({ state: 'unknown', text: 'the sign-in failed' });
  expect([t.file.text, t.file.writes, t.changes(), t.log]).toEqual([saved, 0, 0, []]);
  expect(await t.auth.getToken()).toBe('token of bia@example.com');
  await before.access('bia@example.com'); // it still saves what it refreshes
  expect(t.file.writes).toBe(1);
});

test('tokens without an account never take the place of a saved sign-in', async () => {
  const t = setup(saved);
  await t.auth.getToken();
  await t.client().access('');
  expect([t.file.writes, t.file.text]).toEqual([0, saved]);
});

// ---- While a sign-in is being saved ----

test('polls go on with the account before until the sign-in is saved, which writes nothing more', async () => {
  const t = setup(saved);
  await t.auth.getToken();
  const before = t.client();
  const release = heldSave(t);
  const result = t.signIn();
  await t.until(() => t.log.includes('write'));
  expect(await t.auth.getToken()).toBe('token of bia@example.com');
  await before.access('bia@example.com');
  expect(t.changes()).toBe(0);
  release();
  await result;
  expect([t.file.writes, t.file.text]).toEqual([1, cacheOf('ana@example.com')]);
  expect(await t.auth.getToken()).toBe('token of ana@example.com');
});

const OVER = ['bia@example.com', 'ana@example.com', undefined, '?'];

test.each(OVER)('close while a sign-in waits for the Keychain leaves the file of %s alone', async (there) => {
  const t = setup(there && cacheOf(there));
  if (there === '?') t.file.read = { state: 'unavailable' };
  const before = t.file.text;
  const release = heldSave(t);
  const result = t.signIn();
  await t.until(() => t.log.includes('write'));
  t.auth.close();
  const next = t.another();
  t.file.read = undefined;
  release();
  expect(await result).toEqual({ state: 'cancelled', text: 'the sign-in was cancelled' });
  expect(t.file.text).toBe(before);
  expect(await next.getToken()).toBe(there && `token of ${there}`);
});

test.each<[string | undefined, string | undefined, string | undefined]>([
  ['bia@example.com', undefined, undefined],
  ['ana@example.com', 'ana@example.com', undefined],
  [undefined, undefined, undefined],
  ['?', 'ana@example.com', WARNING],
])('close while the file of %s is written over leaves %s', async (there, left, warning) => {
  const t = setup(there && cacheOf(there));
  if (there === '?') t.file.read = { state: 'unavailable' };
  const release = heldRename(t);
  const result = t.signIn();
  await t.until(() => t.log.includes('rename'));
  t.auth.close();
  const next = t.another();
  t.file.read = undefined;
  const token = next.getToken();
  release();
  await t.until(() => t.file.text !== (there && cacheOf(there)) || left === there);
  expect(await result).toMatchObject({ state: 'cancelled' });
  // What a cancelled sign-in left is not used, what was there before is.
  expect(await token).toBe(left === undefined || warning ? undefined : `token of ${left}`);
  expect(t.file.text).toBe(left && cacheOf(left));
  if (left !== undefined) return;
  t.use(next);
  t.file.write = 'failed';
  expect(await t.signIn()).toEqual(notSaved()); // nothing is left to warn of
});

// Whose file it is, is decided in the turn: what was asked for before may have changed it.
test('close while a sign-in is written over what a refresh has just saved for the same account', async () => {
  const t = setup(saved);
  t.file.results = ['failed'];
  await t.signIn(); // unsaved, and the file of the account before is gone
  expect(t.file.text).toBeUndefined();
  const release = heldRename(t);
  await t.client().access('ana@example.com');
  const result = t.auth.signIn();
  await t.until(() => t.opened.length === 2);
  t.client().end.resolve();
  await t.until(() => t.file.writes === 3);
  release();
  await t.until(() => t.log.filter((l) => l === 'rename').length === 2);
  t.auth.close();
  await result;
  expect(t.file.text).toBe(cacheOf('ana@example.com'));
});

test('close while the account that is signed in is written keeps it', async () => {
  const t = setup(saved);
  t.file.results = ['failed'];
  await t.signIn(); // unsaved, and the file of the account before is gone
  expect(t.file.text).toBeUndefined();
  const release = heldRename(t);
  const result = t.signIn();
  await t.until(() => t.log.includes('rename'));
  t.auth.close();
  const next = t.another();
  release();
  expect(await result).toEqual({ state: 'cancelled', text: 'the sign-in was cancelled' });
  expect(await next.getToken()).toBe('token of ana@example.com');
  expect(t.file.text).toBe(cacheOf('ana@example.com'));
});

test('close while a sign-in is written over a file that a sign-out has just removed', async () => {
  const t = setup(saved);
  t.file.read = { state: 'unavailable' };
  await t.auth.getToken().catch(() => {});
  let removed = () => {};
  t.file.heldRemove = new Promise((resolve) => {
    removed = resolve;
  });
  const out = t.auth.signOut();
  const release = heldRename(t);
  const result = t.signIn();
  removed();
  expect(await out).toEqual({ deleted: true });
  await t.until(() => t.log.includes('rename'));
  t.auth.close();
  release();
  await result;
  await t.until(() => t.file.text === undefined);
  t.file.read = undefined;
  expect(await t.another().getToken()).toBeUndefined();
});

test('close while the file of another account is removed does not take the sign-in back', async () => {
  const t = setup(saved);
  t.file.write = 'failed';
  let removed = () => {};
  t.file.heldRemove = new Promise((resolve) => {
    removed = resolve;
  });
  const result = t.signIn();
  await t.until(() => t.log.includes('remove'));
  t.auth.close();
  removed();
  expect(await result).toEqual(notSaved());
  expect(t.file.text).toBeUndefined();
});

// ---- A Keychain that does not answer ----

test('sign-out during a read that hangs forgets, tells and deletes at once', async () => {
  const t = setup(saved);
  let release = () => {};
  t.file.heldRead = new Promise((resolve) => {
    release = resolve;
  });
  const asked = t.auth.getToken();
  await t.until(() => t.file.reads === 1);
  const result = t.auth.signOut();
  expect(t.changes()).toBe(1);
  expect(await result).toEqual({ deleted: true });
  release();
  expect(await asked).toBeUndefined();
  expect(t.file.text).toBeUndefined();
});

test.each([
  ['not looked at yet', false, UNTOLD],
  ['known to be there', true, WARNING],
])(
  'sign-out that cannot delete in 5 seconds says so, and deletes when it can: a file %s',
  async (_, look, warning) => {
    vi.useFakeTimers();
    const t = setup(saved);
    if (look) await t.auth.getToken();
    let removed = () => {};
    t.file.heldRemove = new Promise((resolve) => {
      removed = resolve;
    });
    const result = t.auth.signOut();
    expect(t.changes()).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await result).toEqual({ deleted: false, warning });
    removed();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.file.text).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    t.file.heldRemove = undefined;
    t.file.write = 'failed';
    expect(await t.signIn()).toEqual(notSaved()); // and there is nothing to warn of
  },
);

test('a listener that rejects changes no result either', async () => {
  const t = setup(saved);
  t.listener.rejects = true;
  expect(await t.signIn()).toEqual({ state: 'signed-in', remembered: true });
  expect(await t.auth.signOut()).toEqual({ deleted: true });
  await new Promise((resolve) => setTimeout(resolve, 5)); // an unhandled rejection would fail the run
});

// ---- Last steps of a sign-in that does not stand ----

test('a refresh that lands when another account has signed in unsaved goes again', async () => {
  const t = setup();
  t.file.results = ['failed'];
  await t.signIn();
  const release = heldRename(t);
  await t.client().access('ana@example.com');
  await t.until(() => t.log.includes('rename'));
  t.file.write = 'failed';
  const result = t.auth.signIn();
  Object.assign(t.client(), {
    cached: 'bia@example.com',
    brought: { account: 'bia@example.com', token: 'x' },
  });
  await t.until(() => t.opened.length === 2);
  t.client().end.resolve();
  expect(await result).toEqual(notSaved());
  release();
  for (let i = 0; i < 50; i++) await Promise.resolve();
  expect(t.file.text).toBeUndefined();
  t.file.locked = true;
  const refused = t.auth.signIn();
  await t.until(() => t.opened.length === 3);
  t.client().end.reject(msal('access_denied'));
  expect(await refused).not.toHaveProperty('warning');
});

test('a refresh that lands after close is kept', async () => {
  const t = setup();
  t.file.results = ['failed'];
  await t.signIn();
  const release = heldRename(t);
  await t.client().access('ana@example.com');
  await t.until(() => t.log.includes('rename'));
  t.auth.close();
  release();
  for (let i = 0; i < 50; i++) await Promise.resolve();
  expect(t.file.text).toBe(cacheOf('ana@example.com'));
});

test('close while a file is written over that cannot be taken back warns', async () => {
  const t = setup(saved);
  const release = heldRename(t);
  const result = t.signIn();
  await t.until(() => t.log.includes('rename'));
  t.file.locked = true;
  t.auth.close();
  for (let i = 0; i < 50; i++) await Promise.resolve();
  release();
  expect(await result).toMatchObject({ state: 'cancelled', warning: WARNING });
  expect(t.file.text).toBe(cacheOf('ana@example.com'));
});

test('close while a file is written over waits 5 seconds for it', async () => {
  vi.useFakeTimers();
  const t = setup(saved);
  heldRename(t);
  const result = t.signIn();
  await vi.advanceTimersByTimeAsync(1);
  expect(t.log).toContain('rename');
  let done = false;
  result.then(() => {
    done = true;
  });
  t.auth.close();
  await vi.advanceTimersByTimeAsync(4999);
  expect(done).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect((await result).state).toBe('cancelled');
});

test('sign-out during a sign-in does not warn of a file that it deletes', async () => {
  const t = setup(saved);
  heldSave(t);
  let removed = () => {};
  t.file.heldRemove = new Promise((resolve) => {
    removed = resolve;
  });
  const result = t.signIn();
  await t.until(() => t.log.includes('write'));
  const out = t.auth.signOut();
  for (let i = 0; i < 50; i++) await Promise.resolve();
  removed();
  expect(await out).toEqual({ deleted: true });
  expect(await result).toEqual({ state: 'cancelled', text: 'the sign-in was cancelled' });
});

test.each(['signOut', 'close'] as const)(
  '%s during the look at the old file asks for no encryption',
  async (end) => {
    const t = setup(saved);
    let release = () => {};
    t.file.heldRead = new Promise((resolve) => {
      release = resolve;
    });
    const result = t.signIn();
    await t.until(() => t.file.reads > 0);
    t.auth[end]();
    release();
    await result;
    for (let i = 0; i < 50; i++) await Promise.resolve();
    expect(t.file.writes).toBe(0);
  },
);

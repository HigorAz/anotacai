import { createHash, randomBytes } from 'node:crypto';
import type { Identity } from './accountSource.ts';
import {
  type AuthClient,
  SignIn,
  SignInFailure,
  type SignInOptions,
  type SignInProblem,
  type SignInService,
  type SignInWords,
  type SignOutResult,
  type TokenCacheContext,
  type TokenCachePlugin,
} from './signIn.ts';

// The sign-in to Google, as Google asks of an app on a desktop: the system browser, a page on this computer
// that the browser comes back to (http://127.0.0.1 and a port of the moment), and a proof (PKCE) that the
// one who changes the code for tokens is the one who asked for it. How a sign-in goes is in signIn.ts.
// https://developers.google.com/identity/protocols/oauth2/native-app, read on 2026-11-29.

/**
 * `openid` tells one account from another, by a number that names nobody. `email` gives the address the account
 * is shown by, which is kept on this computer only. The other reads events.
 */
export const GOOGLE_SCOPES = ['openid', 'email', 'https://www.googleapis.com/auth/calendar.events.readonly'];

export type GoogleEndpoints = { auth: string; token: string; revoke: string };

export const GOOGLE_ENDPOINTS: GoogleEndpoints = {
  auth: 'https://accounts.google.com/o/oauth2/v2/auth',
  token: 'https://oauth2.googleapis.com/token',
  revoke: 'https://oauth2.googleapis.com/revoke',
};

/**
 * The client of a desktop app. Its "secret" is not one: Google gives it to every desktop client and says it
 * cannot be kept confidential there. It is sent when there is one.
 */
export type GoogleClientConfig = {
  clientId: string;
  /** As text, or read when it is needed: that of the owner's own client is kept encrypted. */
  clientSecret?: string | (() => Promise<string | undefined>);
};

const TOKEN_MARGIN_MS = 60_000; // a token this near its end is not given any more
const REMOVE_MS = 5000;

// ---- Addresses ----

/** The address to open, as it was checked, or undefined when it is not the sign-in page of Google. */
export function googleSignInUrl(
  given: string,
  endpoints: GoogleEndpoints = GOOGLE_ENDPOINTS,
): string | undefined {
  const url = URL.parse(given);
  const page = new URL(endpoints.auth);
  const ours =
    url !== null &&
    url.origin === page.origin &&
    url.pathname === page.pathname &&
    url.username === '' &&
    url.password === '';
  return ours ? url.href : undefined;
}

/** The answer "cancelled" for the page on this computer that waits for the browser. */
export function googleCancelAnswer(authUrl: string): { url: string; body: string } | undefined {
  const { searchParams } = new URL(authUrl);
  const redirect = URL.parse(searchParams.get('redirect_uri') ?? '');
  const state = searchParams.get('state');
  if (redirect?.protocol !== 'http:' || redirect.hostname !== '127.0.0.1' || !redirect.port || !state)
    return undefined;
  const body = new URLSearchParams({ error: 'access_denied', state }).toString();
  return { url: `http://127.0.0.1:${redirect.port}/`, body };
}

// ---- Errors ----

const CODE = /^[a-z_]{1,40}$/;

/**
 * What went wrong, as the code of OAuth or one of our own (`network`, `state`, `invalid_answer`). Nothing else
 * of an answer is kept: a description may name the account.
 */
export class GoogleAuthError extends Error {
  readonly code: string;
  constructor(code: string) {
    const known = CODE.test(code) ? code : 'unknown';
    super(known);
    this.code = known;
  }
}

// https://developers.google.com/identity/protocols/oauth2/native-app#authorization-errors, read on 2026-11-29.
const KIND_OF_CODE: ReadonlyMap<string, SignInProblem['kind']> = new Map(
  Object.entries({
    cancelled: 'access_denied',
    admin: 'admin_policy_enforced org_internal',
    blocked: 'disallowed_useragent policy_enforced',
    'sign-in': 'invalid_grant',
    settings:
      'invalid_client unauthorized_client invalid_request invalid_scope redirect_uri_mismatch deleted_client',
    network: 'network server_error temporarily_unavailable',
  }).flatMap(([kind, codes]) => codes.split(' ').map((code) => [code, kind as SignInProblem['kind']])),
);

export function googleProblem(error: unknown): SignInProblem {
  if (!(error instanceof GoogleAuthError)) return { kind: 'unknown' };
  return { kind: KIND_OF_CODE.get(error.code) ?? 'unknown' };
}

const WORDS: SignInWords = {
  cancelled: 'the sign-in was cancelled',
  admin: 'an administrator of your organization has to allow Anotaçaí',
  blocked: 'the rules of your organization or of your account do not allow this sign-in',
  account: 'this account cannot be used here',
  settings: 'Google does not accept the client id or the client secret',
  'sign-in': 'sign in to Google again',
  network: 'the Google sign-in could not be reached',
  locked:
    'the saved sign-in cannot be opened now: unlock the Keychain or allow Anotaçaí to use it, and restart Anotaçaí if this stays',
  unknown: 'the sign-in failed',
};

// ---- What is saved ----

/**
 * `account` is the `sub` of Google: a number that stays the same for an account and names nobody. `email` is
 * the address Google gave with the sign-in; one saved before the address was asked for has none.
 */
type Saved = { v: 1; account: string; refresh: string; email?: string; access?: string; expires?: number };

// Printable, with an @: it is shown, and given back to Google as a hint.
const ADDRESS = /^[\x21-\x7e]{1,64}@[\x21-\x7e]{1,255}$/;

function parseSaved(text: string): Saved | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const { account, refresh, access, expires, email } = value as Record<string, unknown>;
  if (typeof account !== 'string' || account === '' || typeof refresh !== 'string' || refresh === '')
    return undefined;
  const token = typeof access === 'string' && typeof expires === 'number' ? { access, expires } : {};
  const address = typeof email === 'string' && ADDRESS.test(email) ? { email } : {};
  return { v: 1, account, refresh, ...address, ...token };
}

/** Whose a saved text is: the account, and its address when the text holds one. */
export function googleIdentity(text: string): Identity | undefined {
  const saved = parseSaved(text);
  return saved && { key: saved.account, ...(saved.email !== undefined && { name: saved.email }) };
}

/** The accounts a saved text holds: one, or none when it is no sign-in. */
export function googleAccountsIn(text: string): Set<string> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return new Set();
  }
  const account = (value as { account?: unknown } | null)?.account;
  return new Set(typeof account === 'string' && account !== '' ? [account] : []);
}

// ---- The client ----

/** A form posted to Google, and its answer as JSON. Rejects with a `GoogleAuthError` when there is none. */
export type GoogleNet = {
  post(url: string, form: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }>;
};

/** The page on this computer, for one sign-in. `answer` is what the browser brought to it. */
export type Listener = { redirectUri: string; answer: Promise<URLSearchParams>; close(): void };

export type GoogleClientDeps = {
  config: GoogleClientConfig;
  endpoints?: GoogleEndpoints;
  net: GoogleNet;
  listen(): Promise<Listener>;
  now(): number;
  /** The address of the account that is meant, which Google's page then offers first. */
  hint?: string | undefined;
};

const base64url = (bytes: number) => randomBytes(bytes).toString('base64url');

// Printable: it goes into a header.
const usable = (token: unknown): token is string => typeof token === 'string' && /^[\x21-\x7e]+$/.test(token);

type Tokens = { access: string; expires: number; refresh?: string; idToken?: string };

function tokensOf({ status, body }: { status: number; body: Record<string, unknown> }, now: number): Tokens {
  if (typeof body.error === 'string') throw new GoogleAuthError(body.error);
  const { access_token: access, expires_in: seconds, refresh_token: refresh, id_token: idToken } = body;
  if (status !== 200 || !usable(access) || typeof seconds !== 'number' || !(seconds > 0))
    throw new GoogleAuthError('invalid_answer');
  return {
    access,
    expires: now + seconds * 1000,
    ...(usable(refresh) && { refresh }),
    ...(typeof idToken === 'string' && { idToken }),
  };
}

/**
 * The account of an id token. Its signature is not checked: it came from Google's token endpoint itself, over
 * a connection to Google, in answer to our own request, which is the case in which OpenID Connect allows that.
 */
function whoOf(idToken: string | undefined): { sub: string; email?: string } | undefined {
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(idToken?.split('.')[1] ?? '', 'base64url').toString('utf8'),
    );
    const { sub, email } = (payload ?? {}) as { sub?: unknown; email?: unknown };
    if (typeof sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(sub)) return undefined;
    return { sub, ...(typeof email === 'string' && ADDRESS.test(email) && { email }) };
  } catch {
    return undefined;
  }
}

/** One sign-in to Google. Its tokens live in the plugin's cache, as those of MSAL do. */
export function googleClient(deps: GoogleClientDeps, plugin: TokenCachePlugin): AuthClient {
  const { config, net, now } = deps;
  const endpoints = deps.endpoints ?? GOOGLE_ENDPOINTS;
  let saved: Saved | undefined;
  let refreshing: Promise<string> | undefined;

  const context = (cacheHasChanged: boolean): TokenCacheContext => ({
    cacheHasChanged,
    tokenCache: {
      serialize: () => JSON.stringify(saved ?? {}),
      deserialize(text) {
        saved = parseSaved(text);
      },
    },
  });
  const secret = async (): Promise<Record<string, string>> => {
    const { clientSecret: given } = config;
    const text = typeof given === 'function' ? await given().catch(() => undefined) : given;
    return text ? { client_secret: text } : {};
  };

  async function refresh(from: Saved): Promise<string> {
    const answer = await net.post(endpoints.token, {
      grant_type: 'refresh_token',
      refresh_token: from.refresh,
      client_id: config.clientId,
      ...(await secret()),
    });
    const tokens = tokensOf(answer, now());
    // Google gives a new refresh token only sometimes: without one the old one goes on.
    saved = {
      ...from,
      access: tokens.access,
      expires: tokens.expires,
      refresh: tokens.refresh ?? from.refresh,
    };
    await plugin.afterCacheAccess(context(true));
    return tokens.access;
  }

  return {
    async silent(forceRefresh) {
      await plugin.beforeCacheAccess(context(false));
      const held = saved;
      if (!held) return undefined;
      const good = held.access !== undefined && (held.expires ?? 0) - TOKEN_MARGIN_MS > now();
      if (good && !forceRefresh) return held.access;
      refreshing ??= refresh(held).finally(() => {
        refreshing = undefined;
      });
      return refreshing;
    },

    async interactive(openBrowser) {
      const listener = await deps.listen();
      try {
        const verifier = base64url(32);
        const state = base64url(24);
        const url = new URL(endpoints.auth);
        url.search = new URLSearchParams({
          client_id: config.clientId,
          redirect_uri: listener.redirectUri,
          response_type: 'code',
          scope: GOOGLE_SCOPES.join(' '),
          code_challenge: createHash('sha256').update(verifier).digest('base64url'),
          code_challenge_method: 'S256',
          state,
          access_type: 'offline', // a refresh token, so the owner is asked once
          prompt: 'select_account consent',
          ...(deps.hint !== undefined && { login_hint: deps.hint }),
        }).toString();
        await openBrowser(url.href);
        const brought = await listener.answer;
        // Before anything else of it is read: an answer without our state is not an answer to us.
        if (brought.get('state') !== state) throw new GoogleAuthError('state');
        const error = brought.get('error');
        if (error) throw new GoogleAuthError(error);
        const code = brought.get('code');
        if (!code) throw new GoogleAuthError('invalid_answer');
        const answer = await net.post(endpoints.token, {
          grant_type: 'authorization_code',
          code,
          code_verifier: verifier,
          client_id: config.clientId,
          ...(await secret()),
          redirect_uri: listener.redirectUri,
        });
        const tokens = tokensOf(answer, now());
        const who = whoOf(tokens.idToken);
        if (who === undefined || tokens.refresh === undefined) throw new GoogleAuthError('invalid_answer');
        const account = who.sub;
        saved = {
          v: 1,
          account,
          refresh: tokens.refresh,
          ...(who.email !== undefined && { email: who.email }),
          access: tokens.access,
          expires: tokens.expires,
        };
        await plugin.afterCacheAccess(context(true));
        return { account, token: tokens.access };
      } finally {
        listener.close();
      }
    },
  };
}

// ---- Sign-in ----

function googleService(endpoints: GoogleEndpoints): SignInService {
  return {
    accountsIn: googleAccountsIn,
    signInUrl: (given) => googleSignInUrl(given, endpoints),
    problemOf: googleProblem,
    failure: (problem) => new SignInFailure(problem, WORDS),
    words: WORDS,
    cancelAnswer: googleCancelAnswer,
  };
}

export type GoogleAuthOptions = Omit<SignInOptions, 'service' | 'createClient'> & GoogleClientDeps;

/** The sign-in to Google. Decides when the owner is asked: only in `signIn`, which only a click calls. */
export class GoogleAuth extends SignIn {
  readonly #options: GoogleAuthOptions;

  constructor(options: GoogleAuthOptions) {
    super({
      ...options,
      service: googleService(options.endpoints ?? GOOGLE_ENDPOINTS),
      createClient: (plugin) => googleClient(options, plugin),
    });
    this.#options = options;
  }

  /**
   * Forgets the account here first, then asks Google to end the refresh token, so that what was saved is of no
   * use to anyone who copied it. Whether Google could be told changes nothing of the sign-out.
   */
  override async signOut(): Promise<SignOutResult> {
    const { store, net, endpoints = GOOGLE_ENDPOINTS } = this.#options;
    const found = await store.read().catch(() => undefined);
    const token = found?.state === 'found' ? parseSaved(found.text)?.refresh : undefined;
    const result = await super.signOut();
    if (token !== undefined) {
      const told = net.post(endpoints.revoke, { token }).catch(() => undefined);
      await Promise.race([told, new Promise((resolve) => setTimeout(resolve, REMOVE_MS))]);
    }
    return result;
  }
}

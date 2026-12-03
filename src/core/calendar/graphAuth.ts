import type { Identity } from './accountSource.ts';
import {
  SignIn,
  SignInFailure,
  type SignInKind,
  type SignInOptions,
  type SignInProblem,
  type SignInService,
  type SignInWords,
} from './signIn.ts';

export type {
  AuthClient,
  SignedIn,
  SignInKind,
  SignInProblem,
  SignInResult,
  SignOutResult,
  TokenCacheContext,
  TokenCachePlugin,
  TokenStore,
} from './signIn.ts';

// The sign-in to Microsoft: its addresses, the numbers and codes of its errors, its words, and how a cache of
// MSAL names an account. How a sign-in goes is in signIn.ts.

export const GRAPH_SCOPES = ['Calendars.Read'];

const SIGN_IN_HOST = 'login.microsoftonline.com';

// ---- Settings ----

export type GraphSettings = { clientId?: string; tenant?: string; connected?: boolean };
export type GraphConfig = { clientId: string; authority: string };

const GUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/i;
const ANY_TENANT = ['organizations', 'common', 'consumers'];

/**
 * The registration a sign-in to Microsoft goes through. `off`: there is none. `invalid`: what is there cannot
 * be a client id or a tenant. With an app of the owner's own (`clientId`) it is that app, in its tenant.
 * Without one it is the registration of this build (`builtIn`), for work and personal accounts alike.
 */
export function graphConfig(settings: GraphSettings, builtIn?: string): GraphConfig | 'off' | 'invalid' {
  const clientId = settings.clientId?.trim() ?? '';
  const tenant = settings.tenant?.trim() || 'organizations';
  if (clientId === '') {
    if (!builtIn) return 'off';
    return GUID.test(builtIn)
      ? { clientId: builtIn, authority: `https://${SIGN_IN_HOST}/common` }
      : 'invalid';
  }
  // The tenant becomes part of an address.
  const known = ANY_TENANT.includes(tenant) || GUID.test(tenant) || DOMAIN.test(tenant);
  if (!GUID.test(clientId) || !known) return 'invalid';
  return { clientId, authority: `https://${SIGN_IN_HOST}/${tenant}` };
}

// ---- Addresses ----

/** The address to open, as it was checked, or undefined when it is not the sign-in page of Microsoft. */
export function signInUrl(given: string): string | undefined {
  const url = URL.parse(given);
  const ours =
    url?.protocol === 'https:' && url.host === SIGN_IN_HOST && url.username === '' && url.password === '';
  return ours ? url.href : undefined;
}

/**
 * The answer "cancelled" for the page on this computer that waits for the browser. MSAL has no other way
 * to stop waiting, and its page would stay open.
 */
function cancelAnswer(authUrl: string): { url: string; body: string } | undefined {
  const { searchParams } = new URL(authUrl);
  const redirect = URL.parse(searchParams.get('redirect_uri') ?? '');
  const state = searchParams.get('state');
  if (redirect?.protocol !== 'http:' || redirect.hostname !== 'localhost' || !redirect.port || !state)
    return undefined;
  const body = new URLSearchParams({ error: 'access_denied', state }).toString();
  return { url: `http://127.0.0.1:${redirect.port}/`, body };
}

// ---- Errors ----

// https://learn.microsoft.com/entra/identity-platform/reference-error-codes, read on 2026-11-24.
const NUMBERS: Partial<Record<SignInKind, string>> = {
  cancelled: '65004',
  admin: '50105 650052 70001 7000112 90008 90094 90095 90099',
  blocked:
    '50002 50005 50097 50129 50131 135011 500021 500022 500212 500213 53000 53001 53002 53003 53004 53010 53011 530032 530034 530035 80012',
  account: '16000 16003 50020 50034 50053 50057 500207 500208 51004 90072',
  settings:
    '50001 50011 50059 50128 50194 500011 65005 650056 70011 700016 700054 7000218 90002 90013 90014 90019 90038 90100 900144 9002313',
  'sign-in':
    '50055 50058 50072 50074 50076 50078 50079 50089 50132 50133 50135 50140 50144 50158 50173 51006 65001 70000 70008 70043 700082 700084',
  network: '70012 90006 90024 90033 90055 90090',
};

const CODES: Partial<Record<SignInKind, string>> = {
  cancelled: 'access_denied user_canceled',
  admin: 'consent_required',
  settings: 'unauthorized_client invalid_client invalid_request invalid_scope invalid_resource',
  'sign-in':
    'interaction_required login_required bad_token no_tokens_found refresh_token_expired invalid_grant no_account_found no_account_in_silent_request',
  network:
    'network_error no_network_connectivity endpoints_resolution_error openid_config_error temporarily_unavailable server_error request_cannot_be_made',
};

const byWord = (table: Partial<Record<SignInKind, string>>): ReadonlyMap<unknown, SignInKind> =>
  new Map(
    Object.entries(table).flatMap(([kind, words]) => words.split(' ').map((w) => [w, kind as SignInKind])),
  );

const KIND_OF_NUMBER = byWord(NUMBERS);
const KIND_OF_CODE = byWord(CODES);

/** Only the number is taken out of a message: the rest may name the account. */
function numberOf(errorNo: unknown, message: unknown): string | undefined {
  const given = typeof errorNo === 'number' ? String(errorNo) : errorNo;
  if (typeof given === 'string' && /^\d{4,8}$/.test(given)) return given;
  return typeof message === 'string' ? /\bAADSTS(\d{4,8})\b/.exec(message)?.[1] : undefined;
}

function kindOfCode(error: Record<string, unknown>): SignInKind {
  const { name, errorCode, subError, status } = error;
  const known = KIND_OF_CODE.get(subError === 'consent_required' ? subError : errorCode);
  if (known) return known;
  if (name === 'InteractionRequiredAuthError') return 'sign-in';
  const later = typeof status === 'number' && (status === 429 || status >= 500);
  return name === 'NetworkError' || later ? 'network' : 'unknown';
}

/** What an error of MSAL means: the number decides when there is one, else the code of OAuth. */
export function signInProblem(error: unknown): SignInProblem {
  if (typeof error !== 'object' || error === null) return { kind: 'unknown' };
  const fields = error as Record<string, unknown>;
  const number = numberOf(fields.errorNo, fields.errorMessage);
  if (number === undefined) return { kind: kindOfCode(fields) };
  const kind = KIND_OF_NUMBER.get(number);
  if (kind) return { kind, number };
  const guess = kindOfCode(fields);
  // Rules of the organization come as access_denied too: only 65004 says that it was the owner.
  return { kind: guess === 'cancelled' ? 'unknown' : guess, number };
}

const TEXT: SignInWords = {
  cancelled: 'the sign-in was cancelled',
  admin: 'an administrator of your organization has to approve Anotaçaí',
  blocked: 'the rules of your organization do not allow this sign-in',
  account: 'this account cannot be used here',
  settings: 'Microsoft does not accept the client id or the tenant of the settings',
  'sign-in': 'sign in to Microsoft again',
  network: 'the Microsoft sign-in could not be reached',
  locked:
    'the saved sign-in cannot be opened now: unlock the Keychain or allow Anotaçaí to use it, and restart Anotaçaí if this stays',
  unknown: 'the sign-in failed',
};

/** Why there is no token, in words that may be shown. Carries nothing of the error behind it. */
export class SignInError extends SignInFailure {
  constructor(problem: SignInProblem) {
    super(problem, TEXT);
  }
}

/** Accounts in a cache of MSAL as text. */
function accountsIn(text: string): Set<string> {
  let cache: unknown;
  try {
    cache = JSON.parse(text);
  } catch {
    return new Set();
  }
  const entries = (cache as { Account?: unknown } | null)?.Account;
  if (typeof entries !== 'object' || entries === null) return new Set();
  const ids = Object.values(entries).map((e) => (e as { home_account_id?: unknown } | null)?.home_account_id);
  return new Set(ids.filter((id) => typeof id === 'string' && id !== '').map((id) => String(id)));
}

/** Whose a cache of MSAL is: its one account, and the address Microsoft gave for it. Undefined for none or several. */
export function graphIdentity(text: string): Identity | undefined {
  let cache: unknown;
  try {
    cache = JSON.parse(text);
  } catch {
    return undefined;
  }
  const entries = (cache as { Account?: unknown } | null)?.Account;
  if (typeof entries !== 'object' || entries === null) return undefined;
  const [first, ...more] = Object.values(entries) as ({
    home_account_id?: unknown;
    username?: unknown;
  } | null)[];
  const key = first?.home_account_id;
  if (more.length > 0 || typeof key !== 'string' || key === '') return undefined;
  const name = first?.username;
  const shown = typeof name === 'string' && /^[\x21-\x7e]{1,320}$/.test(name) && name.includes('@');
  return { key, ...(shown && { name }) };
}

const MICROSOFT: SignInService = {
  accountsIn,
  signInUrl,
  problemOf: signInProblem,
  failure: (problem) => new SignInError(problem),
  words: TEXT,
  cancelAnswer,
};

export type GraphAuthOptions = Omit<SignInOptions, 'service'>;

/** The sign-in to Microsoft. Decides when the owner is asked: only in `signIn`, which only a click calls. */
export class GraphAuth extends SignIn {
  constructor(options: GraphAuthOptions) {
    super({ ...options, service: MICROSOFT });
  }
}

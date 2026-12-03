import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { shell } from 'electron';
import { AuthNetwork } from '../../core/calendar/authNetwork.ts';
import {
  GOOGLE_ENDPOINTS,
  GoogleAuth,
  GoogleAuthError,
  type GoogleClientConfig,
  type GoogleEndpoints,
  type GoogleNet,
  type Listener,
} from '../../core/calendar/googleAuth.ts';
import type { TokenStore } from '../../core/calendar/signIn.ts';
import type { SecretStore } from '../../core/secrets.ts';

const PAGE_MS = 6 * 60_000; // a little longer than a sign-in may take
const MAX_FORM_BYTES = 4096;

const page = (text: string) => `<!doctype html><meta charset="utf-8"><title>Anotaçaí</title><p>${text}</p>`;
const SUCCESS = page('You can close this page and go back to Anotaçaí.');
const ERROR = page('The sign-in did not finish. You can close this page.');

const HEADERS = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'",
  'referrer-policy': 'no-referrer',
  connection: 'close',
};

/**
 * The page on this computer that the browser comes back to, for one sign-in: on 127.0.0.1 only, at a port of
 * the moment, gone after its one answer. It shows nothing of what it was given. Whether the answer is ours is
 * decided by who waits for it (the state); here only what cannot be an answer is turned away, so that another
 * page or program on this computer does not end the wait.
 */
export async function listenOnLoopback(): Promise<Listener> {
  let give: (brought: URLSearchParams) => void = () => {};
  const answer = new Promise<URLSearchParams>((resolve) => {
    give = resolve;
  });
  let port = 0;
  let answered = false;
  const server = createServer((request, response) => {
    const say = (status: number, body = '') => {
      response.writeHead(status, HEADERS);
      response.end(body);
    };
    const url = URL.parse(request.url ?? '', 'http://127.0.0.1');
    // A site that points a name of its own at this computer sends that name here.
    if (request.headers.host !== `127.0.0.1:${port}`) return say(400);
    if (answered || url?.pathname !== '/') return say(404);
    const take = (brought: URLSearchParams) => {
      if (answered) return say(404);
      if (!brought.has('state') || (!brought.has('code') && !brought.has('error'))) return say(400);
      answered = true;
      say(200, brought.has('code') ? SUCCESS : ERROR);
      give(brought);
    };
    if (request.method === 'GET') return take(url.searchParams);
    if (request.method !== 'POST') return say(405);
    // A form: how the app itself tells the page that the sign-in was cancelled.
    let size = 0;
    const parts: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_FORM_BYTES) request.destroy();
      else parts.push(chunk);
    });
    request.on('end', () => take(new URLSearchParams(Buffer.concat(parts).toString('utf8'))));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  ({ port } = server.address() as AddressInfo);
  const close = () => {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  };
  const timer = setTimeout(close, PAGE_MS);
  return { redirectUri: `http://127.0.0.1:${port}`, answer, close };
}

/** Only the token and revocation addresses of Google are asked, with the limits of `AuthNetwork`. */
export function googleNet(get: typeof fetch, endpoints: GoogleEndpoints = GOOGLE_ENDPOINTS): GoogleNet {
  const allowed = (given: string) =>
    given === endpoints.token || given === endpoints.revoke ? given : undefined;
  const network = new AuthNetwork(get, allowed);
  return {
    async post(url, form) {
      const headers = { 'content-type': 'application/x-www-form-urlencoded' };
      const body = new URLSearchParams(form).toString();
      const answer = await network
        .sendPostRequestAsync<Record<string, unknown>>(url, { headers, body })
        .catch(() => {
          // The words of that error are our own, but none of them is for the owner.
          throw new GoogleAuthError('network');
        });
      return { status: answer.status, body: answer.body };
    },
  };
}

type Secrets = Pick<SecretStore, 'read' | 'write' | 'remove'>;

// One for each account, so that what the sign-in knows of its file outlives a change of settings.
const stores = new WeakMap<Secrets, Map<string, TokenStore>>();

/** The saved sign-in of one account, under the name of its secret. */
function storeIn(secrets: Secrets, name: string): TokenStore {
  const held = stores.get(secrets) ?? new Map<string, TokenStore>();
  stores.set(secrets, held);
  const store: TokenStore = held.get(name) ?? {
    read: (seen) => secrets.read(name, seen),
    write: (text, turn) => secrets.write(name, text, turn),
    remove: (turn) => secrets.remove(name, turn),
  };
  held.set(name, store);
  return store;
}

export type CreateGoogleAuth = {
  config: GoogleClientConfig;
  secrets: Secrets;
  /** The secret of the account this sign-in is of (calendar/accounts.ts, `accountSecret`). */
  name: string;
  /** The address of the account that is meant. */
  hint?: string | undefined;
  onAccountChange(): void | Promise<void>;
  fetch?: typeof fetch; // for tests
  endpoints?: GoogleEndpoints; // for the test build
  open?: (url: string) => Promise<void>; // for the test build, in place of the system browser
};

/** Sign-in to Google in the system browser. The tokens are kept encrypted, or only in memory. */
export function createGoogleAuth({
  config,
  secrets,
  name,
  hint,
  onAccountChange,
  fetch: get = (...request) => fetch(...request),
  endpoints = GOOGLE_ENDPOINTS,
  open = (url) => shell.openExternal(url),
}: CreateGoogleAuth): GoogleAuth {
  return new GoogleAuth({
    config,
    endpoints,
    net: googleNet(get, endpoints),
    listen: listenOnLoopback,
    now: () => Date.now(),
    store: storeIn(secrets, name),
    hint,
    open,
    post: async (url, body) => {
      const headers = { 'content-type': 'application/x-www-form-urlencoded' };
      await fetch(url, {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(2000),
      });
    },
    onAccountChange,
  });
}

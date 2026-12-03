import { type INetworkModule, PublicClientApplication } from '@azure/msal-node';
import { shell } from 'electron';
import { AuthNetwork } from '../../core/calendar/authNetwork.ts';
import {
  type AuthClient,
  GRAPH_SCOPES,
  GraphAuth,
  type GraphConfig,
  type TokenCachePlugin,
  type TokenStore,
} from '../../core/calendar/graphAuth.ts';
import type { SecretStore } from '../../core/secrets.ts';

const page = (text: string) => `<!doctype html><meta charset="utf-8"><title>Anotaçaí</title><p>${text}</p>`;
const SUCCESS = page('You can close this page and go back to Anotaçaí.');
// Without one MSAL shows what came with the request.
const ERROR = page('The sign-in did not finish. You can close this page.');

function msalClient(
  config: GraphConfig,
  plugin: TokenCachePlugin,
  network: INetworkModule,
  hint: string | undefined,
): AuthClient {
  const msal = new PublicClientApplication({
    auth: { clientId: config.clientId, authority: config.authority },
    cache: { cachePlugin: plugin },
    system: { networkClient: network },
  });
  return {
    async silent(forceRefresh) {
      const [account] = await msal.getAllAccounts();
      if (!account) return undefined;
      const { accessToken } = await msal.acquireTokenSilent({ account, scopes: GRAPH_SCOPES, forceRefresh });
      return accessToken || undefined;
    },
    async interactive(openBrowser) {
      const { account, accessToken } = await msal.acquireTokenInteractive({
        scopes: GRAPH_SCOPES,
        openBrowser,
        prompt: 'select_account',
        ...(hint !== undefined && { loginHint: hint }),
        successTemplate: SUCCESS,
        errorTemplate: ERROR,
      });
      return { account: account?.homeAccountId, token: accessToken };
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

export type CreateGraphAuth = {
  config: GraphConfig; // see `graphConfig`
  secrets: Secrets;
  /** The secret of the account this sign-in is of (calendar/accounts.ts, `accountSecret`). */
  name: string;
  /** The address of the account that is meant. */
  hint?: string | undefined;
  onAccountChange(): void | Promise<void>;
  network?: INetworkModule; // for tests
};

/** Sign-in to Microsoft with MSAL. The tokens are kept encrypted, or only in memory. */
export function createGraphAuth({
  config,
  secrets,
  name,
  hint,
  onAccountChange,
  network = new AuthNetwork((...request) => fetch(...request)),
}: CreateGraphAuth): GraphAuth {
  return new GraphAuth({
    createClient: (plugin) => msalClient(config, plugin, network, hint),
    store: storeIn(secrets, name),
    open: (url) => shell.openExternal(url),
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

// The accounts the owner signs in to with a click, and which registration of the app each sign-in goes
// through: the one this build has of its own, or one the owner made themselves. A service (Google, Microsoft)
// may hold several accounts at once, each with its own saved sign-in and its own calendar id.

/** A service the owner signs in to. */
export type AccountId = 'graph' | 'google';

export const ACCOUNT_IDS: readonly AccountId[] = ['google', 'graph'];

/** How many accounts of one service can be connected at once. */
export const MAX_ACCOUNTS = 5;

/**
 * The account that was connected before there could be several. It keeps the secret and the calendar id it
 * had, so nobody signs in again and the rules and hidden calendars written then still hold.
 */
export const MAIN_ACCOUNT = 'main';

export const ACCOUNT_NAME_MAX = 100;

/**
 * An account as the settings keep it. `name` is its address when the service gave one, or what the owner
 * typed; it may be empty. `key` is what the service calls the account (the `sub` of Google, the home account id
 * of Microsoft): it names nobody, and it is how the same account is known when it signs in a second time.
 */
export type SavedAccount = { id: string; name: string; key?: string | undefined };

/** The calendar id of an account's events: what rules by calendar and hidden calendars are written with. */
export const accountCalendarId = (service: AccountId, id: string) =>
  id === MAIN_ACCOUNT ? service : `${service}-${id}`;

/** The name of the secret that holds an account's saved sign-in. */
export const accountSecret = (service: AccountId, id: string) =>
  id === MAIN_ACCOUNT ? `${service}-tokens` : `${service}-tokens-${id}`;

type AccountSettings = {
  graph: { clientId?: string | undefined; connected?: boolean | undefined };
  google: { connected?: boolean | undefined };
  accounts?: Partial<Record<AccountId, SavedAccount[]>> | undefined;
};

/**
 * The accounts of a service. Settings written before there could be several hold no list: there the one
 * account that was connected is `main`. Microsoft with an app of the owner's own was on as long as its id was
 * in the settings.
 */
export function accountsOf(calendars: AccountSettings, service: AccountId): SavedAccount[] {
  const list = calendars.accounts?.[service];
  if (list !== undefined) return list;
  const own = service === 'graph' && (calendars.graph.clientId?.trim() ?? '') !== '';
  return calendars[service].connected === true || own ? [{ id: MAIN_ACCOUNT, name: '' }] : [];
}

const SERVICE_NAMES: Record<AccountId, string> = { google: 'Google', graph: 'Microsoft' };

/** What an account is called on a page or in the menu: its name, or which account of the service it is. */
export function accountLabel(service: AccountId, account: SavedAccount, all: SavedAccount[]): string {
  const name = account.name.trim();
  if (name !== '') return name;
  const unnamed = all.filter((a) => a.name.trim() === '');
  const place = unnamed.findIndex((a) => a.id === account.id);
  return `${SERVICE_NAMES[service]} account${unnamed.length > 1 ? ` ${place + 1}` : ''}`;
}

/** The address in a name, to tell the service which account is meant. Undefined when the name is not one. */
export function addressIn(name: string): string | undefined {
  const text = name.trim();
  return /^[^\s@<>"]{1,64}@[a-z0-9.-]{1,255}$/i.test(text) ? text : undefined;
}

/** A name the owner typed, as it is kept; undefined when it cannot be one. An empty one takes the name away. */
export function accountNameOf(given: string): string | undefined {
  const name = given.trim().replace(/\s+/g, ' ');
  // Not a place for an address of a calendar, which is a secret.
  return name.length <= ACCOUNT_NAME_MAX && !name.includes('://') ? name : undefined;
}

/** One account as a page shows it. `waiting`: it was not asked yet. */
export type AccountLine = {
  id: string;
  name: string;
  calendarId: string;
  state: 'ok' | 'needs-auth' | 'error' | 'waiting';
  detail?: string;
};

/**
 * What the owner can do about the accounts of one service now. `connect`: one more can be signed in to.
 * `own`: the settings hold a registration of the owner's. `full`: the limit is reached.
 */
export type AccountActions = { connect: boolean; own: boolean; full: boolean; list: AccountLine[] };

export type GoogleSettings = { connected?: boolean | undefined; clientId?: string | undefined };

/** The sign-in to Google to open. Without a `clientId` it is the one of this build. */
export type GoogleConfig = { clientId?: string };

// As Google writes the id of a client: its project's number, a name, and this ending.
const GOOGLE_CLIENT_ID = /^[0-9]{6,20}-[a-z0-9]{8,64}\.apps\.googleusercontent\.com$/;

export const googleClientIdOk = (id: string) => GOOGLE_CLIENT_ID.test(id);

/** Whether the settings hold a client id of the owner's, valid or not. */
export const ownGoogle = (settings: GoogleSettings) => (settings.clientId?.trim() ?? '') !== '';

/**
 * The registration a sign-in to Google goes through. `off`: there is none. `invalid`: what the owner gave
 * cannot be a client id.
 */
export function googleConfig(settings: GoogleSettings, builtIn: boolean): GoogleConfig | 'off' | 'invalid' {
  const clientId = settings.clientId?.trim() ?? '';
  if (clientId === '') return builtIn ? {} : 'off';
  return googleClientIdOk(clientId) ? { clientId } : 'invalid';
}

const NOTHING: AccountActions = { connect: false, own: false, full: false, list: [] };

/** No account can be connected, signed in to or out of. */
export const NO_ACCOUNTS: Record<AccountId, AccountActions> = { graph: NOTHING, google: NOTHING };

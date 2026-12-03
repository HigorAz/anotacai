import type { CalendarEvent, CalendarProvider, ProviderStatus } from '../../shared/types.ts';
import { Late, type Timers } from '../timers.ts';
import {
  type AccountId,
  type AccountLine,
  accountCalendarId,
  accountLabel,
  type SavedAccount,
} from './accounts.ts';
import type { SignInResult, SignOutResult } from './signIn.ts';

/** A provider, how long it may take to answer, and what ends it. */
export type Source = { provider: CalendarProvider; timeoutMs: number; close(): void };

/** What a service calls an account, and its address when the service gave one. */
export type Identity = { key: string; name?: string | undefined };

/** The saved sign-in of one account, and the provider that reads with it. Nothing here opens a browser. */
export type AccountSession = {
  open(): Source;
  /** Forgets the account here and deletes what is saved of it; the service is told where it can be. */
  signOut(): Promise<SignOutResult>;
  /** Whose saved sign-in it is. `none`: nothing is saved. Undefined: it cannot be read or told now. */
  identity(): Promise<Identity | 'none' | undefined>;
  close(): void;
};

/** A sign-in that ended in the browser and is in memory only. `save` keeps it as the sign-in of an account. */
export type Found = Identity & { save(id: string): Promise<boolean>; drop(): Promise<void> };

/** One sign-in in the browser. While its page is open, `signIn` again opens the page again. */
export type Connecting = {
  signIn(): Promise<{ result: SignInResult; found?: Found | undefined }>;
  close(): void;
};

/** What one service gives: the sessions of its accounts, and a sign-in in the browser. */
export type AccountOpener<C> = {
  session(config: C, account: { id: string; calendarId: string }): AccountSession;
  /** `hint`: the address of the account that is meant, for a sign-in to an account that needs one again. */
  connect(config: C, hint?: string): Connecting;
};

export type AccountSourceDeps = {
  service: AccountId;
  open(account: { id: string; calendarId: string }): AccountSession;
  timers: Timers;
};

/** A provider stops on its own before: this is for an account that never answers. */
export const ACCOUNT_MS = 50_000;

const LATE = 'did not answer in time';
const BROKEN = 'could not be read';

type Entry = {
  account: SavedAccount;
  calendarId: string;
  session?: AccountSession | undefined;
  source?: Source | undefined;
  status?: ProviderStatus | undefined;
  last: CalendarEvent[]; // what it gave last, for when it fails
  busy?: Promise<unknown> | undefined; // its saved sign-in is being replaced
};
type Answer = { events: CalendarEvent[]; status: ProviderStatus };

const failed = (detail: string): ProviderStatus => ({ state: 'error', detail, attendeesKnown: false });

function quietly(close: (() => void) | undefined): void {
  try {
    close?.();
  } catch {
    // It is gone either way.
  }
}

/**
 * The accounts of one service as one provider, as `FeedSource` is for calendar links. Each account has a
 * session and a reader of its own, so adding, removing or losing one costs the others nothing. The calendar
 * id of an event is that of its account.
 */
export class AccountSource implements CalendarProvider {
  readonly id: AccountId;
  readonly #deps: AccountSourceDeps;
  #entries = new Map<string, Entry>();

  constructor(deps: AccountSourceDeps) {
    this.id = deps.service;
    this.#deps = deps;
  }

  /** The accounts from now on. Gives the calendar ids of those that are gone. */
  set(accounts: SavedAccount[]): string[] {
    const wanted = new Set(accounts.map((a) => a.id));
    const gone = [...this.#entries.values()].filter((e) => !wanted.has(e.account.id));
    for (const entry of gone) this.#close(entry);
    this.#entries = new Map(
      accounts.map((account) => {
        const entry = this.#entries.get(account.id) ?? this.#opened(account);
        entry.account = account;
        return [account.id, entry];
      }),
    );
    return gone.map((e) => e.calendarId);
  }

  ids(): string[] {
    return [...this.#entries.keys()];
  }

  session(id: string): AccountSession | undefined {
    return this.#entries.get(id)?.session;
  }

  /**
   * Another sign-in takes the place of an account's saved one: what reads with the old one ends first, so that
   * it never writes over the new one, then `write` saves, then the account is opened again. What it last gave
   * stays meanwhile. False when it was not saved, or the account is gone.
   */
  async replace(id: string, write: () => Promise<boolean>): Promise<boolean> {
    const entry = this.#entries.get(id);
    if (!entry) return false;
    await entry.busy;
    if (!this.#isCurrent(entry)) return false;
    this.#shut(entry);
    const saving = write().catch(() => false);
    entry.busy = saving;
    const saved = await saving;
    entry.busy = undefined;
    if (this.#isCurrent(entry)) this.#open(entry);
    return saved;
  }

  /** Each account as a page shows it. */
  lines(): AccountLine[] {
    const all = [...this.#entries.values()].map((e) => e.account);
    return [...this.#entries.values()].map(({ account, calendarId, status }) => {
      const state = status === undefined ? 'waiting' : status.state === 'off' ? 'error' : status.state;
      return {
        id: account.id,
        name: accountLabel(this.id, account, all),
        calendarId,
        state,
        ...(status?.detail !== undefined && { detail: status.detail }),
      };
    });
  }

  close(): void {
    for (const entry of this.#entries.values()) this.#close(entry);
    this.#entries.clear();
  }

  #opened(account: SavedAccount): Entry {
    const entry: Entry = { account, calendarId: accountCalendarId(this.id, account.id), last: [] };
    this.#open(entry);
    return entry;
  }

  #open(entry: Entry): void {
    entry.status = undefined;
    try {
      entry.session = this.#deps.open({ id: entry.account.id, calendarId: entry.calendarId });
    } catch {
      entry.session = undefined; // it says so when it is asked
    }
  }

  #shut(entry: Entry): void {
    quietly(() => entry.source?.close());
    quietly(() => entry.session?.close());
    entry.source = undefined;
    entry.session = undefined;
  }

  #close(entry: Entry): void {
    this.#shut(entry);
    entry.status = undefined;
  }

  #isCurrent(entry: Entry): boolean {
    return this.#entries.get(entry.account.id) === entry;
  }

  async listEvents(from: Date, to: Date): Promise<CalendarEvent[]> {
    const entries = [...this.#entries.values()];
    const answers = await Promise.all(entries.map((e) => this.#list(e, from, to)));
    return entries.flatMap((entry, i) => {
      const answer = answers[i];
      // One that is gone by now says nothing any more.
      if (!answer || !this.#isCurrent(entry)) return [];
      entry.status = answer.status;
      return answer.events;
    });
  }

  async status(): Promise<ProviderStatus> {
    const said = [...this.#entries.values()].flatMap((entry) =>
      entry.status ? [{ entry, status: entry.status }] : [],
    );
    const all = [...this.#entries.values()].map((e) => e.account);
    // One account alone needs no name in front of what it says.
    const named = this.#entries.size > 1;
    const details = said.flatMap(({ entry, status: { detail } }) =>
      detail === undefined
        ? []
        : [named ? `${accountLabel(this.id, entry.account, all)}: ${detail}` : detail],
    );
    const [lastSync] = said
      .flatMap(({ status }) => status.lastSync ?? [])
      .sort()
      .reverse();
    const state = said.some(({ status }) => status.state === 'needs-auth')
      ? 'needs-auth'
      : said.some(({ status }) => status.state !== 'ok')
        ? 'error'
        : 'ok';
    return {
      state,
      ...(details.length > 0 && { detail: details.join('; ') }),
      attendeesKnown: said.some(({ status }) => status.attendeesKnown),
      ...(lastSync !== undefined && { lastSync }),
    };
  }

  async #list(entry: Entry, from: Date, to: Date): Promise<Answer> {
    await entry.busy;
    const { session } = entry;
    if (!session) return { events: entry.last, status: failed(BROKEN) };
    let source: Source | undefined;
    try {
      source = entry.source ?? session.open();
      entry.source = source;
      const { provider } = source;
      const ask = async () => {
        const events = await provider.listEvents(from, to);
        return { events, status: await provider.status() };
      };
      const { events, status } = await this.#deps.timers.within(ACCOUNT_MS, ask());
      // Another sign-in took its place while it was asked: what it says is of the one before.
      if (entry.session !== session) return { events: entry.last, status: entry.status ?? failed(BROKEN) };
      // It has read nothing since it was opened.
      if (status.state !== 'ok' && status.lastSync === undefined) return { events: entry.last, status };
      entry.last = events.map((e) => ({ ...e, calendarId: entry.calendarId }));
      return { events: entry.last, status };
    } catch (error) {
      // Whatever is wrong with one account, it must not cost the others. One that never answers is left behind.
      const old = source;
      quietly(() => old?.close());
      if (entry.source === source) entry.source = undefined;
      return { events: entry.last, status: failed(error instanceof Late ? LATE : BROKEN) };
    }
  }
}

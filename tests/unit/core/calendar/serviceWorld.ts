import type { AccountId } from '../../../../src/core/calendar/accounts.ts';
import type { SignInResult, SignOutResult } from '../../../../src/core/calendar/graphAuth.ts';
import {
  type AccountOpener,
  CalendarService,
  type CalendarServiceDeps,
  type Identity,
  type Source,
} from '../../../../src/core/calendar/service.ts';
import type { SecretRead } from '../../../../src/core/secrets.ts';
import { defaultSettings, type Settings } from '../../../../src/core/settings/schema.ts';
import type { CalendarEvent, ProviderId, ProviderStatus } from '../../../../src/shared/types.ts';

/** Lets promises that can go on do so. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 100; i++) await Promise.resolve();
}

/** A provider that a test answers for. */
export class FakeProvider {
  readonly id: ProviderId;
  /** What it answers, or 'hang', or an error. */
  answer: CalendarEvent[] | 'hang' | Error = [];
  said: ProviderStatus = { state: 'ok', attendeesKnown: true };
  asked: { from: string; to: string }[] = [];
  closed = 0;
  waiting: { resolve(events: CalendarEvent[]): void; reject(error: Error): void }[] = [];

  constructor(id: ProviderId) {
    this.id = id;
  }

  async status(): Promise<ProviderStatus> {
    return this.said;
  }

  listEvents(from: Date, to: Date): Promise<CalendarEvent[]> {
    this.asked.push({ from: from.toISOString(), to: to.toISOString() });
    const { answer } = this;
    if (answer === 'hang') return new Promise((resolve, reject) => this.waiting.push({ resolve, reject }));
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  }

  source(timeoutMs: number): Source {
    return {
      provider: this,
      timeoutMs,
      close: () => {
        this.closed++;
      },
    };
  }
}

type Timer = { at: number; fn: () => void };
type Calendars = Partial<Settings['calendars']>;

export const CLIENT_ID = '11111111-2222-4333-8444-555555555555';

/** A service with everything around it made up. */
export class World {
  nowMs = Date.parse('2026-11-25T12:00:00Z');
  zone = 'America/Sao_Paulo';
  timers = new Set<Timer>();
  settings: Settings = {
    ...defaultSettings(),
    calendars: { eventkit: true, hiddenIds: [], feeds: [], graph: {}, google: {} },
  };
  problems: string[] = [];
  refuse: string[] = [];
  changes = 0;
  polled = 0;
  written: { titles: string[]; now: boolean }[] = [];
  log: string[] = [];
  requests = 0;
  request: () => Promise<unknown> = async () => {};

  eventkits: FakeProvider[] = [];
  eventkit = new FakeProvider('eventkit');
  graphs: FakeProvider[] = [];
  graph = new FakeProvider('graph');
  /** The sessions of Microsoft accounts that were opened, each with its registration and its account. */
  sessions: { clientId: string; authority?: string; account: string; closed: boolean }[] = [];
  googles: FakeProvider[] = [];
  google = new FakeProvider('google');
  /** The sessions of Google accounts that were opened, each with the owner's own client id when one was set. */
  googleSessions: { clientId: string | undefined; account: string; closed: boolean }[] = [];
  /** The readers of the accounts after the first, by service and account id. */
  readers = new Map<string, FakeProvider>();
  /** Who the browser brings at the next sign-in. */
  brings: Identity = { key: 'key-ana', name: 'ana@example.com' };
  /** Whose saved sign-in each account holds, by service and account id. Not there: it cannot be told. */
  identities = new Map<string, Identity | 'none'>();
  /** The sign-ins that were saved, as service and account id, and whether saving works. */
  kept: string[] = [];
  keeps = true;
  dropped = 0;
  /** The address each sign-in in the browser was given as a hint. */
  hints: (string | undefined)[] = [];
  ids = 0;
  /** The registrations this build has of its own. */
  builtIn: { graph?: string; google?: boolean } = {};
  /** Which account each sign-in and sign-out was asked of, in that order. */
  asked: string[] = [];
  signInResult: () => Promise<SignInResult> = async () => ({ state: 'signed-in', remembered: true });
  signOutResult: () => Promise<SignOutResult> = async () => ({ deleted: true });

  addresses = new Map<string, string>();
  address: (id: string) => Promise<SecretRead> = async (id) => {
    const text = this.addresses.get(id);
    return text === undefined ? { state: 'absent' } : { state: 'found', text };
  };
  feeds = new Map<string, FakeProvider>(); // by address

  readonly service: CalendarService;

  constructor(over: Partial<CalendarServiceDeps> = {}) {
    this.service = new CalendarService({
      now: () => new Date(this.nowMs),
      timeZone: () => this.zone,
      setTimer: (fn, ms) => {
        const timer = { at: this.nowMs + ms, fn };
        this.timers.add(timer);
        return () => this.timers.delete(timer);
      },
      settings: () => ({ settings: this.settings, problems: this.problems }),
      current: () => this.settings,
      setSettings: ({ calendars }) => {
        if (this.refuse.length === 0) this.calendars(calendars);
        return { problems: this.refuse };
      },
      eventkit: {
        open: () => {
          const fake = this.eventkit;
          this.eventkits.push(fake);
          return fake.source(30_000);
        },
        request: () => {
          this.requests++;
          return this.request();
        },
      },
      feeds: {
        address: (id) => this.address(id),
        open: (address) => {
          const provider = this.feed(address);
          return { provider, close: () => provider.closed++ };
        },
      },
      graph: this.opener('graph', ({ clientId, authority }, account) => {
        const session = { clientId, authority, account, closed: false };
        this.sessions.push(session);
        return session;
      }),
      google: this.opener('google', ({ clientId }, account) => {
        const session = { clientId, account, closed: false };
        this.googleSessions.push(session);
        return session;
      }),
      newId: () => `a${++this.ids}`,
      builtIn: () => this.builtIn,
      onChange: () => this.changes++,
      onPolled: () => this.polled++,
      writeSnapshot: (snapshot, now) =>
        this.written.push({ titles: snapshot.events.map((e) => e.title), now }),
      log: (line) => this.log.push(line),
      ...over,
    });
  }

  now(): Date {
    return new Date(this.nowMs);
  }

  /** The reader of an account: the first account of a service has `graph` or `google`. */
  reader(service: AccountId, account: string): FakeProvider {
    if (account === 'main') return this[service];
    const key = `${service}:${account}`;
    const found = this.readers.get(key) ?? new FakeProvider(service);
    this.readers.set(key, found);
    return found;
  }

  /** The accounts of a service as the settings hold them. */
  accounts(service: AccountId) {
    return this.settings.calendars.accounts?.[service];
  }

  private opener<C>(
    service: AccountId,
    opened: (config: C, account: string) => { closed: boolean },
  ): AccountOpener<C> {
    return {
      session: (config, { id }) => {
        const session = opened(config, id);
        return {
          open: () => {
            const reader = this.reader(service, id);
            (service === 'graph' ? this.graphs : this.googles).push(reader);
            return reader.source(60_000);
          },
          signOut: () => {
            this.asked.push(`sign-out ${service} ${id}`);
            return this.signOutResult();
          },
          identity: async () => this.identities.get(`${service}:${id}`),
          close: () => {
            session.closed = true;
          },
        };
      },
      connect: (_config, hint) => {
        this.hints.push(hint);
        return {
          signIn: async () => {
            this.asked.push(`sign-in ${service}`);
            const result = await this.signInResult();
            if (result.state !== 'signed-in') return { result };
            const who = this.brings;
            return {
              result,
              found: {
                ...who,
                save: async (id) => {
                  if (this.keeps) {
                    this.kept.push(`${service}:${id}`);
                    this.identities.set(`${service}:${id}`, who);
                  }
                  return this.keeps;
                },
                drop: async () => {
                  this.dropped++;
                },
              },
            };
          },
          close() {},
        };
      },
    };
  }

  feed(address: string): FakeProvider {
    const found = this.feeds.get(address) ?? new FakeProvider('ics');
    this.feeds.set(address, found);
    return found;
  }

  /** The owner changes the settings about calendars. */
  calendars(change: Calendars): void {
    this.settings = { ...this.settings, calendars: { ...this.settings.calendars, ...change } };
    this.service.settingsChanged();
  }

  /** Time passes and timers run. */
  async pass(ms: number): Promise<void> {
    const end = this.nowMs + ms;
    for (;;) {
      const [next] = [...this.timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at);
      if (!next) break;
      this.timers.delete(next);
      this.nowMs = Math.max(this.nowMs, next.at);
      next.fn();
      await settle();
    }
    this.nowMs = end;
    await settle();
  }

  async start(): Promise<void> {
    this.service.start();
    await settle();
  }

  titles(): string[] {
    const { today, tomorrow } = this.service.agenda(this.now());
    return [...today, ...tomorrow].map((e) => e.title);
  }

  labels(): string[] {
    return this.service.menu(this.now()).map((line) => line.label);
  }
}

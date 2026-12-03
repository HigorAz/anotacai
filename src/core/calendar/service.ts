import type { Agenda, CalendarEvent, CalendarProvider, ProviderId } from '../../shared/types.ts';
import type { Settings } from '../settings/schema.ts';
import { Late, type SetTimer, Timers } from '../timers.ts';
import {
  type AccountOpener,
  AccountSource,
  type Connecting,
  type Found,
  type Source,
} from './accountSource.ts';
import {
  ACCOUNT_IDS,
  type AccountActions,
  type AccountId,
  accountCalendarId,
  accountLabel,
  accountNameOf,
  accountsOf,
  addressIn,
  type GoogleConfig,
  googleConfig,
  MAIN_ACCOUNT,
  MAX_ACCOUNTS,
  ownGoogle,
  type SavedAccount,
} from './accounts.ts';
import { buildAgenda } from './agenda.ts';
import { type AgendaSnapshot, agendaSnapshot } from './agendaSnapshot.ts';
import {
  type AgendaAction,
  type AgendaState,
  agendaView,
  EMPTY_AGENDA_STATE,
  type ProviderReport,
  reduceAgenda,
} from './agendaState.ts';
import { calendarsOf } from './copies.ts';
import { FeedSource, type FeedSourceDeps } from './feeds.ts';
import { applyFilters } from './filters.ts';
import { type GraphConfig, graphConfig } from './graphAuth.ts';
import { attendeeListLine } from './listCount.ts';
import { calendarMenu, joinAddress, type MenuLine, PROVIDER_NAMES } from './menu.ts';
import { PROVIDER_ORDER } from './merge.ts';
import { type PollWindow, pollWindow, sameWindow } from './pollWindow.ts';
import { EventKitError } from './providers/eventkit.ts';
import type { SignInResult, SignOutResult } from './signIn.ts';
import { agendaViewOf, type CalendarActions, type CalendarView } from './view.ts';

export type {
  AccountOpener,
  AccountSession,
  Connecting,
  Found,
  Identity,
  Source,
} from './accountSource.ts';

export type CalendarServiceDeps = {
  now: () => Date;
  timeZone: () => string;
  setTimer: SetTimer;
  /** Reads the settings again. */
  settings: () => { settings: Settings; problems: string[] };
  /** What was read last. */
  current: () => Settings;
  setSettings: (patch: { calendars: Partial<Settings['calendars']> }) => { problems: string[] };
  /** Only on macOS. `request` asks the owner, so only a click leads to it. */
  eventkit?: { open(): Source; request(): Promise<unknown> };
  feeds: Omit<FeedSourceDeps, 'timers'>;
  graph?: AccountOpener<GraphConfig>;
  google?: AccountOpener<GoogleConfig>;
  /** The id of a new account. For tests: it is made up otherwise. */
  newId?: () => string;
  /** The registrations this build has of its own: the client id of Microsoft, and whether it has one of Google. */
  builtIn?: () => { graph?: string; google?: boolean };
  onChange: () => void;
  /** Every provider has answered or had its time. */
  onPolled?: () => void;
  /** For the MCP server, whenever what is shown changes and after each poll. `now`: at quit, before the app ends. */
  writeSnapshot?: (snapshot: AgendaSnapshot, now: boolean) => void;
  log: (line: string) => void;
};

/** The providers stop on their own before: this is for one that never answers. */
export const EVENTKIT_MS = 45_000; // a listing and a status, each 20 s at most
export const GRAPH_MS = 60_000;
const FEEDS_MS = 60_000;

const LATE = 'did not answer in time';
const BROKEN = 'could not be read';
const BAD_CONFIG: Record<AccountId, string> = {
  graph: 'the client id or the tenant in the settings is not valid',
  google: 'the client id in the settings is not valid',
};
const NO_REGISTRATION = 'there is no registration to sign in with: see Settings, Calendars';
const NOT_CONNECTED = 'the settings could not be saved, so the account was not connected';
const NOT_KEPT = 'the sign-in could not be kept encrypted on this computer, so the account was not connected';
const ALREADY = 'this account was already connected: its sign-in was renewed';
const FULL = `no more than ${MAX_ACCOUNTS} accounts can be connected: disconnect one first`;
const STILL_LISTED = 'the settings could not be saved, so the account is still listed';
const LEFT_BEHIND = 'its saved sign-in could not be deleted';
const BAD_NAME = 'this cannot be the name of an account';
// For a disk, or a Keychain that asks the owner, that does not answer.
const LOOK_MS = 10_000;
const ODD = 'gave an answer that could not be read';
const BAD_SETTINGS = 'Some calendar settings could not be read, so what they are about is off';
const NOT_SAVED = 'The settings could not be saved, so the calendar was not turned on';

type Calendars = Settings['calendars'];
type Entry = { source: Source; open(): Source };
type Poll = { window: PollWindow; config: number; done: Promise<void> };
type Answer = Extract<AgendaAction, { type: 'ok' | 'failed' }>;

class OddAnswer extends Error {}

const isText = (v: unknown): v is string => typeof v === 'string';
const isTime = (v: unknown) => isText(v) && Number.isFinite(Date.parse(v));

/** What the rest of the app takes for granted of an event. */
function isEvent(v: unknown): v is CalendarEvent {
  if (typeof v !== 'object' || v === null) return false;
  const e = v as Record<string, unknown>;
  return (
    isText(e.id) &&
    isText(e.providerId) &&
    isText(e.calendarId) &&
    isText(e.title) &&
    isTime(e.start) &&
    isTime(e.end) &&
    typeof e.isAllDay === 'boolean' &&
    isText(e.status) &&
    isText(e.myResponse) &&
    Array.isArray(e.attendees) &&
    typeof e.attendeesKnown === 'boolean' &&
    (e.copies === undefined || Array.isArray(e.copies))
  );
}

const STATES: readonly unknown[] = ['ok', 'needs-auth', 'error', 'off'];

function checked<T>(ok: boolean, value: T): T {
  if (!ok) throw new OddAnswer();
  return value;
}

/** Ends a provider, whatever it does when it ends. */
function closeQuietly(source: Source): void {
  try {
    source.close();
  } catch {
    // It is gone either way.
  }
}

/** A provider that only says what is wrong. */
function broken(id: ProviderId, detail: string): Source {
  const provider: CalendarProvider = {
    id,
    status: async () => ({ state: 'error', detail, attendeesKnown: false }),
    listEvents: async () => [],
  };
  return { provider, timeoutMs: 1000, close() {} };
}

/**
 * The calendars of the running app: asks every provider that the settings turn on, and keeps what they last gave.
 *
 * There is one poll at a time. `refresh` during one gets its answer, or that of one more after it when the window or
 * the settings are others by then. No method rejects.
 */
export class CalendarService {
  readonly #deps: CalendarServiceDeps;
  readonly #timers: Timers;
  readonly #entries = new Map<ProviderId, Entry>();
  #state: AgendaState = EMPTY_AGENDA_STATE;
  #view = agendaView(EMPTY_AGENDA_STATE);
  #held: { view: unknown; key: string; shown: CalendarEvent[] } | undefined;
  #agenda:
    | { shown: CalendarEvent[]; zone: string; second: number; stale: boolean; agenda: Agenda }
    | undefined;
  #request = 0;

  #calendars: Calendars | undefined; // what is in use now
  #badSettings = false;
  #config = 0; // rises when what is asked changes
  #feeds: FeedSource | undefined;
  /** By service: the registration its accounts are signed in through, and the accounts as one provider. */
  #accounts: Partial<Record<AccountId, { key: string; source: AccountSource | undefined }>> = {};
  /** By service: the sign-in that is in the browser now. One at a time. */
  #connecting: Partial<Record<AccountId, { connecting: Connecting; done: Promise<void> }>> = {};
  #learning: Promise<void> | undefined;

  #poll: Poll | undefined;
  #after: Promise<void> | undefined;
  #window: PollWindow | undefined; // the last one asked for
  #written: string | undefined; // what the agenda file holds, apart from when
  #listLines = new Map<ProviderId, string>(); // the last count of whole attendee lists logged, by provider
  #cancelNext = () => {};
  #pollSec = 0;
  #closed = false;

  #asking = false;
  #allowNotice: string | undefined;
  #notices: Partial<Record<AccountId, string>> = {};
  #clicks: Record<AccountId, number> = { graph: 0, google: 0 };

  constructor(deps: CalendarServiceDeps) {
    this.#deps = deps;
    this.#timers = new Timers(deps.setTimer);
  }

  // ---- What is known ----

  /** Merged, before the filters, with the copies that rules need. Not for windows. */
  events(): CalendarEvent[] {
    return this.#view.events;
  }

  /** After the filters. Its events hold copies, so it is not for windows either. */
  agenda(now: Date): Agenda {
    const shown = this.#shown();
    const zone = this.#deps.timeZone();
    const second = Math.floor(now.getTime() / 1000);
    const held = this.#agenda;
    if (
      held?.shown === shown &&
      held.zone === zone &&
      held.second === second &&
      held.stale === this.#view.stale
    )
      return held.agenda;
    const agenda = buildAgenda(shown, now, zone, this.#view.stale);
    this.#agenda = { shown, zone, second, stale: this.#view.stale, agenda };
    return agenda;
  }

  /** Whether any calendar has given a list since the start. */
  known(): boolean {
    return this.#view.providers.some((p) => p.lastSync !== undefined);
  }

  providers(): ProviderReport[] {
    return this.#view.providers;
  }

  /** For the MCP server: what is shown, as it was when the calendars last answered. Undefined before they were asked. */
  snapshot(now: Date): AgendaSnapshot | undefined {
    const old = this.providers().flatMap((p) =>
      p.staleSince === undefined ? [] : [p.staleSince, p.lastSync ?? p.staleSince],
    );
    const at = new Date(Math.min(now.getTime(), ...old.map((t) => Date.parse(t))));
    return this.#window && agendaSnapshot(this.#shown(), { writtenAt: at, until: this.#window.to, now });
  }

  actions(): CalendarActions {
    const eventkit = this.#calendars?.eventkit;
    const accounts = { graph: this.#accountActions('graph'), google: this.#accountActions('google') };
    return {
      allow:
        this.#deps.eventkit !== undefined &&
        this.#calendars !== undefined &&
        (eventkit === undefined || (eventkit && this.#report('eventkit')?.state === 'needs-auth')),
      accounts,
    };
  }

  /** The registration a sign-in to a service goes through now. */
  #configOf(id: AccountId, calendars: Calendars): GraphConfig | GoogleConfig | 'off' | 'invalid' {
    const builtIn = this.#deps.builtIn?.() ?? {};
    return id === 'graph'
      ? graphConfig(calendars.graph, builtIn.graph)
      : googleConfig(calendars.google, builtIn.google === true);
  }

  #accountActions(id: AccountId): AccountActions {
    const calendars = this.#calendars;
    if (!calendars || this.#deps[id] === undefined)
      return { connect: false, own: false, full: false, list: [] };
    const own =
      id === 'graph' ? (calendars.graph.clientId?.trim() ?? '') !== '' : ownGoogle(calendars.google);
    const saved = accountsOf(calendars, id);
    const full = saved.length >= MAX_ACCOUNTS;
    const detail = this.#report(id)?.detail;
    // Without a registration that can be used there are no sessions: the accounts are listed all the same.
    const list =
      this.#accounts[id]?.source?.lines() ??
      saved.map((account) => ({
        id: account.id,
        name: accountLabel(id, account, saved),
        calendarId: accountCalendarId(id, account.id),
        state: 'error' as const,
        ...(detail !== undefined && { detail }),
      }));
    return { connect: typeof this.#configOf(id, calendars) === 'object' && !full, own, full, list };
  }

  /** For windows. */
  windowView(now: Date): CalendarView {
    const { staleSince } = this.#view;
    return {
      agenda: agendaViewOf(this.agenda(now)),
      providers: this.providers(),
      actions: this.actions(),
      ...(staleSince !== undefined && { staleSince }),
    };
  }

  menu(now: Date): MenuLine[] {
    return calendarMenu({
      agenda: this.agenda(now),
      now,
      timeZone: this.#deps.timeZone(),
      providers: this.providers(),
      actions: this.actions(),
      notices: [
        ...(this.#badSettings ? [BAD_SETTINGS] : []),
        ...(this.#allowNotice === undefined ? [] : [this.#allowNotice]),
        ...ACCOUNT_IDS.flatMap((id) => {
          const notice = this.#notices[id];
          return notice === undefined ? [] : [`${PROVIDER_NAMES[id]}: ${notice}`];
        }),
      ],
    });
  }

  /** What opens for a meeting, if anything may. */
  joinAddress(eventId: string, now: Date): string | undefined {
    return joinAddress(this.agenda(now), eventId, { teamsDesktop: this.#deps.current().teamsDesktop });
  }

  /** Merged, without hidden calendars, after the filters. Made again only when one of those changed. */
  #shown(): CalendarEvent[] {
    const key = JSON.stringify([this.#calendars?.hiddenIds, this.#deps.current().filters]);
    if (this.#held?.view === this.#view && this.#held.key === key) return this.#held.shown;
    const hidden = new Set(this.#calendars?.hiddenIds);
    const events = this.#view.events.filter((e) => calendarsOf(e).some((c) => !hidden.has(c.calendarId)));
    const shown = applyFilters(events, this.#deps.current().filters);
    this.#held = { view: this.#view, key, shown };
    return shown;
  }

  #report(id: ProviderId): ProviderReport | undefined {
    return this.#view.providers.find((p) => p.id === id);
  }

  // ---- When to ask ----

  start(): void {
    void this.refresh();
  }

  /** For a display tick: asks again when the local day or the zone is another one. */
  tick(now: Date): void {
    if (this.#closed || !this.#window) return;
    if (!sameWindow(this.#window, pollWindow(now, this.#deps.timeZone()))) void this.refresh();
  }

  /** After a sleep: what is under way was asked before it. */
  wake(): void {
    void this.refresh(true);
  }

  settingsChanged(): void {
    if (this.#closed) return;
    const before = this.#config;
    this.#sync();
    if (this.#config !== before) void this.refresh();
    else if (this.#pollSec !== this.#deps.current().calendarPollSec) this.#schedule();
    this.#tell(this.#deps.onChange);
    this.#publish(false);
  }

  /** A feed has another address. */
  feedChanged(id: string): void {
    if (this.#closed || !this.#feeds) return;
    this.#feeds.reopen(id);
    this.#config++;
    this.#dispatch({ type: 'forgotten', providerId: 'ics', request: this.#request, calendarId: id });
    void this.refresh();
  }

  /** Ends with the poll that answers it. `fresh`: not with one that is under way. */
  async refresh(fresh = false): Promise<void> {
    if (this.#closed) return;
    this.#sync();
    const window = pollWindow(this.#deps.now(), this.#deps.timeZone());
    const poll = this.#poll;
    if (poll) {
      if (!fresh && poll.config === this.#config && sameWindow(poll.window, window)) return poll.done;
      this.#after ??= poll.done.then(() => {
        this.#after = undefined;
        return this.refresh();
      });
      return this.#after;
    }
    const asked = [...this.#entries].map(([id, entry]) => ({ id, entry }));
    const started: Poll = { window, config: this.#config, done: Promise.resolve() };
    this.#poll = started;
    this.#window = window;
    this.#schedule();
    started.done = Promise.allSettled(asked.map(({ id, entry }) => this.#ask(id, entry, window))).then(() => {
      this.#poll = undefined;
      this.#publish(true);
      this.#learnAll();
      this.#tell(this.#deps.onPolled);
    });
    return started.done;
  }

  #schedule(): void {
    this.#cancelNext();
    this.#pollSec = this.#deps.current().calendarPollSec;
    this.#cancelNext = this.#timers.after(this.#pollSec * 1000, () => {
      this.#schedule(); // also when it joins a poll that takes longer than the time between two
      void this.refresh();
    });
  }

  /** Nothing is left running, and nothing is asked or told after it. */
  close(): void {
    if (this.#closed) return;
    // Before any calendar answered there is nothing to say: the file of the last run stays.
    if (this.known()) this.#publish(false, true);
    this.#closed = true;
    this.#timers.close();
    for (const { source } of this.#entries.values()) closeQuietly(source);
    this.#entries.clear();
    for (const id of ACCOUNT_IDS) {
      this.#accounts[id]?.source?.close();
      this.#connecting[id]?.connecting.close();
    }
  }

  // ---- What to ask ----

  /** Opens and closes providers so that they are those of the settings. */
  #sync(): void {
    const { settings, problems } = this.#deps.settings();
    // A file that cannot be used now says nothing about calendars: another program may hold it for a moment.
    if (this.#calendars && problems.some((p) => p === 'file' || p === 'missing')) return;
    const { calendars } = settings;
    this.#badSettings = problems.some((p) => p.split('.')[0] === 'calendars');
    this.#calendars = calendars;
    this.#syncEventKit(calendars);
    this.#syncFeeds(calendars);
    for (const id of ACCOUNT_IDS) this.#syncAccounts(id, calendars);
  }

  #syncEventKit({ eventkit }: Calendars): void {
    const { open } = this.#deps.eventkit ?? {};
    const wanted = eventkit === true && open !== undefined;
    if (wanted && !this.#entries.has('eventkit')) this.#add('eventkit', open);
    if (!wanted) this.#remove('eventkit');
    if (eventkit !== undefined) this.#allowNotice = undefined;
  }

  #syncFeeds({ feeds }: Calendars): void {
    if (feeds.length === 0) {
      this.#remove('ics');
      this.#feeds = undefined;
      return;
    }
    if (!this.#feeds) {
      this.#feeds = this.#openFeeds(feeds);
      this.#add('ics', () => {
        const source = this.#feeds as FeedSource;
        return { provider: source, timeoutMs: FEEDS_MS, close: () => source.close() };
      });
      return;
    }
    const before = this.#feeds.ids().join();
    const feedsNow = this.#feeds;
    for (const calendarId of feedsNow.set(feeds)) {
      const detail = feedsNow.detail(); // what the feeds that are left said
      this.#dispatch({ type: 'forgotten', providerId: 'ics', request: this.#request, calendarId, detail });
    }
    if (this.#feeds.ids().join() !== before) this.#config++;
  }

  #openFeeds(feeds: Calendars['feeds']): FeedSource {
    const source = new FeedSource({ ...this.#deps.feeds, timers: this.#timers });
    source.set(feeds);
    return source;
  }

  /** Opens and closes the accounts of a service so that they are those of the settings, under its registration. */
  #syncAccounts(id: AccountId, calendars: Calendars): void {
    const opener = this.#deps[id] as AccountOpener<unknown> | undefined;
    const list = opener ? accountsOf(calendars, id) : [];
    const config = this.#configOf(id, calendars);
    const key = list.length > 0 ? JSON.stringify(config) : '"none"';
    const held = this.#accounts[id];
    if ((held?.key ?? '"none"') === key) {
      const source = held?.source;
      if (!source) return;
      const before = source.ids().join();
      for (const calendarId of source.set(list))
        this.#dispatch({ type: 'forgotten', providerId: id, request: this.#request, calendarId });
      if (source.ids().join() !== before) this.#config++;
      return;
    }
    // The first account, the last one gone, or another registration: a sign-in belongs to the one it was made with.
    this.#remove(id);
    held?.source?.close();
    delete this.#accounts[id];
    delete this.#notices[id];
    this.#clicks[id]++;
    if (list.length === 0 || !opener) return;
    if (typeof config !== 'object') {
      this.#accounts[id] = { key, source: undefined };
      this.#add(id, () => broken(id, config === 'off' ? NO_REGISTRATION : BAD_CONFIG[id]));
      return;
    }
    const source = new AccountSource({
      service: id,
      open: (account) => opener.session(config, account),
      timers: this.#timers,
    });
    source.set(list);
    this.#accounts[id] = { key, source };
    // Each account has its own time to answer in: what never answers is left behind there.
    this.#add(id, () => ({ provider: source, timeoutMs: GRAPH_MS, close() {} }));
  }

  #add(id: ProviderId, open: () => Source): void {
    const safely = () => {
      try {
        return open();
      } catch {
        return broken(id, BROKEN); // one that cannot be opened must not cost the others
      }
    };
    this.#entries.set(id, { source: safely(), open: safely });
    this.#config++;
  }

  #remove(id: ProviderId): void {
    const entry = this.#entries.get(id);
    if (!entry) return;
    this.#entries.delete(id);
    closeQuietly(entry.source);
    this.#config++;
    this.#dispatch({ type: 'removed', providerId: id, request: this.#request });
  }

  // ---- The answers ----

  async #ask(id: ProviderId, entry: Entry, window: PollWindow): Promise<void> {
    const { source } = entry;
    const request = ++this.#request;
    let answer: Answer;
    let late = false;
    try {
      answer = await this.#timers.within(source.timeoutMs, this.#answer(id, source, window, request));
    } catch (error) {
      late = error instanceof Late;
      answer = this.#failure(id, request, error);
    }
    if (this.#closed || this.#entries.get(id) !== entry || entry.source !== source) return;
    if (late) this.#renew(id, entry);
    this.#dispatch(answer);
  }

  /** One that never answers is left behind. What it may still say is not heard. */
  #renew(id: ProviderId, entry: Entry): void {
    closeQuietly(entry.source);
    if (id === 'ics') this.#feeds = this.#openFeeds(this.#calendars?.feeds ?? []);
    entry.source = entry.open();
  }

  async #answer(id: ProviderId, { provider }: Source, window: PollWindow, request: number): Promise<Answer> {
    const given: unknown = await provider.listEvents(new Date(window.from), new Date(window.to));
    const events = checked(Array.isArray(given) && given.every(isEvent), given as CalendarEvent[]);
    const status: unknown = await provider.status();
    const fields = (typeof status === 'object' && status !== null ? status : {}) as Record<string, unknown>;
    checked(
      STATES.includes(fields.state) &&
        typeof fields.attendeesKnown === 'boolean' &&
        (fields.detail === undefined || isText(fields.detail)) &&
        (fields.lastSync === undefined || isTime(fields.lastSync)),
      undefined,
    );
    const { state, detail, attendeesKnown, lastSync } = status as Awaited<
      ReturnType<CalendarProvider['status']>
    >;
    const asked = { providerId: id, request, at: this.#deps.now().toISOString() };
    if (state === 'ok')
      return { ...asked, type: 'ok', events, attendeesKnown, ...(detail !== undefined && { detail }) };
    const failed = {
      ...asked,
      type: 'failed' as const,
      state: state === 'needs-auth' ? state : ('error' as const),
    };
    // One that never worked since it was opened has nothing to show yet: what was shown before stays.
    if (lastSync === undefined) return { ...failed, reason: detail ?? BROKEN };
    return { ...failed, reason: detail ?? BROKEN, events, attendeesKnown, lastSync };
  }

  /** Only the words of our own errors are shown: those of others may hold private data. */
  #failure(providerId: ProviderId, request: number, error: unknown): Answer {
    const known = error instanceof EventKitError ? error : undefined;
    return {
      type: 'failed',
      providerId,
      request,
      at: this.#deps.now().toISOString(),
      state: known?.state === 'needs-auth' ? 'needs-auth' : 'error',
      reason: known?.message ?? (error instanceof Late ? LATE : error instanceof OddAnswer ? ODD : BROKEN),
    };
  }

  #dispatch(action: AgendaAction): void {
    const before = this.#state;
    this.#state = reduceAgenda(before, action);
    if (this.#state === before) return;
    const old = this.#view;
    this.#view = agendaView(this.#state);
    for (const id of PROVIDER_ORDER) {
      const was = old.providers.find((p) => p.id === id)?.state ?? 'off';
      const is = this.#report(id)?.state ?? 'off';
      if (is !== was) this.#deps.log(`calendar ${id}: ${is}`);
      const lists = attendeeListLine(id, this.#state[id]?.events ?? []);
      if (lists !== undefined && lists !== this.#listLines.get(id)) this.#deps.log(lists);
      if (lists !== undefined) this.#listLines.set(id, lists);
    }
    this.#tell(this.#deps.onChange);
    this.#publish(false);
  }

  /** Writes the agenda file when it says something else now, or a poll ended. */
  #publish(polled: boolean, now = false): void {
    const { writeSnapshot } = this.#deps;
    if (!writeSnapshot || (this.#closed && !now)) return;
    try {
      const snapshot = this.snapshot(this.#deps.now());
      if (!snapshot) return;
      const key = JSON.stringify([snapshot.events, snapshot.until]);
      if (!polled && !now && key === this.#written) return;
      this.#written = key;
      writeSnapshot(snapshot, now);
    } catch {
      this.#deps.log('calendar: the agenda file was not written');
    }
  }

  /** What a listener does with it must not end a poll. */
  #tell(listener: (() => void) | undefined): void {
    if (this.#closed) return;
    try {
      listener?.();
    } catch {
      this.#deps.log('calendar: a change was not told');
    }
  }

  // ---- What a click does ----

  /** Asks for access to the calendar of this Mac. Only for a click of the owner. */
  async allow(): Promise<void> {
    const { eventkit } = this.#deps;
    if (this.#closed || this.#asking || !eventkit || !this.actions().allow) return;
    this.#asking = true;
    try {
      if (this.#calendars?.eventkit === undefined) {
        const { problems } = this.#deps.setSettings({ calendars: { eventkit: true } });
        this.#allowNotice = problems.length > 0 ? NOT_SAVED : undefined;
        if (problems.length > 0) {
          this.#tell(this.#deps.onChange);
          return;
        }
      }
      await eventkit.request();
    } catch {
      this.#deps.log('calendar eventkit: request failed');
    } finally {
      this.#asking = false;
    }
    await this.refresh(true);
  }

  /** The accounts of a service, saved. False when they could not be. */
  #saveAccounts(id: AccountId, list: SavedAccount[]): boolean {
    const calendars = this.#calendars;
    if (!calendars) return false;
    // `connected` is for a build from before there could be several, which knows the first account only.
    const connected = list.some((a) => a.id === MAIN_ACCOUNT);
    try {
      const { problems } = this.#deps.setSettings({
        calendars: {
          accounts: { ...calendars.accounts, [id]: list },
          [id]: { ...calendars[id], connected },
        },
      });
      if (problems.length > 0) return false;
    } catch {
      return false;
    }
    this.#sync();
    return true;
  }

  #newId(taken: SavedAccount[]): string {
    for (;;) {
      const id = this.#deps.newId?.() ?? Math.random().toString(36).slice(2, 10).padEnd(8, '0');
      if (id !== MAIN_ACCOUNT && !taken.some((a) => a.id === id)) return id;
    }
  }

  /**
   * Only for a click of the owner: signs in to one more account of a service, or again to one that needs it.
   * Whichever account the browser brings is placed by what the service calls it: its saved sign-in is renewed
   * when it is connected already, and it is added when it is not. So no account ever takes the place of
   * another. While the page is open, a second click opens it again.
   */
  async connect(id: AccountId, accountId?: string): Promise<void> {
    const calendars = this.#calendars;
    const opener = this.#deps[id] as AccountOpener<unknown> | undefined;
    if (this.#closed || !calendars || !opener) return;
    const running = this.#connecting[id];
    if (running) {
      void running.connecting.signIn().catch(() => {});
      return running.done;
    }
    const config = this.#configOf(id, calendars);
    if (typeof config !== 'object') return;
    const saved = accountsOf(calendars, id);
    const wanted = saved.find((a) => a.id === accountId);
    if (accountId !== undefined && !wanted) return;
    if (!wanted && saved.length >= MAX_ACCOUNTS) return this.#tellAccount(id, ++this.#clicks[id], [FULL]);
    let connecting: Connecting;
    try {
      connecting = opener.connect(config, wanted && addressIn(wanted.name));
    } catch {
      return this.#tellAccount(id, ++this.#clicks[id], [BROKEN]);
    }
    const entry = { connecting, done: Promise.resolve() };
    this.#connecting[id] = entry;
    const click = ++this.#clicks[id];
    entry.done = this.#signedIn(id, connecting, { registration: JSON.stringify(config), click }, accountId)
      .catch(() => this.#deps.log(`calendar ${id}: a sign-in was not placed`))
      .finally(() => {
        if (this.#connecting[id] === entry) delete this.#connecting[id];
        connecting.close();
      });
    return entry.done;
  }

  async #signedIn(
    id: AccountId,
    connecting: Connecting,
    { registration, click }: { registration: string; click: number },
    wanted?: string,
  ): Promise<void> {
    const { result, found } = await connecting
      .signIn()
      .catch(() => ({ result: { state: 'unknown', text: BROKEN } as SignInResult, found: undefined }));
    if (this.#closed) return;
    const said = result.state === 'cancelled' || !('text' in result) ? undefined : result.text;
    // A sign-in that came to nothing is not told after another click.
    if (result.state !== 'signed-in' || !found) return this.#tellAccount(id, click, [said, result.warning]);
    const calendars = this.#calendars;
    // The registration changed while the browser was open: this sign-in is of the one before.
    if (!calendars || JSON.stringify(this.#configOf(id, calendars)) !== registration) return found.drop();
    const notice = await this.#place(id, found, wanted);
    if (this.#closed) return;
    this.#tellAccount(id, ++this.#clicks[id], [notice]);
    await this.refresh(true);
  }

  /** Gives a sign-in from the browser its account. Answers with what the owner is told, if anything. */
  async #place(id: AccountId, found: Found, wantedId?: string): Promise<string | undefined> {
    const empty = await this.#learn(id);
    const calendars = this.#calendars;
    if (!calendars) return NOT_CONNECTED;
    const saved = accountsOf(calendars, id);
    const label = (account: SavedAccount, all = saved) => accountLabel(id, account, all);
    const wanted = saved.find((a) => a.id === wantedId);
    const same = saved.find((a) => a.key === found.key);
    // An account with no saved sign-in at all takes the one that was asked for it.
    const target = same ?? (wanted && wanted.key === undefined && empty.has(wanted.id) ? wanted : undefined);
    if (target) {
      const source = this.#accounts[id]?.source;
      const write = () => found.save(target.id);
      if (!(await (source ? source.replace(target.id, write) : write()))) return NOT_KEPT;
      const name = target.name.trim() === '' ? (found.name ?? '') : target.name;
      if (name !== target.name || target.key !== found.key)
        this.#saveAccounts(
          id,
          saved.map((a) => (a.id === target.id ? { ...a, name, key: found.key } : a)),
        );
      if (wanted && wanted.id !== target.id)
        return `${label(target)} was signed in to; ${label(wanted)} still needs a sign-in`;
      return wantedId === undefined ? ALREADY : undefined;
    }
    if (saved.length >= MAX_ACCOUNTS) {
      await found.drop();
      return FULL;
    }
    const account: SavedAccount = { id: this.#newId(saved), name: found.name ?? '', key: found.key };
    if (!(await found.save(account.id))) return NOT_KEPT;
    const all = [...saved, account];
    if (!this.#saveAccounts(id, all)) {
      // Nothing must stay saved of an account that is not listed.
      await this.#forget(id, account.id);
      return NOT_CONNECTED;
    }
    return wanted
      ? `${label(account, all)} was added; ${label(wanted, all)} still needs a sign-in`
      : undefined;
  }

  /** Signs an account out through a session of its own, for one that is in no list. */
  async #forget(id: AccountId, accountId: string): Promise<void> {
    const calendars = this.#calendars;
    const opener = this.#deps[id] as AccountOpener<unknown> | undefined;
    const config = calendars && this.#configOf(id, calendars);
    if (!opener || typeof config !== 'object') return;
    try {
      const session = opener.session(config, { id: accountId, calendarId: accountCalendarId(id, accountId) });
      await session.signOut().catch(() => {});
      session.close();
    } catch {
      this.#deps.log(`calendar ${id}: a sign-in that is not in use could not be deleted`);
    }
  }

  /**
   * Fills in what the service calls each account that the settings do not say it of yet (the account that
   * was connected before there could be several), and its address when its name is empty. Gives the accounts
   * that have no saved sign-in at all.
   */
  async #learn(id: AccountId): Promise<Set<string>> {
    const empty = new Set<string>();
    const source = this.#accounts[id]?.source;
    const calendars = this.#calendars;
    if (!source || !calendars) return empty;
    let changed = false;
    const list = await Promise.all(
      accountsOf(calendars, id).map(async (account) => {
        if (account.key !== undefined) return account;
        const session = source.session(account.id);
        const who = session
          ? await this.#timers.within(LOOK_MS, session.identity()).catch(() => undefined)
          : undefined;
        if (who === 'none') empty.add(account.id);
        if (typeof who !== 'object') return account;
        changed = true;
        const name = account.name.trim() === '' ? (who.name ?? '') : account.name;
        return { ...account, key: who.key, name };
      }),
    );
    if (changed && !this.#closed) this.#saveAccounts(id, list);
    return empty;
  }

  /** After a poll: once an account without a key has answered, what the service calls it can be read. */
  #learnAll(): void {
    if (this.#learning || this.#closed) return;
    const calendars = this.#calendars;
    const due = ACCOUNT_IDS.filter((id) => {
      const lines = this.#accounts[id]?.source?.lines() ?? [];
      const keyless = calendars ? accountsOf(calendars, id).filter((a) => a.key === undefined) : [];
      return keyless.some((a) => lines.find((l) => l.id === a.id)?.state === 'ok');
    });
    if (due.length === 0) return;
    this.#learning = Promise.all(due.map((id) => this.#learn(id)))
      .then(() => this.#tell(this.#deps.onChange))
      .catch(() => {})
      .finally(() => {
        this.#learning = undefined;
      });
  }

  /**
   * Only for a click of the owner: one account is signed out, its saved sign-in is deleted and it leaves the
   * list. The other accounts are not touched.
   */
  async disconnect(id: AccountId, accountId: string): Promise<void> {
    const calendars = this.#calendars;
    if (this.#closed || !calendars) return;
    if (!accountsOf(calendars, id).some((a) => a.id === accountId)) return;
    const session = this.#accounts[id]?.source?.session(accountId);
    const click = ++this.#clicks[id];
    const result: SignOutResult = session
      ? await session.signOut().catch(() => ({ deleted: false, warning: 'the sign-out failed' }))
      : { deleted: false, warning: LEFT_BEHIND };
    if (this.#closed) return;
    const now = this.#calendars ?? calendars;
    const left = accountsOf(now, id).filter((a) => a.id !== accountId);
    const saved = this.#saveAccounts(id, left);
    const said = [result.deleted ? undefined : result.warning, saved ? undefined : STILL_LISTED];
    // Saving the accounts may have closed the provider, which counts as another click.
    this.#tellAccount(id, saved ? ++this.#clicks[id] : click, said);
    void this.refresh(true);
  }

  /** Every account of a service, as when its registration goes: a sign-in belongs to the one it was made with. */
  async disconnectAll(id: AccountId): Promise<void> {
    const calendars = this.#calendars;
    if (!calendars) return;
    for (const { id: accountId } of accountsOf(calendars, id)) await this.disconnect(id, accountId);
  }

  /** Only for the owner: another name for an account. An empty one gives it back its plain one. */
  rename(id: AccountId, accountId: string, given: string): void {
    const calendars = this.#calendars;
    if (this.#closed || !calendars) return;
    const saved = accountsOf(calendars, id);
    const name = accountNameOf(given);
    if (!saved.some((a) => a.id === accountId)) return;
    if (name === undefined) {
      this.#tellAccount(id, ++this.#clicks[id], [BAD_NAME]);
      return;
    }
    const done = this.#saveAccounts(
      id,
      saved.map((a) => (a.id === accountId ? { ...a, name } : a)),
    );
    this.#tellAccount(id, ++this.#clicks[id], [done ? undefined : NOT_SAVED]);
  }

  /** What the last click came to, unless there was another one since. */
  #tellAccount(id: AccountId, click: number, said: (string | undefined)[]): void {
    if (this.#closed || click !== this.#clicks[id]) return;
    const words = said.filter((s) => s !== undefined).join('; ');
    if (words === '') delete this.#notices[id];
    else this.#notices[id] = words;
    this.#tell(this.#deps.onChange);
  }
}

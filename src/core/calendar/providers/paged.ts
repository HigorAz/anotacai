import type { CalendarEvent, CalendarProvider, ProviderId, ProviderStatus } from '../../../shared/types.ts';
import type { NormalizedEvent } from '../event.ts';
import { SignInFailure } from '../signIn.ts';

// Calendars of an account that are read over HTTPS with a token, page after page: Microsoft Graph and Google
// Calendar. What is of one service (its addresses, its headers, how a page and an event are read, its words)
// comes in as a `PagedSpec`; the limits, the one poll at a time and the last good copy are here.

const MAX_PAGES = 50;
const MB = 1024 * 1024;
const MAX_BYTES = 10 * MB; // one answer
const MAX_ALL_BYTES = 50 * MB; // one calendar in one poll
const TIMEOUT_MS = 15_000;
const MAX_WAIT_MS = 15 * 60_000;
const AT_ONCE = 4; // what Outlook allows one app on one mailbox

type State = 'needs-auth' | 'error';

/** A failure in words of our own: those of fetch, of the sign-in and of the service may hold private data. */
class PageFailure extends Error {
  readonly state: State;
  readonly missing: boolean; // the calendar was not found
  constructor(reason: string, state: State = 'error', missing = false) {
    super(reason);
    this.state = state;
    this.missing = missing;
  }
}

/** The service does not take the token. */
class Refused extends PageFailure {
  constructor(words: string) {
    super(words, 'needs-auth');
  }
}

/** A calendar of the account. In a message it is its `name`, never its id. No `path`: its id is not valid. */
export type PagedCalendar = { name: string; calendarId: string; path: string | undefined };

/** A page as it was read: its entries, and the address of the next one, undefined on the last. */
export type Page = { value: unknown[]; next: unknown };

/** What is of one service. */
export type PagedSpec = {
  id: ProviderId;
  /** The token goes nowhere else: every address asked is on it. */
  origin: string;
  /** Besides `accept` and `authorization`. */
  headers: Record<string, string>;
  calendars: PagedCalendar[];
  /** What follows a calendar's path for a window, with its question mark. */
  query(from: Date, to: Date): string;
  /** `undefined`: the answer is not a page. `address` is the one that was asked. */
  parse(body: unknown, address: string): Page | undefined;
  /** Throws for an entry that cannot be read. `undefined`: not an event to show. */
  normalize(entry: object, calendarId: string): NormalizedEvent | undefined;
  words: {
    notSignedIn: string; // the detail when no account is signed in
    signInAgain: string;
    askedToWait: string; // followed by the time
  };
};

export type PagedOptions = {
  /**
   * Undefined when no account is signed in. Only a `SignInError` says why there is none otherwise. Opens
   * nothing. With `forceRefresh` a token that was given before is not given again.
   */
  getToken(forceRefresh?: boolean): Promise<string | undefined>;
  fetch: typeof fetch;
  now(): Date;
};

type Calendar = PagedCalendar;
type Read = { events: NormalizedEvent[]; bad: number; cut: boolean };
type Answer = Read | PageFailure;

/** The last good answer of a calendar, and when it came. */
type Copy = { events: NormalizedEvent[]; at: string };

/** What a piece of work gives within 15 seconds and before the poll is ended. `stop` rejects then. */
async function limited<T>(
  reason: string,
  poll: AbortSignal,
  work: (signal: AbortSignal, stop: Promise<never>) => Promise<T>,
): Promise<T> {
  if (poll.aborted) throw new PageFailure(reason);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, poll]);
  const stop = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(new PageFailure(reason)));
  });
  stop.catch(() => {});
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await Promise.race([work(signal, stop), stop]);
  } finally {
    clearTimeout(timer);
  }
}

/** How much a calendar has answered in a poll. */
type Budget = { read: number };

async function readBody(response: Response, stop: Promise<never>, budget: Budget): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), stop]);
      if (done) break;
      size += value.length;
      budget.read += value.length;
      if (size > MAX_BYTES) throw new PageFailure('larger than 10 MB');
      if (budget.read > MAX_ALL_BYTES) throw new PageFailure('larger than 50 MB in all');
      parts.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    reader.cancel().catch(() => {}); // a no-op when the end was reached
  }
  parts.push(decoder.decode());
  return parts.join('');
}

function parsePage(text: string, address: string, spec: PagedSpec): Page {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    // The message of JSON.parse quotes the text.
  }
  const page = spec.parse(body, address);
  if (!page) throw new PageFailure('the answer could not be read');
  return page;
}

/** The token goes nowhere else: the address must be on the service itself. */
function nextAddress(next: unknown, origin: string): string {
  const url = typeof next === 'string' ? URL.parse(next) : null;
  if (url?.origin !== origin || url.username !== '' || url.password !== '')
    throw new PageFailure('the next page is at an address that is not allowed');
  return url.href;
}

/** Seconds, or a date as HTTP writes it. At most 15 minutes, 0 when there is nothing usable. */
function waitOf(response: Response, now: number): number {
  const value = response.headers.get('retry-after')?.trim() ?? '';
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : / GMT$/.test(value) ? Date.parse(value) - now : 0;
  return ms > 0 ? Math.min(ms, MAX_WAIT_MS) : 0; // NaN is not more than 0
}

const MARGIN = 14 * 3_600_000; // a date starts up to 14 hours before or after it does in UTC

function inWindow(e: NormalizedEvent, from: number, to: number): boolean {
  const margin = e.isAllDay ? MARGIN : 0;
  return Date.parse(e.end) + margin >= from && Date.parse(e.start) - margin < to;
}

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

function problems({ events, bad, cut }: Read): string[] {
  const unknown = events.filter((e) => e.unknownZone !== undefined).length;
  return [
    ...(cut ? ['too many events, some are missing'] : []),
    ...(bad > 0 ? [`${count(bad, 'event', 'events')} could not be read`] : []),
    ...(unknown > 0 ? [`${count(unknown, 'event', 'events')} with an unknown time zone`] : []),
  ];
}

type Window = { from: Date; to: Date };

/** One poll. There is never more than one, so never more than 4 requests at once. */
class Poll {
  readonly window: Window;
  readonly controller = new AbortController();
  result: Promise<CalendarEvent[]> = Promise.resolve([]);
  token = '';
  refreshed: Promise<string> | undefined; // asked for at most once

  constructor(window: Window) {
    this.window = window;
  }

  get forgotten(): boolean {
    return this.controller.signal.aborted;
  }

  answers({ from, to }: Window): boolean {
    const mine = this.window;
    return !this.forgotten && +mine.from === +from && +mine.to === +to;
  }
}

/** Calendars of an account at a service that gives the occurrences of series itself. */
export class PagedProvider implements CalendarProvider {
  readonly id: ProviderId;
  readonly #options: PagedOptions;
  readonly #spec: PagedSpec;
  readonly #calendars: Calendar[];
  readonly #copies = new Map<string, Copy>();
  readonly #missing = new Map<string, number>(); // how many polls in a row did not find a calendar
  #status: ProviderStatus = { state: 'ok', detail: 'not read yet', attendeesKnown: false };
  #waitUntil = 0; // the service asked not to be called before
  #poll: Poll | undefined;

  constructor(options: PagedOptions, spec: PagedSpec) {
    this.#options = options;
    this.#spec = spec;
    this.id = spec.id;
    this.#calendars = spec.calendars;
  }

  async status(): Promise<ProviderStatus> {
    return this.#status;
  }

  /** For sign-out: another account must not see these events. Ends a poll under way. */
  forget(): void {
    this.#poll?.controller.abort();
    this.#copies.clear();
    this.#missing.clear();
    this.#waitUntil = 0;
    this.#status = { state: 'needs-auth', detail: this.#spec.words.notSignedIn, attendeesKnown: false };
  }

  /** One poll at a time: a call for the same window gets the answer under way, another one waits. */
  async listEvents(from: Date, to: Date): Promise<CalendarEvent[]> {
    const query = this.#spec.query(from, to);
    const window = { from: new Date(from), to: new Date(to) }; // the caller may change its own
    // A forgotten poll answers no window, so what comes after it waits for its end.
    while (this.#poll && !this.#poll.answers(window)) await this.#poll.result.catch(() => {});
    if (!this.#poll) {
      const poll = new Poll(window);
      this.#poll = poll;
      poll.result = this.#run(poll, query).finally(() => {
        this.#poll = undefined;
      });
    }
    return [...(await this.#poll.result)];
  }

  async #run(poll: Poll, query: string): Promise<CalendarEvent[]> {
    const { from, to } = poll.window;
    const answers = await this.#ask(poll, query);
    if (poll.forgotten) return [];

    const at = this.#options.now().toISOString();
    const events: NormalizedEvent[] = [];
    const details: string[] = [];
    const shown: string[] = []; // when the copies shown came
    let state: ProviderStatus['state'] = 'ok';
    let worked = false;
    for (const [i, { name, calendarId }] of this.#calendars.entries()) {
      const answer = answers instanceof PageFailure ? answers : answers[i];
      if (answer === undefined) continue;
      if (answer !== answers) this.#count(calendarId, answer);
      if (answer instanceof PageFailure) {
        const copy = this.#copies.get(calendarId);
        if (copy) {
          events.push(...copy.events.filter((e) => inWindow(e, from.getTime(), to.getTime())));
          shown.push(copy.at);
        }
        if (state !== 'needs-auth') state = answer.state;
        const age = copy ? `, showing its last copy, from ${copy.at}` : '';
        const gone = (this.#missing.get(calendarId) ?? 0) >= 2;
        const reason = gone ? 'not found, it may have been deleted' : answer.message;
        if (answer !== answers) details.push(`${name}: ${reason}${age}`);
        continue;
      }
      worked = true;
      this.#copies.set(calendarId, { events: answer.events, at });
      events.push(...answer.events);
      if (answer.cut && state === 'ok') state = 'error';
      details.push(...problems(answer).map((p) => `${name}: ${p}`));
    }
    if (answers instanceof PageFailure) {
      const oldest = shown.sort()[0];
      details.push(answers.message + (oldest ? `, showing the last copy, from ${oldest}` : ''));
    }
    const lastSync = worked ? at : this.#status.lastSync;
    this.#status = {
      state,
      ...(details.length > 0 && { detail: details.join('; ') }),
      attendeesKnown: state === 'ok' || events.some((e) => e.attendeesKnown),
      ...(lastSync !== undefined && { lastSync }),
    };
    return events.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  }

  /** A calendar that two polls in a row did not find is gone, and its events with it. */
  #count(calendarId: string, answer: Answer): void {
    if (!(answer instanceof PageFailure) || !answer.missing) {
      this.#missing.delete(calendarId);
      return;
    }
    const times = (this.#missing.get(calendarId) ?? 0) + 1;
    this.#missing.set(calendarId, times);
    if (times >= 2) this.#copies.delete(calendarId);
  }

  /** One answer for each calendar, or the reason why none was asked for. */
  async #ask(poll: Poll, query: string): Promise<Answer[] | PageFailure> {
    try {
      this.#checkWait();
      poll.token = await this.#token(poll, false);
      const answers: Answer[] = [];
      for (let i = 0; i < this.#calendars.length; i += AT_ONCE) {
        const some = this.#calendars.slice(i, i + AT_ONCE);
        answers.push(...(await Promise.all(some.map((c) => this.#read(c, query, poll)))));
      }
      return answers;
    } catch (error) {
      return asFailure(error);
    }
  }

  async #token(poll: Poll, forceRefresh: boolean): Promise<string> {
    const unknown = 'the sign-in could not be checked';
    const ask = () => this.#options.getToken(forceRefresh);
    const token = await limited(unknown, poll.controller.signal, ask).catch((error) => {
      if (error instanceof SignInFailure) throw new PageFailure(error.message, error.state);
      throw new PageFailure(unknown);
    });
    if (!token) throw new PageFailure(this.#spec.words.notSignedIn, 'needs-auth');
    return token;
  }

  #checkWait(): void {
    const left = this.#waitUntil - this.#options.now().getTime();
    if (left > 0 && left <= MAX_WAIT_MS)
      throw new PageFailure(`${this.#spec.words.askedToWait} ${new Date(this.#waitUntil).toISOString()}`);
  }

  async #read(calendar: Calendar, query: string, poll: Poll): Promise<Answer> {
    const read: Read = { events: [], bad: 0, cut: false };
    const budget: Budget = { read: 0 };
    const seen = new Set<string>();
    try {
      if (calendar.path === undefined) throw new PageFailure('the calendar id is not valid');
      let address = new URL(`${this.#spec.origin}${calendar.path}${query}`).href;
      for (let pages = 1; ; pages++) {
        seen.add(address);
        const { value, next } = await this.#page(address, poll, budget).catch((error) => {
          // Only the first page is the calendar: a later one may just have run out.
          if (pages > 1 && error instanceof PageFailure && error.missing)
            throw new PageFailure(error.message);
          throw error;
        });
        for (const raw of value) {
          try {
            const entry = typeof raw === 'object' && raw !== null ? raw : {};
            const event = this.#spec.normalize(entry, calendar.calendarId);
            if (event) read.events.push(event);
          } catch {
            read.bad++; // whatever is wrong with one event, it must not hide the others
          }
        }
        if (next === undefined) return read;
        address = nextAddress(next, this.#spec.origin);
        if (seen.has(address)) throw new PageFailure('the pages repeat');
        if (pages === MAX_PAGES) return { ...read, cut: true };
      }
    } catch (error) {
      return asFailure(error);
    }
  }

  /** A page. A token that the service refuses is refreshed once in a poll, though it has not expired. */
  async #page(address: string, poll: Poll, budget: Budget): Promise<Page> {
    const { token } = poll;
    try {
      return await this.#request(address, poll, budget, token);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      poll.refreshed ??= this.#token(poll, true);
      poll.token = await poll.refreshed;
      if (poll.token === token) throw error;
    }
    return this.#request(address, poll, budget, poll.token);
  }

  #request(address: string, poll: Poll, budget: Budget, token: string): Promise<Page> {
    this.#checkWait();
    return limited('no answer in 15 seconds', poll.controller.signal, async (signal, stop) => {
      const response = await this.#options.fetch(address, {
        redirect: 'manual',
        credentials: 'omit',
        cache: 'no-store',
        headers: { accept: 'application/json', authorization: `Bearer ${token}`, ...this.#spec.headers },
        signal,
      });
      if (response.ok) return parsePage(await readBody(response, stop, budget), address, this.#spec);
      response.body?.cancel().catch(() => {});
      const { status } = response;
      if (status === 401) throw new Refused(this.#spec.words.signInAgain);
      if (response.type === 'opaqueredirect' || (status >= 300 && status < 400))
        throw new PageFailure('answered with a redirect');
      if ((status === 429 || status === 503) && !poll.forgotten) {
        const now = this.#options.now().getTime();
        const wait = waitOf(response, now);
        if (wait > 0) this.#waitUntil = now + wait;
      }
      throw new PageFailure(`HTTP ${status}`, 'error', status === 404);
    });
  }
}

function asFailure(error: unknown): PageFailure {
  return error instanceof PageFailure ? error : new PageFailure('could not be reached');
}

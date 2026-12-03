import { createHash } from 'node:crypto';
import type { CalendarEvent, CalendarProvider, ProviderStatus } from '../../../shared/types.ts';
import type { NormalizedEvent } from '../event.ts';
import { packAnswer, unpackAnswer } from './icsAnswer.ts';
import { type FeedEvents, overlaps, type ReadOptions, readFeed } from './icsEvents.ts';
import { download } from './icsFetch.ts';
import { FeedError, Work } from './icsLimits.ts';

/**
 * Reads the text of a feed. Rejects with a FeedError that says what is wrong with it, and stops when
 * the signal says so. The app gives one that reads in a worker, which it can kill.
 */
export type FeedReader = (text: string, options: ReadOptions, signal: AbortSignal) => Promise<FeedEvents>;

export type IcsOptions = {
  urls: string[];
  fetch: typeof fetch;
  now: () => Date;
  readonly timeZone: string; // of the owner, read at each listing: for times without zone and for all-day events
  names?: string[]; // what messages call the feeds, instead of place and host
  read?: FeedReader; // else in this process
  cpu?: () => number; // milliseconds of processor time, to limit what a feed costs in this process; else the clock
};

/** Reads feeds in this process, one at a time, so that each pays for its own time only. */
export function inProcess(cpu: () => number): FeedReader {
  let last: Promise<unknown> = Promise.resolve();
  return (text, options, signal) => {
    const mine = last.then(async () => {
      const read = await readFeed(text, { ...options, work: new Work(cpu, undefined, signal) });
      return unpackAnswer(packAnswer(read)); // the same limits as from a worker
    });
    const done = () => {}; // holds nothing of what was read
    last = mine.then(done, done);
    return mine;
  };
}

/** `key` is the address in its one spelling. */
type Feed = { name: string; calendarId: string; key: string };

/**
 * The feeds at some addresses, each address once. In a message a feed is its place in the list and its
 * host. Its calendar id must outlive a change of the list, so that is the host and a hash of the address.
 */
function feedsOf(urls: string[], names: string[] = []): Feed[] {
  const feeds = new Map<string, Feed>();
  for (const [i, given] of urls.entries()) {
    const url = URL.parse(given);
    const key = url?.href ?? given.trim();
    if (feeds.has(key)) continue;
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 12);
    feeds.set(key, {
      name: names[i] ?? (url?.host ? `feed ${i + 1} (${url.host})` : `feed ${i + 1}`),
      calendarId: url?.host ? `${url.host}-${hash}` : hash,
      key,
    });
  }
  return [...feeds.values()];
}

/** What is kept of a good answer, or of one that is not complete when there is no other, to show while the feed fails. */
type Copy = Pick<FeedEvents, 'events' | 'bad' | 'tooMany' | 'incomplete'> & { at: string };

const CLOSED: ProviderStatus = { state: 'off', detail: 'closed', attendeesKnown: false };

const DAY = 86_400_000;
const KEPT_BEFORE = DAY; // of the window asked for
const KEPT_AFTER = 14 * DAY;

function problem(name: string, read: Pick<FeedEvents, 'bad' | 'tooMany' | 'incomplete'>): string | undefined {
  if (read.incomplete) return `${name}: took too long to read, some events are missing`;
  if (read.tooMany) return `${name}: too many events, some are missing`;
  if (read.bad === 0) return undefined;
  return `${name}: ${read.bad === 1 ? '1 event' : `${read.bad} events`} could not be read`;
}

/** Calendars behind secret links. Expands them itself: a feed gives series, not occurrences. */
export class IcsProvider implements CalendarProvider {
  readonly id = 'ics' as const;
  readonly #feeds: Feed[];
  readonly #options: IcsOptions;
  readonly #copies = new Map<string, Copy>();
  readonly #read: FeedReader;
  readonly #closed = new AbortController();
  #status: ProviderStatus;

  constructor(options: IcsOptions) {
    this.#options = options;
    this.#feeds = feedsOf(options.urls, options.names);
    this.#read = options.read ?? inProcess(options.cpu ?? (() => options.now().getTime()));
    this.#status = {
      ...(this.#feeds.length === 0 ? { state: 'off' } : { state: 'ok', detail: 'not read yet' }),
      attendeesKnown: false,
    };
  }

  async status(): Promise<ProviderStatus> {
    return this.#closed.signal.aborted ? { ...CLOSED } : this.#status;
  }

  /** Stops what is being downloaded or read. After it nothing is fetched and nothing is kept. */
  close(): void {
    this.#closed.abort();
    this.#copies.clear();
  }

  async listEvents(from: Date, to: Date): Promise<CalendarEvent[]> {
    const { signal } = this.#closed;
    if (this.#feeds.length === 0 || signal.aborted) return [];
    const { fetch, now, timeZone } = this.#options;
    // All at once, so one slow feed costs 15 seconds and not 15 for each.
    const answers = await Promise.allSettled(this.#feeds.map((f) => download(f.key, fetch, signal)));
    if (signal.aborted) return [];
    const time = now();
    const at = time.toISOString();
    const keepFrom = new Date(from.getTime() - KEPT_BEFORE);
    const keepTo = new Date(to.getTime() + KEPT_AFTER);
    const reads = await Promise.allSettled(
      this.#feeds.map(async ({ calendarId }, i) => {
        const answer = answers[i];
        if (answer?.status !== 'fulfilled') throw answer?.reason;
        const options = { calendarId, from, to, keepFrom, keepTo, now: time, timeZone };
        return this.#read(answer.value, options, signal);
      }),
    );
    if (signal.aborted) return [];
    const events: NormalizedEvent[] = [];
    const details: string[] = [];
    let failed = 0;
    let worked = 0;
    for (const [i, { name, key }] of this.#feeds.entries()) {
      const read = reads[i];
      let shown: Pick<FeedEvents, 'events' | 'bad' | 'tooMany' | 'incomplete'> | undefined;
      if (read?.status === 'fulfilled') {
        const { later, ...asked } = read.value;
        const events = [...asked.events, ...later];
        const { incomplete } = asked;
        const before = this.#copies.get(key);
        if (!incomplete || !before || before.incomplete) this.#copies.set(key, { ...asked, events, at });
        shown = asked;
        worked++;
      } else {
        // Anything else is a fault here, not in the feed. It must not cost the other feeds.
        const reason = read?.reason instanceof FeedError ? read.reason.message : 'could not be read';
        const copy = this.#copies.get(key);
        shown = copy && {
          ...copy,
          events: copy.events
            .filter((e) => overlaps(e, from, to, timeZone))
            .map((e) => ({ ...e, copyFrom: copy.at })),
        };
        details.push(`${name}: ${reason}${copy ? `, showing its last copy, from ${copy.at}` : ''}`);
        failed++;
      }
      if (!shown) continue;
      if (shown.tooMany || shown.incomplete) failed++;
      for (const e of shown.events) events.push(e);
      const found = problem(name, shown);
      if (found) details.push(found);
    }
    const lastSync = worked > 0 ? at : this.#status.lastSync;
    this.#status = {
      state: failed > 0 ? 'error' : 'ok',
      ...(details.length > 0 && { detail: details.join('; ') }),
      attendeesKnown: events.some((e) => e.attendeesKnown),
      ...(lastSync !== undefined && { lastSync }),
    };
    return events.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  }
}

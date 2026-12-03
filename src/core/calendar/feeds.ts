import type { CalendarEvent, CalendarProvider, ProviderStatus } from '../../shared/types.ts';
import type { SecretRead } from '../secrets.ts';
import { Late, type Timers } from '../timers.ts';

/** What messages of a feed's own provider call it. Here its name takes the place of it. */
export const FEED = 'feed';

/** The provider of one feed. Its address is in no message of it. */
export type OpenFeed = { provider: CalendarProvider; close(): void };

export type FeedSourceDeps = {
  address(id: string): Promise<SecretRead>;
  open(address: string): OpenFeed;
  timers: Timers;
};

export const FEED_MS = 45_000; // a provider stops on its own before: 15 s for the download, then the workers
export const ADDRESS_MS = 10_000; // the Keychain may ask the owner

const NO_ADDRESS = 'its address is not saved on this computer';
const LOCKED = 'its address cannot be opened now, unlock the Keychain or restart Anotaçaí';
const LATE = 'did not answer in time';
const BROKEN = 'could not be read';

type Entry = {
  id: string;
  name: string;
  opened?: OpenFeed;
  reading?: Promise<SecretRead>;
  last: CalendarEvent[]; // what it gave last, for when it is opened again and fails
};
type Answer = { events: CalendarEvent[]; status: ProviderStatus };

const failed = (detail: string): ProviderStatus => ({ state: 'error', detail, attendeesKnown: false });

/**
 * The feeds of the settings as one provider. Each is read by a provider of its own, so adding, removing or losing
 * one costs the others nothing. The calendar id of an event is the id of its feed.
 */
export class FeedSource implements CalendarProvider {
  readonly id = 'ics' as const;
  readonly #deps: FeedSourceDeps;
  #feeds = new Map<string, Entry>();
  #answers = new Map<Entry, ProviderStatus>();

  constructor(deps: FeedSourceDeps) {
    this.#deps = deps;
  }

  /** The feeds from now on. Gives the ids of those that are gone. */
  set(feeds: { id: string; name: string }[]): string[] {
    const wanted = new Set(feeds.map((f) => f.id));
    const gone = [...this.#feeds.values()].filter((e) => !wanted.has(e.id));
    for (const entry of gone) this.#close(entry);
    this.#feeds = new Map(
      feeds.map(({ id, name }) => {
        const entry = this.#feeds.get(id) ?? { id, name, last: [] };
        entry.name = name;
        return [id, entry];
      }),
    );
    return gone.map((e) => e.id);
  }

  ids(): string[] {
    return [...this.#feeds.keys()];
  }

  /** A feed has another address: nothing of the one before is kept. */
  reopen(id: string): void {
    const old = this.#feeds.get(id);
    if (!old) return;
    this.#close(old);
    this.#feeds.set(id, { id, name: old.name, last: [] });
  }

  close(): void {
    for (const entry of this.#feeds.values()) this.#close(entry);
    this.#feeds.clear();
  }

  #close(entry: Entry): void {
    entry.opened?.close();
    this.#answers.delete(entry);
  }

  #isCurrent(entry: Entry): boolean {
    return this.#feeds.get(entry.id) === entry;
  }

  async listEvents(from: Date, to: Date): Promise<CalendarEvent[]> {
    const entries = [...this.#feeds.values()];
    const answers = await Promise.all(entries.map((e) => this.#list(e, from, to)));
    return entries.flatMap((entry, i) => {
      const answer = answers[i];
      // One that is gone by now, or has another address, says nothing any more.
      if (!answer || !this.#isCurrent(entry)) return [];
      this.#answers.set(entry, answer.status);
      return answer.events;
    });
  }

  async status(): Promise<ProviderStatus> {
    return this.#status();
  }

  /** What the feeds there are now last said. */
  detail(): string | undefined {
    return this.#status().detail;
  }

  #status(): ProviderStatus {
    const said = [...this.#feeds.values()].flatMap((entry) => {
      const status = this.#answers.get(entry);
      return status ? [{ entry, status }] : [];
    });
    const details = said.flatMap(({ entry, status: { detail } }) =>
      detail === undefined ? [] : [`${entry.name}: ${detail.replaceAll(`${FEED}: `, '')}`],
    );
    const [lastSync] = said
      .flatMap(({ status }) => status.lastSync ?? [])
      .sort()
      .reverse();
    return {
      state: said.some(({ status }) => status.state !== 'ok') ? 'error' : 'ok',
      ...(details.length > 0 && { detail: details.join('; ') }),
      attendeesKnown: said.some(({ status }) => status.attendeesKnown),
      ...(lastSync !== undefined && { lastSync }),
    };
  }

  async #list(entry: Entry, from: Date, to: Date): Promise<Answer> {
    try {
      const opened = entry.opened ?? (await this.#open(entry));
      if (typeof opened === 'string') return { events: entry.last, status: failed(opened) };
      return await this.#read(entry, opened, from, to);
    } catch {
      // Whatever is wrong with one feed, it must not cost the others. A message might hold its address.
      return { events: entry.last, status: failed(BROKEN) };
    }
  }

  /** Or why it cannot be opened now. */
  async #open(entry: Entry): Promise<OpenFeed | string> {
    // Not asked again while the Keychain waits for the owner.
    entry.reading ??= this.#deps.address(entry.id).finally(() => {
      entry.reading = undefined;
    });
    const found = await this.#deps.timers.within(ADDRESS_MS, entry.reading).catch(() => undefined);
    if (found?.state === 'absent') return NO_ADDRESS;
    if (found?.state !== 'found') return LOCKED;
    if (!this.#isCurrent(entry)) return BROKEN;
    entry.opened ??= this.#deps.open(found.text);
    return entry.opened;
  }

  async #read(entry: Entry, opened: OpenFeed, from: Date, to: Date): Promise<Answer> {
    const ask = async () => {
      const events = await opened.provider.listEvents(from, to);
      return { events, status: await opened.provider.status() };
    };
    try {
      const { events, status } = await this.#deps.timers.within(FEED_MS, ask());
      // It has read nothing since it was opened.
      if (status.state !== 'ok' && status.lastSync === undefined) return { events: entry.last, status };
      entry.last = events.map((e) => ({ ...e, calendarId: entry.id }));
      return { events: entry.last, status };
    } catch (error) {
      opened.close();
      if (entry.opened === opened) entry.opened = undefined;
      return { events: entry.last, status: failed(error instanceof Late ? LATE : BROKEN) };
    }
  }
}

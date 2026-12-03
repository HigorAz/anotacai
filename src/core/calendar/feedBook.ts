import { cleanLine } from '../display/title.ts';
import type { SecretStore } from '../secrets.ts';
import type { SettingsService } from '../settings/service.ts';

const MAX_ADDRESS = 4000;
const MAX_NAME = 100;

/** The secret that holds the address of a feed. */
export const feedSecret = (id: string): string => `feed-${id}`;

/** The address as it is fetched, always https, or undefined when it is not one of a feed. */
export function feedAddress(given: string): string | undefined {
  const url = URL.parse(given.trim().replace(/^webcals?:/i, 'https:'));
  if (url?.protocol !== 'https:' || url.hostname === '' || url.username !== '' || url.password !== '')
    return undefined;
  return url.href.length <= MAX_ADDRESS ? url.href : undefined;
}

function feedName(given: string): string | undefined {
  if (given.length > MAX_NAME * 4) return undefined; // before a stranger's text is looked at
  const name = cleanLine(given);
  return name === '' || name.length > MAX_NAME || name.includes('://') ? undefined : name;
}

/** Why nothing was saved or removed: a part of the question, `secret` when it could not be kept or deleted, or a Refusal. */
export type FeedResult = { problems: string[]; id?: string };

/** What a window asks for. Without an id it is a new feed; without an address only the name changes. */
export type FeedChange = { id?: string; name?: string; address?: string };

export type FeedBook = {
  save(change: unknown): Promise<FeedResult>;
  remove(id: unknown): Promise<FeedResult>;
};

const problem = (...problems: string[]): FeedResult => ({ problems });
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * The feeds in the settings and their addresses in the SecretStore. An address never comes back out of here. Only a
 * removal by the owner deletes one: settings that lost their feeds, by damage or a fresh start, may come back.
 */
export function createFeedBook(deps: {
  settings: Pick<SettingsService, 'get' | 'set'>;
  secrets: Pick<SecretStore, 'write' | 'remove'>;
  newId: () => string;
  onAddress: (id: string) => void; // it has another address now
}): FeedBook {
  const { settings, secrets } = deps;

  const feeds = () => settings.get().settings.calendars.feeds;

  async function save(change: unknown): Promise<FeedResult> {
    const { id, name, address } = (typeof change === 'object' && change !== null ? change : {}) as Record<
      string,
      unknown
    >;
    const before = feeds().find((f) => f.id === id);
    if (id !== undefined && !before) return problem('id');
    const called = name === undefined ? before?.name : typeof name === 'string' ? feedName(name) : undefined;
    if (called === undefined) return problem('name');
    const url = typeof address === 'string' ? feedAddress(address) : undefined;
    if (url === undefined && (address !== undefined || !before)) return problem('address');

    if (before) return changeFeed(before.id, called, url);
    // A new one: the address first, so that no feed is listed without one.
    const feed = { id: deps.newId(), name: called };
    if (url === undefined || (await secrets.write(feedSecret(feed.id), url)) !== 'saved')
      return problem('secret');
    const now = settings.get();
    const list = now.settings.calendars.feeds;
    const { problems } = settings.set({ calendars: { feeds: [...list, feed] }, revision: now.revision });
    if (problems.length === 0) return { problems, id: feed.id };
    await secrets.remove(feedSecret(feed.id));
    return problem(...problems);
  }

  /** The name first: a name the settings refuse leaves the address as it was. */
  async function changeFeed(id: string, name: string, url: string | undefined): Promise<FeedResult> {
    const now = settings.get();
    const list = now.settings.calendars.feeds;
    if (!list.some((f) => f.id === id)) return problem('id');
    if (!list.some((f) => f.id === id && f.name === name)) {
      const next = list.map((f) => (f.id === id ? { id, name } : f));
      const { problems } = settings.set({ calendars: { feeds: next }, revision: now.revision });
      if (problems.length > 0) return problem(...problems);
    }
    if (url === undefined) return { problems: [], id };
    if ((await secrets.write(feedSecret(id), url)) !== 'saved') return problem('secret');
    // It may have been removed while the address was saved.
    if (!settings.get().settings.calendars.feeds.some((f) => f.id === id)) {
      await secrets.remove(feedSecret(id));
      return problem('id');
    }
    deps.onAddress(id);
    return { problems: [], id };
  }

  async function remove(id: unknown): Promise<FeedResult> {
    if (typeof id !== 'string' || !ID.test(id)) return problem('id');
    const { settings: now, revision } = settings.get();
    const list = now.calendars.feeds;
    if (list.some((f) => f.id === id)) {
      const rest = list.filter((f) => f.id !== id);
      const { problems } = settings.set({ calendars: { feeds: rest }, revision });
      if (problems.length > 0) return problem(...problems);
    }
    // Also when it is not in the list any more: its removal may have failed before.
    return (await secrets.remove(feedSecret(id))) ? { problems: [], id } : problem('secret');
  }

  return { save, remove };
}

/**
 * What a window may not change by `settings:set`: feeds, whose addresses would be left behind, and accounts,
 * whose sign-ins would be.
 */
export function windowPatchProblems(patch: unknown): string[] {
  const calendars = (patch as { calendars?: unknown } | null | undefined)?.calendars;
  const inCalendars = (key: string) =>
    typeof calendars === 'object' && calendars !== null && key in calendars;
  const holds = inCalendars('feeds');
  // Claude Code is run from this path, so a window never sets it: main finds it, or checks the file chosen.
  const runs = typeof patch === 'object' && patch !== null && 'claudePath' in patch;
  return [
    ...(holds ? ['calendars.feeds'] : []),
    ...(inCalendars('accounts') ? ['calendars.accounts'] : []),
    ...(runs ? ['claudePath'] : []),
  ];
}

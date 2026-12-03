import type { CalendarEvent, ProviderId } from '../../shared/types.ts';
import { displayTitle, NO_TITLE } from '../display/title.ts';
import { currentUntil } from './agenda.ts';
import { calendarKey, calendarsOf, ownTimes, type Times, withCopies } from './copies.ts';
import { isOtherMeeting, isSameMeeting, type MeetingLink, meetingLink } from './meetingLink.ts';
import { byStartThenTitle, startMs } from './overlap.ts';

/** Which provider's copy is kept when nothing else tells them apart, and the order they are shown in. */
export const PROVIDER_ORDER: readonly ProviderId[] = ['eventkit', 'graph', 'google', 'ics'];

type LinkOf = (joinUrl: string | undefined) => MeetingLink | undefined;

/**
 * The copy to keep comes first: with the link of a known platform, then with any link, then with known
 * attendees, then by provider. What is left is settled by id and content, never by the order given.
 */
function byPreference(events: CalendarEvent[], linkOf: LinkOf): CalendarEvent[] {
  const texts = new Map<CalendarEvent, string>();
  const textOf = (e: CalendarEvent) => {
    const text = texts.get(e) ?? JSON.stringify(e);
    texts.set(e, text);
    return text;
  };
  const links = new Map(events.map((e) => [e, linkRank(linkOf(e.joinUrl))]));
  return events.toSorted(
    (a, b) =>
      (links.get(b) ?? 0) - (links.get(a) ?? 0) ||
      Number(b.attendeesKnown) - Number(a.attendeesKnown) ||
      PROVIDER_ORDER.indexOf(a.providerId) - PROVIDER_ORDER.indexOf(b.providerId) ||
      compare(a.id, b.id) ||
      compare(a.calendarId, b.calendarId) ||
      compare(textOf(a), textOf(b)),
  );
}

const linkRank = (link: MeetingLink | undefined) => (!link ? 0 : link.platform === 'other' ? 1 : 2);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// ---- Putting copies into one event ----

/** Declined wins over no answer. Any answer wins over an unknown one. */
function response(kept: CalendarEvent, others: CalendarEvent[]): CalendarEvent['myResponse'] {
  const given = others.map((e) => e.myResponse);
  if (kept.myResponse !== 'unknown' && kept.myResponse !== 'none') return kept.myResponse;
  if (given.includes('declined')) return 'declined';
  if (kept.myResponse === 'none') return 'none';
  return given.find((r) => r === 'accepted' || r === 'tentative' || r === 'organizer') ?? 'unknown';
}

const overlap = (a: CalendarEvent, b: CalendarEvent) =>
  startMs(a) < currentUntil(b) && startMs(b) < currentUntil(a);

/** The earliest start and the latest end of copies that overlap the kept one. A copy at another time is out of date. */
function allTimes(kept: CalendarEvent, others: CalendarEvent[]): Times {
  let { start, end } = kept;
  for (const e of others.filter((o) => overlap(kept, o))) {
    if (Date.parse(e.start) < Date.parse(start)) start = e.start;
    if (Date.parse(e.end) > Date.parse(end)) end = e.end;
  }
  return { start, end };
}

/** The kept copy, attendees included, with the times of all and what rules need of the others. */
function combine(kept: CalendarEvent, others: CalendarEvent[]): CalendarEvent {
  const merged = withCopies(kept, others, allTimes(kept, others));
  // Starred (high importance) in any calendar is starred: copies do not carry it.
  const starred = [kept, ...others].some((e) => (e as { starred?: unknown }).starred === true);
  // A group address among the guests of any copy: who is invited is then not listed, whichever copy is kept.
  const group = [kept, ...others].some((e) => e.groupGuest === true);
  if (!starred && !group) return merged;
  return {
    ...merged,
    ...(starred && ({ starred: true } as Partial<CalendarEvent>)),
    ...(group && { groupGuest: true as const }),
  };
}

/** Combined, and the answer of one holds for all. */
function combineAsOne(kept: CalendarEvent, others: CalendarEvent[]): CalendarEvent {
  return { ...combine(kept, others), myResponse: response(kept, others) };
}

// ---- The same id ----

/** In order of preference. */
function onePerId(events: CalendarEvent[], linkOf: LinkOf): CalendarEvent[] {
  const copies = new Map<string, CalendarEvent[]>();
  for (const e of byPreference(events, linkOf)) {
    const held = copies.get(e.id);
    if (held) held.push(e);
    else copies.set(e.id, [e]);
  }
  return [...copies.values()].flatMap(([kept, ...others]) => {
    if (!kept || others.length === 0) return kept ?? [];
    const one = combineAsOne(kept, others);
    return others.some((e) => e.status === 'cancelled') ? { ...one, status: 'cancelled' as const } : one;
  });
}

// ---- The same meeting under different ids ----

/** Undefined for an event without a title, which says nothing about which meeting it is. */
function titleKey(title: string): string | undefined {
  const key = displayTitle(title).normalize('NFC').toLowerCase();
  return key === '' || key === NO_TITLE.toLowerCase() ? undefined : key;
}

type Item = {
  event: CalendarEvent; // at its own times, so nothing merges because of times it got by merging
  start: number;
  title: string | undefined;
  link: MeetingLink | undefined;
  links: MeetingLink[]; // of all copies
  calendars: Set<string>;
};

function itemOf(event: CalendarEvent, linkOf: LinkOf): Item {
  const own = { ...event, ...ownTimes(event) };
  return {
    event: own,
    start: startMs(own),
    title: titleKey(event.title),
    link: linkOf(event.joinUrl),
    links: [event, ...(event.copies ?? [])].flatMap((c) => linkOf(c.joinUrl) ?? []),
    calendars: new Set(calendarsOf(event).map(calendarKey)),
  };
}

const sameTitle = (a: Item, b: Item) => a.title !== undefined && a.title === b.title;

/**
 * How surely two events with different ids are one meeting; 0 when they are not, as when their `near` differs
 * or there is none.
 */
type Likeness = {
  near: (e: Item) => number | string | undefined;
  score: (kept: Item, other: Item) => number;
};

/** The same link and start, whatever the title. */
const sameCall: Likeness = {
  near: (e) => e.start,
  score: (a, b) => (isSameMeeting(a.link, b.link) ? 1 + (sameTitle(a, b) ? 2 : 0) : 0),
};

/** Answers that cannot be of one person to one meeting. Nothing is shared here, so both events stay. */
function answersDiffer(a: CalendarEvent, b: CalendarEvent): boolean {
  const [x, y] = [a.myResponse, b.myResponse];
  if ((x === 'declined') !== (y === 'declined')) return true;
  const isYes = (r: typeof x) => r === 'accepted' || r === 'organizer';
  return (x === 'tentative' && isYes(y)) || (y === 'tentative' && isYes(x));
}

/** The same title, and the same start or a link at times that overlap. */
const sameName: Likeness = {
  near: (e) => e.title,
  score: (a, b) => {
    if (answersDiffer(a.event, b.event)) return 0;
    if (isSameMeeting(a.link, b.link)) return overlap(a.event, b.event) ? 2 : 0;
    // A link of no known platform, which anyone may have put there, never reaches a meeting without one.
    const moves = !a.link !== !b.link && (a.link ?? b.link)?.platform === 'other';
    return a.start === b.start && !moves ? 1 : 0;
  },
};

/**
 * Takes events in order of preference, which a combined one keeps. Each goes into the kept event it is
 * most like, or is kept itself. An event holds at most one meeting per calendar, so two meetings of one
 * calendar stay two, and no two links that surely lead to different meetings.
 */
function gather(
  events: CalendarEvent[],
  linkOf: LinkOf,
  { near, score }: Likeness,
  join: (kept: CalendarEvent, others: CalendarEvent[]) => CalendarEvent,
): CalendarEvent[] {
  type Group = { kept: CalendarEvent; about: Item; others: CalendarEvent[] };
  const groups: Group[] = [];
  const byNear = new Map<number | string, Group[]>();
  for (const event of events) {
    const item = itemOf(event, linkOf);
    const key = near(item);
    const alike = key === undefined ? [] : (byNear.get(key) ?? []);
    let best: Group | undefined;
    let most = 0;
    for (const group of alike) {
      const { kept, about } = group;
      const points = score(about, item);
      if (points <= most || kept.isAllDay !== event.isAllDay) continue;
      if ((kept.status === 'cancelled') !== (event.status === 'cancelled')) continue;
      if ([...item.calendars].some((c) => about.calendars.has(c))) continue;
      if (item.links.some((a) => about.links.some((b) => isOtherMeeting(a, b)))) continue;
      best = group;
      most = points;
    }
    if (best) {
      best.others.push(event);
      best.about.links.push(...item.links);
      for (const c of item.calendars) best.about.calendars.add(c);
      continue;
    }
    const group = { kept: event, about: item, others: [] };
    groups.push(group);
    alike.push(group);
    if (key !== undefined) byNear.set(key, alike);
  }
  return groups.map((g) => (g.others.length > 0 ? join(g.kept, g.others) : g.kept));
}

/**
 * One event per meeting, in time order. Run it before the filters: a copy they hide may carry the
 * answer to another.
 * - Same id: always one. Cancelled in any copy means cancelled.
 * - Different ids, in different calendars or providers: one when link and start are the same; or, with the
 *   same title, when the start is the same or the link is and the times overlap. Answers
 *   are only shared in the first case, cancellations in neither: a cancelled event and a live one stay two. Links that lead to different meetings keep events apart.
 */
export function mergeEvents(lists: CalendarEvent[][]): CalendarEvent[] {
  const links = new Map<string | undefined, MeetingLink | undefined>();
  const linkOf: LinkOf = (joinUrl) => {
    if (!links.has(joinUrl)) links.set(joinUrl, meetingLink(joinUrl));
    return links.get(joinUrl);
  };
  const calls = gather(onePerId(lists.flat(), linkOf), linkOf, sameCall, combineAsOne);
  return gather(calls, linkOf, sameName, combine).sort(byStartThenTitle);
}

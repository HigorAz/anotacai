import { WINDOWS_ZONES } from '../windowsZones.ts';
import { isDate, isoInZone, localToIso, resolveZone } from '../zone.ts';
import { COMPONENT_MS, MAX_BLOCKS, Share, TooDear, type Work } from './icsLimits.ts';
import {
  type FeedText,
  type Line,
  parameter,
  plainValue,
  readRule,
  ruleText,
  type ZoneBlock,
} from './icsText.ts';
import { datesOf, parseOne } from './nodeIcal.ts';

const DAY = 86_400_000;
const MAX_DAYS = 2000; // looked at and kept, per feed
export const YEAR = 366 * DAY;

function minutes(offset: string | undefined): number | undefined {
  const m = /^([+-])(\d{2}):?(\d{2})/.exec(offset ?? '');
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : undefined;
}

const offsetIn = (zone: string, ms: number) => minutes(isoInZone(ms, zone).slice(19));

// One zone for each set of rules in use. Few enough for the formatters that are held.
const CANDIDATES = [...new Set(WINDOWS_ZONES.values())];

/** A zone that has these offsets at these times. */
function zoneWith(samples: Map<number, number>): string | undefined {
  return CANDIDATES.find((zone) => [...samples].every(([ms, offset]) => offsetIn(zone, ms) === offset));
}

function fixedZone(offset: number, at: number): string | undefined {
  if (offset === 0) return 'Etc/UTC';
  const hours = offset / 60;
  if (Number.isInteger(hours) && hours >= -12 && hours <= 14)
    return `Etc/GMT${hours > 0 ? '-' : '+'}${Math.abs(hours)}`;
  return zoneWith(new Map([-YEAR, -YEAR / 2, 0, YEAR / 2, YEAR].map((d) => [at + d, offset])));
}

type Change = { at: number; offset: number }; // from this instant on

// What the rules of zones use. Anything else is dear to expand, or a mistake.
const ZONE_PARTS = new Set(['FREQ', 'BYMONTH', 'BYDAY', 'BYMONTHDAY', 'INTERVAL', 'UNTIL', 'COUNT', 'WKST']);
const MAX_VALUES = 2; // in one part

/** A week of days in one month and one weekday, as some write the second Sunday. */
function isWeekOf(rule: Map<string, string>): boolean {
  const days = (rule.get('BYMONTHDAY') ?? '').split(',').map(Number);
  const one = (part: string) => rule.has(part) && !rule.get(part)?.includes(',');
  return one('BYMONTH') && one('BYDAY') && days.length <= 7 && days.every((d, i) => d === (days[0] ?? 0) + i);
}

function isZoneRule(rule: Map<string, string>): boolean {
  if (rule.get('FREQ') !== 'YEARLY') return false;
  return [...rule].every(
    ([name, v]) =>
      ZONE_PARTS.has(name) &&
      (v.split(',').length <= MAX_VALUES || (name === 'BYMONTHDAY' && isWeekOf(rule))),
  );
}

// More times than a rule of a zone gives in 70 years, two weekdays each week.
const FEW = 106 * 70;

/** A first time of 1970 or later for a rule, or of 1900 for one that may have ended then: what it said before matters to nobody. */
function firstTime(stamp: string, rule: Map<string, string>): string {
  const ended = Number(rule.get('COUNT') ?? Infinity) <= FEW || (rule.get('UNTIL') ?? '1971') < '1971';
  const [year, leapYear] = ended ? ['1900', '1904'] : ['1970', '1972'];
  return stamp >= year ? stamp : `${stamp.slice(4, 8) === '0229' ? leapYear : year}${stamp.slice(4)}`;
}

function ruleDates(lines: string[], at: number): Date[] | undefined {
  try {
    const parsed = parseOne(['BEGIN:VEVENT', 'UID:zone', ...lines, 'END:VEVENT'], 'zone');
    return parsed?.rrule && datesOf(parsed, new Date(at - YEAR), new Date(at + YEAR));
  } catch {
    return undefined; // node-ical gave up on it
  }
}

/** The changes one block of a zone makes around a time, and the last one before it. Undefined for a rule not followed. */
function changes(block: ZoneBlock, at: number): Change[] | undefined {
  const value = (name: string) => {
    const line = block.lines.find((l) => l.name === name);
    return line && plainValue(line);
  };
  const before = minutes(value('TZOFFSETFROM'));
  const offset = minutes(value('TZOFFSETTO'));
  const first = value('DTSTART');
  if (before === undefined || offset === undefined || !first || !/^\d{8}T\d{6}$/.test(first))
    return undefined;
  // Wall-clock times, read as if they were UTC.
  const walls: number[] = [];
  for (const stamp of [first, ...(block.before ? [block.before] : []), ...block.dates]) {
    const ms = Date.parse(stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6Z'));
    if (!Number.isNaN(ms)) walls.push(ms);
  }
  const given = value('RRULE');
  if (given !== undefined) {
    const rule = readRule(given);
    if (!rule || !isZoneRule(rule)) return undefined;
    const until = rule.get('UNTIL');
    if (until) rule.set('UNTIL', `${until.slice(0, 8)}T235959Z`); // it is in UTC, the times are not
    const lines = [`DTSTART:${firstTime(first, rule)}Z`, `RRULE:${ruleText(rule)}`];
    const dates = ruleDates(lines, at);
    // One that never occurs is a mistake. One that begins later is not.
    if (!dates || (dates.length === 0 && (walls[0] ?? 0) < at)) return undefined;
    for (const date of dates) walls.push(date.getTime());
  }
  return walls.map((wall) => ({ at: wall - before * 60_000, offset }));
}

type Found = { zone: string; guessed: boolean };

/**
 * The IANA zone that follows the same rules as a VTIMEZONE does in the year around a time. When none
 * does, one with the offset at that time, which is a guess for the other side of a change.
 */
function zoneByRules(blocks: ZoneBlock[], at: number, work: Work): Found | undefined {
  const all: Change[] = [];
  let ignored = false;
  for (const block of blocks) {
    work.due(); // throws when they, or the feed, had their time
    const some = changes(block, at);
    if (!some) ignored = true;
    for (const change of some ?? []) all.push(change);
  }
  all.sort((a, b) => a.at - b.at);
  const before = all.findLast((c) => c.at <= at - YEAR) ?? all[0];
  if (!before) return undefined;
  let now = before.offset;
  const samples = new Map([[at - YEAR, now]]);
  let offset = now;
  for (const change of all) {
    if (change.at <= at - YEAR || change.at > at + YEAR) continue;
    if (change.at <= at) now = change.offset;
    if (change.offset === offset) continue;
    samples.set(change.at - 60_000, offset);
    samples.set(change.at + 60_000, change.offset);
    offset = change.offset;
  }
  samples.set(at, now);
  const changing = new Set(samples.values()).size > 1;
  const zone = changing ? zoneWith(samples) : undefined;
  if (zone) return { zone, guessed: ignored };
  const fixed = fixedZone(now, at);
  return fixed === undefined ? undefined : { zone: fixed, guessed: changing || ignored };
}

// IANA names by their spelling in small letters. Only names that Intl knows, so there are not many.
const usable = new Map<string, string | undefined>();

/**
 * One spelling of a zone that node-ical reads as this app does, or undefined. It uses Temporal, which
 * does not know every name that Intl knows.
 */
function expandable(zone: string): string | undefined {
  const key = zone.replace(/[A-Z]+/g, (s) => s.toLowerCase());
  if (usable.has(key)) return usable.get(key);
  const same = ['20260115T100000', '20260715T100000'].every((stamp) => {
    const local = stamp.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)$/, '$1-$2-$3T$4:$5:$6');
    const lines = [`DTSTART;TZID=${zone}:${stamp}`, 'RRULE:FREQ=DAILY;COUNT=1'];
    try {
      const entry = parseOne(['BEGIN:VEVENT', 'UID:zone', ...lines, 'END:VEVENT'], 'zone');
      const ms = Date.parse(localToIso(local, zone));
      const [first] = entry ? datesOf(entry, new Date(ms - DAY), new Date(ms + DAY)) : [];
      return entry?.start.getTime() === ms && first?.getTime() === ms;
    } catch {
      return false;
    }
  });
  usable.set(key, same ? zone : undefined);
  return usable.get(key);
}

type ZonesOfFeed = Pick<FeedText, 'zones' | 'inner' | 'zoneShare' | 'zonesLost'>;

export type Moment = { date: string } | { ms: number; zone: string; local: string; unknown?: string };

/** The times of a feed. Every zone in it gets an IANA name, whatever the feed calls it. */
export class FeedZones {
  readonly #feed: ZonesOfFeed;
  readonly #floating: string | undefined;
  readonly #at: number;
  readonly #work: Work;
  readonly #innerShare: Share;
  readonly #known = new Map<string, Found | undefined>();
  readonly #lost = new Set<string>();
  readonly #days = new Map<string, number | undefined>();
  #looked = 0;

  /**
   * `floating` is the zone of times that name none, or undefined when it could not be found in time. `at` is a
   * time the zones must be right at.
   */
  constructor(
    feed: ZonesOfFeed,
    floating: string | undefined,
    at: Date,
    work: Work,
    innerShare = new Share(COMPONENT_MS),
  ) {
    this.#feed = feed;
    this.#floating = floating;
    this.#at = at.getTime();
    this.#work = work;
    this.#innerShare = innerShare;
  }

  /** Throws TooDear for a zone that could not be found as the zones had their time. */
  resolve(name: string): Found | undefined {
    if (this.#known.has(name)) return this.#known.get(name);
    if (this.#lost.has(name)) throw new TooDear();
    const found = this.#byName(name) ?? this.#byRules(name);
    this.#known.set(name, found);
    return found;
  }

  #byName(name: string): Found | undefined {
    const given = resolveZone(name);
    if (given === undefined) return undefined;
    // An offset for a name is no name for node-ical.
    const zone = /^[a-z]/i.test(given) ? expandable(given) : fixedZone(minutes(given) ?? 0, this.#at);
    return zone === undefined ? undefined : { zone, guessed: false };
  }

  #byRules(name: string): Found | undefined {
    const blocks = this.#feed.zones.get(name);
    if (!blocks && this.#feed.zonesLost && !this.#feed.zones.has(name)) throw new TooDear();
    if (!blocks) return undefined;
    this.#looked += blocks.length;
    if (this.#looked > MAX_BLOCKS) return undefined;
    const share = this.#feed.inner.has(name) ? this.#innerShare : this.#feed.zoneShare;
    try {
      return this.#work.paidBy(share, () => zoneByRules(blocks, this.#at, this.#work));
    } catch (error) {
      if (error instanceof TooDear) this.#lost.add(name);
      throw error;
    }
  }

  /** The date or time a line gives, or undefined when it cannot be read. */
  readLine(line: Line): Moment | undefined {
    return this.read(plainValue(line), parameter(line, 'VALUE'), parameter(line, 'TZID'));
  }

  /** A date or time with the VALUE and TZID parameters of its line. */
  read(value: string, kind: string | undefined, name: string | undefined): Moment | undefined {
    const given = value.trim().replace(/^9999/, '9998'); // no end at all, as in event.ts
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/i.exec(given);
    if (!m) return undefined;
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    if (!isDate(date)) return undefined;
    if (m[4] === undefined || kind?.toUpperCase() === 'DATE') return { date };
    const local = `${date}T${m[4]}:${m[5]}:${m[6]}`;
    if (Number.isNaN(Date.parse(`${local}Z`)) || m[4] === '24') return undefined;
    if (m[7]) return { ms: Date.parse(`${local}Z`), zone: 'Etc/UTC', local };
    const found = name === undefined ? undefined : this.resolve(name);
    const zone = name === undefined ? this.#floating : (found?.zone ?? 'Etc/UTC');
    if (zone === undefined) throw new TooDear();
    const ms = this.#instant(local, date, zone);
    const unknown = name !== undefined && (!found || found.guessed);
    return { ms, zone, local, ...(unknown && { unknown: name }) };
  }

  /** A wall-clock time as an instant. On days without a change of offset nearby, one look per day is enough. */
  #instant(local: string, date: string, zone: string): number {
    const key = `${zone} ${date}`;
    let offset = this.#days.get(key);
    if (offset === undefined && !this.#days.has(key)) {
      const day = Date.parse(`${date}T00:00:00Z`);
      const before = offsetIn(zone, day - DAY);
      offset = before === offsetIn(zone, day + 2 * DAY) ? before : undefined;
      if (this.#days.size >= MAX_DAYS) this.#days.clear();
      this.#days.set(key, offset);
    }
    return offset === undefined
      ? Date.parse(localToIso(local, zone))
      : Date.parse(`${local}Z`) - offset * 60_000;
  }
}

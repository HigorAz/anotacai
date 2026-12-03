// Reads the lines of a feed. node-ical reads what they mean; this keeps one bad event, one hostile
// line or one unknown zone from reaching it.

import { addDays, isDate } from '../zone.ts';
import {
  FeedError,
  MAX_DEPTH,
  MAX_INNER_BLOCKS,
  MAX_OWN_PROPERTIES,
  MAX_PARAMETERS,
  MAX_PROPERTIES,
  MAX_PROPERTY,
  MAX_UID,
  MAX_ZONE_DATES,
  MAX_ZONES,
  OutOfTime,
  Share,
  TooDear,
  type Work,
  ZONES_MS,
} from './icsLimits.ts';

/** A content line. `rest` is what follows the name: its parameters, a colon and the value. */
export type Line = { name: string; rest: string };

/** A STANDARD or DAYLIGHT block, with its dates near the window and the last one before. */
export type ZoneBlock = { lines: Line[]; dates: string[]; before?: string };

/** A zone definition. Its blocks are undefined when it has too many dates. */
export type ZoneRules = ZoneBlock[] | undefined;

/** The newest revision of an event that was left out, by UID, its text, and how many events came before it. */
export type LeftOut = Map<string, { sequence: number; before: number; raw: string }>;

export type FeedText = {
  events: Line[][];
  leftOut: LeftOut;
  shares: Map<Line[], Share>; // what each event has cost
  zones: Map<string, ZoneRules>; // by TZID
  inner: Set<string>; // those of them that an event defines
  zoneShare: Share; // of the other zones
  zonesLost: boolean; // some are not here, as they cost too much
  incomplete: boolean; // it had its time before its end
  calendarZone?: string;
  calendarName?: string;
};

/** A line as it stands in the text, and where the next one begins. */
type Raw = { line: string; next: number };

/** The lines of a text. Only CR breaks lines in a file without LF. */
class Lines {
  readonly text: string;
  readonly #br: string;

  constructor(text: string) {
    this.text = text;
    this.#br = text.includes('\n') ? '\n' : '\r';
  }

  at(from: number): Raw {
    const found = this.text.indexOf(this.#br, from);
    const end = found < 0 ? this.text.length : found;
    const line = this.text.slice(from, end > from && this.text[end - 1] === '\r' ? end - 1 : end);
    return { line, next: end + 1 };
  }
}

/** Puts together the lines of a text that make one property, and cuts long ones. */
class Unfolder {
  #parts: string[] = [];
  #size = 0;

  add(part: string): void {
    if (part === '' || this.#size >= MAX_PROPERTY) return;
    const kept = part.slice(0, MAX_PROPERTY - this.#size);
    this.#parts.push(kept);
    this.#size += kept.length;
  }

  take(): string {
    const whole = this.#parts.join('');
    this.#parts = [];
    this.#size = 0;
    return whole;
  }
}

/** The value behind the last colon, for values that hold none: dates, rules, offsets. */
export function plainValue(line: Line): string {
  return line.rest.slice(line.rest.lastIndexOf(':') + 1).trim();
}

/** One parameter of a line whose value holds no colon, without quotes. */
export function parameter(line: Line, name: string): string | undefined {
  const params = line.rest.slice(0, line.rest.lastIndexOf(':'));
  const m = new RegExp(`;${name}=(?:"([^"]*)"|([^;]*))`, 'i').exec(params);
  return (m?.[1] ?? m?.[2])?.trim() || undefined;
}

/** Where the parameters of a property end, at the first colon outside quotes, and the first of them. */
export function parametersOf(rest: string): { list: string[]; colon: number } {
  const list: string[] = [];
  let quoted = false;
  let from = rest[0] === ';' ? 1 : 0;
  for (let at = from; at < rest.length; at++) {
    const c = rest[at];
    if (c === '"') quoted = !quoted;
    if (quoted || (c !== ';' && c !== ':')) continue;
    if (list.length < MAX_PARAMETERS && at > from) list.push(rest.slice(from, at));
    if (c === ':') return { list, colon: at };
    from = at + 1;
  }
  return { list, colon: -1 };
}

/** A line with no more parameters than are read. */
export function withFewParameters(line: Line): Line {
  if (line.rest[0] !== ';') return line;
  const { list, colon } = parametersOf(line.rest);
  if (colon < 0 || list.length < MAX_PARAMETERS) return line;
  return { name: line.name, rest: `${list.map((p) => `;${p}`).join('')}${line.rest.slice(colon)}` };
}

/** A TEXT value without its escapes. */
export function plainText(line: Line): string {
  const value = line.rest.slice(line.rest.indexOf(':') + 1).trim();
  return value.replace(/\\([,;\\])/g, '$1');
}

const ZONE_LINES = new Set(['DTSTART', 'TZOFFSETFROM', 'TZOFFSETTO', 'RRULE']);

/**
 * Collects the zone definitions of a feed. Dates far from the window count for nothing but their last one. An
 * event may define zones too, but not those of the calendar, and not many.
 */
class ZoneReader {
  readonly zones = new Map<string, ZoneRules>();
  readonly inner = new Set<string>();
  readonly #inner = new Map<string, ZoneRules>();
  readonly #near: [string, string];
  #id: string | undefined;
  #blocks: ZoneBlock[] = [];
  #dates = 0;

  constructor(near: [string, string]) {
    this.#near = near;
  }

  begin(): void {
    this.#id = undefined;
    this.#blocks = [];
    this.#dates = 0;
  }

  block(): void {
    this.#dates++;
    if (this.#dates <= MAX_ZONE_DATES) this.#blocks.push({ lines: [], dates: [] });
  }

  line(inside: string | undefined, line: Line): void {
    if (inside === 'VTIMEZONE') {
      if (line.name === 'TZID') this.#id = plainText(line).replace(/^"(.*)"$/, '$1');
      return;
    }
    const block = this.#blocks.at(-1);
    if (!block || this.#dates > MAX_ZONE_DATES) return;
    if (line.name === 'RDATE') this.#rdate(block, plainValue(line));
    else if (ZONE_LINES.has(line.name)) block.lines.push(line);
  }

  #rdate(block: ZoneBlock, value: string): void {
    const [from, to] = this.#near;
    for (const date of value.split(',')) {
      if (!/^\s*\d{8}T\d{6}/.test(date)) continue;
      const stamp = date.trim().slice(0, 15);
      if (stamp > to) continue;
      if (stamp < from) {
        if (block.before === undefined || stamp > block.before) block.before = stamp;
      } else if (++this.#dates <= MAX_ZONE_DATES) block.dates.push(stamp);
    }
  }

  end(inEvent: boolean): void {
    const zones = inEvent ? this.#inner : this.zones;
    if (this.#id !== undefined && !zones.has(this.#id) && zones.size < MAX_ZONES)
      zones.set(this.#id, this.#dates > MAX_ZONE_DATES ? undefined : this.#blocks);
    this.begin(); // a block that stands alone belongs to no zone
  }

  addInner(): void {
    let blocks = 0;
    for (const [id, rules] of this.#inner) {
      if (this.zones.has(id) || this.zones.size >= MAX_ZONES) continue;
      blocks += rules?.length ?? 0;
      if (blocks > MAX_INNER_BLOCKS) return;
      this.zones.set(id, rules);
      this.inner.add(id);
    }
  }
}

/** The window of a feed: the first and last time of zone dates that matter, and of events. */
export type Near = { zones: [string, string]; events: [string, string] };

// One line of a VEVENT that is plain to see: a name, parameters, and a date or date and time.
const PLAIN_DATE = /^(?:;[^:]*)?:(\d{4})(\d{2})(\d{2})(?:T(?:[01]\d|2[0-3])[0-5]\d[0-5]\dZ?)?$/;

/** The date of a line that is certain to be read as one, as `2026-11-24`. */
function plainDate(line: Line): string | undefined {
  const m = PLAIN_DATE.exec(line.rest);
  const date = m ? `${m[1]}-${m[2]}-${m[3]}` : '';
  return isDate(date) ? date : undefined;
}

// What makes an event more than one at a start and an end. Looked for at once, and again in whole lines.
const REPEATS = /\n(?:RRULE|RDATE|EXRULE|EXDATE|RECURRENCE-ID)\b/i;
const REPEATING = new Set(['RRULE', 'RDATE', 'EXRULE', 'EXDATE', 'RECURRENCE-ID']);
const OWN = new Set(['UID', 'SEQUENCE', 'DTSTART', 'DTEND', 'DURATION']);
const ODD_INSIDE = new Set([':VEVENT', ':VCALENDAR', ':VTIMEZONE']); // the last one is for all events

/** The lines of a VEVENT that stand outside nested components, or undefined when anything is odd. */
export function ownLines(raw: string): Line[] | undefined {
  const own: Line[] = [];
  const open: string[] = [];
  for (const text of raw.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)) {
    if (text === '') continue;
    const name = /^[\w-]{1,100}(?=[;:])/.exec(text)?.[0].toUpperCase();
    if (name === undefined || REPEATING.has(name)) return undefined;
    const line = { name, rest: text.slice(name.length) };
    if (name === 'BEGIN' || name === 'END') {
      const kind = /^:[A-Z-]+$/.test(line.rest) ? line.rest : '';
      if (kind === '' || ODD_INSIDE.has(kind)) return undefined;
      if (name === 'BEGIN') open.push(kind);
      else if (open.pop() !== kind) return undefined;
    } else if (open.length === 0) own.push(line);
  }
  return open.length === 0 ? own : undefined;
}

type Outside = { uid: string; sequence: number; raw: string };

/**
 * The UID and SEQUENCE of a VEVENT, as it stands in the text, that surely does not touch a window of
 * dates and would be read without a complaint. Anything odd gives undefined, and is read like the rest.
 */
function outside(raw: string, [from, to]: [string, string]): Outside | undefined {
  if (REPEATS.test(raw)) return undefined;
  const lines = ownLines(raw)?.filter((l) => OWN.has(l.name));
  const own = new Map(lines?.map((l) => [l.name, l]));
  const [startLine, endLine, uidLine, sequenceLine] = ['DTSTART', 'DTEND', 'UID', 'SEQUENCE'].map((n) =>
    own.get(n),
  );
  const start = startLine && plainDate(startLine);
  const end = endLine ? plainDate(endLine) : start && addDays(start, 1);
  if (!start || !end || own.size !== lines?.length || own.has('DURATION')) return undefined;
  if (start <= to && (start >= from || end >= from)) return undefined;
  const uid = uidLine ? plainText(uidLine) : '';
  if (uid.length > MAX_UID) return undefined;
  return { uid, sequence: sequenceLine ? Number(plainValue(sequenceLine)) || 0 : 0, raw };
}

const LONGEST_RAW = 20_000; // of an event that may be left out unread

// The line that ends a VEVENT, with what stands behind it: the next line must not go on with it.
const END_LINE = /\nEND:VEVENT(?=\r?\n[^ \t]|\r?\n?$)/g;

function noteLeftOut({ uid, sequence, raw }: Outside, before: number, leftOut: LeftOut): void {
  // Without a UID nothing is a revision of it.
  if (uid !== '' && sequence >= (leftOut.get(uid)?.sequence ?? sequence))
    leftOut.set(uid, { sequence, before, raw });
}

// Where a component that cost too much is left: at its end, or where an event begins.
const leaving = (kind: string) =>
  new RegExp(
    `[\\r\\n](?:BEGIN:VEVENT|END:${/^[A-Z-]+$/.test(kind) ? kind : 'VEVENT'})[ \\t]*(?=[\\r\\n]|$)`,
    'gi',
  );

/** The events and zones of a feed, as far as its time goes. */
export async function readText(text: string, near: Near, work: Work): Promise<FeedText> {
  const zones = new ZoneReader(near.zones);
  const feed: FeedText = {
    events: [],
    leftOut: new Map(),
    shares: new Map(),
    zones: zones.zones,
    inner: zones.inner,
    zoneShare: new Share(ZONES_MS),
    zonesLost: false,
    incomplete: false,
  };
  const open: string[] = [];
  let event: Line[] = [];
  let properties = 0;
  let own = 0; // of the event
  let part: { kind: string; depth: number; share: Share } | undefined; // the component that pays
  const begin = (kind: string) => {
    if (kind === 'VCALENDAR' || (part && kind !== 'VEVENT')) return;
    const share = kind === 'VTIMEZONE' ? feed.zoneShare : new Share();
    part = { kind, depth: open.length, share };
    work.pay(share);
  };
  const use = (raw: string) => {
    const name = /^[\w-]{1,100}(?=[;:])/.exec(raw)?.[0].toUpperCase();
    if (name === undefined) return;
    const line = { name, rest: raw.slice(name.length) };
    if (name === 'BEGIN') {
      const kind = plainValue(line).toUpperCase();
      if (kind === 'VEVENT') {
        event = [];
        own = 0;
        if (open.includes(kind)) open.length = open.indexOf(kind); // one that never ended
      }
      if (open.length >= MAX_DEPTH) {
        if (open.includes('VEVENT')) return; // costs nobody else anything
        throw new FeedError('the calendar is nested too deep');
      }
      begin(kind);
      open.push(kind);
      if (kind === 'VTIMEZONE') zones.begin();
      if (kind === 'STANDARD' || kind === 'DAYLIGHT') zones.block();
      return;
    }
    if (name === 'END') {
      const kind = plainValue(line).toUpperCase();
      const at = open.lastIndexOf(kind);
      if (at < 0) return;
      open.length = at; // a block inside it that never ended ends here
      if (kind === 'VEVENT') {
        if (own > MAX_OWN_PROPERTIES) event = [];
        feed.events.push(event);
        if (part) feed.shares.set(event, part.share);
      }
      if (kind === 'VTIMEZONE') zones.end(open.includes('VEVENT'));
      if (part && at <= part.depth) {
        part = undefined;
        work.pay(undefined);
      }
      return;
    }
    const inEvent = open.includes('VEVENT');
    if (inEvent && ++own > MAX_OWN_PROPERTIES) return;
    if (++properties > MAX_PROPERTIES) throw new FeedError('the calendar has too many properties');
    const inside = open.at(-1);
    if (inside === 'VEVENT') event.push(line);
    else if (inside === 'VTIMEZONE' || inside === 'STANDARD' || inside === 'DAYLIGHT')
      zones.line(inside, line);
    else if (inEvent)
      return; // what it says is not about the calendar
    else if (name === 'X-WR-TIMEZONE') feed.calendarZone = plainText(line);
    else if (name === 'X-WR-CALNAME') feed.calendarName = plainText(line);
  };

  const lines = new Lines(text);
  const unfolder = new Unfolder();
  let ends = 0; // of events: found once, not looked for again before it is passed
  const eventEnd = (from: number) => {
    if (ends >= 0 && ends < from) {
      END_LINE.lastIndex = from;
      ends = END_LINE.exec(text)?.index ?? -1;
    }
    return ends;
  };
  /** Where to go on when the component has cost too much: not before this line. Its share says that it has. */
  const leave = (from: number) => {
    unfolder.take();
    if (part?.kind === 'VTIMEZONE') {
      feed.zonesLost = true;
      zones.begin();
    }
    const pattern = leaving(part?.kind ?? '');
    pattern.lastIndex = Math.max(0, from - 1);
    return (pattern.exec(text)?.index ?? text.length) + 1;
  };
  let steps = 1;
  for (let at = 0; at < text.length; ) {
    try {
      if (work.due(steps)) await work.turn();
      steps = 1;
    } catch (error) {
      if (error instanceof OutOfTime) feed.incomplete = true;
      else if (!(error instanceof TooDear)) throw error;
      if (feed.incomplete) break;
      at = Math.max(at, leave(at));
    }
    const { line, next } = lines.at(at);
    if (line[0] === ' ' || line[0] === '\t') unfolder.add(line.slice(1));
    else {
      use(unfolder.take());
      const isEvent = line === 'BEGIN:VEVENT' && open.length === 1 && open[0] === 'VCALENDAR';
      const end = isEvent && text[next] !== ' ' && text[next] !== '\t' ? eventEnd(next - 1) : -1;
      if (end >= 0 && end - at < LONGEST_RAW) {
        const raw = text.slice(next - 1, end + 1);
        const left = outside(raw, near.events);
        steps = 4 + raw.length / 1000;
        if (left) {
          noteLeftOut(left, feed.events.length, feed.leftOut);
          at = lines.at(end + 1).next;
          continue;
        }
      }
      unfolder.add(line);
    }
    at = next;
  }
  if (!feed.incomplete) use(unfolder.take());
  work.pay(undefined);
  zones.addInner();
  return feed;
}

/** Whether a line may have lost its end. */
export const isCut = (line: Line) => line.name.length + line.rest.length >= MAX_PROPERTY;

const WEEKDAYS = /^(?:[+-]?\d{1,2})?(?:SU|MO|TU|WE|TH|FR|SA)$/;
const SIGNED = /^[+-]?\d{1,3}$/;
const PARTS: Record<string, RegExp> = {
  FREQ: /^(?:HOURLY|DAILY|WEEKLY|MONTHLY|YEARLY)$/, // meetings do not repeat by the minute
  UNTIL: /^\d{8}(?:T\d{6}Z?)?$/,
  COUNT: /^[1-9]\d{0,5}$/,
  INTERVAL: /^[1-9]\d{0,3}$/,
  WKST: WEEKDAYS,
  BYDAY: WEEKDAYS,
  RSCALE: /^GREGORIAN$/,
};
for (const by of ['SECOND', 'MINUTE', 'HOUR', 'MONTHDAY', 'YEARDAY', 'WEEKNO', 'MONTH', 'SETPOS'])
  PARTS[`BY${by}`] = SIGNED;

const MAX_RULE = 2000;
const MAX_TIMES_A_DAY = 24;
/**
 * How many days of the year a rule may name when weekdays or days of the month limit them. rrule-temporal then
 * looks through up to 400 years for a day that fits, at a cost that grows with the days named (measured on
 * 2.2.9 with a rule of 2000 characters: 310 to 480 ms for one event). The same holds with week numbers
 * (305 ms). No rule of a person names so many.
 */
export const MAX_YEARDAYS_WITH_DAYS = 16;
/**
 * How many weekdays a yearly rule may name. Weekdays counted over the year get the same look through 400
 * years (measured: 629 ms for a day of the month with every weekday, plain and numbered, in 2000 characters).
 */
export const MAX_YEARLY_WEEKDAYS = 16;

/** At most how many times a day a rule gives. */
export function timesADay(rule: Map<string, string>): number {
  const count = (part: string) => (rule.get(part) ?? '').split(',').length;
  const hours = rule.get('FREQ') === 'HOURLY' ? 24 : count('BYHOUR');
  return hours * count('BYMINUTE') * count('BYSECOND');
}

/**
 * The parts of a rule, or undefined when it holds something unknown or too dear to expand. Private
 * parts and empty ones, as after a trailing semicolon, say nothing and are left out.
 */
export function readRule(value: string): Map<string, string> | undefined {
  if (value.length > MAX_RULE) return undefined;
  const parts = new Map<string, string>();
  for (const part of value
    .toUpperCase()
    .split(';')
    .map((p) => p.trim())) {
    if (part === '' || part.startsWith('X-')) continue;
    const [name = '', given = ''] = part.split(/=(.*)/s);
    const form = Object.hasOwn(PARTS, name) ? PARTS[name] : undefined;
    const values = (name.startsWith('BY') ? given.split(',') : [given]).map((v) => v.trim());
    if (!form || parts.has(name) || !values.every((v) => form.test(v))) return undefined;
    if (name !== 'RSCALE') parts.set(name, values.join(','));
  }
  const weekdays = parts.get('BYDAY');
  const yeardays = parts.get('BYYEARDAY')?.split(',');
  if (yeardays) {
    // A day that no year has (0, or past 366 either way) is dropped by rrule-temporal without a word, and the
    // rule then lists what is left of it (measured: `BYYEARDAY=400;BYDAY=TU,WE` gave every Tuesday and
    // Wednesday).
    if (yeardays.some((v) => Math.abs(Number(v)) < 1 || Math.abs(Number(v)) > 366)) return undefined;
    // With weekdays, rrule-temporal 2.2.9 lists the days that are both only for a yearly rule without
    // BYWEEKNO (measured 2026-11-27: a weekly rule ignores BYDAY, a monthly one BYYEARDAY, and with BYWEEKNO
    // days of either are listed; 2.2.8 was wrong for the yearly one too). BYYEARDAY has no place in another
    // rule (RFC 5545), and a numbered weekday beside a day of the year has no agreed meaning. A wrong meeting
    // is worse than a missing one, so those are skipped.
    if (
      weekdays !== undefined &&
      (parts.get('FREQ') !== 'YEARLY' || parts.has('BYWEEKNO') || /\d/.test(weekdays))
    )
      return undefined;
    const limited = weekdays !== undefined || parts.has('BYMONTHDAY') || parts.has('BYWEEKNO');
    if (limited && yeardays.length > MAX_YEARDAYS_WITH_DAYS) return undefined;
  }
  const named = weekdays?.split(',') ?? [];
  const numbered = named.filter((v) => /\d/.test(v)).length;
  const freq = parts.get('FREQ');
  // A numbered weekday belongs to a monthly or a yearly rule only (RFC 5545). In another rule rrule-temporal
  // walks a month day by day for each of them at every step (measured on 2.2.9: 8.7 s for one event of a
  // daily rule with ten of them and COUNT=46000, 4.4 s for an hourly one).
  if (numbered > 0 && freq !== 'MONTHLY' && freq !== 'YEARLY') return undefined;
  if (freq === 'YEARLY') {
    if (named.length > MAX_YEARLY_WEEKDAYS) return undefined;
    // Plain and numbered ones together, with no month named, send 2.2.9 on its look through 400 years
    // (measured: 509 ms for one event with a day of the month and a place in the set beside them).
    if (numbered > 0 && numbered < named.length && !parts.has('BYMONTH')) return undefined;
  }
  const times = ['BYHOUR', 'BYMINUTE', 'BYSECOND'].map((p) => (parts.get(p) ?? '').split(',').length);
  if (!parts.has('FREQ') || times.reduce((a, b) => a * b, 1) > MAX_TIMES_A_DAY) return undefined;
  return parts;
}

export const ruleText = (parts: Map<string, string>) => [...parts].map(([k, v]) => `${k}=${v}`).join(';');

import { createHash } from 'node:crypto';
import type { Person } from '../../../shared/types.ts';
import { type NormalizedEvent, normalizeIcsEvent, type RawIcsEvent } from '../event.ts';
import { addDays, isDate, isoInZone, localToIso } from '../zone.ts';
import { sharesWith } from './icsAnswer.ts';
import {
  DATES_PART,
  EVENTS_PART,
  FeedError,
  MAX_BODY,
  MAX_DATES,
  MAX_EXPANDED,
  MAX_GUESTS,
  MAX_LOCATION,
  MAX_NAME,
  MAX_OCCURRENCES,
  MAX_OF_ONE,
  MAX_TITLE,
  MAX_UID,
  MAX_URL,
  MAX_WALKED,
  OutOfTime,
  Share,
  TEXT_PART,
  TooDear,
  type Work,
} from './icsLimits.ts';
import {
  type FeedText,
  isCut,
  type Line,
  ownLines,
  parameter,
  plainText,
  plainValue,
  readRule,
  readText,
  ruleText,
  timesADay,
  withFewParameters,
} from './icsText.ts';
import { FeedZones, type Moment, YEAR } from './icsZones.ts';
import { expand, parseOne } from './nodeIcal.ts';

const DAY = 86_400_000;
const PAD = 2 * DAY; // more than any zone or assumed length can move an event
const MAX_LENGTH = 366 * DAY; // of one occurrence of a series
const DEAR = 64; // steps of work for one text

/** What to read of a feed. Occurrences in the wider window `keepFrom` to `keepTo` are read ahead. */
export type ReadOptions = {
  calendarId: string;
  from: Date;
  to: Date;
  keepFrom: Date;
  keepTo: Date;
  now: Date;
  timeZone: string;
};
/**
 * The occurrences of a feed, those nearest to now when there are more than one may give. `later` are
 * outside the window but inside the wider one. `tooMany`: some inside the window are missing. `incomplete`: what
 * was read when the feed had its time.
 */
export type FeedEvents = {
  events: NormalizedEvent[];
  later: NormalizedEvent[];
  bad: number;
  tooMany: boolean;
  incomplete?: true;
};

/** A VEVENT whose dates were read here; node-ical reads the lines in `text`. */
type Vevent = {
  uid: string;
  start: Moment;
  end?: Moment;
  duration?: string;
  endBad: boolean;
  length: number; // about, in milliseconds
  original?: Moment; // RECURRENCE-ID
  cancelled: boolean;
  rule?: Map<string, string>;
  excluded: Moment[];
  added: Moment[];
  partial: boolean; // some of those could not be read
  sequence: number;
  guests: number;
  titleCut: boolean; // its line lost its end
  text: Line[];
  shared?: NormalizedEvent; // what all its occurrences have in common, made for the first
  forId?: Pick<NormalizedEvent, 'title' | 'location'>; // part of an id without UID, hashed when they are long
  share: Share; // of its group
};

type Occurrence = { vevent: Vevent; start: Moment; end?: Moment; original?: Moment };

// What node-ical may read. X- names lose their X- there.
const TEXT = new Set([
  'SUMMARY',
  'DESCRIPTION',
  'LOCATION',
  'URL',
  'STATUS',
  'ORGANIZER',
  'ATTENDEE',
  'CONFERENCE',
  'X-GOOGLE-CONFERENCE',
  'X-MICROSOFT-SKYPETEAMSMEETINGURL',
  'X-ALT-DESC',
  'PRIORITY',
  'X-MICROSOFT-CDO-IMPORTANCE',
]);
const INDEX = 'ANOTACAI-INDEX';
const UID = 'event';

/** An end tells nothing about a start of another kind, such as a date, or a zone nobody knows. */
const kindOf = (m: Moment) => ('date' in m ? 'date' : m.unknown === undefined ? 'time' : 'unknown');

const isPlace = (line: Line) => /;CUTYPE=(?:ROOM|RESOURCE)\b/i.test(line.rest);

const DURATION =
  /^\+?P(?=.)(?:(\d{1,5})W)?(?:(\d{1,5})D)?(?:T(?=.)(?:(\d{1,6})H)?(?:(\d{1,6})M)?(?:(\d{1,6})S)?)?$/;

function durationMs(text: string): number | undefined {
  const m = DURATION.exec(text);
  if (!m) return undefined;
  const [weeks = 0, days = 0, hours = 0, minutes = 0, seconds = 0] = m.slice(1).map((v) => Number(v ?? 0));
  return (weeks * 7 + days) * DAY + ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

/** Reads the EXDATE or RDATE values of some lines. */
async function readDates(lines: Line[], zones: FeedZones, work: Work): Promise<(Moment | undefined)[]> {
  const out: (Moment | undefined)[] = [];
  for (const line of lines) {
    const kind = parameter(line, 'VALUE');
    const zone = parameter(line, 'TZID');
    for (const value of plainValue(line).split(',')) {
      if (work.due(4)) await work.turn();
      if (value.trim() !== '') out.push(zones.read(value.split('/', 1)[0] ?? '', kind, zone));
    }
  }
  return out;
}

const at0 = (m: Moment | undefined) => m !== undefined && 'local' in m && m.local.endsWith('T00:00:00');
const dayOf = (m: Moment): Moment => ('date' in m ? m : { date: m.local.slice(0, 10) });

/** The EXDATE and RDATE values of some lines, counted up to one more than a feed may have. */
function datesIn(lines: Line[]): number {
  let n = 0;
  for (const { name, rest } of lines) {
    if (name !== 'EXDATE' && name !== 'RDATE') continue;
    for (let at = 0; at >= 0 && n <= MAX_DATES; at = rest.indexOf(',', at + 1)) n++;
  }
  return n;
}

/** The events that bring too many dates. Those with the fewest count first, so that one cannot use up what others need. */
function withTooManyDates(events: Line[][]): Set<Line[]> {
  const counted = events.map((lines) => ({ lines, n: datesIn(lines) })).sort((a, b) => a.n - b.n);
  const over = new Set<Line[]>();
  let total = 0;
  for (const { lines, n } of counted) {
    total += n;
    if (total > MAX_DATES) over.add(lines);
  }
  return over;
}

/** Reads one VEVENT, or gives undefined when it has no usable start or its recurrence is not understood. */
async function readVevent(
  lines: Line[],
  zones: FeedZones,
  work: Work,
  share: Share,
): Promise<Vevent | undefined> {
  const byName = new Map<string, Line[]>();
  for (const line of lines) {
    const same = byName.get(line.name);
    if (same) same.push(line);
    else byName.set(line.name, [line]);
  }
  const all = (name: string) => byName.get(name) ?? [];
  if ([...all('EXDATE'), ...all('RDATE')].some(isCut)) return undefined;
  const [startLine, ...moreStarts] = all('DTSTART');
  const [ruleLine, ...moreRules] = all('RRULE');
  const [originalLine] = all('RECURRENCE-ID');
  const [endLine] = all('DTEND');
  const [durationLine] = all('DURATION');
  const [uidLine] = all('UID');
  const [statusLine] = all('STATUS');
  const [sequenceLine] = all('SEQUENCE');
  const [allDayLine] = all('X-MICROSOFT-CDO-ALLDAYEVENT');
  const cancelled = statusLine !== undefined && /^CANCEL/i.test(plainValue(statusLine));
  const original = originalLine && zones.readLine(originalLine);
  // A cancelled occurrence needs no start of its own.
  let start = startLine ? zones.readLine(startLine) : cancelled ? original : undefined;
  let end = endLine && zones.readLine(endLine);
  if (
    allDayLine &&
    plainValue(allDayLine).toUpperCase() === 'TRUE' &&
    start &&
    end &&
    at0(start) &&
    at0(end)
  ) {
    start = dayOf(start);
    end = dayOf(end);
  }
  const rule = ruleLine && !originalLine ? readRule(plainValue(ruleLine)) : undefined;
  const uid = uidLine ? plainText(uidLine) : '';
  if (!start || moreStarts.length > 0 || moreRules.length > 0 || uid.length > MAX_UID) return undefined;
  if ((originalLine && !original) || (ruleLine && !originalLine && !rule)) return undefined;
  const excluded = await readDates(all('EXDATE'), zones, work);
  const added = await readDates(all('RDATE'), zones, work);
  const duration = durationLine && plainValue(durationLine).toUpperCase();
  const lasts = duration === undefined ? undefined : durationMs(duration);
  const ends = end !== undefined && kindOf(end) === kindOf(start) ? end : undefined;
  const usesDuration = ends === undefined && lasts !== undefined;
  return {
    uid,
    start,
    ...(ends && { end: ends }),
    ...(usesDuration && { duration }),
    endBad:
      (endLine !== undefined && !ends) || (!endLine && durationLine !== undefined && lasts === undefined),
    length: ends ? timeOfMoment(ends) - timeOfMoment(start) : usesDuration ? (lasts ?? 0) : 0,
    ...(original && { original }),
    cancelled,
    ...(rule && { rule }),
    excluded: excluded.filter((m) => m !== undefined),
    added: added.filter((m) => m !== undefined),
    partial: excluded.includes(undefined) || added.includes(undefined),
    sequence: Number(sequenceLine ? plainValue(sequenceLine) : 0) || 0,
    guests: all('ATTENDEE').filter((l) => !isPlace(l)).length + all('ORGANIZER').filter(isCut).length,
    titleCut: all('SUMMARY').slice(0, 1).some(isCut),
    text: textLines(lines),
    share,
  };
}

// How many lines of a property are read when it is not one.
const SEVERAL: Record<string, number> = { ATTENDEE: MAX_GUESTS, CONFERENCE: 10 };

/** The lines node-ical reads: the first of each property, and no more guests than are kept. */
function textLines(lines: Line[]): Line[] {
  const seen = new Map<string, number>();
  return lines.filter((l) => {
    if (!TEXT.has(l.name) || (l.name === 'ATTENDEE' && isPlace(l))) return false;
    if ((l.name === 'ATTENDEE' || l.name === 'ORGANIZER') && isCut(l)) return false; // half an address is another one
    const count = (seen.get(l.name) ?? 0) + 1;
    seen.set(l.name, count);
    return count <= (SEVERAL[l.name] ?? 1);
  });
}

// ---- Dates ----

/** The nearest midnight to an instant, as a date: right for zones from -12:00 to +11:59. */
const nearestDate = (ms: number) => new Date(ms + DAY / 2).toISOString().slice(0, 10);

/** A date of a series in the form the series has: feeds mix dates and times. */
function inFormOf(start: Moment, m: Moment): Moment {
  if ('date' in start) {
    if ('date' in m) return m;
    return { date: m.zone === 'Etc/UTC' ? nearestDate(m.ms) : m.local.slice(0, 10) };
  }
  if (!('date' in m)) return m;
  const local = `${m.date}${start.local.slice(10)}`;
  return { ms: Date.parse(localToIso(local, start.zone)), zone: start.zone, local };
}

/** UNTIL as node-ical takes it: a date for an all-day series, else an instant. */
function untilOf(until: string, start: Moment): string | undefined {
  const iso = until.replace(/^9999/, '9998').replace(/^(\d{4})(\d\d)(\d\d)/, '$1-$2-$3');
  const date = iso.slice(0, 10);
  const time = until.slice(9, 15);
  if (!isDate(date)) return undefined;
  if ('date' in start) {
    const isDay = !until.endsWith('Z') || time === '235959';
    const day = isDay ? date : nearestDate(Date.parse(timeOf(date, time)));
    return day.replaceAll('-', '');
  }
  if (until.endsWith('Z')) return until.replace(/^9999/, '9998');
  return stamp(Date.parse(localToIso(timeOf(date, time || '235959').slice(0, 19), start.zone)));
}

const timeOf = (date: string, t: string) => `${date}T${t.slice(0, 2)}:${t.slice(2, 4)}:${t.slice(4, 6)}Z`;
const stamp = (ms: number) => `${new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '')}Z`;
const dateStamp = (date: string) => date.replaceAll('-', '');
const stampOf = (m: Moment) => ('date' in m ? dateStamp(m.date) : stamp(m.ms));
const dateLine = (name: string, m: Moment) =>
  'date' in m ? `${name};VALUE=DATE:${dateStamp(m.date)}` : `${name}:${stamp(m.ms)}`;

/** DTSTART keeps its zone: the rule repeats in it. */
function startLine(m: Moment): string {
  if ('date' in m || m.zone === 'Etc/UTC') return dateLine('DTSTART', m);
  const local = isoInZone(m.ms, m.zone).slice(0, 19).replace(/[-:]/g, '');
  return `DTSTART;TZID=${m.zone}:${local}`;
}

/** A Date of node-ical. All-day ones are local midnights of this machine, whatever its zone. */
function momentOf(date: unknown, zone: string): Moment | undefined {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return undefined;
  if ((date as { dateOnly?: true }).dateOnly !== true) return { ms: date.getTime(), zone, local: '' };
  const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  return { date: day.toISOString().slice(0, 10) };
}

const timeOfMoment = (m: Moment) => ('date' in m ? Date.parse(`${m.date}T00:00:00Z`) : m.ms);
const zoneOf = (m: Moment) => ('date' in m ? 'Etc/UTC' : m.zone);
const isoOf = (m: Moment) => ('date' in m ? m.date : isoInZone(m.ms, m.zone));

// ---- Occurrences ----

/** The dates of a VEVENT as node-ical reads them. */
function component(v: Vevent, index: number, master: Vevent | undefined): string[] {
  const rule = v.rule && new Map(v.rule);
  const until = rule?.get('UNTIL');
  if (rule && until !== undefined) {
    const given = untilOf(until, v.start);
    if (given === undefined) throw new Error('UNTIL');
    rule.set('UNTIL', given);
  }
  return [
    'BEGIN:VEVENT',
    `UID:${UID}`,
    `X-${INDEX}:${index}`,
    startLine(v.start),
    ...(v.end ? [dateLine('DTEND', v.end)] : []),
    ...(v.duration ? [`DURATION:${v.duration}`] : []),
    ...(rule ? [`RRULE:${ruleText(rule)}`] : []),
    ...v.excluded.map((m) => dateLine('EXDATE', inFormOf(v.start, m))),
    ...(v.original
      ? [dateLine('RECURRENCE-ID', master ? inFormOf(master.start, v.original) : v.original)]
      : []),
    'END:VEVENT',
  ];
}

const ONCE = new Map([
  ['FREQ', 'DAILY'],
  ['COUNT', '1'],
]);

/** The newest revision of each override that can matter: it, or the occurrence it replaces, is near. */
async function nearOverrides(
  sorted: Vevent[],
  master: Vevent | undefined,
  from: Date,
  to: Date,
  work: Work,
): Promise<Vevent[]> {
  const newest = new Map<string, Vevent>();
  for (const v of sorted) {
    if (work.due(4)) await work.turn();
    if (!v.original) continue;
    const original = master ? inFormOf(master.start, v.original) : v.original;
    newest.set(stampOf(original), v);
  }
  const near = (ms: number, length: number) =>
    ms <= to.getTime() && ms + Math.max(0, length) + DAY >= from.getTime();
  return [...newest.values()].filter(
    (v) =>
      near(timeOfMoment(v.start), v.length) ||
      (master && v.original && near(timeOfMoment(v.original), master.length)),
  );
}

class TooMany extends Error {}

/** All occurrences around a time of the VEVENTs that share a UID. */
async function occurrences(group: Vevent[], from: Date, to: Date, work: Work): Promise<Occurrence[]> {
  // The newest revision last, so that it wins.
  const sorted = group.length === 1 ? group : group.toSorted((a, b) => a.sequence - b.sequence);
  const last = sorted.findLast((v) => !v.original);
  const isSeries = last && (last.rule || last.added.length > 0 || sorted.some((v) => v.original));
  if (last && !isSeries && isFar(last, from, to)) return [];
  const overrides = await nearOverrides(sorted, last, from, to, work);
  if (overrides.length > MAX_OCCURRENCES) throw new TooMany();
  // To node-ical an event with RDATE alone is no series. One with a rule for its start only is.
  const master: Vevent | undefined = isSeries ? { ...last } : last;
  if (isSeries && master) master.rule = ruleFor(master, from, to);
  const vevents = [...(master ? [master] : []), ...overrides];
  if (vevents.length === 0) return [];
  const lines: string[] = [];
  for (const [i, v] of vevents.entries()) {
    if (work.due(4)) await work.turn();
    for (const line of component(v, i, master)) lines.push(line);
  }
  const entry = parseOne(lines, UID);
  if (!entry) throw new Error('entry');
  if (work.due()) await work.turn();

  const found: Occurrence[] = [];
  const addOwn = (source: Record<string, unknown>) => {
    const vevent = last && source === entry ? last : vevents[Number(source[INDEX])];
    const zone = vevent && zoneOf(vevent.start);
    const start = zone && momentOf(source.start, zone);
    if (!start) throw new Error('start');
    const original =
      vevent.original && momentOf(source.recurrenceid, zoneOf(master?.start ?? vevent.original));
    if (original && vevent.cancelled) return;
    found.push({
      vevent,
      start,
      end: vevent.endBad ? undefined : momentOf(source.end, zone),
      ...(original && { original }),
    });
  };
  if (!last || !master) {
    for (const source of new Set(Object.values(entry.recurrences ?? {}))) addOwn(source);
    return found;
  }
  if (!isSeries) {
    addOwn(entry);
    return found;
  }

  if (!entry.rrule) throw new Error('RRULE');
  if (work.due()) await work.turn();
  const length = entry.end instanceof Date ? entry.end.getTime() - entry.start.getTime() : 0;
  const zone = zoneOf(last.start);
  const seen = new Set<string>();
  const add = (start: Moment, end: Moment | undefined) => {
    seen.add(stampOf(start));
    found.push({ vevent: last, start, end: last.endBad ? undefined : end, original: start });
  };
  const instances = expand(entry, from, to, MAX_WALKED);
  if (work.due()) await work.turn();
  for (const instance of instances) {
    if (work.due(4)) await work.turn();
    if (instance.isOverride) {
      addOwn(instance.event);
      continue;
    }
    const start = momentOf(instance.start, zone);
    if (start) add(start, momentOf(instance.end, zone));
  }
  if (last.added.length === 0) return found;
  const gone = [...last.excluded, ...sorted.flatMap((v) => v.original ?? [])];
  const taken = new Set<string>();
  for (const m of gone) {
    if (work.due(4)) await work.turn();
    taken.add(stampOf(inFormOf(last.start, m)));
  }
  for (const given of last.added) {
    if (work.due(4)) await work.turn();
    const m = inFormOf(last.start, given);
    if (taken.has(stampOf(m)) || seen.has(stampOf(m))) continue;
    if ('date' in m) add(m, { date: addDays(m.date, Math.round(length / DAY)) });
    else add({ ...m, zone }, { ms: m.ms + length, zone, local: '' });
  }
  return found;
}

const PERIOD: Record<string, number> = {
  HOURLY: DAY / 24,
  DAILY: DAY,
  WEEKLY: 7 * DAY,
  MONTHLY: 31 * DAY,
  YEARLY: 366 * DAY,
};
// What only adds times to a period, so that each period has one at least.
const ADDING: Record<string, string[]> = {
  HOURLY: ['BYMINUTE', 'BYSECOND'],
  DAILY: ['BYHOUR', 'BYMINUTE', 'BYSECOND'],
  WEEKLY: ['BYDAY', 'BYHOUR', 'BYMINUTE', 'BYSECOND'],
  MONTHLY: ['BYHOUR', 'BYMINUTE', 'BYSECOND'],
  YEARLY: ['BYHOUR', 'BYMINUTE', 'BYSECOND'],
};
const HARMLESS = ['FREQ', 'COUNT', 'INTERVAL', 'WKST', 'UNTIL'];

/** Whether the COUNT of a rule was certainly used up before a time. Cheap, and not always able to tell. */
function isFinished(v: Vevent, rule: Map<string, string>, from: Date): boolean {
  const freq = rule.get('FREQ') ?? '';
  // Not every month has this day, and 29 February is years away.
  const day = Number(isoOf(v.start).slice(8, 10));
  if (day > 28 && (freq === 'MONTHLY' || freq === 'YEARLY')) return false;
  const adding = ADDING[freq] ?? [];
  if (![...rule.keys()].every((part) => HARMLESS.includes(part) || adding.includes(part))) return false;
  const periods = Number(rule.get('COUNT')) * Number(rule.get('INTERVAL') ?? 1);
  // Some are left out around clock changes, so a little more.
  const last = timeOfMoment(v.start) + (periods * 1.01 + 10) * (PERIOD[freq] ?? 0);
  return last + Math.max(0, v.length) < from.getTime();
}

/** The rule of a series as node-ical is to expand it. Throws when that costs too much, as it does it in one piece. */
function ruleFor(v: Vevent, from: Date, to: Date): Map<string, string> {
  if (!v.rule) return ONCE;
  const days = (ms: number) => Math.max(0, ms) / DAY + 1;
  const times = timesADay(v.rule);
  if (v.length > MAX_LENGTH || times * days(to.getTime() - from.getTime() + v.length) > MAX_EXPANDED)
    throw new Error('too much');
  if (!v.rule.has('COUNT')) return v.rule;
  const walked = times * days(to.getTime() - timeOfMoment(v.start));
  if (Number(v.rule.get('COUNT')) > walked) {
    const endless = new Map(v.rule); // the count is not reached before the window ends
    endless.delete('COUNT');
    return endless;
  }
  if (isFinished(v, v.rule, from)) return ONCE; // its own overrides and added dates are still read
  if (walked > MAX_WALKED) throw new Error('too much');
  return v.rule;
}

/** Whether an event that does not repeat is certainly outside, so that node-ical need not read it. */
function isFar(v: Vevent, from: Date, to: Date): boolean {
  const start = timeOfMoment(v.start);
  return start > to.getTime() || start + Math.max(0, v.length) + DAY < from.getTime();
}

// ---- Text ----

/** The text of a property as node-ical gives it: plain, with parameters, or the first of several. */
function textOf(v: unknown): string | undefined {
  if (Array.isArray(v)) return textOf(v[0]);
  if (typeof v === 'object' && v !== null && 'val' in v) return textOf(v.val);
  return typeof v === 'string' ? v : undefined;
}

type Guest = Person & { partstat?: string };

function guestOf(v: unknown): Guest {
  const params = (typeof v === 'object' && v !== null && 'params' in v ? v.params : {}) as Record<
    string,
    unknown
  >;
  const email = [/^mailto:(.+@.+)$/i.exec(textOf(v)?.trim() ?? '')?.[1], params.EMAIL].find(
    (e) => e !== undefined,
  );
  return {
    ...(params.CN !== undefined && { name: String(params.CN) }),
    ...(email !== undefined && { email: String(email) }),
    ...(params.PARTSTAT !== undefined && { partstat: String(params.PARTSTAT) }),
  };
}

/** The text fields of a VEVENT, read by node-ical. */
function textFields(v: Vevent, owner: string | undefined): Omit<RawIcsEvent, 'uid' | 'start'> {
  const e: Record<string, unknown> =
    parseOne(
      [
        'BEGIN:VEVENT',
        `UID:${UID}`,
        'DTSTART:20260101T000000Z',
        ...v.text.map((l) => `${l.name}${withFewParameters(l).rest.replace(/[\r\u2028\u2029]/g, ' ')}`),
        'END:VEVENT',
      ],
      UID,
    ) ?? {};
  const list = e.attendee === undefined ? [] : Array.isArray(e.attendee) ? e.attendee : [e.attendee];
  const guests: Guest[] = list.map(guestOf);
  const me = owner === undefined ? undefined : guests.find((g) => g.email?.toLowerCase() === owner);
  // A line that could not be read, was cut or one too many, is a guest without name: the list is then not known.
  if (v.guests > guests.length) guests.push({});
  const links = [e.CONFERENCE ?? e.conference, e['GOOGLE-CONFERENCE'], e['MICROSOFT-SKYPETEAMSMEETINGURL']]
    .flat()
    .map(textOf);
  return {
    title: textOf(e.summary),
    status: textOf(e.status),
    partstat: me?.partstat,
    ...(e.organizer !== undefined && {
      organizer: guestOf(textOf(e.organizer) === undefined ? '' : e.organizer),
    }),
    attendees: guests,
    location: textOf(e.location),
    description: textOf(e.description) || textOf(e['ALT-DESC']),
    url: textOf(e.url),
    conferenceUrl: links.find((l) => l !== undefined && /^https:/i.test(l)),
    priority: textOf(e.priority),
    importance: textOf(e['MICROSOFT-CDO-IMPORTANCE']),
  };
}

const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** A text of at most so many code points, not cut inside a character as people see it. */
function cut(text: string, most: number): string {
  if (text.length <= most) return text;
  let end = 0;
  for (let n = 0; n < most && end < text.length; n++) end += (text.codePointAt(end) ?? 0) > 0xffff ? 2 : 1;
  if (end >= text.length) return text;
  const from = Math.max(0, end - 64);
  const around = text.slice(from, end + 64);
  const start = graphemes.segment(around).containing(end - from)?.index ?? 0;
  // A character that is longer than what is looked at is cut after all.
  const edge = from + start > 0 && start > 0 ? from + start : end;
  return text.slice(0, edge);
}

/**
 * The event with its texts cut. Its join link was found in the full ones. What would be another address or
 * link when cut is left out, and a list without an address is not known.
 */
function withShortTexts(e: NormalizedEvent, isTitleCut: boolean): NormalizedEvent {
  const found = { cut: false };
  const short = <T extends string | undefined>(text: T, most: number) => {
    const kept = text === undefined ? undefined : cut(text, most);
    if (kept === text) return text;
    found.cut = true;
    return kept?.trimEnd() as T;
  };
  const title = cut(e.title, MAX_TITLE);
  const titleCut = isTitleCut || title !== e.title;
  if (titleCut) found.cut = true;
  let known = e.attendeesKnown;
  const person = (p: Person): Person[] => {
    const whole = p.email !== undefined && cut(p.email, MAX_NAME) === p.email;
    if (p.email !== undefined && !whole) {
      known = false;
      found.cut = true;
    }
    const kept = {
      ...(p.name !== undefined && { name: short(p.name, MAX_NAME) }),
      ...(whole && { email: p.email }),
    };
    return kept.name !== undefined || whole ? [kept] : [];
  };
  const { joinUrl, platform, organizer: lead, ...rest } = e;
  const [organizer] = lead ? person(lead) : [];
  const attendees = e.attendees.flatMap(person);
  const hasLink = joinUrl !== undefined && joinUrl.length <= MAX_URL;
  if (joinUrl !== undefined && !hasLink) found.cut = true;
  const texts = {
    title,
    ...(titleCut && { titleCut: true as const }),
    ...(organizer && { organizer }),
    attendees,
    attendeesKnown: known,
    ...(hasLink && { joinUrl, platform }),
    ...(e.location !== undefined && { location: short(e.location, MAX_LOCATION) }),
    ...(e.bodyText !== undefined && { bodyText: short(e.bodyText, MAX_BODY) }),
    ...(e.unknownZone !== undefined && { unknownZone: short(e.unknownZone, MAX_NAME) }),
  };
  return { ...rest, ...texts, ...(found.cut && { textCut: true as const }) };
}

const LONG = 1000;

/** A text as part of an id: hashed once when it is long, as the id is hashed for each occurrence. */
const forId = <T extends string | undefined>(text: T) =>
  text !== undefined && text.length > LONG ? createHash('sha256').update(text).digest('hex') : text;

/** An occurrence. What all of a VEVENT share, such as guests and text, is made for the first one only. */
function normalize(o: Occurrence, owner: string | undefined, calendarId: string): NormalizedEvent {
  const v = o.vevent;
  const when = {
    uid: v.uid,
    start: isoOf(o.start),
    ...(o.end && { end: isoOf(o.end) }),
    ...(o.original && { recurrenceId: isoOf(o.original) }),
  };
  if (!v.shared) {
    const first = normalizeIcsEvent({ ...when, ...textFields(v, owner) }, calendarId);
    if (v.uid.trim() === '') {
      v.forId = { title: forId(first.title), location: forId(first.location) };
      first.id = normalizeIcsEvent({ ...when, ...v.forId }, calendarId).id;
    }
    const unknown = 'date' in v.start ? undefined : v.start.unknown;
    const zoned = unknown === undefined ? first : { ...first, unknownZone: unknown };
    v.shared = withShortTexts(zoned, v.titleCut);
    return sharesWith(v.shared, v.shared);
  }
  // Without a UID the title and place are part of the id.
  const own = normalizeIcsEvent({ ...when, ...v.forId }, calendarId);
  const { endAssumed, seriesId, ...shared } = v.shared;
  const event: NormalizedEvent = {
    ...shared,
    id: own.id,
    start: own.start,
    end: own.end,
    isAllDay: own.isAllDay,
    ...(own.seriesId !== undefined && { seriesId: own.seriesId }),
    ...(own.endAssumed && { endAssumed: true }),
  };
  return sharesWith(event, v.shared);
}

// ---- The feed ----

const zoneDate = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '');

/**
 * The occurrences of a feed that overlap a window. What cannot be read is counted, also what costs too much of
 * the time alone. Throws a FeedError when the feed has too much in it, or nothing was read in its time.
 */
export async function readFeed(text: string, options: ReadOptions & { work: Work }): Promise<FeedEvents> {
  const { from, to, keepFrom, keepTo, timeZone, work } = options;
  const result: FeedEvents = { events: [], later: [], bad: 0, tooMany: false };
  const around: [Date, Date] = [new Date(keepFrom.getTime() - PAD), new Date(keepTo.getTime() + PAD)];
  const near = {
    zones: [zoneDate(keepFrom.getTime() - YEAR), zoneDate(keepTo.getTime() + YEAR)] as [string, string],
    events: around.map((d) => d.toISOString().slice(0, 10)) as [string, string],
  };
  work.until(TEXT_PART);
  const feed = await readText(text, near, work);
  if (feed.incomplete) result.incomplete = true;
  work.until(EVENTS_PART);
  const zones = new FeedZones(feed, floatingZone(feed, timeZone, from, work), from, work);
  const owner = feed.calendarName?.includes('@') ? feed.calendarName.toLowerCase() : undefined;

  const byUid = new Map<string, Vevent[]>();
  const withoutUid: Vevent[][] = [];
  const tooMany = withTooManyDates(feed.events);
  /** One event, or nothing when it cannot be read, whatever the reason. Not when the feed had its time. */
  const readOne = async (lines: Line[], share = feed.shares.get(lines) ?? new Share()) => {
    if (tooMany.has(lines) || share.isOver) return undefined;
    work.pay(share);
    try {
      const v = await readVevent(lines, zones, work, share);
      if (work.due(8 + lines.length)) await work.turn();
      return v;
    } catch (error) {
      if (error instanceof FeedError) throw error;
      return undefined;
    }
  };
  /** Does it as far as the time goes. */
  const inTime = async (task: () => Promise<void>) => {
    try {
      await task();
    } catch (error) {
      if (!(error instanceof OutOfTime)) throw error;
      result.incomplete = true;
    } finally {
      work.pay(undefined);
    }
  };
  await inTime(async () => {
    for (const [i, lines] of feed.events.entries()) {
      const v = await readOne(lines);
      if (!v || v.partial) result.bad++;
      if (!v) continue;
      // A newer revision of it was left out, as it is far from the window. Of equal ones the last counts.
      const newer = v.original ? undefined : feed.leftOut.get(v.uid);
      if (newer && (v.sequence < newer.sequence || (v.sequence === newer.sequence && i < newer.before)))
        continue;
      const group = byUid.get(v.uid);
      if (v.uid === '') withoutUid.push([v]);
      else if (group) group.push(v);
      else byUid.set(v.uid, [v]);
    }
  });

  // What an override replaces was left out, as it is far from the window. The ids are of its form.
  await inTime(async () => {
    for (const [uid, group] of byUid) {
      const far = group.every((v) => v.original) ? feed.leftOut.get(uid) : undefined;
      const master = far && (await readOne(ownLines(far.raw) ?? [], new Share()));
      if (master) group.unshift(master);
    }
  });

  work.until(DATES_PART);
  const at = options.now.getTime();
  const groups = [...byUid.values(), ...withoutUid];
  const found: Occurrence[][] = groups.map(() => []);
  const nearest = groups.map((group, i) => ({ group, i, away: awayOf(group, at) }));
  nearest.sort((a, b) => a.away - b.away);
  await inTime(async () => {
    for (const { group, i } of nearest) {
      const share = new Share();
      for (const v of group) share.spent = Math.max(share.spent, v.share.spent); // what its text has cost
      for (const v of group) v.share = share;
      work.pay(share);
      try {
        if (work.due(8)) await work.turn();
        found[i] = await occurrences(group, ...around, work);
      } catch (error) {
        if (error instanceof FeedError) throw error;
        if (error instanceof TooMany) result.tooMany = true;
        else result.bad++; // a rule node-ical cannot expand, or too dear; its message may quote the feed
      }
    }
  });

  // Those that may be in the window first, and of each kind those nearest to now, as a feed may only give so many.
  const maybe = (o: Occurrence) => isNear(o, from.getTime() - PAD, to.getTime() + PAD);
  type Place = { o: Occurrence; asked: boolean; spare: boolean; away: number };
  const inOrder = (a: Place, b: Place) =>
    Number(b.asked) - Number(a.asked) || Number(a.spare) - Number(b.spare) || a.away - b.away;
  const order: Place[] = [];
  for (const own of found) {
    const places = own
      .map((o) => ({ o, asked: maybe(o), spare: false, away: distance(o, at) }))
      .sort(inOrder);
    for (const [i, place] of places.entries()) order.push({ ...place, spare: i >= MAX_OF_ONE });
  }
  order.sort(inOrder);
  const unreadable = new Set<Vevent>(); // looked at and counted once, not for each occurrence
  work.until(1);
  await inTime(async () => {
    for (const { o, asked } of order) {
      if (result.events.length + result.later.length >= MAX_OCCURRENCES && !asked) break;
      const steps = o.vevent.shared ? 8 : DEAR;
      if (unreadable.has(o.vevent)) continue;
      work.pay(o.vevent.share);
      try {
        if (o.vevent.share.isOver) throw new TooDear();
        const event = normalize(o, owner, options.calendarId);
        if (work.due(steps)) await work.turn();
        if (overlaps(event, from, to, timeZone)) {
          if (result.events.length === MAX_OCCURRENCES) {
            result.tooMany = true;
            break;
          }
          result.events.push(event);
        } else if (overlaps(event, keepFrom, keepTo, timeZone)) result.later.push(event);
      } catch (error) {
        if (error instanceof FeedError) throw error;
        result.bad++; // no usable start, or too dear, as a text that is too much for what reads it
        if (!o.vevent.shared || o.vevent.share.isOver) unreadable.add(o.vevent);
      }
    }
  });
  result.later.length = Math.min(result.later.length, MAX_OCCURRENCES - result.events.length);
  if (result.incomplete && result.events.length + result.later.length === 0) throw new OutOfTime();
  return result;
}

/** The zone of times that name none. Undefined when the calendar defines it and that costs too much. */
function floatingZone(feed: FeedText, timeZone: string, from: Date, work: Work): string | undefined {
  try {
    return new FeedZones(feed, timeZone, from, work).resolve(feed.calendarZone ?? '')?.zone ?? timeZone;
  } catch (error) {
    if (error instanceof TooDear || error instanceof OutOfTime) return undefined;
    throw error;
  }
}

/** About how far the events of a group are from a time. A series may be anywhere. */
function awayOf(group: Vevent[], at: number): number {
  let away = Number.POSITIVE_INFINITY;
  for (const v of group)
    away = Math.min(away, v.rule || v.added.length > 0 ? 0 : Math.abs(timeOfMoment(v.start) - at));
  return away;
}

const startOf = (o: Occurrence) => timeOfMoment(o.start);
const endOf = (o: Occurrence) => Math.max(startOf(o), o.end ? timeOfMoment(o.end) : 0);
const isNear = (o: Occurrence, from: number, to: number) => startOf(o) <= to && endOf(o) >= from;

/** How far an occurrence is from a time; one that is running is not. */
function distance(o: Occurrence, at: number): number {
  return Math.max(0, startOf(o) - at, at - endOf(o));
}

/** All-day events cover their days where the owner is. One without length counts at its start. */
export function overlaps(e: NormalizedEvent, from: Date, to: Date, timeZone: string): boolean {
  const at = (iso: string) => Date.parse(e.isAllDay ? localToIso(iso.slice(0, 19), timeZone) : iso);
  const start = at(e.start);
  return start < to.getTime() && (at(e.end) > from.getTime() || start >= from.getTime());
}

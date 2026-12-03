import type { Person } from '../../../shared/types.ts';
import type { NormalizedEvent } from '../event.ts';
import type { FeedEvents } from './icsEvents.ts';
import {
  FeedError,
  MAX_ANSWER,
  MAX_BODY,
  MAX_GUESTS,
  MAX_LOCATION,
  MAX_NAME,
  MAX_OCCURRENCES,
  MAX_TITLE,
  MAX_URL,
} from './icsLimits.ts';

// What leaves the reading of a feed, as bytes: a worker hands it over and the app checks it. The fields that
// the occurrences of a VEVENT share are written once, so a small feed cannot become a large answer.

const MARK = '"textCut":true'.length - '"bodyText":'.length; // what may take the place of a body
const TOO_LARGE = 'holds more than can be shown';

// Events of one VEVENT have the same values here, and are known to share them.
const origins = new WeakMap<NormalizedEvent, NormalizedEvent>();

/** Says that an event has its fields, but for its own, from another one. */
export function sharesWith(event: NormalizedEvent, origin: NormalizedEvent): NormalizedEvent {
  origins.set(event, origin);
  return event;
}

type Own = Pick<NormalizedEvent, 'id' | 'start' | 'end' | 'isAllDay' | 'seriesId' | 'endAssumed'>;
type Shared = Omit<NormalizedEvent, keyof Own>;
/** The own fields of an event, with the place of its shared ones and the first letters its id has in common. */
type Row = [
  shared: number,
  common: number,
  id: string,
  start: string,
  end: string,
  isAllDay: boolean,
  hasSeries: boolean,
  endAssumed: boolean,
];
type Table = { shared: Shared; id: string; seriesId?: string };
type Answer = {
  tables: Table[];
  asked: number;
  rows: Row[];
  bad: number;
  tooMany: boolean;
  incomplete?: true;
};

function commonLength(a: string, b: string): number {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  return n;
}

function answerOf({ events, later, bad, tooMany, incomplete }: FeedEvents): Answer {
  const tables: Table[] = [];
  const places = new Map<NormalizedEvent, number>();
  const rows = [...events, ...later].map((e): Row => {
    const origin = origins.get(e) ?? e;
    let place = places.get(origin);
    if (place === undefined) {
      const { id, start, end, isAllDay, seriesId, endAssumed, ...shared } = origin;
      place = tables.push({ shared, id, ...(seriesId !== undefined && { seriesId }) }) - 1;
      places.set(origin, place);
    }
    const common = commonLength(origin.id, e.id);
    return [
      place,
      common,
      e.id.slice(common),
      e.start,
      e.end,
      e.isAllDay,
      e.seriesId !== undefined,
      e.endAssumed === true,
    ];
  });
  return { tables, asked: events.length, rows, bad, tooMany, ...(incomplete && { incomplete }) };
}

const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

/**
 * An answer as bytes, not more than `MAX_ANSWER`. When it does not fit, the longest bodies are left out, then the
 * events that share the most, which are counted as not readable.
 */
export function packAnswer(read: FeedEvents): Uint8Array<ArrayBuffer> {
  const answer = answerOf(read);
  let bytes = bytesOf(answer);
  if (bytes.length <= MAX_ANSWER) return bytes;
  const bodies = answer.tables
    .map((table) => ({ table, size: table.shared.bodyText ? bytesOf(table.shared.bodyText).length : 0 }))
    .filter((b) => b.size > 0)
    .sort((a, b) => b.size - a.size);
  let over = bytes.length - MAX_ANSWER;
  for (const { table, size } of bodies) {
    if (over <= 0) break;
    const { bodyText, ...rest } = table.shared;
    table.shared = { ...rest, textCut: true };
    over -= size - MARK;
  }
  bytes = bytesOf(answer);
  if (bytes.length > MAX_ANSWER) bytes = bytesOf(withoutLargest(answer, bytes.length - MAX_ANSWER));
  if (bytes.length > MAX_ANSWER) throw new FeedError(TOO_LARGE);
  return bytes;
}

/** An answer without its largest tables, and what comes from them, so that it is smaller by so many bytes. */
function withoutLargest(answer: Answer, by: number): Answer {
  const sizes = answer.tables.map((table, place) => ({ place, size: bytesOf(table).length }));
  const gone = new Set<number>();
  let over = by;
  for (const { place, size } of sizes.toSorted((a, b) => b.size - a.size)) {
    if (over <= 0) break;
    gone.add(place);
    over -= size;
  }
  const places = new Map(sizes.filter((s) => !gone.has(s.place)).map((s, i) => [s.place, i]));
  const kept = (rows: Row[]) =>
    rows.flatMap(([place, ...own]): Row[] => {
      const now = places.get(place);
      return now === undefined ? [] : [[now, ...own]];
    });
  const asked = kept(answer.rows.slice(0, answer.asked));
  const rows = [...asked, ...kept(answer.rows.slice(answer.asked))];
  return {
    ...answer,
    tables: [...places.keys()].map((place) => answer.tables[place] as Table),
    asked: asked.length,
    rows,
    bad: answer.bad + answer.rows.length - rows.length,
  };
}

// ---- The other side: nothing is taken for granted ----

class Odd extends Error {}

function need(ok: boolean): asserts ok {
  if (!ok) throw new Odd();
}

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A text of at most so many code points, each one or two units long. */
const isText = (v: unknown, most: number): v is string => typeof v === 'string' && v.length <= 2 * most;
const isOptional = (v: unknown, most: number) => v === undefined || isText(v, most);
const MAX_ID = 2000; // a UID of 2,000 units and a date
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;
const isTime = (v: unknown) => isText(v, 25) && ISO.test(v) && !Number.isNaN(Date.parse(v));
const isOneOf = (v: unknown, values: string) => isText(v, 20) && values.split(' ').includes(v);
const isMark = (v: unknown) => v === undefined || v === true;

function isPerson(v: unknown): v is Person {
  return (
    isFields(v) && isOptional(v.name, MAX_NAME) && isOptional(v.email, MAX_NAME) && hasOnly(v, 'name email')
  );
}

const hasOnly = (v: Fields, keys: string) => Object.keys(v).every((k) => keys.split(' ').includes(k));

const SHARED_KEYS =
  'providerId calendarId title status myResponse organizer attendees attendeesKnown location bodyText ' +
  'joinUrl platform unknownZone idFallback textCut titleCut starred';

function isShared(v: unknown): v is Shared {
  return (
    isFields(v) &&
    hasOnly(v, SHARED_KEYS) &&
    v.providerId === 'ics' &&
    isText(v.calendarId, MAX_TITLE) &&
    isText(v.title, MAX_TITLE) &&
    isOneOf(v.status, 'confirmed tentative cancelled') &&
    isOneOf(v.myResponse, 'accepted declined tentative none organizer unknown') &&
    (v.organizer === undefined || isPerson(v.organizer)) &&
    Array.isArray(v.attendees) &&
    v.attendees.length <= MAX_GUESTS &&
    v.attendees.every(isPerson) &&
    typeof v.attendeesKnown === 'boolean' &&
    isOptional(v.location, MAX_LOCATION) &&
    isOptional(v.bodyText, MAX_BODY) &&
    isOptional(v.unknownZone, MAX_NAME) &&
    (v.joinUrl === undefined || isLink(v.joinUrl)) &&
    (v.platform === undefined || isOneOf(v.platform, 'teams zoom meet webex other')) &&
    isMark(v.idFallback) &&
    isMark(v.textCut) &&
    isMark(v.titleCut) &&
    isMark(v.starred)
  );
}

const isLink = (v: unknown) => typeof v === 'string' && v.length <= MAX_URL && v.startsWith('https://');

const isTable = (v: unknown): v is Table =>
  isFields(v) && isText(v.id, MAX_ID) && isOptional(v.seriesId, MAX_ID) && isShared(v.shared);

/** What an answer says as a whole. Its tables and rows are looked at one by one. */
type Whole = Pick<Answer, 'asked' | 'bad' | 'tooMany' | 'incomplete'> & {
  tables: unknown[];
  rows: unknown[];
};

function checkWhole(v: unknown): asserts v is Whole {
  need(isFields(v) && Array.isArray(v.tables) && Array.isArray(v.rows));
  need(isCount(v.bad) && typeof v.tooMany === 'boolean' && isCount(v.asked));
  need(isMark(v.incomplete));
  need(v.rows.length <= MAX_OCCURRENCES && v.asked <= v.rows.length && v.tables.length <= v.rows.length);
}

function isRow(v: unknown): v is Row {
  if (!Array.isArray(v) || v.length !== 8) return false;
  const [place, common, id, start, end, ...marks]: unknown[] = v;
  if (!isCount(place) || !isCount(common) || !isText(id, MAX_ID)) return false;
  return isTime(start) && isTime(end) && marks.every((m) => typeof m === 'boolean');
}

/** The event of a row, or undefined when it or its table is not what `packAnswer` would give. */
function eventOf(row: unknown, tables: (Table | undefined)[]): NormalizedEvent | undefined {
  if (!isRow(row)) return undefined;
  const [place, common, id, start, end, isAllDay, hasSeries, assumed] = row;
  const table = tables[place];
  if (!table || common > table.id.length || (hasSeries && table.seriesId === undefined)) return undefined;
  return {
    ...table.shared,
    id: table.id.slice(0, common) + id,
    start,
    end,
    isAllDay,
    ...(hasSeries && table.seriesId !== undefined && { seriesId: table.seriesId }),
    ...(assumed && { endAssumed: true as const }),
  };
}

/**
 * The events of an answer. They share the texts and lists that the answer holds once. An event that
 * `packAnswer` would not give is left out and counted, an answer it would not give is refused with a FeedError.
 */
export function unpackAnswer(bytes: unknown): FeedEvents {
  try {
    need(bytes instanceof Uint8Array && bytes.length <= MAX_ANSWER);
    const answer: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    checkWhole(answer);
    const { asked, bad, tooMany, incomplete } = answer;
    const tables = answer.tables.map((t) => (isTable(t) ? t : undefined));
    const read: FeedEvents = { events: [], later: [], bad, tooMany, ...(incomplete && { incomplete }) };
    for (const [i, row] of answer.rows.entries()) {
      const event = eventOf(row, tables);
      if (event) (i < asked ? read.events : read.later).push(event);
      else read.bad++;
    }
    return read;
  } catch {
    throw new FeedError('could not be read');
  }
}

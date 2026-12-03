import { createHash } from 'node:crypto';
import type { CalendarEvent, Person, ProviderId } from '../../shared/types.ts';
import { NO_TITLE } from '../display/title.ts';
import { htmlToText } from './html.ts';
import { detectJoinLink } from './links.ts';
import { addDays, canonicalIso, isDate, isoInZone, isoLike, localToIso, resolveZone } from './zone.ts';

// ---- What the providers hand over ----

export type RawGraphTime = { dateTime: string; timeZone: string };
export type RawGraphPerson = { type?: string; emailAddress?: { name?: string; address?: string } };

/** The fields read from a Microsoft Graph `event` of `calendarView`. Task 8 must not `$select` fewer. */
export type RawGraphEvent = {
  id?: string;
  iCalUId: string;
  type?: string; // singleInstance, occurrence, exception
  seriesMasterId?: string | null;
  originalStart?: string | null; // UTC, only on occurrences and exceptions
  originalStartTimeZone?: string;
  subject?: string | null;
  start: RawGraphTime;
  end: RawGraphTime;
  isAllDay?: boolean;
  isCancelled?: boolean;
  isOrganizer?: boolean;
  hideAttendees?: boolean;
  showAs?: string;
  responseStatus?: { response?: string };
  organizer?: RawGraphPerson;
  attendees?: RawGraphPerson[];
  location?: { displayName?: string; locationUri?: string };
  body?: { contentType?: string; content?: string };
  onlineMeeting?: { joinUrl?: string } | null;
  onlineMeetingUrl?: string | null;
  importance?: string; // low, normal, high: high is starred (goal 4)
  calendarId?: string; // not from Graph: the provider may add it, default "graph"
};

/** One occurrence, already expanded by the ICS provider. Every time is ISO with offset, or a date when all-day. */
export type RawIcsEvent = {
  uid: string;
  start: string;
  end?: string; // exclusive; the same as start for an event without length
  recurrenceId?: string; // original start in the zone of the series, on every occurrence, moved or not
  title?: string;
  status?: string; // STATUS
  partstat?: string; // PARTSTAT of the owner
  organizer?: Person;
  attendees?: Person[];
  location?: string;
  description?: string; // text or HTML
  url?: string; // URL, often just a page about the event
  conferenceUrl?: string; // CONFERENCE, X-GOOGLE-CONFERENCE, X-MICROSOFT-SKYPETEAMSMEETINGURL
  priority?: string; // PRIORITY: 1 to 4 is high, so starred
  importance?: string; // X-MICROSOFT-CDO-IMPORTANCE: 2 is high, so starred
};

/**
 * One event as the Swift helper prints it. Times are ISO with the offset of the event's zone, or dates in the
 * Mac's zone when all-day, with an exclusive end. Long texts are cut so that one invite cannot fill the output,
 * counted in UTF-16 units, at white space, and in a run longer than the limit between two characters. An address
 * at a cut is left out whole.
 * - notes: up to 200,000; longer ones keep the first and the last 100,000 with a line break between. When the
 *   notes of an answer reach 8 MB, first event first, what no longer fits keeps the first and last 10,000.
 *   Notes over their limit lose their HTML comments before the cut.
 * - title up to 2,000, location and url up to 4,000: the start is kept, so a link past the cut is lost.
 *   `titleCut` says that of a title.
 */
export type RawEventKitEvent = {
  externalId: string; // calendarItemExternalIdentifier
  eventId?: string; // eventIdentifier, used when there is no external one
  isRecurring: boolean; // hasRecurrenceRules or isDetached
  occurrenceStart: string; // occurrenceDate; of a moved one in the zone of its series, a date when all-day
  title?: string | null;
  titleCut?: true;
  start: string;
  end: string;
  isAllDay: boolean;
  status: 'none' | 'confirmed' | 'tentative' | 'canceled';
  myStatus?: string | null; // EKParticipantStatus name of the owner: pending, accepted, declined, tentative, ...
  iAmOrganizer?: boolean;
  organizer?: Person | null;
  attendees?: Person[] | null; // null when EventKit gives no list
  groupGuest?: boolean; // a guest is a group address (EKParticipantType.group)
  location?: string | null;
  notes?: string | null;
  url?: string | null;
  calendarId: string;
  calendarName: string;
};

// ---- What comes out ----

/**
 * `unknownZone` is set when the provider named a time zone this app does not know. The wall-clock time
 * was then read as UTC, so start, end and id may be hours off and the caller should say so.
 */
export type NormalizedEvent = CalendarEvent & {
  unknownZone?: string;
  endAssumed?: true; // no usable end was given: start plus 30 minutes, or one day when all-day
  idFallback?: true; // no external id was given: the id does not match other providers
  textCut?: true; // a text of it was longer than is kept
  copyFrom?: string; // when the answer came that this is kept from, while its feed fails
  /**
   * Goal 4's "starred": Outlook has no star on an event, so it is high importance as the route says it (Graph
   * importance, ICS PRIORITY or X-MICROSOFT-CDO-IMPORTANCE). EventKit says nothing of it.
   */
  starred?: true;
};

/**
 * The event has no usable start, the only reason to lose one. Carries only the provider and the field,
 * never content. Skip the event and go on.
 */
export class MalformedEventError extends Error {
  readonly providerId: ProviderId;
  readonly field: string;
  constructor(providerId: ProviderId, field: string) {
    super(`${providerId} event: ${field}`);
    this.name = 'MalformedEventError';
    this.providerId = providerId;
    this.field = field;
  }
}

// Exchange UID: this class id, 8 hex digits of occurrence date, 8 bytes of creation time, 8 reserved,
// a 4 byte size, then data. An invite from another system carries its own UID in the data, after this mark.
const GOID = '040000008200E00074C5B7101A82E008';
const FOREIGN_UID = '7643616C2D55696401000000'; // "vCal-Uid", 1
const GOID_DATA = 80;

/** One spelling of a UID for a series and all its occurrences, whichever provider it came from. */
export function normalizeUid(raw: string): string {
  const uid = raw.trim().replace(/\/RID=\d+$/, ''); // EventKit adds /RID= to a detached occurrence
  const hex = uid.toUpperCase();
  if (!hex.startsWith(GOID) || hex.length < 40 || !/^[0-9A-F]+$/.test(hex)) return uid;
  if (hex.startsWith(FOREIGN_UID, GOID_DATA)) {
    const bytes = hex.slice(GOID_DATA + FOREIGN_UID.length).match(/../g) ?? [];
    const text = new TextDecoder().decode(Uint8Array.from(bytes, (b) => Number.parseInt(b, 16)));
    const foreign = text.split('\0')[0]?.trim();
    if (foreign) return normalizeUid(foreign); // shorter, so this ends
  }
  return `${GOID}00000000${hex.slice(40)}`;
}

type Parts = {
  uid: string | undefined;
  ownId: string | undefined; // the provider's own id, when there is no uid
  seriesId?: string; // used with ownId, which may differ per occurrence
  originalStart?: string; // ISO with offset or a date, only on recurring events; absent means the start
  recurring: boolean;
  start: string;
  isAllDay: boolean;
  onlineUrl?: string;
  extraText?: string; // another field that may hold a link, read after location
  body?: string;
  location?: string;
  unknownZone?: string;
  titleCut?: boolean;
  starred?: boolean;
  groupGuest?: boolean;
} & End &
  Pick<
    CalendarEvent,
    'calendarId' | 'title' | 'status' | 'myResponse' | 'organizer' | 'attendees' | 'attendeesKnown'
  >;

/**
 * The occurrence as the id writes it, never shifted by a zone. Three forms that never equal each other:
 * - all-day: the date of the original start, `2026-11-24`
 * - timed: the instant of the original start, `2026-11-24T18:00:00Z`
 * - timed, with an original start that is a date or a local midnight: `2026-11-24T00:00`, local and
 *   without zone. Graph gives only instants, so an all-day original and a midnight one look the same.
 * Midnight at a zero offset is an instant, since some feeds write every original start in UTC.
 */
function occurrenceOf(p: Parts): string {
  const original = p.originalStart ?? p.start;
  const date = original.slice(0, 10);
  if (p.isAllDay) return date;
  const atMidnight = p.recurring && /T00:00:00(?![+-]00:00)/.test(original);
  return isDate(original) || atMidnight ? `${date}T00:00` : utc(original);
}

function stableHash(p: Parts): string {
  const text = JSON.stringify([p.title, utc(p.start), p.calendarId, utc(p.end), p.location, p.isAllDay]);
  return `hash-${createHash('sha256').update(text).digest('hex').slice(0, 32)}`;
}

function build(providerId: ProviderId, p: Parts): NormalizedEvent {
  const uid = normalizeUid(p.uid ?? '') || undefined; // one that is only a suffix counts as missing
  const seriesId = uid ?? p.seriesId;
  const link = detectJoinLink({
    joinUrl: p.onlineUrl,
    location: p.location,
    bodyText: [p.extraText, p.body].filter((t) => t !== undefined).join('\n'),
  });
  const bodyText = p.body === undefined ? undefined : htmlOrText(p.body);
  return {
    id: `${uid ?? p.ownId ?? stableHash(p)}:${occurrenceOf(p)}`,
    providerId,
    calendarId: p.calendarId,
    ...(p.recurring && seriesId !== undefined && { seriesId }),
    title: p.title,
    ...(p.titleCut && { titleCut: true }),
    start: p.start,
    end: p.end,
    isAllDay: p.isAllDay,
    status: p.status,
    myResponse: p.myResponse,
    ...(p.organizer && { organizer: p.organizer }),
    attendees: p.attendees,
    attendeesKnown: p.attendeesKnown,
    ...(p.groupGuest && { groupGuest: true }),
    ...(p.location && { location: p.location }),
    ...(bodyText && { bodyText }),
    ...(link && { joinUrl: link.url, platform: link.platform }),
    ...(p.unknownZone !== undefined && { unknownZone: p.unknownZone }),
    ...(p.endAssumed && { endAssumed: true }),
    ...(uid === undefined && { idFallback: true }),
    ...(p.starred && { starred: true }),
  };
}

type End = { end: string; endAssumed?: true };

const HALF_HOUR = 30 * 60_000;
const wall = (iso: string) => Date.parse(`${iso.slice(0, 19)}Z`);

/**
 * The end of a timed event. Around a clock change a meeting can seem to end before it starts; then its
 * wall-clock length counts from the start. With no usable end it lasts 30 minutes.
 */
function timedEnd(
  start: string,
  end: string | undefined,
  wallLength = end === undefined ? 0 : wall(end) - wall(start),
  write = (ms: number) => isoLike(ms, start),
): End {
  const from = Date.parse(start);
  if (end !== undefined) {
    const length = Date.parse(end) - from;
    if (length > 0 || (length === 0 && wallLength <= 0)) return { end };
    if (wallLength > 0) return { end: write(from + wallLength) };
  }
  return { end: write(from + HALF_HOUR), endAssumed: true };
}

/** The end of an all-day event is an exclusive date, at least one day after the start. */
function allDayEnd(start: string, endDate: string | undefined): End {
  const from = start.slice(0, 10);
  const next = midnight(addDays(from, 1));
  if (endDate === undefined || endDate < from) return { end: next, endAssumed: true };
  return { end: endDate === from ? next : midnight(endDate) };
}

function utc(iso: string): string {
  return `${new Date(Date.parse(iso)).toISOString().slice(0, 19)}Z`;
}

function htmlOrText(body: string): string {
  return /<\/?(?:html|body|p|div|br|a|span|table)\b/i.test(body) ? htmlToText(body) : body.trim();
}

const midnight = (date: string) => `${date}T00:00:00+00:00`;

// ---- Reading values of unknown shape ----

type Fields = Record<string, unknown>;

function fields(v: unknown): Fields {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Fields) : {};
}

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

/** A date or a time with offset. An event without end, written as the year 9999, ends a year earlier. */
function time(v: unknown): string | undefined {
  const t = text(v)?.replace(/^9999-/, '9998-');
  if (t === undefined) return undefined;
  return isDate(t) ? midnight(t) : canonicalIso(t);
}

function usableStart(providerId: ProviderId, start: string | undefined): string {
  if (start === undefined) throw new MalformedEventError(providerId, 'start');
  return start;
}

function person(name: unknown, email: unknown): Person | undefined {
  const n = text(name);
  const e = text(email)?.replace(/^mailto:/i, '');
  return n || e ? { ...(n && { name: n }), ...(e && { email: e }) } : undefined;
}

/** Entries that cannot be read make the list unknown, so a rule about attendees fails closed. */
function people(list: unknown, read: (entry: Fields) => Person | undefined) {
  const entries = Array.isArray(list) ? list.map((x) => read(fields(x))) : [];
  const attendees = entries.filter((x) => x !== undefined);
  return { attendees, attendeesKnown: Array.isArray(list) && attendees.length === entries.length };
}

const plainPerson = (p: Fields) => person(p.name, p.email);

// ---- Microsoft Graph ----

const GRAPH_RESPONSE: ReadonlyMap<unknown, CalendarEvent['myResponse']> = new Map([
  ['none', 'none'],
  ['notResponded', 'none'],
  ['organizer', 'organizer'],
  ['tentativelyAccepted', 'tentative'],
  ['accepted', 'accepted'],
  ['declined', 'declined'],
]);

const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?$/;

/** The wall-clock value of a Graph time as `YYYY-MM-DDTHH:MM:SS`, and its zone. */
type GraphTime = { local: string; zone: string | undefined; name: string };

function graphTime(raw: unknown, isAllDay: boolean): GraphTime | undefined {
  const value = fields(raw);
  const given = text(value.dateTime)?.replace(/^9999-/, '9998-') ?? '';
  const instant = canonicalIso(given); // Graph writes no offset, but one is no reason to lose a meeting
  if (instant !== undefined) {
    const local = (isAllDay ? instant : utc(instant)).slice(0, 19); // all-day: the written date
    return { local, zone: 'Etc/UTC', name: 'UTC' };
  }
  const m = WALL_CLOCK.exec(isDate(given) ? `${given}T00:00` : given);
  const local = m && `${m[1]}:${m[2] ?? '00'}`;
  if (!local || !canonicalIso(`${local}Z`)) return undefined;
  const name = text(value.timeZone) ?? '';
  return { local, zone: resolveZone(name), name };
}

/** Graph gives the original start as an instant. Written here as the zone the series was made in had it. */
function graphOriginalStart(e: Fields, isAllDay: boolean): string | undefined {
  // Only a moved occurrence needs it for its day; a series at midnight needs it for its zone.
  if (e.type !== 'exception' && (e.type !== 'occurrence' || isAllDay)) return undefined;
  const iso = canonicalIso(text(e.originalStart) ?? '');
  if (iso === undefined) return undefined;
  const ms = Date.parse(iso);
  const zone = resolveZone(text(e.originalStartTimeZone) ?? '');
  if (!isAllDay) return zone ? isoInZone(ms, zone) : iso;
  // Without the zone: the nearest midnight, right for every offset from -12:00 to +11:59.
  return (zone ? isoInZone(ms, zone) : utc(new Date(ms + 43_200_000).toISOString())).slice(0, 10);
}

export function normalizeGraphEvent(raw: unknown): NormalizedEvent {
  const e = fields(raw);
  const isAllDay = e.isAllDay === true;
  const from = graphTime(e.start, isAllDay);
  if (!from) throw new MalformedEventError('graph', 'start');
  const to = graphTime(e.end, isAllDay);
  const unknownZone = isAllDay ? undefined : [from, to].find((t) => t && t.zone === undefined)?.name;
  // With one zone unknown both are read as UTC, so the event keeps its length.
  const zoned = (t: GraphTime) => localToIso(t.local, unknownZone === undefined ? (t.zone ?? 'UTC') : 'UTC');
  let start: string;
  let end: End;
  if (isAllDay) {
    start = midnight(from.local.slice(0, 10));
    end = allDayEnd(start, to?.local.slice(0, 10));
  } else {
    start = zoned(from);
    const zone = unknownZone === undefined ? (from.zone ?? 'UTC') : 'UTC';
    // The length is that of the values given, not of a start moved out of a skipped hour.
    const length = to && wall(to.local) - wall(from.local);
    end = timedEnd(start, to && zoned(to), length, (ms) => isoInZone(ms, zone));
  }
  const location = fields(e.location);
  const guests = people(
    Array.isArray(e.attendees) ? e.attendees.filter((a) => fields(a).type !== 'resource') : undefined,
    (a) => person(fields(a.emailAddress).name, fields(a.emailAddress).address),
  );
  const organizer = fields(fields(e.organizer).emailAddress);
  return build('graph', {
    uid: text(e.iCalUId),
    ownId: text(e.id),
    seriesId: text(e.seriesMasterId),
    originalStart: graphOriginalStart(e, isAllDay),
    recurring: e.type === 'occurrence' || e.type === 'exception' || text(e.seriesMasterId) !== undefined,
    start,
    ...end,
    isAllDay,
    unknownZone,
    calendarId: text(e.calendarId) ?? 'graph',
    title: text(e.subject) ?? NO_TITLE,
    // showAs is ignored: Outlook shows every unanswered invite as tentative.
    status: e.isCancelled === true ? 'cancelled' : 'confirmed',
    myResponse:
      e.isOrganizer === true
        ? 'organizer'
        : (GRAPH_RESPONSE.get(fields(e.responseStatus).response) ?? 'unknown'),
    organizer: person(organizer.name, organizer.address),
    attendees: guests.attendees,
    attendeesKnown: guests.attendeesKnown && (e.hideAttendees !== true || e.isOrganizer === true),
    location: text(location.displayName) ?? text(location.locationUri),
    extraText: text(location.locationUri),
    body: text(fields(e.body).content),
    onlineUrl: text(fields(e.onlineMeeting).joinUrl) ?? text(e.onlineMeetingUrl),
    starred: e.importance === 'high',
  });
}

// ---- Google Calendar ----

export type RawGoogleTime = { dateTime?: string; date?: string; timeZone?: string };
export type RawGooglePerson = {
  email?: string;
  displayName?: string;
  self?: boolean;
  organizer?: boolean;
  resource?: boolean;
  responseStatus?: string; // needsAction, declined, tentative, accepted
};

/** The fields read from an event of Google Calendar's `events.list`. The provider must not ask for fewer. */
export type RawGoogleEvent = {
  id?: string;
  iCalUID?: string;
  recurringEventId?: string; // on an occurrence of a series
  originalStartTime?: RawGoogleTime; // of an occurrence, moved or not
  summary?: string;
  status?: string; // confirmed, tentative, cancelled
  start?: RawGoogleTime;
  end?: RawGoogleTime;
  organizer?: RawGooglePerson;
  attendees?: RawGooglePerson[]; // absent when there are no guests
  attendeesOmitted?: boolean;
  guestsCanSeeOtherGuests?: boolean;
  location?: string;
  description?: string; // may be HTML
  hangoutLink?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  eventType?: string; // default, focusTime, outOfOffice, workingLocation, birthday, fromGmail
};

const GOOGLE_RESPONSE: ReadonlyMap<unknown, CalendarEvent['myResponse']> = new Map([
  ['needsAction', 'none'],
  ['accepted', 'accepted'],
  ['declined', 'declined'],
  ['tentative', 'tentative'],
]);

/** A time of Google: a date for an all-day event, else an instant with its offset. */
function googleTime(raw: unknown): { value: string; isAllDay: boolean } | undefined {
  const given = fields(raw);
  const date = text(given.date);
  if (date !== undefined) return isDate(date) ? { value: midnight(date), isAllDay: true } : undefined;
  const instant = time(given.dateTime);
  return instant === undefined || isDate(text(given.dateTime) ?? '')
    ? undefined
    : { value: instant, isAllDay: false };
}

/** The original start of an occurrence, as the zone the series was made in had it, like the other providers. */
function googleOriginalStart(raw: unknown): string | undefined {
  const given = fields(raw);
  const date = text(given.date);
  if (date !== undefined) return isDate(date) ? date : undefined;
  const instant = time(given.dateTime);
  if (instant === undefined) return undefined;
  const zone = resolveZone(text(given.timeZone) ?? '');
  return zone ? isoInZone(Date.parse(instant), zone) : instant;
}

export function normalizeGoogleEvent(raw: unknown): NormalizedEvent {
  const e = fields(raw);
  const from = googleTime(e.start);
  if (!from) throw new MalformedEventError('google', 'start');
  const to = googleTime(e.end);
  const { isAllDay } = from;
  const end = isAllDay
    ? allDayEnd(from.value, to?.isAllDay ? to.value.slice(0, 10) : undefined)
    : timedEnd(from.value, to && !to.isAllDay ? to.value : undefined);
  const organizer = fields(e.organizer);
  const mine = organizer.self === true;
  const listed = Array.isArray(e.attendees) ? e.attendees.map(fields) : undefined;
  // Without guests Google sends no list at all.
  const guests = people(e.attendees === undefined ? [] : e.attendees, (a) =>
    a.resource === true ? undefined : person(a.displayName, a.email),
  );
  const rooms = listed?.filter((a) => a.resource === true).length ?? 0;
  const self = listed?.find((a) => a.self === true);
  const video = fields(e.conferenceData).entryPoints;
  const entry = Array.isArray(video)
    ? video.map(fields).find((p) => p.entryPointType === 'video')
    : undefined;
  const recurring = text(e.recurringEventId) !== undefined;
  return build('google', {
    uid: text(e.iCalUID),
    ownId: text(e.id),
    seriesId: text(e.recurringEventId),
    originalStart: recurring ? googleOriginalStart(e.originalStartTime) : undefined,
    recurring,
    start: from.value,
    ...end,
    isAllDay,
    calendarId: text(e.calendarId) ?? 'google',
    title: text(e.summary) ?? NO_TITLE,
    status: eventStatus(e.status),
    myResponse: mine
      ? 'organizer'
      : self
        ? (GOOGLE_RESPONSE.get(self.responseStatus) ?? 'unknown')
        : 'unknown',
    organizer: person(organizer.displayName, organizer.email),
    attendees: guests.attendees,
    // A room is left out on purpose: it does not make the list unknown.
    attendeesKnown:
      Array.isArray(e.attendees ?? []) &&
      guests.attendees.length + rooms === (listed?.length ?? 0) &&
      e.attendeesOmitted !== true &&
      (e.guestsCanSeeOtherGuests !== false || mine),
    location: text(e.location),
    body: text(e.description),
    onlineUrl: text(e.hangoutLink) ?? text(entry?.uri),
  });
}

// ---- ICS ----

const ICS_RESPONSE: ReadonlyMap<string, CalendarEvent['myResponse']> = new Map([
  ['ACCEPTED', 'accepted'],
  ['DECLINED', 'declined'],
  ['TENTATIVE', 'tentative'],
  ['NEEDS-ACTION', 'none'],
]);

function eventStatus(raw: unknown): CalendarEvent['status'] {
  const s = text(raw)?.toUpperCase();
  if (s === 'CANCELLED' || s === 'CANCELED') return 'cancelled';
  return s === 'TENTATIVE' ? 'tentative' : 'confirmed';
}

export function normalizeIcsEvent(raw: RawIcsEvent, calendarId: string): NormalizedEvent {
  const e: Fields = fields(raw);
  const isAllDay = isDate(text(e.start) ?? '');
  const start = usableStart('ics', time(e.start));
  const end = time(e.end);
  const original = text(e.recurrenceId);
  // A feed without attendee lines and an event without guests look the same: not known.
  const guests = people(
    Array.isArray(e.attendees) && e.attendees.length > 0 ? e.attendees : undefined,
    plainPerson,
  );
  return build('ics', {
    uid: text(e.uid),
    ownId: undefined,
    originalStart: original && isDate(original) ? original : canonicalIso(original ?? ''),
    recurring: original !== undefined,
    start,
    ...(isAllDay ? allDayEnd(start, end?.slice(0, 10)) : timedEnd(start, end)),
    isAllDay,
    calendarId: text(calendarId) ?? 'ics',
    title: text(e.title) ?? NO_TITLE,
    status: eventStatus(e.status),
    myResponse: ICS_RESPONSE.get(text(e.partstat)?.toUpperCase() ?? '') ?? 'unknown',
    organizer: plainPerson(fields(e.organizer)),
    ...guests,
    location: text(e.location),
    extraText: text(e.url),
    body: text(e.description),
    onlineUrl: text(e.conferenceUrl),
    starred: /^[1-4]$/.test(text(e.priority) ?? '') || text(e.importance) === '2',
  });
}

// ---- EventKit ----

const EVENTKIT_RESPONSE: ReadonlyMap<unknown, CalendarEvent['myResponse']> = new Map([
  ['pending', 'none'],
  ['accepted', 'accepted'],
  ['declined', 'declined'],
  ['tentative', 'tentative'],
]);

export function normalizeEventKitEvent(raw: unknown): NormalizedEvent {
  const e = fields(raw);
  const isAllDay = e.isAllDay === true;
  let start = usableStart('eventkit', time(e.start));
  const end = time(e.end);
  if (isAllDay) start = midnight(start.slice(0, 10));
  const recurring = e.isRecurring === true;
  const organizer = plainPerson(fields(e.organizer));
  const guests = people(e.attendees, plainPerson);
  return build('eventkit', {
    uid: text(e.externalId),
    ownId: text(e.eventId),
    seriesId: text(e.eventId),
    // occurrenceDate of a moved single event may be stale, and the other providers do not have it.
    originalStart: recurring ? time(e.occurrenceStart) : undefined,
    recurring,
    start,
    ...(isAllDay ? allDayEnd(start, end && eventKitEndDate(end)) : timedEnd(start, end)),
    isAllDay,
    calendarId: text(e.calendarId) ?? 'eventkit',
    title: text(e.title) ?? NO_TITLE,
    titleCut: e.titleCut === true,
    status: eventStatus(e.status),
    myResponse: e.iAmOrganizer === true ? 'organizer' : (EVENTKIT_RESPONSE.get(e.myStatus) ?? 'unknown'),
    organizer,
    attendees: guests.attendees,
    // An organizer that cannot be read would not be there for a rule.
    attendeesKnown: guests.attendeesKnown && (organizer !== undefined || !e.organizer),
    groupGuest: e.groupGuest === true,
    location: text(e.location),
    extraText: text(e.url),
    body: text(e.notes),
  });
}

/** EventKit ends an all-day event at 23:59:59 of its last day; others at midnight of the next. */
function eventKitEndDate(end: string): string {
  const date = end.slice(0, 10);
  return end.slice(11, 19) === '00:00:00' ? date : addDays(date, 1);
}

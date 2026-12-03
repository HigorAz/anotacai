import type { CalendarEvent, Rule, RuleDecision } from '../../shared/types.ts';
import { sameId } from '../meetingFile/frontLimits.ts';
import {
  INVISIBLE,
  isOnlyAt,
  mentions,
  mentionsDomain,
  type Person,
  readPerson,
  ruleAddress,
  ruleDomain,
} from './address.ts';
import { RULE_LIMITS } from './limits.ts';
import { meetingReach, type Reach } from './reach.ts';

// Recording, alert and summary rules (design sections 8 and 11).
//
// A rule matches when every field it has matches. Outcomes do not depend on rule order:
// never-record beats auto-record, block-summary beats allow-summary.
//
// titlePattern is a glob that may match anywhere in the title: `*` is any run, `?` is one character,
// everything else is literal. Case, Latin accents, extra spaces and invisible characters are ignored, and
// compatibility forms such as full width letters count as the plain ones. Email and domain fields look at
// the attendees and the organizer; size bounds count the attendee list.
//
// For never-record and block-summary, someone named in a list that is not known to be whole (attendeesKnown
// false) is on the call. That nobody is named there says nothing.
//
// A merged meeting has copies, which are all looked at. never-record, block-summary and full-screen-alert need
// each of their fields to match in some copy, since the copies are one meeting: the calendar of one and the
// title of another do. A copy that does not know its attendees leaves them unchecked, unless a copy of the
// same id knows them. auto-record and allow-summary need every field to match in every copy. Gong on any copy
// is on the call.
//
// Rules come from a file people edit, so every rule is checked before use. uncheckedRules holds, in rule
// order, the ids of rules that could not be applied (`#2` for the second rule when it has no usable id,
// `rules` when the list itself is not one):
// - the rule needs attendees and the provider gave no whole list (attendeesKnown false), or is a never-record
//   or block-summary rule whose pattern is not in the first 1000 characters of a longer title or in what there
//   is of a title that is not whole (titleCut; auto-record and allow-summary never match one), or whose calendar
//   cannot be compared because the event names none, or whose attendee could be someone without a readable
//   address; and nothing else in the rule already rules it out. Such a never-record rule stops auto-record,
//   and such a block-summary rule blocks. The other effects do not fire.
// - the rule is malformed (ruleProblem says how). Nobody knows what it was meant to cover. One that is
//   never-record, block-summary or of an effect that cannot be recognized stops auto-record and
//   allow-summary, and a block-summary one blocks. The other effects do not fire.
// outsideAttendee: someone on the invite is outside the owner's own domains (the setting ownDomains), as
// meetingReach (reach.ts) says of each copy. It is read as an attendee field: a copy whose reach is unknown (no own
// domains, an address that cannot be read for sure, nobody on it) leaves the rule unchecked whatever its effect, and
// one whose list is not whole is as for attendeeDomain: someone outside counts for never-record and block-summary
// only, and permitting rules need every copy to have its whole list with someone outside on it.
//
// An ad hoc recording has no event, so no rule applies to it; malformed rules are still reported. Its meeting
// file is seen as an event with noCalendar (RuleEvent): its title and people count, a calendar never matches.

/**
 * An event as the rules may see it. noCalendar: it is known to be in no calendar (a meeting file of an ad hoc
 * recording or an import), so a rule by calendar does not match it, rather than not knowing.
 */
export type RuleEvent = CalendarEvent & { noCalendar?: true; starred?: true };

/**
 * The match fields beside those of Rule in src/shared/types.ts, which is fixed: eventId and seriesId are the
 * per-meeting switch (one occurrence, or every occurrence of its series); starred (the provider marks the event
 * as of high importance, calendar/event.ts) and hasLink (it has a join link) are the criteria of goal 4. Each of
 * those is known of every event, so none of them is ever unknown. outsideAttendee (someone outside the owner's own
 * domains) can be unknown, as the attendee fields can.
 */
export type RuleMatch = Rule['match'] & {
  eventId?: string;
  seriesId?: string;
  starred?: true;
  hasLink?: true;
  outsideAttendee?: true;
};
export type FullRule = Omit<Rule, 'match'> & { match: RuleMatch };

const MAX_PATTERN = RULE_LIMITS.titlePattern;
const MAX_TITLE = 1000;
const EFFECTS: readonly string[] = [
  'never-record',
  'auto-record',
  'full-screen-alert',
  'allow-summary',
  'block-summary',
] satisfies Rule['effect'][];
const TEXT_FIELDS = [
  'titlePattern',
  'attendeeEmail',
  'attendeeDomain',
  'calendarId',
  'eventId',
  'seriesId',
] as const;
const SIZE_FIELDS = ['minAttendees', 'maxAttendees'] as const;
const MARK_FIELDS = ['starred', 'hasLink', 'outsideAttendee'] as const;
const FIELDS: readonly string[] = [...TEXT_FIELDS, ...SIZE_FIELDS, ...MARK_FIELDS];

/** `ownDomains`: the setting of that name; without it a rule by outsideAttendee is never checked. */
export function matchRules(
  ev: RuleEvent | undefined,
  rules: FullRule[],
  gongAddress?: string,
  ownDomains: readonly unknown[] = [],
): RuleDecision {
  const uncheckedRules: string[] = [];
  const fired = new Set<Rule['effect']>();
  const unsure = new Set<Rule['effect']>();
  const copies = ev ? copiesOf(ev) : [];
  let holdAuto = false;
  if (!Array.isArray(rules)) {
    uncheckedRules.push('rules');
    holdAuto = true;
  }
  for (const [i, rule] of (Array.isArray(rules) ? rules : []).entries()) {
    if (ruleProblem(rule)) {
      uncheckedRules.push(reportedId(rule, i));
      const effect = effectOf(rule);
      if (effect === undefined || effect === 'never-record' || effect === 'block-summary') holdAuto = true;
      if (ev && effect === 'block-summary') unsure.add(effect);
      continue;
    }
    if (!ev) continue; // ad hoc: no title, calendar or people to match
    const result = matches(copies, rule, ownDomains);
    if (result === 'yes') fired.add(rule.effect);
    if (result === 'unknown') {
      unsure.add(rule.effect);
      uncheckedRules.push(rule.id);
    }
  }
  const gong = ruleAddress(gongAddress);
  return {
    record: fired.has('never-record')
      ? 'never'
      : fired.has('auto-record') && !unsure.has('never-record') && !holdAuto
        ? 'auto'
        : 'ask',
    alert: fired.has('full-screen-alert') ? 'full-screen' : 'card',
    summary:
      fired.has('block-summary') || unsure.has('block-summary')
        ? 'block'
        : fired.has('allow-summary') && !holdAuto
          ? 'allow'
          : 'ask',
    gongOnCall: gong !== undefined && copies.some((c) => c.people.some((p) => mentions(p, gong))),
    uncheckedRules,
  };
}

// What is wrong with a rule, for the settings page. Undefined when it is usable.
export function ruleProblem(rule: unknown): string | undefined {
  if (!isRecord(rule)) return 'The rule is not an object.';
  if (typeof rule.id !== 'string' || rule.id.trim() === '') return 'The rule has no id.';
  if (rule.id.length > RULE_LIMITS.id) return `The rule id is over ${RULE_LIMITS.id} characters.`;
  if (effectOf(rule) === undefined) return 'The rule has no known effect.';
  if (!isRecord(rule.match)) return 'The rule has no match.';
  return matchProblem(rule.match);
}

function matchProblem(m: Record<string, unknown>): string | undefined {
  if (Object.keys(m).some((k) => !FIELDS.includes(k))) return 'The rule has an unknown match field.';
  if (FIELDS.every((k) => m[k] === undefined)) return 'The rule has nothing to match.';
  const { titlePattern, attendeeEmail, attendeeDomain, calendarId, minAttendees, maxAttendees } = m;
  for (const k of TEXT_FIELDS)
    if (m[k] !== undefined && typeof m[k] !== 'string') return `The field ${k} is not text.`;
  for (const k of SIZE_FIELDS)
    if (m[k] !== undefined && !(Number.isSafeInteger(m[k]) && (m[k] as number) >= 0))
      return 'The meeting size is not a whole number.';
  for (const k of MARK_FIELDS) if (m[k] !== undefined && m[k] !== true) return `The field ${k} is not true.`;
  if (typeof titlePattern === 'string') {
    if (titlePattern.length > MAX_PATTERN || globOf(titlePattern).length > MAX_PATTERN)
      return `The title pattern is over ${MAX_PATTERN} characters.`;
    if (globOf(titlePattern).length === 0) return 'The title pattern is empty.';
  }
  if (typeof calendarId === 'string' && calendarId.trim() === '') return 'The calendar is empty.';
  if (typeof m.eventId === 'string' && m.eventId.trim() === '') return 'The meeting is empty.';
  if (typeof m.seriesId === 'string' && m.seriesId.trim() === '') return 'The series is empty.';
  if (typeof attendeeEmail === 'string' && ruleAddress(attendeeEmail) === undefined)
    return 'The attendee email is not an email address.';
  if (typeof attendeeDomain === 'string' && ruleDomain(attendeeDomain) === undefined)
    return 'The attendee domain is not a domain name.';
  for (const k of ['attendeeEmail', 'attendeeDomain', 'calendarId', 'eventId', 'seriesId'] as const)
    if (typeof m[k] === 'string' && (m[k] as string).length > RULE_LIMITS[k])
      return `The field ${k} is over ${RULE_LIMITS[k]} characters.`;
  if (typeof minAttendees === 'number' && typeof maxAttendees === 'number' && minAttendees > maxAttendees)
    return 'The smallest meeting size is above the largest.';
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function effectOf(rule: unknown): Rule['effect'] | undefined {
  const effect = isRecord(rule) ? rule.effect : undefined;
  return typeof effect === 'string' && EFFECTS.includes(effect) ? (effect as Rule['effect']) : undefined;
}

function reportedId(rule: unknown, index: number): string {
  const id = isRecord(rule) ? rule.id : undefined;
  return typeof id === 'string' && id.trim() !== '' ? id : `#${index + 1}`;
}

type Answer = 'yes' | 'no' | 'unknown';

// One copy of the meeting. A calendar that cannot be read is empty, a title that cannot be is undefined.
type Copy = {
  id: string;
  calendar: string;
  noCalendar: boolean;
  series?: string;
  starred: boolean;
  link: boolean;
  title?: string;
  titleCut: boolean;
  size: number;
  known: boolean;
  people: Person[];
  /** The copy on its own, for meetingReach (reach.ts), which would look at the other copies of an event too. */
  alone?: CalendarEvent;
};

// Only called with rules that ruleProblem accepts.
function matches(copies: Copy[], { effect, match: m }: FullRule, ownDomains: readonly unknown[]): Answer {
  const protects = effect === 'never-record' || effect === 'block-summary';
  const permits = effect === 'auto-record' || effect === 'allow-summary';
  const knownIds = new Set(copies.filter((c) => c.known && c.id !== '').map((c) => c.id));
  // Copies of one id are one invite with one list, so one that does not know it has nothing to add.
  const silent = (c: Copy): Answer => (!permits && knownIds.has(c.id) ? 'no' : 'unknown');
  let result: Answer = 'yes';
  const check = (answer: (copy: Copy) => Answer): boolean => {
    const answers = copies.map(answer);
    const order: Answer[] = [permits ? 'no' : 'yes', 'unknown']; // one copy with the first is enough
    const found = order.find((a) => answers.includes(a));
    const all = found ?? (permits ? 'yes' : 'no');
    if (all === 'unknown') result = 'unknown';
    return all !== 'no';
  };

  if (m.calendarId !== undefined) {
    const calendar = m.calendarId.trim();
    const isOn = (c: Copy): Answer =>
      c.calendar === calendar ? 'yes' : c.calendar === '' && !c.noCalendar && protects ? 'unknown' : 'no';
    if (!check(isOn)) return 'no';
  }
  // Of the event as a whole: copies do not carry these.
  const own = copies[0];
  if (m.eventId !== undefined) {
    // A meeting of no series keeps its uid when it is moved, and its id changes with its start: it is that meeting
    // by its uid. An occurrence of a series is the one of its original start.
    const id = m.eventId.trim();
    const single = own?.series === undefined;
    const uid = uidOf(id);
    const isIt = (c: Copy) => sameId(c.id, id) || (single && uid !== undefined && uidOf(c.id) === uid);
    if (!check((c) => (isIt(c) ? 'yes' : 'no'))) return 'no';
  }
  if (m.seriesId !== undefined && !sameId(own?.series, m.seriesId.trim())) return 'no';
  if (m.starred === true && own?.starred !== true) return 'no';
  if (m.hasLink === true && !check((c) => (c.link ? 'yes' : 'no'))) return 'no';
  if (m.titlePattern !== undefined) {
    const glob = [ANY, ...globOf(m.titlePattern), ANY];
    const hasTitle = (c: Copy): Answer => {
      if (permits && c.titleCut) return 'no';
      const title = c.title === undefined ? undefined : Array.from(fold(c.title));
      if (title && globMatches(glob, title.slice(0, MAX_TITLE))) return 'yes';
      return protects && (!title || c.titleCut || title.length > MAX_TITLE) ? 'unknown' : 'no';
    };
    if (!check(hasTitle)) return 'no';
  }
  const { minAttendees = 0, maxAttendees = Number.POSITIVE_INFINITY } = m;
  if (m.minAttendees !== undefined || m.maxAttendees !== undefined) {
    const fits = (c: Copy): Answer => (c.size >= minAttendees && c.size <= maxAttendees ? 'yes' : 'no');
    if (!check((c) => (c.known ? fits(c) : silent(c)))) return 'no';
  }
  const hasPerson =
    (wanted: (p: Person) => boolean) =>
    (c: Copy): Answer => {
      const found = c.people.some(wanted);
      if (!c.known) return found && protects ? 'yes' : silent(c);
      if (found) return 'yes';
      // A rule that protects cannot say no while someone is unknown.
      return protects && c.people.some((p) => p.unknown) ? 'unknown' : 'no';
    };
  const email = m.attendeeEmail === undefined ? undefined : ruleAddress(m.attendeeEmail);
  if (email) {
    const isWanted = (p: Person) => (protects ? mentions(p, email) : p.only === email.ascii);
    if (!check(hasPerson(isWanted))) return 'no';
  }
  const domain = m.attendeeDomain === undefined ? undefined : ruleDomain(m.attendeeDomain);
  if (domain) {
    const isWanted = (p: Person) => (protects ? mentionsDomain(p, domain) : isOnlyAt(p, domain));
    if (!check(hasPerson(isWanted))) return 'no';
  }
  if (m.outsideAttendee === true) {
    // Only for a rule that asks: the other rules never pay for reading every address against the own domains.
    const outside = (c: Copy): Answer => {
      const reach: Reach = meetingReach(c.alone, ownDomains);
      if (!c.known) return reach === 'external' && protects ? 'yes' : silent(c);
      return reach === 'external' ? 'yes' : reach === 'internal' ? 'no' : 'unknown';
    };
    if (!check(outside)) return 'no';
  }
  return result;
}

/**
 * The uid part of an event id (`${uid}:${occurrence}`, calendar/event.ts): what is before the occurrence, a date or
 * a time. Undefined for an id of another form, or one made from a hash of the event (it has no uid).
 */
function uidOf(id: string): string | undefined {
  const m = /^(.+):\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?Z)?)?$/.exec(id);
  const uid = m?.[1];
  return uid === undefined || uid.startsWith('hash-') ? undefined : uid;
}

// The event itself and the other copies of a merged one.
function copiesOf(ev: CalendarEvent): Copy[] {
  const others: unknown = ev.copies ?? [];
  return [ev, ...(Array.isArray(others) ? others : [undefined])].map(readCopy);
}

// Everyone on the call: attendees and organizer.
function readCopy(raw: unknown): Copy {
  const c = isRecord(raw) ? raw : {};
  const attendees = Array.isArray(c.attendees) ? c.attendees : [];
  return {
    id: typeof c.id === 'string' ? c.id : '',
    calendar: typeof c.calendarId === 'string' ? c.calendarId.trim() : '',
    noCalendar: c.noCalendar === true,
    ...(typeof c.seriesId === 'string' && { series: c.seriesId }),
    starred: c.starred === true,
    link: typeof c.joinUrl === 'string' && c.joinUrl.trim() !== '',
    ...(typeof c.title === 'string' && { title: c.title }),
    titleCut: c.titleCut === true,
    size: attendees.length,
    known: c.attendeesKnown === true && Array.isArray(c.attendees),
    people: (c.organizer ? [...attendees, c.organizer] : attendees).map((p) =>
      readPerson(isRecord(p) ? (p.email as string | undefined) : undefined),
    ),
    ...(isRecord(raw) && { alone: { ...raw, copies: undefined } as unknown as CalendarEvent }),
  };
}

function fold(text: string): string {
  return foldPart(text).trim();
}

// Upper case rather than lower: it joins ß with ss, and the two lower case sigmas.
function foldPart(text: string): string {
  const plain = (t: string) => t.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const upper = plain(plain(text.replace(INVISIBLE, '')).toUpperCase());
  return upper.normalize('NFC').replace(/\s+/g, ' ');
}

// Wildcards, as entries no folded character can be: those are single characters.
const ANY = 'any run';
const ONE = 'one character';

// A pattern as wildcards and folded characters. Only the ASCII `*` and `?` are wildcards, so they are taken
// out before folding, which turns the full width ones into ASCII.
function globOf(pattern: string): string[] {
  const glob = pattern
    .replace(INVISIBLE, '')
    .trim()
    .split(/([*?])/)
    .flatMap((part) => (part === '*' ? ANY : part === '?' ? ONE : Array.from(foldPart(part))));
  return glob.every((p) => p === ' ') ? [] : glob;
}

// The title is folded. Remembers only the last `*`, so the work is at most pattern length times title length.
function globMatches(p: string[], t: string[]): boolean {
  let pi = 0;
  let star = -1;
  let starAt = 0;
  for (let ti = 0; ti < t.length; ) {
    if (p[pi] === ANY) {
      star = pi++;
      starAt = ti;
    } else if (pi < p.length && (p[pi] === ONE || p[pi] === t[ti])) {
      pi++;
      ti++;
    } else if (star >= 0) {
      pi = star + 1;
      ti = ++starAt;
    } else return false;
  }
  while (p[pi] === ANY) pi++;
  return pi === p.length;
}

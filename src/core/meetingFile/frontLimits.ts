import { createHash } from 'node:crypto';
import type { MeetingFront, Person } from '../../shared/types.ts';
import { cutAtEdge } from '../cutText.ts';

// What an invite holds must never stop a meeting file from being written, so everything in it has a limit. The
// limits together stay under MAX_FRONT_BYTES whatever the characters are, with room for what the owner adds.

export const MAX_ATTENDEES = 500;
/** For all attendees, written out. About 500 people with ordinary names and addresses. */
export const ATTENDEE_BYTES = 32 * 1024;
const SPEAKER_BYTES = 6 * 1024;
// Code points, each of which takes up to 4 bytes when written.
const MAX_TITLE = 500;
const MAX_NAME = 200;
const MAX_URL = 1500;
const MAX_APP = 100;
const MAX_ID = 400;
const MAX_LANGUAGES = 20;
const MAX_LANGUAGE = 20;
/** Longer than any time without a long fraction of a second. */
const MAX_TIME = 40;

/** Bytes that a text takes in the frontmatter at most: quoted, and escaped where YAML needs it. */
export function writtenBytes(text: string): number {
  let bytes = 2;
  for (const c of text) {
    if (c < ' ') bytes += 4;
    else bytes += Buffer.byteLength(c) + Number(c === '"' || c === "'" || c === '\\');
  }
  return bytes;
}

function cut(text: string, max: number): string {
  return cutAtEdge(text.slice(0, 2 * max + 100).toWellFormed(), max);
}

const tooMany = (text: string, max: number): boolean =>
  text.length > 2 * max || Array.from(text).length > max;

/**
 * An id as it is kept in a new file: itself, or a short one that no other id has when it is very long or has half
 * characters, which cannot be stored. Files written before hold long ids whole and are not rewritten for that, so
 * ids are compared with sameId.
 */
export function storedId(id: string): string {
  if (id.isWellFormed() && !tooMany(id, MAX_ID)) return id;
  const mark = createHash('sha256').update(Buffer.from(id, 'utf16le')).digest('hex');
  const start = Array.from(id.slice(0, 2 * MAX_ID).toWellFormed()).slice(0, MAX_ID - mark.length - 1);
  return `${start.join('')}~${mark}`;
}

/**
 * Whether two ids from files are of one meeting: they are the same, or both can be stored and one is the short form
 * of the other. An id from a calendar goes through storedId first.
 */
export const sameId = (a: string | undefined, b: string | undefined): boolean =>
  a !== undefined &&
  b !== undefined &&
  (a === b || (a.isWellFormed() && b.isWellFormed() && (storedId(a) === b || a === storedId(b))));

/** An address too long to be written again stays as the file has it, also when the letters differ. */
function cutAddress(email: string, old: string | undefined): string {
  if (old === undefined) return cut(email, MAX_NAME);
  const short = cut(email, MAX_NAME);
  return short !== email.toWellFormed() && whole(email) === whole(old) ? old : short;
}

/** A value that is in the file already is not cut: entries of people who stay are not rewritten. */
function cutPerson({ name, email }: Person, old?: Person): Person {
  return {
    ...(name === undefined
      ? {}
      : { name: name.toWellFormed() === old?.name ? old.name : cut(name, MAX_NAME) }),
    ...(email === undefined ? {} : { email: cutAddress(email, old?.email) }),
  };
}

const wellFormed = ({ name, email }: Person): Person => ({
  ...(name === undefined ? {} : { name: name.toWellFormed() }),
  ...(email === undefined ? {} : { email: email.toWellFormed() }),
});

/** With `  - {name: , email: }` around them. */
const personBytes = ({ name, email }: Person): number =>
  24 + (name ? writtenBytes(name) : 0) + (email ? writtenBytes(email) : 0);

/** What is written of it, so that an organizer read back from a file is still found. */
const address = (person: Person | undefined): string =>
  cut(person?.email ?? '', MAX_NAME)
    .trim()
    .toLowerCase()
    .replace(/^mailto:\s*/, '');

function organizerTest(organizer: Person | undefined): (person: Person) => boolean {
  const mail = address(organizer);
  if (mail !== '') return (person) => address(person) === mail;
  const name = cut(organizer?.name ?? '', MAX_NAME);
  return (person) => name !== '' && cut(person.name ?? '', MAX_NAME) === name;
}

/** What the file holds about people. */
export type InFile = { attendees: Person[]; organizer: Person | undefined };

const whole = (email: string): string =>
  email
    .trim()
    .toLowerCase()
    .replace(/^mailto:\s*/, '');

/**
 * For each person their entry in the file: one that says the same, whole or cut as it is written, or else one of the
 * same address, or else of the same name. An entry is of one person only.
 */
function oldEntries(all: Person[], inFile: Person[]): Map<number, Person> {
  const tests: ((person: Person) => string | undefined)[] = [
    (p) => JSON.stringify([p.name || undefined, p.email || undefined]),
    (p) => (p.email ? whole(p.email) : undefined),
    (p) => p.name || undefined,
  ];
  const found = new Map<number, Person>();
  if (inFile.length === 0) return found;
  const taken = new Set<Person>();
  const longest = Math.max(0, ...inFile.map((p) => (p.name?.length ?? 0) + (p.email?.length ?? 0)));
  // Nothing longer can be in the file as it is. It is looked for as it would be written, without a whole look.
  const forms = all.map((person) => {
    const size = (person.name?.length ?? 0) + (person.email?.length ?? 0);
    return size <= longest + 100 ? [wellFormed(person), cutPerson(person)] : [cutPerson(person)];
  });
  for (const test of tests) {
    const entries = new Map<string, Person[]>();
    for (const person of inFile) {
      const key = test(person);
      if (key !== undefined) entries.set(key, [...(entries.get(key) ?? []), person]);
    }
    for (const [at, both] of forms.entries()) {
      if (found.has(at)) continue;
      const entry = both
        .flatMap((form) => entries.get(test(form) ?? '') ?? [])
        .find((person) => !taken.has(person));
      if (entry === undefined) continue;
      found.set(at, entry);
      taken.add(entry);
    }
  }
  return found;
}

/** Those in the file, the organizer, and then the first that fit, in the order they came. */
function cutAttendees(all: Person[], organizer: Person | undefined, inFile: Person[]): Person[] {
  const old = oldEntries(all, inFile);
  const host = all.findIndex(organizerTest(organizer));
  const kept = new Map<number, Person>();
  let left = ATTENDEE_BYTES;
  const keep = (at: number, person: Person): void => {
    kept.set(at, person);
    left -= personBytes(person);
  };
  for (const [at, person] of all.entries()) {
    if (old.has(at) || at === host) keep(at, cutPerson(person, old.get(at)));
  }
  // Always the same candidates, so that the same list again changes nothing.
  for (const [at, person] of all.slice(0, MAX_ATTENDEES).entries()) {
    if (kept.size >= MAX_ATTENDEES) break;
    if (kept.has(at)) continue;
    const short = cutPerson(person);
    if (personBytes(short) <= left) keep(at, short);
  }
  return all.flatMap((_, at) => kept.get(at) ?? []);
}

function cutSpeakers(all: string[]): string[] {
  let left = SPEAKER_BYTES;
  return all
    .slice(0, MAX_ATTENDEES)
    .map((name) => cut(name, MAX_NAME))
    .filter((name) => {
      const size = 2 + writtenBytes(name);
      if (size > left) return false;
      left -= size;
      return true;
    });
}

const cutTime = (time: string): string => (time.length > MAX_TIME ? time.replace(/\.\d+/, '') : time);

/**
 * The values as they are written. `total` is how many attendees there are when not all of them fit. A join link
 * that is too long is left out, since half of one leads nowhere.
 */
export function limitFront<T extends Partial<MeetingFront>>(
  front: T,
  inFile: InFile = { attendees: [], organizer: undefined },
): { front: T; total: number | undefined } {
  const out: Partial<MeetingFront> = { ...front };
  if (out.id !== undefined) out.id = storedId(out.id);
  if (out.title !== undefined) out.title = cut(out.title, MAX_TITLE);
  if (out.start !== undefined) out.start = cutTime(out.start);
  if (out.end !== undefined) out.end = cutTime(out.end);
  if (out.recording_start !== undefined) out.recording_start = cutTime(out.recording_start);
  if (out.organizer !== undefined) out.organizer = cutPerson(out.organizer, inFile.organizer);
  if (out.join_url !== undefined && tooMany(out.join_url, MAX_URL)) delete out.join_url;
  if (out.link !== undefined && tooMany(out.link, MAX_URL)) delete out.link;
  if (out.app !== undefined) out.app = cut(out.app, MAX_APP);
  if (out.calendar_event_id !== undefined) out.calendar_event_id = storedId(out.calendar_event_id);
  if (out.series_id !== undefined) out.series_id = storedId(out.series_id);
  if (out.speakers !== undefined) out.speakers = cutSpeakers(out.speakers);
  if (out.languages !== undefined) {
    out.languages = out.languages.slice(0, MAX_LANGUAGES).map((l) => cut(l, MAX_LANGUAGE));
  }
  let total: number | undefined;
  if (out.attendees !== undefined) {
    const kept = cutAttendees(out.attendees, front.organizer ?? inFile.organizer, inFile.attendees);
    if (kept.length < out.attendees.length) total = out.attendees.length;
    out.attendees = kept;
  }
  return { front: out as T, total };
}

import type { Turn } from './speakers.ts';

// Who the window of the call showed as speaking (Microsoft Teams on macOS: its people panel and its live
// captions, read by `anotacai-helper teams watch`), and what that says about the voices of a recording.
//
// Measured on one call (2026-12-02, four people, 46 minutes): with the people panel open the
// window lists every participant, and the avatar of a row has one of two forms, of which one follows who speaks;
// with captions on, the name of the speaker of the newest caption is in the window. Neither is there while the
// panel is closed and captions are off, so a read exists only for the minutes the owner had one of them on.
//
// The helper opens the people panel itself when the app lets it (Settings.callWindowOpensPeople): once in a call,
// by a press of the one button, and it says what it did in a line of its own (a note).
//
// A read is one look at the window, a few seconds apart. It holds names of people and what form their row had:
// never a word that was said. The helper does not let a caption's text out (TeamsWatch.swift).

/** A participant in one read of the people panel: a key for the person, the name, and the form of the avatar. */
export type WindowPerson = { id: string; name: string; form: string };
/**
 * One read. at: seconds of the recording. people: the rows of the people panel, when it was open. caption: the
 * name of whoever spoke the newest caption, when captions were on and the name was one the helper knew.
 */
export type WindowRead = { at: number; people?: WindowPerson[]; caption?: string };
/** What the helper says in one line: a read with the time of the clock (ms), or that it cannot look. */
export type WindowLine =
  | { type: 'read'; at: number; people?: WindowPerson[]; caption?: string }
  | { type: 'error'; code: string }
  /** What the helper did about the People panel (it opens it itself, once in a call): a code. */
  | { type: 'note'; code: string };

/** No call lists more people than this in a panel that is read; more is not a read of one. */
export const WINDOW_PEOPLE_MOST = 300;
const NAME_MOST = 200;
const KEY = /^[0-9a-f]{4,16}$/;

function personOf(raw: unknown): WindowPerson | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const { id, name, form, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return undefined;
  if (typeof id !== 'string' || !KEY.test(id) || typeof form !== 'string' || !KEY.test(form))
    return undefined;
  if (typeof name !== 'string' || name.trim() === '' || name.length > NAME_MOST) return undefined;
  return { id, name, form };
}

/** The parts of a read that are whole: people only when every row can be read, a caption only when it is a name. */
function readOf(raw: Record<string, unknown>): { people?: WindowPerson[]; caption?: string } | undefined {
  const { people, caption, ...rest } = raw;
  if (Object.keys(rest).length > 0) return undefined;
  const out: { people?: WindowPerson[]; caption?: string } = {};
  if (people !== undefined) {
    if (!Array.isArray(people) || people.length === 0 || people.length > WINDOW_PEOPLE_MOST) return undefined;
    const rows = people.map(personOf);
    if (rows.some((p) => p === undefined)) return undefined;
    out.people = rows as WindowPerson[];
  }
  if (caption !== undefined) {
    if (typeof caption !== 'string' || caption.trim() === '' || caption.length > NAME_MOST) return undefined;
    out.caption = caption;
  }
  return out.people === undefined && out.caption === undefined ? undefined : out;
}

const objectOf = (line: string): Record<string, unknown> | undefined => {
  let found: unknown;
  try {
    found = JSON.parse(line);
  } catch {
    return undefined;
  }
  return typeof found === 'object' && found !== null && !Array.isArray(found)
    ? (found as Record<string, unknown>)
    : undefined;
};

/**
 * A line of the helper: `{"at":<ms>,"people":[{"id","name","form"}],"caption":"<name>"}` or `{"error":"<code>"}`.
 * Undefined for anything else, a line with a key that is not known among it: what cannot be read whole is not
 * used in part.
 */
export function parseWindowLine(line: string): WindowLine | undefined {
  const found = objectOf(line.trim());
  if (!found) return undefined;
  if ('error' in found) {
    const { error, ...rest } = found;
    return typeof error === 'string' && /^[a-z0-9-]{1,40}$/.test(error) && Object.keys(rest).length === 0
      ? { type: 'error', code: error }
      : undefined;
  }
  if ('note' in found) {
    const { note, ...rest } = found;
    return typeof note === 'string' && /^[a-z0-9-]{1,40}$/.test(note) && Object.keys(rest).length === 0
      ? { type: 'note', code: note }
      : undefined;
  }
  const { at, ...rest } = found;
  if (typeof at !== 'number' || !Number.isFinite(at) || at < 0) return undefined;
  const read = readOf(rest);
  return read && { type: 'read', at, ...read };
}

/**
 * What the helper did about the People panel of a call, as the kept log says it: the helper's code in words, with
 * no name in it. Undefined for a code that is none of the helper's: what is not known is not written.
 */
export function peopleNoteLine(code: string): string | undefined {
  const gone = /^people-gone-(\d{1,6})s$/.exec(code);
  if (gone) return `teams: people gone after ${gone[1]} s`;
  const said: Record<string, string> = {
    'people-pressed': 'teams: people pressed',
    'people-opened': 'teams: people opened',
    'people-not-opened': 'teams: people not opened',
    'people-already-open': 'teams: people already open',
    'people-captions-on': 'teams: people left closed, captions on',
    'people-press-failed': 'teams: people could not be pressed',
    'people-closed': 'teams: people closed again',
    'people-not-closed': 'teams: people not closed',
    'people-left-open': 'teams: people left open, in use',
  };
  return Object.hasOwn(said, code) ? said[code] : undefined;
}

/** A read as the session folder keeps it, one a line (`call-window.jsonl`). */
export const windowReadLine = (read: WindowRead): string =>
  `${JSON.stringify({
    at: Math.round(read.at * 1000) / 1000,
    ...(read.people && { people: read.people.map(({ id, name, form }) => ({ id, name, form })) }),
    ...(read.caption !== undefined && { caption: read.caption }),
  })}\n`;

const MAX_SEC = 24 * 3600;

/** The reads of a session's file, in the order of their time. A line that is no read is left out. */
export function parseWindowReads(text: string): WindowRead[] {
  const reads: WindowRead[] = [];
  for (const line of text.split('\n')) {
    if (line === '') continue;
    const found = objectOf(line);
    if (!found) continue;
    const { at, ...rest } = found;
    if (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > MAX_SEC) continue;
    const read = readOf(rest);
    if (read) reads.push({ at, ...read });
  }
  return reads.toSorted((a, b) => a.at - b.at);
}

// ---- From what the window showed to a name for a voice ----

/** A voice is named only when it was speaking at this many reads or more: with a read every 3 s, 15 s. */
export const WINDOW_READS_LEAST = 5;
/** The person's mark was there at this share of the reads at which the voice was speaking. */
export const WINDOW_SHARE_LEAST = 0.7;
/** And at least this much more often than at the reads at which the voice was not speaking. */
export const WINDOW_SHARE_OVER = 0.3;
/** The form that means speaking goes with somebody speaking at this share of its reads, or nothing is named. */
export const WINDOW_FORM_WITH_SPEECH = 0.8;
/** A mark is there a moment before the voice is heard, and stays a moment after: seconds either way of a turn. */
export const WINDOW_BEFORE_SEC = 0.5;
export const WINDOW_AFTER_SEC = 1.5;

const speakingAt = (turns: Turn[], at: number): Set<string> => {
  const labels = new Set<string>();
  for (const t of turns)
    if (t.start - WINDOW_BEFORE_SEC <= at && at <= t.end + WINDOW_AFTER_SEC) labels.add(t.speaker);
  return labels;
};

/**
 * Which form of the avatar means speaking, of the two a row has: the one fewer rows had, over all reads of the
 * panel. It is not taken from the names Teams gives its styles, which change with its builds. Undefined when
 * the rows had one form only or more than two, when both were as common, or when the form did not go with
 * somebody speaking (WINDOW_FORM_WITH_SPEECH): then the panel says nothing.
 */
export function speakingForm(turns: Turn[], reads: WindowRead[]): string | undefined {
  const rows = new Map<string, number>();
  for (const read of reads) for (const p of read.people ?? []) rows.set(p.form, (rows.get(p.form) ?? 0) + 1);
  if (rows.size !== 2) return undefined;
  const [[a, na], [b, nb]] = [...rows] as [[string, number], [string, number]];
  if (na === nb) return undefined;
  const form = na < nb ? a : b;
  const shown = reads.filter((r) => r.people?.some((p) => p.form === form));
  const withSpeech = shown.filter((r) => speakingAt(turns, r.at).size > 0).length;
  return withSpeech >= WINDOW_FORM_WITH_SPEECH * shown.length ? form : undefined;
}

/**
 * The names the window gives the voices of these turns, by label. A voice takes a person's name when it was
 * speaking at WINDOW_READS_LEAST reads or more, that person was marked as speaking (the avatar's form in the
 * panel, or the name on the newest caption) at WINDOW_SHARE_LEAST of them, and at least WINDOW_SHARE_OVER more
 * often than at the reads where the voice was not speaking: a person who speaks most of the meeting is marked at
 * most reads, whoever's voice it is, and the difference tells them apart. Exactly one person must pass. One
 * person may name several voices (the split cut one person in two); a voice has one name or none.
 */
export function namesFromWindow(turns: Turn[], reads: WindowRead[]): Record<string, string> {
  if (reads.length === 0 || turns.length === 0) return {};
  const form = speakingForm(turns, reads);
  // Who each read marks as speaking, by name: two rows of one name are one person here.
  const marked = reads.map((read) => {
    const names = new Set<string>();
    if (form !== undefined) for (const p of read.people ?? []) if (p.form === form) names.add(p.name);
    if (read.caption !== undefined) names.add(read.caption);
    return { at: read.at, names, says: read.caption !== undefined || (read.people && form !== undefined) };
  });
  // A read of a panel whose form is not known says nothing, for nobody.
  const telling = marked.filter((m) => m.says);
  const people = new Set(telling.flatMap((m) => [...m.names]));
  const named: Record<string, string> = {};
  for (const label of new Set(turns.map((t) => t.speaker))) {
    const own = turns.filter((t) => t.speaker === label);
    const during = telling.filter((m) => speakingAt(own, m.at).size > 0);
    if (during.length < WINDOW_READS_LEAST) continue;
    const besides = telling.filter((m) => speakingAt(own, m.at).size === 0);
    const share = (of: typeof telling, name: string): number =>
      of.length === 0 ? 0 : of.filter((m) => m.names.has(name)).length / of.length;
    const passing = [...people].filter((name) => {
      const here = share(during, name);
      return here >= WINDOW_SHARE_LEAST && here - share(besides, name) >= WINDOW_SHARE_OVER;
    });
    if (passing.length === 1 && passing[0] !== undefined) named[label] = passing[0];
  }
  return named;
}

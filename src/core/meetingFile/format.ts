import type { MeetingFront, OwnedSection, Person, Phrase } from '../../shared/types.ts';
import { hasTime, mergeChannels } from '../transcript/merge.ts';
import { MeetingFileError } from './errors.ts';
import { limitFront, sameId } from './frontLimits.ts';
import { findShortFront, isIsoTime, normal, readFront, readYaml } from './frontmatter.ts';
import { commentsIn, patchYaml, writeFront } from './frontPatch.ts';
import { lineTime } from './lineTime.ts';
import { LOOK_ALIKE } from './lookAlike.ts';
import { paragraphsOf } from './paragraphs.ts';
import { ownedBlock, safeText } from './sections.ts';

/** Throws MeetingFileError (no-frontmatter, broken-frontmatter, frontmatter-too-long or invalid-field). */
export function parseMeeting(text: string): { front: MeetingFront; body: string } {
  const { yamlStart, yamlEnd, bodyStart } = findShortFront(text);
  return { front: readFront(text.slice(yamlStart, yamlEnd)), body: text.slice(bodyStart) };
}

/**
 * A new file. Every section is written, empty or not, so it can be filled later. Values of the frontmatter are cut
 * to their limits (see limitFront), so no invite is too long. Throws MeetingFileError invalid-field for a value
 * that would not read back and transcript-format for a Transcript that is not one.
 */
export function serializeMeeting(
  front: MeetingFront,
  sections: Partial<Record<OwnedSection | 'My notes', string>>,
): string {
  const owned = (name: OwnedSection): string => `## ${name}\n${ownedBlock(name, sections[name] ?? '', '\n')}`;
  const notes = safeText(sections['My notes'] ?? '');
  const head = `---\n${writeFront(front)}---\n`;
  findShortFront(head);
  return [
    head,
    owned('Summary'),
    owned('Action items'),
    `## My notes\n${notes ? `\n${notes}\n` : ''}`,
    owned('Transcript'),
  ].join('\n');
}

const ID_KEYS = new Set<keyof MeetingFront>(['id', 'calendar_event_id', 'series_id']);

/** The keys of the patch that say something else than the file, in whatever form an id is written. */
function changedKeys(patch: Partial<MeetingFront>, before: Record<string, unknown>): Partial<MeetingFront> {
  const same = (key: keyof MeetingFront): boolean => {
    const old = before[key];
    if (ID_KEYS.has(key) && typeof old === 'string') {
      return sameId(old, String(patch[key]));
    }
    try {
      return normal(key, old) === normal(key, patch[key]);
    } catch {
      return false; // patchYaml says what is wrong with it
    }
  };
  return Object.fromEntries(
    Object.entries(patch).filter(([key, value]) => value !== undefined && !same(key as keyof MeetingFront)),
  );
}

function attendeesIn(before: Record<string, unknown>): Person[] {
  try {
    return JSON.parse(normal('attendees', before.attendees) ?? '[]') as Person[];
  } catch {
    return [];
  }
}

/**
 * Changes only the keys in `patch` that differ from the file. New values are cut to their limits: see limitFront.
 * People who are in the file and still invited are always kept, and what is the same about them is not touched. A
 * list that does not fit whole is written only if the file loses no number of people and no comment by it.
 * Otherwise the list in the file stays. Throws MeetingFileError:
 * no-frontmatter, broken-frontmatter, invalid-field, update-refused when something else would be altered or lost,
 * or frontmatter-too-long when the owner left no room.
 */
export function updateFront(text: string, patch: Partial<MeetingFront>): string {
  const { yamlStart, yamlEnd, eol } = findShortFront(text);
  const yaml = text.slice(yamlStart, yamlEnd);
  const before = readYaml(yaml);
  const changed = changedKeys(patch, before);
  const inFile = { attendees: attendeesIn(before), organizer: organizerIn(before) };
  const { front, total } = limitFront(changed, inFile);
  const write = (given: Partial<MeetingFront>, count: number | undefined): string => {
    const next = text.slice(0, yamlStart) + patchYaml(yaml, given, eol, count) + text.slice(yamlEnd);
    findShortFront(next); // one that is too long could not be read again
    return next;
  };
  const yamlOf = (whole: string): string => whole.slice(yamlStart, findShortFront(whole).yamlEnd);
  const unlessTooLong = (work: () => string): string | undefined => {
    try {
      return work();
    } catch (error) {
      if (error instanceof MeetingFileError && error.code === 'frontmatter-too-long') return undefined;
      throw error;
    }
  };

  if (front.attendees === undefined) return write(front, total);
  const cut = total !== undefined;
  if (!cut || front.attendees.length >= inFile.attendees.length) {
    const next = unlessTooLong(() => write(front, total));
    if (next !== undefined && !(cut && losesComments(yaml, yamlOf(next)))) return next;
  }
  const { attendees: _, ...others } = front;
  return unlessTooLong(() => write(others, total)) ?? write(others, undefined);
}

function losesComments(yaml: string, next: string): boolean {
  const left = commentsIn(next).map((c) => c.text);
  for (const { text } of commentsIn(yaml)) {
    const at = left.indexOf(text);
    if (at === -1) return true;
    left.splice(at, 1);
  }
  return false;
}

function organizerIn({ organizer }: Record<string, unknown>): Person | undefined {
  if (typeof organizer === 'string') return { name: organizer };
  if (typeof organizer !== 'object' || organizer === null) return undefined;
  const { name, email } = organizer as Record<string, unknown>;
  return {
    ...(typeof name === 'string' ? { name } : {}),
    ...(typeof email === 'string' ? { email } : {}),
  };
}

const HEAD = 16 * 1024;
// A value without quotes ends before the spaces at the end of the line or before a comment.
const ID_LINE =
  /^[ \t]*id[ \t]*:[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s#"'](?:[ \t]*[^ \t\r\n\u2028\u2029#])*))[ \t]*(?:#.*)?\r?$/m;

/**
 * The frontmatter id. When the frontmatter cannot be read, a line that looks like `id: ...` near the top is
 * used and `broken` is true (and `tooLong`, when that is why), so a broken file can still be named in a warning.
 */
export function readId(text: string): { id: string | undefined; broken: boolean; tooLong?: true } {
  try {
    const { yamlStart, yamlEnd } = findShortFront(text);
    const { id } = readYaml(text.slice(yamlStart, yamlEnd));
    return { id: typeof id === 'string' ? id : undefined, broken: false };
  } catch (error) {
    const found = ID_LINE.exec(text.slice(0, HEAD));
    const long = error instanceof MeetingFileError && error.code === 'frontmatter-too-long';
    const id = found?.[1] ?? found?.[2] ?? found?.[3];
    return { id, broken: true, ...(long ? { tooLong: true } : {}) };
  }
}

// Line breaks of every kind become spaces, other control characters go.
const oneLine = (s: string): string =>
  s
    .replace(/[\n\v\f\r\u0085\u2028\u2029]/g, ' ')
    .replace(/(?!\t)\p{Cc}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

const ME = 'Me';
/** A phrase that markEchoedPhrases marked. */
const ME_ECHO = 'Me (possible echo)';

/**
 * Letters that show as a blank or as nothing and are neither spaces nor marks: the Hangul fillers, the blank of
 * Braille, and the empty notehead of music.
 */
export const BLANK_LETTERS = /[\u115f\u1160\u3164\uffa0\u2800\u{1D159}]/gu;

const LOOKS: ReadonlyMap<string, string> = new Map(
  Object.entries(LOOK_ALIKE).flatMap(([plain, chars]) => Array.from(chars, (c) => [c, plain] as const)),
);
// A digit of another script stays the digit it is, though the list has some as look-alikes of a letter (the
// Arabic one of l): the labels are matched with any digit, and "S" and such a one is a kept label.
const LETTER_LOOKS: ReadonlyMap<string, string> = new Map(
  Array.from(LOOKS).filter(([c]) => !/\p{Nd}/u.test(c)),
);
const folded = (text: string, looks: ReadonlyMap<string, string>): string =>
  Array.from(text, (c) => looks.get(c) ?? c).join('');

/**
 * The text with every character that looks like a plain letter of the app's labels, like a digit or like a
 * bracket (lookAlike.ts, from Unicode's own list) replaced by that plain one: the Cyrillic letters of "Ме" are
 * then those of "Me". For comparing a name with a label, never for what is written. Before marks are taken
 * off a name: some of the look-alikes are marks.
 */
export const plainLetters = (text: string): string => folded(text, LETTER_LOOKS);

/**
 * What a name and a label are compared by where a letter may stand for a digit and a digit for a letter:
 * every look-alike read as its plain one, the digits of other scripts too (a zero of another script looks like
 * an o), without the difference of case, and without the one between l, I, 1 and |, or between O and 0, which
 * many fonts do not show. "0thers" is then "others".
 */
export const sameLook = (text: string): string =>
  folded(text, LOOKS).toLowerCase().replace(/[1i|]/g, 'l').replace(/0/g, 'o');

/** A name on the other side that reads like a label of the owner must not pass for it. */
export function otherName(speaker: string | undefined): string {
  // NFKC makes fullwidth letters plain. A colon would end the name in the line.
  const name = oneLine((speaker ?? '').toWellFormed().normalize('NFKC').replace(/:/g, ' '));
  // Spaces again: an invisible character may have stood between two of them. A letter that shows as a blank
  // shows as a space in one font and as nothing in another: the name is read both ways. Letters of another
  // script that look like these are read as these (sameLook), before the marks go: a mark may be one of them.
  const read = (blank: string): string =>
    oneLine(sameLook(name.normalize('NFD').replace(BLANK_LETTERS, blank)).replace(/[\p{M}\p{Cf}]/gu, ''));
  const label = [ME, ME_ECHO].find((l) => [read(' '), read('')].includes(sameLook(l)));
  return label ? `${label} (other)` : name || 'Others';
}

/**
 * One line per paragraph (paragraphs.ts) by start time, at the time of its first phrase. The time counts from the
 * start of the recording, `[00:00:00]` at its first second (the owner, 2026-11-27): phrase times already do, in real
 * time also through a pause (stt/timeMap.ts inRealTime). Past a day the hours go on (`[25:00:05]`), so no line comes
 * before the one above it. `startedAt` (SessionMeta.startedAt) only has to be a valid time: a session whose start
 * cannot be read writes nothing, as before. Throws MeetingFileError invalid-started-at.
 */
export function renderTranscript(startedAt: string, phrases: Phrase[]): string {
  if (!isIsoTime(startedAt)) {
    throw new MeetingFileError(
      'invalid-started-at',
      'The recording start is not a date and time with an offset.',
    );
  }
  let at = 0;
  const said = (phrase: Phrase): string => oneLine(phrase.text.toWellFormed());
  const whoOf = (phrase: Phrase): string =>
    phrase.channel === 'me' ? (phrase.echo === true ? ME_ECHO : ME) : otherName(phrase.speaker);
  const spoken = mergeChannels(phrases).filter((phrase) => said(phrase) !== '');
  const lines: string[] = [];
  for (const paragraph of paragraphsOf(spoken, whoOf)) {
    const head = paragraph[0] as Phrase;
    if (hasTime(head)) at = Math.floor(head.start); // otherwise the time of the line before
    lines.push(`[${lineTime(at)}] ${whoOf(head)}: ${paragraph.map(said).join(' ')}`);
  }
  return lines.join('\n');
}

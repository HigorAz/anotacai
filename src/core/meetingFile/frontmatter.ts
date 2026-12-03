import { type Document, isMap, parseDocument, visit, type YAMLMap } from 'yaml';
import type { MeetingFront, Person } from '../../shared/types.ts';
import { isLanguage } from '../recording/language.ts';
import { MeetingFileError } from './errors.ts';

// Everything is read as text ("failsafe"): a title of 2026 or an id of 007 stays what the owner sees. Pretty errors
// take seconds for thousands of them, and only the code is used.
export const READ = {
  schema: 'failsafe',
  logLevel: 'silent',
  keepSourceTokens: true,
  prettyErrors: false,
} as const;

/** Of the frontmatter with its two `---` lines. Parsing a longer one can take long. */
export const MAX_FRONT_BYTES = 64 * 1024;

export const tooLong = (): MeetingFileError =>
  new MeetingFileError(
    'frontmatter-too-long',
    'The block between the two --- lines at the top is longer than 64 KB. Such a file is left as it is: it is not read, and nothing is written to it.',
  );

function checkLength(front: string): void {
  if (Buffer.byteLength(front) > MAX_FRONT_BYTES) throw tooLong();
}

export type FrontBlock = { yamlStart: number; yamlEnd: number; bodyStart: number; eol: string };

/** Where the YAML between the two `---` lines starts and ends. */
export function findFront(text: string): FrontBlock {
  const open = /^\uFEFF?---[ \t]*(\r?\n)/.exec(text);
  if (!open) throw new MeetingFileError('no-frontmatter', 'The file does not start with a --- line.');
  const yamlStart = open[0].length;
  for (let at = yamlStart; at < text.length; ) {
    const next = text.indexOf('\n', at);
    const end = next === -1 ? text.length : next + 1;
    if (/^---[ \t]*\r?\n?$/.test(text.slice(at, end))) {
      return { yamlStart, yamlEnd: at, bodyStart: end, eol: open[1] ?? '\n' };
    }
    at = end;
  }
  throw new MeetingFileError('broken-frontmatter', 'The frontmatter has no closing --- line.');
}

/** As findFront, for frontmatter that is going to be parsed. Throws MeetingFileError frontmatter-too-long. */
export function findShortFront(text: string): FrontBlock {
  const front = findFront(text);
  checkLength(text.slice(0, front.bodyStart));
  return front;
}

/** The top of the file, for a file that is not finished or not closed. */
export const bodyOffset = (text: string): number => {
  try {
    return findFront(text).bodyStart;
  } catch {
    return 0;
  }
};

export function parseYaml(yaml: string): { doc: Document; map: YAMLMap } {
  checkLength(yaml);
  const doc = parseDocument(yaml, READ);
  const problem = doc.errors[0];
  if (problem)
    throw new MeetingFileError('broken-frontmatter', `The frontmatter is not valid: ${problem.code}.`);
  if (!isMap(doc.contents)) {
    throw new MeetingFileError('broken-frontmatter', 'The frontmatter is not a list of keys and values.');
  }
  return { doc: doc as Document, map: doc.contents };
}

/** Keys and values of the frontmatter. Values nobody typed (`key:`, `~`, `null`) are null, all others text. */
export function readYaml(yaml: string): Record<string, unknown> {
  const { doc } = parseYaml(yaml);
  visit(doc, {
    Scalar(_key, node) {
      if (node.type === 'PLAIN' && /^(?:|~|null|Null|NULL)$/.test(String(node.value))) node.value = null;
    },
  });
  try {
    return doc.toJS() as Record<string, unknown>;
  } catch {
    throw new MeetingFileError(
      'broken-frontmatter',
      'The frontmatter refers to a value that does not exist.',
    );
  }
}

const bad = (key: string, why: string): MeetingFileError =>
  new MeetingFileError('invalid-field', `The frontmatter key "${key}" ${why}.`);

const ISO = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** A real date and time with an offset. JavaScript alone accepts February 30. */
export function isIsoTime(text: string): boolean {
  const day = ISO.exec(text)?.[1];
  if (day === undefined || !Number.isFinite(Date.parse(text))) return false;
  const midnight = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(midnight.getTime()) && midnight.toISOString().startsWith(day);
}

type Reader<T> = (value: unknown, key: string) => T;

const optionalText: Reader<string | undefined> = (value, key) => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw bad(key, 'must be text');
  return value.toWellFormed();
};
const requiredText: Reader<string> = (value, key) => {
  const found = optionalText(value, key);
  if (found === undefined) throw bad(key, 'is missing');
  return found;
};
const optionalTime: Reader<string | undefined> = (value, key) => {
  const found = optionalText(value, key);
  if (found !== undefined && !isIsoTime(found)) {
    throw bad(key, 'must look like 2026-11-24T15:00:00-03:00');
  }
  return found;
};
const requiredTime: Reader<string> = (value, key) => requiredText(optionalTime(value, key), key);
function oneOf<T extends string>(...allowed: T[]): Reader<T> {
  return (value, key) => {
    const found = allowed.find((a) => a === value);
    if (found === undefined) throw bad(key, `must be one of: ${allowed.join(', ')}`);
    return found;
  };
}
const person: Reader<Person | undefined> = (value, key) => {
  if (typeof value !== 'object' || value === null) {
    const name = optionalText(value, key);
    return name === undefined ? undefined : { name };
  }
  if (Array.isArray(value)) throw bad(key, 'must be one person');
  const name = optionalText((value as Person).name, key);
  const email = optionalText((value as Person).email, key);
  return { ...(name === undefined ? {} : { name }), ...(email === undefined ? {} : { email }) };
};
function listOf<T>(item: Reader<T | undefined>): Reader<T[]> {
  return (value, key) => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) throw bad(key, 'must be a list');
    return value.map((v) => item(v, key)).filter((v) => v !== undefined);
  };
}

// In the order they are written.
const READERS: { [K in keyof Required<MeetingFront>]: Reader<MeetingFront[K]> } = {
  id: (value, key) => {
    const id = requiredText(value, key);
    if (id.trim() === '') throw bad(key, 'is blank');
    return id;
  },
  title: (value, key) => (value === null || value === '' ? '' : requiredText(value, key)),
  start: requiredTime,
  end: optionalTime,
  recording_start: optionalTime,
  source: oneOf('calendar', 'adhoc', 'import'),
  organizer: person,
  attendees: listOf(person),
  join_url: optionalText,
  platform: (value, key) =>
    value === undefined || value === null
      ? undefined
      : oneOf('teams', 'zoom', 'meet', 'webex', 'other')(value, key),
  link: optionalText,
  app: optionalText,
  languages: listOf(optionalText),
  // A value this version does not know (typed by hand, or of a newer one) reads as none, not as a broken file.
  main_language: (value) => (isLanguage(value) ? value : undefined),
  speakers: listOf(optionalText),
  summary: oneOf('done', 'off', 'pending', 'declined'),
  calendar_event_id: optionalText,
  series_id: optionalText,
};
export const FRONT_KEYS = Object.keys(READERS) as (keyof MeetingFront)[];

export function readFront(yaml: string): MeetingFront {
  const values = readYaml(yaml);
  const front: Record<string, unknown> = {};
  for (const key of FRONT_KEYS) {
    const value = READERS[key](values[key], key);
    if (value !== undefined) front[key] = value;
  }
  return front as MeetingFront;
}

/** What `value` reads back as. Throws MeetingFileError invalid-field when it would not be accepted. */
export const normal = (key: keyof MeetingFront, value: unknown): string | undefined =>
  JSON.stringify(READERS[key](value, key));

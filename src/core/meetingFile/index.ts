import { type BigIntStats, constants } from 'node:fs';
import { type FileHandle, lstat, open, readdir, realpath } from 'node:fs/promises';
import { basename, extname, join, sep } from 'node:path';
import type { ActionItem, MeetingFront, MeetingIndex, OwnedSection } from '../../shared/types.ts';
import { isDate } from '../calendar/zone.ts';
import { giveWay } from '../giveWay.ts';
import { MeetingFileError } from './errors.ts';
import { fenceReader } from './fences.ts';
import { parseMeeting } from './format.ts';
import { storedId } from './frontLimits.ts';
import { bodyOffset, findFront, MAX_FRONT_BYTES, tooLong } from './frontmatter.ts';
import { ownedSections } from './sections.ts';

export const MAX_FILES = 5000;
/** Levels of subfolders that are read. */
export const MAX_DEPTH = 5;
export const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** How much of a file is read to find the end of its frontmatter. Most need only the first step. */
const HEAD_STEPS = [16 * 1024, MAX_FRONT_BYTES];
const PARALLEL = 16;
/** Bytes that are looked for after the end of a file as it was. */
const MORE = 4096;

/** The parts that tests replace. */
export type IndexOptions = {
  /** Reads into the buffer and tells how many bytes there were, 0 at the end. */
  readChunk?: (file: FileHandle, buffer: Buffer, position: number) => Promise<number>;
  openFile?: (path: string, flags: number) => Promise<FileHandle>;
  maxFiles?: number;
};
export type ReadOptions = IndexOptions & {
  transcript?: boolean;
  /** The folder the file must be in by its real path, whatever it was found by. */
  inside?: string;
  /** Action items that are read. How many more there are is in moreItems. */
  maxItems?: number;
  /** A file with more lines is not read. */
  maxLines?: number;
};

export type MeetingText = {
  front: MeetingFront & { path: string };
  summary: string;
  /** What is under the My notes heading, up to the next heading of the same or a higher level. */
  notes: string;
  actionItems: ActionItem[];
  /** Action items beyond maxItems. Left out when there are none. */
  moreItems?: number;
  /** Only when it was asked for. */
  transcript?: string;
  /** Sections that could not be read. They are empty above. */
  problems: { section: OwnedSection | 'My notes'; reason: string }[];
};
export type ReadMeetingResult = { ok: true; meeting: MeetingText } | { ok: false; reason: string };

/** Its message never holds anything from the file. */
class Unreadable extends Error {}

const LINK = 'It is a link, and links are not followed.';
const CHANGING = 'The file kept changing while it was being read.';

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException | null)?.code ?? '';
const isGone = (error: unknown): boolean => codeOf(error) === 'ENOENT';

function reasonFor(error: unknown): string {
  if (error instanceof Unreadable || error instanceof MeetingFileError) return error.message;
  return `The file cannot be read (${codeOf(error) || 'unknown error'}).`;
}

const defaultChunk: NonNullable<IndexOptions['readChunk']> = async (file, buffer, position) =>
  (await file.read(buffer, 0, buffer.length, position)).bytesRead;

/** Up to `limit` bytes. `expected` is how many there most likely are, so that no more memory than that is taken. */
async function readUpTo(
  file: FileHandle,
  limit: number,
  have: Buffer,
  options: IndexOptions,
  expected = limit,
): Promise<Buffer> {
  const chunks = [have];
  for (let size = have.length; size < limit; ) {
    const room = Math.max(expected - size, MORE);
    const buffer = Buffer.alloc(Math.min(room, limit - size));
    const count = await (options.readChunk ?? defaultChunk)(file, buffer, size);
    if (count === 0) break;
    chunks.push(buffer.subarray(0, count));
    size += count;
  }
  return Buffer.concat(chunks);
}

function decode(bytes: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Unreadable('The file is not UTF-8 text.');
  }
}

async function wholeText(
  file: FileHandle,
  { size }: BigIntStats,
  options: IndexOptions & { maxLines?: number },
): Promise<string> {
  const bytes = await readUpTo(file, MAX_FILE_BYTES + 1, Buffer.alloc(0), options, Number(size));
  if (bytes.length > MAX_FILE_BYTES) throw new Unreadable(CHANGING); // it was smaller a moment ago
  if (linesIn(bytes) > (options.maxLines ?? Number.POSITIVE_INFINITY)) {
    throw new Unreadable('The file has too many lines.');
  }
  return decode(bytes);
}

function linesIn(bytes: Buffer): number {
  let lines = 1;
  for (let at = bytes.indexOf(10); at !== -1; at = bytes.indexOf(10, at + 1)) lines++;
  return lines;
}

/** The start of the file, at least to the end of its frontmatter. */
async function headText(file: FileHandle, options: IndexOptions): Promise<string> {
  let bytes: Buffer = Buffer.alloc(0);
  for (const step of HEAD_STEPS) {
    bytes = await readUpTo(file, step, bytes, options);
    const ended = bytes.length < step;
    // Whole lines only: the last one may go on, and so may its last character.
    const text = decode(ended ? bytes : bytes.subarray(0, bytes.lastIndexOf('\n') + 1));
    try {
      findFront(text);
      return text;
    } catch (error) {
      if (ended || !(error instanceof MeetingFileError) || error.code !== 'broken-frontmatter') throw error;
    }
  }
  throw tooLong();
}

const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const stampOf = (info: BigIntStats): string => `${info.ino} ${info.size} ${info.mtimeNs}`;

function checkFile(info: BigIntStats): void {
  if (info.isSymbolicLink()) throw new Unreadable(LINK);
  if (!info.isFile()) throw new Unreadable('It is not a file.');
  if (info.size > MAX_FILE_BYTES) throw new Unreadable('The file is larger than 5 MB.');
}

/**
 * Whether the open file is in a folder by its real path. What was found by its name may be reached by way of a link
 * that came later, so the file that is open is what is compared.
 */
async function isInside(path: string, folder: string, opened: BigIntStats): Promise<boolean> {
  const root = await realpath(folder);
  const real = await realpath(path);
  if (!real.startsWith(root.endsWith(sep) ? root : root + sep)) return false;
  const there = await lstat(real, { bigint: true });
  // Windows may give the number of the drive in another form for an open file.
  return there.ino === opened.ino && (process.platform === 'win32' || there.dev === opened.dev);
}

/** What `use` makes of the text. A file that changes meanwhile is read again once. */
async function readQuiet<T>(
  path: string,
  read: (file: FileHandle, info: BigIntStats) => Promise<string>,
  use: (text: string) => T | Promise<T>,
  { inside, openFile = open }: Pick<ReadOptions, 'inside' | 'openFile'> = {},
): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await lstat(path, { bigint: true });
    checkFile(before);
    const file = await openFile(path, READ_FLAGS);
    let text = '';
    let failure: unknown;
    try {
      const info = await file.stat({ bigint: true });
      checkFile(info);
      text = await read(file, info);
      if (inside !== undefined && !(await isInside(path, inside, info))) throw new Unreadable(LINK);
    } catch (error) {
      failure = error;
    } finally {
      await file.close();
    }
    const after = await lstat(path, { bigint: true });
    if (stampOf(after) !== stampOf(before)) continue; // text and failure may be of half a file
    if (failure) throw failure;
    return use(text);
  }
  throw new Unreadable(CHANGING);
}

type Seen = { stamp: string; front: MeetingFront } | { stamp: string; reason: string };

/** By path. The change time is part of what is compared, so a program that sets the time back is noticed. */
const cache = new Map<string, Seen>();
const cacheStamp = (info: BigIntStats): string => `${stampOf(info)} ${info.ctimeNs}`;

/** Undefined when the file is gone. Only what the file itself says is remembered, not a failed read. */
async function look(path: string, dir: string, options: IndexOptions): Promise<Seen | undefined> {
  try {
    const stamp = cacheStamp(await lstat(path, { bigint: true }));
    const known = cache.get(path);
    if (known?.stamp === stamp) return known;
    cache.delete(path);
    const seen = await readQuiet<Seen>(
      path,
      (file) => headText(file, options),
      (text) => ({ stamp, front: structuredClone(parseMeeting(text).front) }), // a copy keeps no text of the file
      { ...options, inside: dir },
    ).catch((error: unknown): Seen => {
      if (error instanceof MeetingFileError) return { stamp, reason: error.message };
      throw error;
    });
    cache.set(path, seen); // the stamp is from before the read, so a later change never looks like this one
    return seen;
  } catch (error) {
    return isGone(error) ? undefined : { stamp: '', reason: reasonFor(error) };
  }
}

/** Not hidden, and not what an editor leaves beside the file while it is open or being saved. */
const isMeetingName = (name: string): boolean =>
  extname(name).toLowerCase() === '.md' && !/^(?:\.|~\$)|\.tmp\.md$/i.test(name);

const byPath = (a: { path: string }, b: { path: string }): number =>
  a.path < b.path ? -1 : Number(a.path > b.path);

type Named = { path: string; name: string };
const hasDate = ({ name }: Named): boolean =>
  /^\d{4}-\d{2}-\d{2}(?!\d)/.test(name) && isDate(name.slice(0, 10));

/** Names that start with a date, newest first, then the others by name. */
function firstKept(a: Named, b: Named): number {
  const dated = hasDate(a);
  if (dated !== hasDate(b)) return dated ? -1 : 1;
  if (a.name === b.name) return byPath(a, b);
  return a.name < b.name === dated ? 1 : -1;
}

/** The meeting files in `dir` and its subfolders, by path. What cannot be looked at is added to `skipped`. */
async function meetingPaths(dir: string, skipped: MeetingIndex['skipped']): Promise<string[]> {
  const found: string[] = [];
  const folders = [{ path: dir, depth: 0 }];
  for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
    const { path, depth } = folder;
    const top = depth === 0;
    const entries = await readdir(path, { withFileTypes: true }).catch((error: unknown) => {
      const missing = isGone(error) || codeOf(error) === 'ENOTDIR';
      if (missing && !top) return []; // it went away meanwhile
      const what = top ? 'The meetings folder' : 'The folder';
      const why = missing ? 'is missing' : `cannot be read (${codeOf(error) || 'unknown error'})`;
      skipped.push({ path, reason: `${what} ${why}.` });
      return [];
    });
    for (const entry of entries) {
      const at = join(path, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || (top && entry.name.toLowerCase() === 'briefs')) continue;
        if (depth < MAX_DEPTH) folders.push({ path: at, depth: depth + 1 });
        else skipped.push({ path: at, reason: `Folders more than ${MAX_DEPTH} levels deep are not read.` });
      } else if (!isMeetingName(entry.name)) continue;
      else if (entry.isFile()) found.push(at);
      else if (entry.isSymbolicLink()) skipped.push({ path: at, reason: LINK });
    }
  }
  return found;
}

/**
 * The frontmatter of the meeting files in `dir` and its subfolders, newest meeting first, and what was left out
 * and why. These are the files MeetingWriter finds, except briefs, what is deeper than MAX_DEPTH and files an
 * editor leaves for a moment. Nothing is written, and reasons never hold text from a file. A file that did not
 * change is not read again.
 */
export async function buildIndex(dir: string, options: IndexOptions = {}): Promise<MeetingIndex> {
  const skipped: MeetingIndex['skipped'] = [];
  const found = await meetingPaths(dir, skipped);
  const maxFiles = options.maxFiles ?? MAX_FILES;
  const paths = found
    .map((path) => ({ path, name: basename(path) }))
    .sort(firstKept)
    .slice(0, maxFiles)
    .map(({ path }) => path);
  if (found.length > maxFiles) {
    const reason = `The folder has more than ${maxFiles} files: ${found.length - maxFiles} were left out.`;
    skipped.push({ path: dir, reason });
  }
  const listed = new Set(paths);
  const inDir = join(dir, 'x').slice(0, -1); // ends with a separator
  for (const path of cache.keys()) if (path.startsWith(inDir) && !listed.has(path)) cache.delete(path);

  const byId = new Map<string, MeetingIndex['meetings']>();
  let next = 0;
  const work = async (): Promise<void> => {
    for (let path = paths[next++]; path !== undefined; path = paths[next++]) {
      const seen = await look(path, dir, options);
      if (!seen) continue;
      if ('reason' in seen) skipped.push({ path, reason: seen.reason });
      else {
        const id = storedId(seen.front.id);
        const same = byId.get(id) ?? [];
        byId.set(id, same);
        same.push({ ...structuredClone(seen.front), path });
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, work));

  const meetings: MeetingIndex['meetings'] = [];
  for (const same of byId.values()) {
    if (same.length === 1) meetings.push(...same);
    else {
      const reason = `${same.length} files have the same id, so none of them is used.`;
      skipped.push(...same.map(({ path }) => ({ path, reason })));
    }
  }
  meetings.sort((a, b) => Date.parse(b.start) - Date.parse(a.start) || byPath(a, b));
  return { meetings, skipped: skipped.sort(byPath) };
}

/** Any text file, with the same care as a meeting: no link, not too large, read while it does not change. */
export async function readTextFile(
  path: string,
  options: Pick<ReadOptions, 'inside'> = {},
): Promise<{ ok: true; text: string } | { ok: false; gone: boolean; reason: string }> {
  try {
    const text = await readQuiet(
      path,
      (file, info) => wholeText(file, info, {}),
      (read) => read,
      options,
    );
    return { ok: true, text };
  } catch (error) {
    const gone = isGone(error);
    return { ok: false, gone, reason: gone ? 'The file is gone.' : reasonFor(error) };
  }
}

/** One meeting with the text that search and briefs need. The transcript is left out unless it is asked for. */
export async function readMeeting(path: string, options: ReadOptions = {}): Promise<ReadMeetingResult> {
  try {
    const meeting = await readQuiet(
      path,
      (file, info) => wholeText(file, info, options),
      (text) => meetingText(path, text, options),
      options,
    );
    return { ok: true, meeting };
  } catch (error) {
    return { ok: false, reason: isGone(error) ? 'The file is gone.' : reasonFor(error) };
  }
}

/** In steps, with other work between them: a step can take long for a large text. */
async function meetingText(path: string, text: string, options: ReadOptions): Promise<MeetingText> {
  const { front } = parseMeeting(text);
  const owned = ownedSections(text);
  const problems: MeetingText['problems'] = [];
  const part = (section: MeetingText['problems'][number]['section'], read: () => string): string => {
    try {
      return read();
    } catch (error) {
      problems.push({ section, reason: reasonFor(error) });
      return '';
    }
  };
  const summary = part('Summary', () => owned.read('Summary'));
  const items = part('Action items', () => owned.read('Action items'));
  await giveWay();
  const notes = part('My notes', () => ownerNotes(text, owned.spans()));
  const transcript =
    options.transcript === true ? part('Transcript', () => owned.read('Transcript')) : undefined;
  await giveWay();
  const { items: actionItems, more } = scanActionItems(items, front.id, options.maxItems);
  return {
    front: { ...front, path },
    summary,
    notes,
    actionItems,
    ...(more === 0 ? {} : { moreItems: more }),
    ...(transcript === undefined ? {} : { transcript }),
    problems,
  };
}

/** Undefined for a line that is not a heading of level 1 or 2. */
function topHeading(line: string): string | undefined {
  const mark = /^ {0,3}#{1,2}(?=[ \t]|$)/.exec(line.trimEnd());
  return mark ? line.slice(mark[0].length).trim() : undefined;
}

/** What is under the My notes heading of a meeting file, as readMeeting gives it. Throws as ownedSpans does. */
export const ownerNotesOf = (text: string): string => ownerNotes(text, ownedSections(text).spans());

function ownerNotes(text: string, spans: { from: number; to: number }[]): string {
  const reader = fenceReader();
  let inNotes = false;
  let notes = '';
  for (let from = bodyOffset(text); from < text.length; ) {
    const next = text.indexOf('\n', from);
    const to = next === -1 ? text.length : next + 1;
    const line = text.slice(from, to);
    const heading = reader.outside(line) ? topHeading(line) : undefined;
    if (spans.some((span) => from >= span.from && from < span.to)) inNotes = false;
    else if (heading !== undefined) inNotes = heading.toLowerCase() === 'my notes';
    else if (inNotes) notes += line;
    from = to;
  }
  return notes.replace(/\r\n?/g, '\n').replace(/^\n+/, '').trimEnd();
}

/** Text with an owner in brackets at the end, after a space: `Send the plan (Ana Souza)`. */
function splitOwner(text: string): { text: string; owner?: string } {
  const at = text.endsWith(')') ? text.lastIndexOf('(') : -1;
  const owner = text.slice(at + 1, -1).trim();
  const rest = text.slice(0, Math.max(at, 0));
  const isOwner = owner !== '' && !owner.includes(')') && /\s$/.test(rest) && rest.trim() !== '';
  return isOwner ? { text: rest.trimEnd(), owner } : { text };
}

/** A comment that starts a line, in a list or a quote too. It goes on until a line with its end. */
const COMMENT = /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*<!--/;

/** The `- [ ]` and `- [x]` lines of an Action items section, outside code blocks and HTML comments. */
export const parseActionItems = (section: string, meetingId = ''): ActionItem[] =>
  scanActionItems(section, meetingId).items;

function scanActionItems(
  section: string,
  meetingId: string,
  max = Number.POSITIVE_INFINITY,
): { items: ActionItem[]; more: number } {
  const items: ActionItem[] = [];
  let more = 0;
  const reader = fenceReader();
  let inComment = false;
  for (const line of section.split(/\r\n?|\n/)) {
    if (!inComment && !reader.outside(line)) continue;
    if (inComment || COMMENT.test(line)) {
      inComment = !line.includes('-->');
      continue;
    }
    const box = /^[ \t]*[-*+][ \t]+\[([ xX])\][ \t]/.exec(line);
    const text = box ? line.slice(box[0].length).trim() : '';
    if (!box || text === '') continue;
    if (items.length < max) items.push({ ...splitOwner(text), done: box[1] !== ' ', meetingId });
    else more++;
  }
  return { items, more };
}

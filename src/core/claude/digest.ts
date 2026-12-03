import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ActionItem, MeetingFront } from '../../shared/types.ts';
import { isDate } from '../calendar/zone.ts';
import { MeetingFileError } from '../meetingFile/errors.ts';
import { fenceReader } from '../meetingFile/fences.ts';
import { storedId } from '../meetingFile/frontLimits.ts';
import { bodyOffset } from '../meetingFile/frontmatter.ts';
import { codeOf, decode, MAX_ATTEMPTS, SafeFolder, WriteError } from '../meetingFile/safeFolder.ts';
import type { WriteResult, WriterIo } from '../meetingFile/writer.ts';
import { hasEarlierDigestMarkers } from '../migration/earlier.ts';
import { inZone, knownZone } from './localTime.ts';
import { fileLink, lineText, nameText, titleText } from './plainText.ts';

const START = '<!-- anotacai:start -->';
const END = '<!-- anotacai:end -->';
/** The first line of the block. core/migration/notes.ts puts it in place of the earlier name's. */
export const DIGEST_NOTICE = 'Anotaçaí rewrites this block, so anything you write in it is lost.';
const NOTICE = DIGEST_NOTICE;
const MEETINGS = '## Meetings';
const NONE = 'There were no meetings.';
const MAX_ITEMS = 200;

// Without the blank line before the end, Prettier moves the end into the list above it.
const blockOf = (parts: string[]): string => `${START}\n${[NOTICE, ...parts].join('\n\n')}\n\n${END}\n`;

/** A meeting with the text of its Summary section. `summary` in the frontmatter only says whether there is one. */
export type DigestMeeting = MeetingFront & { path: string; summaryText?: string };

export type DigestOptions = {
  zone: string;
  /** The daily notes folder: links to meetings start from it. */
  folder: string;
};

/** The meetings that start on a local date (`2026-11-24`) in a zone, earliest first. Throws RangeError. */
export function meetingsOnDay<T extends MeetingFront>(day: string, meetings: T[], zone: string): T[] {
  if (!isDate(day)) throw new RangeError('The day is not a date.');
  const known = knownZone(zone);
  return meetings
    .filter((m) => inZone(m.start, known).startsWith(day))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

/** Markdown of several lines as one line of text: headings, list marks and bold are only layout. */
function summaryLine(text: string): string {
  const lines = text
    .slice(0, 20_000)
    .split(/[\r\n]+/)
    .map((line) => line.replace(/^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>)\s*/, ''));
  return lineText(lines.join(' ').replaceAll('**', ''));
}

/**
 * The marked block for a day, or '' when it has no meetings. Meetings of other days and their items are left out.
 * Text of meetings is written as plain text. There are no check boxes: ticking one here would be undone. Throws RangeError for a day or a zone that does not exist.
 */
export function renderDigestBlock(
  day: string,
  meetings: DigestMeeting[],
  items: ActionItem[],
  { zone, folder }: DigestOptions,
): string {
  const today = meetingsOnDay(day, meetings, zone);
  if (today.length === 0) return '';
  const known = knownZone(zone);
  const lines = today.map((m) => {
    const summary = summaryLine(m.summaryText ?? '');
    return `- ${inZone(m.start, known).slice(11, 16)} ${titleText(m.title)}${summary && `: ${summary}`}`;
  });
  const byMeeting = Map.groupBy(items, (item) => storedId(item.meetingId));
  const all = today.flatMap((m) => (byMeeting.get(storedId(m.id)) ?? []).map((item) => ({ item, m })));
  const todo = all.slice(0, MAX_ITEMS).map(({ item, m }) => {
    const owner = nameText(item.owner ?? '');
    const text = lineText(item.text) || '(No text)';
    const link = fileLink(m.title, folder, m.path);
    return `- ${item.done ? 'done' : 'open'}: ${text}${owner && ` (${owner})`}, ${link}`;
  });
  if (all.length > todo.length) todo.push(`- And ${all.length - todo.length} more.`);
  const parts = [`${MEETINGS}\n\n${lines.join('\n')}`];
  if (todo.length > 0) parts.push(`### Action items\n\n${todo.join('\n')}`);
  return blockOf(parts);
}

// Alone on its line, at the very start of it, outside code blocks. Anything else is text.
const MARKER_LINE = /^<!-- anotacai:(start|end) -->[ \t]*(\r?\n?)$/;
const ANY_MARKER_LINE = /^<!-- anotacai:(?:start|end) -->[ \t]*\r?$/m;

type Marker = { from: number; to: number; eol: string };

/** Where the text after the byte order mark and the frontmatter starts. */
function textStart(text: string): number {
  const front = bodyOffset(text);
  // Two --- lines around the block are lines of the owner's text, not frontmatter.
  if (front > 0 && !ANY_MARKER_LINE.test(text.slice(0, front))) return front;
  return text.startsWith('\uFEFF') ? 1 : 0;
}

/**
 * Whether a code block only shows what markers look like: the two markers and nothing around them, with text that
 * Anotaçaí does not write, and no other code block mark. `lines` is the whole code block.
 */
function isExample(lines: string[]): boolean {
  const kinds = lines.map((line) => MARKER_LINE.exec(line)?.[1]);
  const inner = lines.slice(2, -2).map((line) => line.trim());
  return (
    kinds[1] === 'start' &&
    kinds.at(-2) === 'end' &&
    kinds.filter((kind) => kind !== undefined).length === 2 &&
    !inner.some((line) => /^(?:```|~~~)/.test(line) || [NOTICE, MEETINGS, NONE].includes(line))
  );
}

/** What stands before a comment in a quote, a callout, a list or a task. Spaces are single here. */
const BEFORE = /^(?:[ >]|\[![^\]]*\][+-]?|\[[ x]?\]|[-*+]|\d+[.)])+/i;
const ALIKE = /^<!\p{Pd}+ ?anotacai ?: ?(start|end) ?\p{Pd}+>/iu;

/** Which marker a line looks like once what editors, pasting and hands add to it is taken off. */
function alike(line: string): string | undefined {
  // The name is also written with its accents, as one letter or as a letter and a mark: both read as the plain one.
  const bare = line
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/\s+/g, ' ')
    .replace(BEFORE, '');
  return ALIKE.exec(bare)?.[1]?.toLowerCase();
}

const alikeIn = (lines: string[]): string[] =>
  lines.flatMap((line) => line.split(/[\r\n]+/).map(alike)).filter((kind) => kind !== undefined);

/** Whether lines hold what looks like a start and, later, an end. */
function looksMarked(lines: string[]): boolean {
  const kinds = alikeIn(lines);
  const start = kinds.indexOf('start');
  return start !== -1 && kinds.indexOf('end', start) !== -1;
}

/**
 * Whether code blocks open or close elsewhere when a CR alone ends a line too, as it does to most readers. `text`
 * starts after the frontmatter.
 */
function changesWithCr(text: string): boolean {
  if (!/\r(?!\n)/.test(text)) return false;
  const lf = fenceReader();
  const any = fenceReader();
  for (const line of text.split('\n')) {
    const outside = lf.outside(line);
    const parts = line.replace(/\r$/, '').split('\r');
    if (parts.map((part) => any.outside(part)).some((o) => o !== outside)) return true;
  }
  return false;
}

/** The two markers, or undefined when there is neither. Throws MeetingFileError when they make no sense. */
function locate(text: string): { open: Marker; close: Marker } | undefined {
  const open: Marker[] = [];
  const close: Marker[] = [];
  // Code blocks and what is between them. Code blocks with nothing between them count as one.
  const start = textStart(text);
  if (changesWithCr(text.slice(start))) {
    throw new MeetingFileError(
      'marker-hidden',
      'A line break of an old kind changes what is in a code block.',
    );
  }
  const parts = [{ outside: true, lines: text.slice(0, start).split('\n') }];
  const reader = fenceReader();
  for (let from = start; from < text.length; ) {
    const next = text.indexOf('\n', from);
    const to = next === -1 ? text.length : next + 1;
    const line = text.slice(from, to);
    const outside = reader.outside(line);
    if (parts.at(-1)?.outside !== outside) parts.push({ outside, lines: [] });
    parts.at(-1)?.lines.push(line);
    const found = outside ? MARKER_LINE.exec(line) : null;
    if (found) (found[1] === 'start' ? open : close).push({ from, to, eol: found[2] ?? '' });
    from = to;
  }
  if (reader.openFence()) {
    // It may hide a marker, and a block added after it would be code.
    throw new MeetingFileError('open-code-block', 'A code block in the file is never closed.');
  }
  if (open.length > 1 || close.length > 1) {
    throw new MeetingFileError('marker-duplicated', 'The digest markers in the file are duplicated.');
  }
  if (!open[0] && !close[0]) {
    const others = parts.filter((part) => part.outside || !isExample(part.lines));
    if (!looksMarked(others.flatMap((part) => part.lines))) return undefined;
    // It may be the digest, quoted, indented or in a code block by mistake. A second one would be added.
    throw new MeetingFileError(
      'marker-hidden',
      'The digest markers in the file were changed or are in a code block.',
    );
  }
  if (!open[0] || !close[0]) {
    throw new MeetingFileError('marker-missing', 'One of the two digest markers in the file is missing.');
  }
  if (close[0].from < open[0].from) {
    throw new MeetingFileError('marker-out-of-order', 'The digest markers in the file are out of order.');
  }
  return { open: open[0], close: close[0] };
}

/** What is between the markers of a block that is nothing but one block, with plain line endings. */
function innerOf(block: string): string {
  const text = block.replace(/\r\n?/g, '\n');
  const found = locate(text);
  if (!found) throw new MeetingFileError('marker-missing', 'The new digest block has no markers.');
  if (found.open.from !== 0 || found.close.to !== text.length) {
    throw new MeetingFileError('marker-out-of-order', 'The new digest block has text outside its markers.');
  }
  return text.slice(found.open.to, found.close.from);
}

/** What has to come before a block at the end of a text, so that one blank line is above it. */
function gap(text: string, eol: string): string {
  const own = text.slice(textStart(text) === 1 ? 1 : 0);
  if (own === '') return '';
  const lines = own.split('\n').map((line) => /^[ \t]*\r?$/.test(line));
  const last = lines.at(-1);
  if (!own.endsWith('\n')) return last ? eol : eol + eol;
  return lines.at(-2) ? '' : eol;
}

/**
 * Replaces what is between the markers, or adds the block at the end of a text without one. Every other byte
 * stays. Throws MeetingFileError with code marker-missing, marker-duplicated, marker-out-of-order,
 * marker-hidden, open-code-block, or update-refused when the result would not read back.
 */
export function upsertMarkedBlock(text: string, block: string): string {
  const inner = innerOf(block);
  const found = locate(text);
  // A block of the earlier name is rewritten by core/migration, not here: a second block beside it would leave
  // the note with two once that happens.
  if (!found && hasEarlierDigestMarkers(text)) {
    throw new MeetingFileError(
      'marker-hidden',
      'The daily note still has the digest markers of Resenha, the earlier name of this app.',
    );
  }
  const eol = found?.open.eol ?? /\r?\n/.exec(text)?.[0] ?? '\n';
  const write = (s: string): string => s.replace(/\n/g, eol);
  const head = found ? text.slice(0, found.open.to) : `${text}${gap(text, eol)}${START}${eol}`;
  const tail = found ? text.slice(found.close.from) : END + eol;
  const next = head + write(inner) + tail;
  const again = locate(next);
  if (again?.open.to !== head.length || again.close.from !== next.length - tail.length) {
    throw new MeetingFileError('update-refused', 'The digest would not be found again in the file.');
  }
  return next;
}

/** As upsertMarkedBlock. With '' (a day without meetings) only a block that is there already changes. */
export function applyDigest(text: string, block: string): string {
  if (block !== '') return upsertMarkedBlock(text, block);
  if (alikeIn([text]).length === 0 || !locate(text)) return text;
  return upsertMarkedBlock(text, blockOf([NONE]));
}

/** Writes the digest into the owner's daily notes, `2026-11-24.md`. Calls are applied one at a time. */
export class DigestWriter {
  readonly folder: string;
  readonly #files: SafeFolder;

  constructor(folder: string, io: Partial<WriterIo> = {}) {
    this.folder = folder;
    this.#files = new SafeFolder(folder, 'daily notes folder', io);
  }

  /** `block` comes from renderDigestBlock. The folder is made only with `createFolder`. */
  write(day: string, block: string, options: { createFolder?: boolean } = {}): Promise<WriteResult> {
    const path = isDate(day) ? join(this.folder, `${day}.md`) : undefined;
    return this.#files.run(
      async () => {
        if (path === undefined) throw new WriteError('invalid-field', 'The day is not a date.');
        if (options.createFolder) await this.#files.makeFolder();
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
          await this.#files.checkFolder();
          const result = await this.#attempt(path, `${day}.md`, block);
          if (result) return result;
        }
        throw new WriteError('changed-on-disk', 'The file kept changing while it was being written.', path);
      },
      () => path,
    );
  }

  /** Undefined when another program changed the file meanwhile. */
  async #attempt(path: string, name: string, block: string): Promise<WriteResult | undefined> {
    const info = await lstat(path).catch((error: unknown) => {
      if (codeOf(error) === 'ENOENT') return undefined;
      throw error;
    });
    if (info && !info.isFile()) {
      throw new WriteError('not-a-file', 'A link or a folder has the name of the daily file.', path);
    }
    const bytes = info && (await this.#files.readIfThere(path));
    const text = bytes ? decode(bytes, path) : '';
    const next = applyDigest(text, block);
    if (next === text) return { ok: true, path, changed: false };
    if (bytes) {
      const done = await this.#files.replace(path, bytes, Buffer.from(next));
      return done ? { ok: true, path, changed: true } : undefined;
    }
    try {
      await this.#files.createFile((taken) => {
        if (taken.has(name)) throw new WriteError('changed-on-disk', 'The file was made meanwhile.', path);
        return name;
      }, Buffer.from(next));
      return { ok: true, path, changed: true };
    } catch (error) {
      if (error instanceof WriteError && error.code === 'changed-on-disk') return undefined;
      throw error;
    }
  }
}

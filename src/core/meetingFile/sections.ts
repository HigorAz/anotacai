import type { OwnedSection } from '../../shared/types.ts';
import { trimOf } from '../trimChars.ts';
import { MeetingFileError } from './errors.ts';
import { fenceReader } from './fences.ts';
import { bodyOffset } from './frontmatter.ts';

const MARKER: Record<OwnedSection, string> = {
  Summary: 'summary',
  'Action items': 'action-items',
  Transcript: 'transcript',
};

// A marker is alone on its line, at the very start of it, outside code blocks. Anything else is text.
const MARKER_LINE = /^<!-- (\/?)anotacai:(summary|action-items|transcript) -->[ \t]*(\r?\n?)$/;

// What renderTranscript writes. The time counts from the start of the recording, so the hours go on past 23; a file
// written before has the clock time of day there, which reads the same.
const TRANSCRIPT_LINE = /^\[(\d{2,}:[0-5]\d:[0-5]\d)\] (\S.*?): (?=\S)/;
const isTranscript = (text: string): boolean =>
  text.split(/\r?\n/).every((line) => /^\s*$/.test(line) || TRANSCRIPT_LINE.test(line));

/** One line of a Transcript section as renderTranscript writes it. Undefined for any other line. */
export function transcriptLine(line: string): { time: string; speaker: string; said: string } | undefined {
  const found = TRANSCRIPT_LINE.exec(line);
  if (!found) return undefined;
  return { time: found[1] ?? '', speaker: found[2] ?? '', said: line.slice(found[0].length) };
}

type Marker = { name: string; closing: boolean; from: number; to: number; eol: string };

/** The markers, and the line of a code block that is never closed and has markers in it. */
function markersIn(text: string): { markers: Marker[]; openBlock: number | undefined } {
  const markers: Marker[] = [];
  const reader = fenceReader();
  const start = bodyOffset(text);
  let hidden = 0; // the last marker in a code block, by line of the body
  let lines = 0;
  for (let from = start; from < text.length; ) {
    const next = text.indexOf('\n', from);
    const to = next === -1 ? text.length : next + 1;
    const line = text.slice(from, to);
    const outside = reader.outside(line);
    const found = MARKER_LINE.exec(line);
    if (found && !outside) hidden = lines;
    else if (found) {
      const [, slash, name = '', eol = ''] = found;
      markers.push({ name, closing: slash === '/', from, to, eol });
    }
    from = to;
    lines++;
  }
  const open = reader.openFence();
  const above = text.slice(0, start).split('\n').length;
  return { markers, openBlock: open && hidden > open.line ? above + open.line : undefined };
}

type Pairs = {
  pairs: Map<string, { open: Marker; close: Marker }>;
  /** Set when a code block that is never closed hides markers. */
  blocked: MeetingFileError | undefined;
  fail: (code: 'missing' | 'duplicated' | 'nested' | 'out-of-order', name: string) => MeetingFileError;
};

/**
 * The markers of every section. All markers in the file have to make sense: otherwise there is no telling which
 * text is whose.
 */
function pairsIn(text: string): Pairs {
  const { markers, openBlock } = markersIn(text);
  const fail: Pairs['fail'] = (code, name) =>
    blocked ??
    new MeetingFileError(
      `marker-${code}`,
      `The "${name}" markers in the file are ${code.replace(/-/g, ' ')}.`,
    );
  const blocked =
    openBlock === undefined
      ? undefined
      : new MeetingFileError(
          'open-code-block',
          `The code block that starts on line ${openBlock} is never closed, so the markers after it are not seen.`,
        );
  const pairs: Pairs['pairs'] = new Map();
  for (const name of Object.values(MARKER)) {
    const mine = markers.filter((m) => m.name === name);
    const open = mine.filter((m) => !m.closing);
    const close = mine.filter((m) => m.closing);
    if (open.length > 1 || close.length > 1) throw fail('duplicated', name);
    if (open[0] && close[0]) {
      if (close[0].from < open[0].from) throw fail('out-of-order', name);
      pairs.set(name, { open: open[0], close: close[0] });
    }
  }
  for (const [name, { open, close }] of pairs) {
    if (markers.some((m) => m.name !== name && m.from > open.from && m.from < close.from)) {
      throw fail('nested', name);
    }
  }
  const half = markers.find((m) => !pairs.has(m.name));
  if (half) {
    // A marker without its partner is nested when it opens a section around another one.
    throw fail(!half.closing && markers.some((m) => m.from > half.from) ? 'nested' : 'missing', half.name);
  }
  return { pairs, blocked, fail };
}

/** The two markers of a section. */
function locate({ pairs, fail }: Pairs, section: OwnedSection): { open: Marker; close: Marker } {
  const pair = pairs.get(MARKER[section]);
  if (!pair) throw fail('missing', MARKER[section]);
  return pair;
}

/**
 * Where the owned sections are, markers included. Throws MeetingFileError when that cannot be told, also for a
 * code block that is never closed and may hide one.
 */
export const ownedSpans = (text: string): { from: number; to: number }[] => ownedSections(text).spans();

const IN_TEXT = /(<|&(?:amp;)*lt;)(?=!--\s*(?:\/\s*)?anotacai:)/gi;

/** Text that looks like a marker shows up as text: `<` becomes `&lt;`. Reversed by unescapeMarkers. */
const escapeMarkers = (text: string): string =>
  text.replace(IN_TEXT, (m) => (m === '<' ? '&lt;' : `&amp;${m.slice(1)}`));

/** What escapeMarkers (in safeText) did, undone. */
export const unescapeMarkers = (text: string): string =>
  text.replace(IN_TEXT, (m) => (m === '<' ? m : /^&lt;$/i.test(m) ? '<' : `&${m.slice('&amp;'.length)}`));

/** A code block left open would hide the markers that follow, so it is closed. */
function closeFence(text: string): string {
  const reader = fenceReader();
  for (const line of text.split('\n')) reader.outside(line);
  const open = reader.openFence();
  return open === undefined ? text : `${text}\n${open.mark}`;
}

/** Text that is safe in a file: plain line endings, no blank lines around it, no marker, no open code block. */
export const safeText = (body: string): string =>
  closeFence(trimOf(escapeMarkers(body.toWellFormed()).replace(/\r\n?/g, '\n'), '\n'));

/** Empty or ending in a line break, with the line endings of the file. */
function sectionText(section: OwnedSection, body: string, eol: string): string {
  const text = safeText(body);
  if (section === 'Transcript' && !isTranscript(text)) {
    throw new MeetingFileError(
      'transcript-format',
      'The new Transcript has a line that is not a transcript line.',
    );
  }
  return text === '' ? '' : `${text}\n`.replace(/\n/g, eol);
}

export function ownedBlock(section: OwnedSection, body: string, eol: string): string {
  const name = MARKER[section];
  return `<!-- anotacai:${name} -->${eol}${sectionText(section, body, eol)}<!-- /anotacai:${name} -->${eol}`;
}

/**
 * Replaces what is between the markers of one section and nothing else. Throws MeetingFileError with code
 * marker-missing, marker-duplicated, marker-nested or marker-out-of-order, transcript-edited when the owner
 * wrote something between the Transcript markers, or transcript-format for a body that is not a transcript.
 */
export function replaceOwnedSection(text: string, name: OwnedSection, body: string): string {
  const { open, close } = locate(pairsIn(text), name);
  if (name === 'Transcript' && !isTranscript(text.slice(open.to, close.from))) {
    throw new MeetingFileError(
      'transcript-edited',
      'The Transcript section holds lines Anotaçaí did not write. Move them out of it to let it be updated.',
    );
  }
  return text.slice(0, open.to) + sectionText(name, body, open.eol) + text.slice(close.from);
}

/** The text of one section as it was given to replaceOwnedSection, with plain line endings. */
export const readOwnedSection = (text: string, name: OwnedSection): string => ownedSections(text).read(name);

/** ownedSpans and readOwnedSection of one text, which is looked through once for all of them. */
export function ownedSections(text: string): {
  spans: () => { from: number; to: number }[];
  read: (name: OwnedSection) => string;
} {
  let found: Pairs | undefined;
  const all = (): Pairs => {
    found ??= pairsIn(text);
    return found;
  };
  return {
    spans: () => {
      const { pairs, blocked } = all();
      if (blocked) throw blocked;
      return [...pairs.values()].map(({ open, close }) => ({ from: open.from, to: close.to }));
    },
    read: (name) => {
      const { open, close } = locate(all(), name);
      return trimOf(unescapeMarkers(text.slice(open.to, close.from)).replace(/\r\n?/g, '\n'), '\n');
    },
  };
}

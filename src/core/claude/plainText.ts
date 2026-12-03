import path from 'node:path';
import { distance, edgeBefore } from '../cutText.ts';
import { cleanLine, displayTitle, NO_TITLE } from '../display/title.ts';
import { trimEndOf } from '../trimChars.ts';

// Text from invites, names and notes is shown as text: whatever it says, it cannot start a heading, a list, a
// comment, a Anotaçaí marker, an Obsidian link or tag, or a link that does not go to a web page.

/** More than any text that is shown can have. Only keeps a huge one from taking long. */
const MAX_INPUT = 50_000;

/** Code points a title, name or address may have, and an action item or summary. */
const MAX_NAME = 200;
const MAX_LINE = 500;
/** Code units of a name that are looked at, with room for what cleaning takes off. */
export const MAX_NAME_INPUT = 2000;

/** Stands for what was cut off. */
const CUT = '…';
/** How far back, in code points, a space may be for a cut. */
const NEAR_WORD = 40;

const WEB_ADDRESS = /https?:\/\/[^\s<>()[\]"'`|\\{}^*~$]+/giu;

/** The colon of `javascript:`, `file:` and any other scheme, of `key:: value`, and one that may meet another. */
const COLON = /(?<=[A-Za-z][A-Za-z0-9+.-]*):(?=\S)|:(?=:|$)|(?<=:):/g;

/** Characters that mean something wherever they are, and those that do beside their like. */
const SPECIAL = /[\\`*[\]~|#$^]|%(?=%)|(?<=%)%|=(?==)|(?<==)=|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g;

function escapeText(text: string): string {
  return text
    .replace(SPECIAL, '\\$&')
    .replace(/&(?=\\?#?\w+;)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(COLON, '\\:');
}

/** A web address as an autolink. An address that is parsed has no space, < or > in it. */
function webLink(address: string): string | undefined {
  if (!URL.canParse(address)) return undefined;
  return `<${new URL(address).href.replace(/%(?![0-9a-f]{2})/gi, '%25').replaceAll('::', '%3A%3A')}>`;
}

/** Cleaned text of one line as Markdown that shows exactly that text. */
function markdown(line: string, links: boolean): string {
  let out = '';
  let at = 0;
  for (const found of links ? line.matchAll(WEB_ADDRESS) : []) {
    const address = trimEndOf(found[0], '.,;:!?_-'); // a hyphen before > would end a comment
    const link = address.endsWith(CUT) ? undefined : webLink(address); // half an address leads nowhere
    if (link === undefined) continue;
    out += escapeText(line.slice(at, found.index)) + link;
    at = found.index + address.length;
  }
  out += escapeText(line.slice(at));
  return out.replace(/^[-+=]/, '\\$&').replace(/^(\d+)(?=[.)])/, '$1\\');
}

/** Text of any kind, at most `max` characters of it, as one line of Markdown. With `links`, web addresses are links. */
export function inlineText(text: string, links = false, max = Number.POSITIVE_INFINITY): string {
  const clean = cleanLine(
    text
      .slice(0, MAX_INPUT)
      .toWellFormed()
      .replace(/\uFFFD/g, ''),
  );
  return markdown(cutWords(clean, max), links);
}

/** A name or an address. */
export const nameText = (name: string): string => inlineText(name.slice(0, MAX_NAME_INPUT), false, MAX_NAME);

/** A title, never empty. */
export const titleText = (title: string): string => nameText(displayTitle(title)) || NO_TITLE;

/** An action item or a summary. */
export const lineText = (line: string): string => inlineText(line, true, MAX_LINE);

/**
 * At most `max` code points, the mark at the end included. The cut is between words if a space is near, otherwise
 * between characters as a reader sees them if the edge of one is near, otherwise between code points.
 */
export function cutWords(text: string, max: number): string {
  let count = 0;
  let end = 0;
  let room = 0; // the mark takes the place of the last one
  for (const point of text) {
    if (count === max - 1) room = end;
    if (++count > max) break;
    end += point.length;
  }
  if (count <= max) return text;
  const head = text.slice(0, room);
  const space = /\s/.test(text.charAt(room)) ? room : head.search(/\s\S*$/);
  const from = space > 0 && distance(head, space) <= NEAR_WORD ? space : edgeBefore(text, room);
  return head.slice(0, from).trimEnd() + CUT;
}

const VISIBLE = /[^\s\p{Cc}\p{Cs}\p{Default_Ignorable_Code_Point}\uFFFD]/u;

/** Text of several lines as a quote of at most `max` characters. Empty when there is nothing to show. */
export function quoteText(text: string, max: number): string {
  const clean = text
    .slice(0, MAX_INPUT)
    .toWellFormed()
    .replace(/\uFFFD/g, '')
    .split(/\r\n?|[\n\v\f\u0085\u2028\u2029]/)
    .map(cleanLine)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (clean === '') return '';
  const cut = cutWords(clean, max);
  const lines = cut.split('\n').map((line) => `> ${markdown(line, true)}`.trimEnd());
  return (
    lines.join('\n') +
    (cut === clean &&
    !VISIBLE.test(
      text.slice(
        /^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(MAX_INPUT - 1, MAX_INPUT + 1))
          ? MAX_INPUT - 1
          : MAX_INPUT,
      ),
    )
      ? ''
      : '\n\nThe invite is longer than this.')
  );
}

/** The rules of one system, so that those of the other can be tested. */
type PathRules = Pick<typeof path, 'relative' | 'isAbsolute' | 'sep'>;

/**
 * A link to a note from a file in the folder `from`. Only the title, as text, when there is no way from one to the
 * other, like on two drives of Windows.
 */
export function fileLink(title: string, from: string, note: string, system: PathRules = path): string {
  const text = titleText(title);
  const way = note === '' ? '' : system.relative(from, note);
  if (way === '' || system.isAbsolute(way)) return text;
  const parts = way
    .split(system.sep)
    .map((part) =>
      encodeURIComponent(part.toWellFormed()).replace(
        /[!'()*~]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    );
  // Without a dot in front, a name with a colon could be read as a scheme.
  return `[${text}](${parts[0] === '..' ? '' : './'}${parts.join('/')})`;
}

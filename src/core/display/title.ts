const characters = new Intl.Segmenter('en', { granularity: 'grapheme' });

export const NO_TITLE = '(No title)';
const MAX_INPUT = 500;
const MAX_MARKS = 8; // per character; enough for any real script

const JOINER = '\u200D';
const EMOJI = String.raw`\p{Extended_Pictographic}[\uFE0F\u{1F3FB}-\u{1F3FF}]?`;
const LOOSE_JOINER = new RegExp(
  String.raw`(?<!${EMOJI})${JOINER}|${JOINER}(?!\p{Extended_Pictographic})`,
  'gv',
);
// Bidi controls and everything else that has no width, but not variation selectors, which emoji need.
const INVISIBLE = /[\p{Cc}[\p{Default_Ignorable_Code_Point}--[\uFE00-\uFE0F\u200D]]]/gv;

/** Text from a stranger on one line, without characters that reorder, hide or pile up. */
export function cleanLine(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(INVISIBLE, '')
    .replace(LOOSE_JOINER, '')
    .replace(/(\p{M})(\p{M}*)/gu, (marks) => Array.from(marks).slice(0, MAX_MARKS).join(''))
    .replace(/ +/g, ' ')
    .trim();
}

/** A title from a stranger, cleaned. May be empty. */
export function displayTitle(title: string): string {
  return cleanLine(title.slice(0, MAX_INPUT).replace(/[\uD800-\uDBFF]$/, ''));
}

/** At most `max` characters as a reader counts them, the ellipsis included. */
export function cutTitle(title: string, max: number): string {
  const chars = Array.from(characters.segment(displayTitle(title) || NO_TITLE), (s) => s.segment);
  if (chars.length <= max) return chars.join('');
  return `${chars
    .slice(0, Math.max(0, max - 1))
    .join('')
    .trimEnd()}…`;
}

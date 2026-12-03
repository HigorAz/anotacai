// The name the owner gives a manual recording (source adhoc), when it stops or later. It becomes the title in the
// frontmatter and the end of the file name; the date and time in front of the name stay those of the recording
// (filename.ts). Meetings and imports keep their names.

/** Visible characters a name keeps. */
export const MANUAL_TITLE_MAX = 120;

// Line breaks, control, invisible and text direction characters, as file names leave them out (filename.ts). The
// joiner inside emoji (U+200D) stays.
const HIDDEN = /[\p{Cc}\p{Cs}\u2028\u2029\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/gu;
const characters = new Intl.Segmenter('en', { granularity: 'grapheme' });

/** What was typed, on one line and cut at a visible character; undefined when nothing visible is left. */
export function manualTitle(typed: string): string | undefined {
  const line = typed.normalize('NFC').replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim();
  const kept = [...characters.segment(line)]
    .slice(0, MANUAL_TITLE_MAX)
    .map((s) => s.segment)
    .join('')
    .trim();
  return kept === '' ? undefined : kept;
}

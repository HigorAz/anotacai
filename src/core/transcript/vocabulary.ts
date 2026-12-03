import type { VocabEntry } from '../../shared/types.ts';

/** The most characters of a term or of one mishearing, and the most mishearings of a term (settings/schema.ts). */
export const VOCAB_LIMITS = { text: 200, mishearings: 50 } as const;

// What counts as part of a word. \p{M} covers accents stored as separate characters.
const WORD = String.raw`[\p{L}\p{N}\p{M}_]`;

const fold = (s: string): string => s.normalize('NFC').toLowerCase();
/** The words of a text as the vocabulary finds them: any letter case, either Unicode form, any run of spaces. */
const wordsOf = (s: string): string => fold(s).trim().split(/\s+/).filter(Boolean).join(' ');

/** Whether the vocabulary takes two texts for the same words (a mishearing of one is found in the other). */
export const sameWords = (a: string, b: string): boolean => wordsOf(a) === wordsOf(b);

const holdsWords = (folded: string, words: string[]): boolean =>
  words.length > 0 && words.every((w) => folded.includes(fold(w)));

/**
 * Whether `text` may hold `heard` at all: each of its words is somewhere in it, by the vocabulary's folding. The
 * quick look applyVocabulary takes before it searches; false means the vocabulary cannot find it there.
 */
export const mayHold = (text: string, heard: string): boolean =>
  holdsWords(fold(text), heard.trim().split(/\s+/).filter(Boolean));

const literal = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`);

/** Finds `words` as plain text: any letter case, either Unicode form, any run of spaces between words. */
function finder(words: string[]): RegExp {
  const forms = new Set(['NFC', 'NFD'].map((f) => words.map((w) => literal(w.normalize(f))).join('\\s+')));
  return new RegExp(`(?<!${WORD})(?:${[...forms].join('|')})(?!${WORD})`, 'giu');
}

/** A term with a capital is written as it is. An all lowercase term follows the text it replaces. */
function inCaseOf(found: string, term: string): string {
  if (term !== term.toLowerCase()) return term;
  const letters = found.match(/\p{L}/gu) ?? [];
  const isUpper = (s: string): boolean => s !== s.toLowerCase();
  if (letters.length > 1 && letters.every(isUpper)) return term.toUpperCase();
  const [first = '', ...rest] = term;
  return isUpper(letters[0] ?? '') ? first.toUpperCase() + rest.join('') : term;
}

type Placed = { start: number; end: number; with: string };

/** What is replaced in `text`, by place: no part of it twice. */
function placements(text: string, vocab: VocabEntry[]): Placed[] {
  const folded = fold(text);
  const rules = vocab
    .flatMap(({ term, mishearings }) => [
      ...mishearings.map((m) => ({ heard: m, term, keep: false })),
      { heard: term, term, keep: true },
    ])
    .map((r) => ({ ...r, words: r.heard.trim().split(/\s+/).filter(Boolean) }))
    .filter((r) => holdsWords(folded, r.words))
    // Equal length: a mishearing comes before a term, so a term in the wrong letter case can be listed.
    .sort((a, b) => fold(b.words.join(' ')).length - fold(a.words.join(' ')).length || +a.keep - +b.keep);

  const placed: Placed[] = [];
  for (const { words, term, keep } of rules) {
    for (const match of text.matchAll(finder(words))) {
      const start = match.index;
      const end = start + match[0].length;
      if (placed.some((p) => start < p.end && p.start < end)) continue;
      placed.push({ start, end, with: keep ? match[0] : inCaseOf(match[0], term) });
    }
  }
  return placed.sort((a, b) => a.start - b.start);
}

/**
 * Replaces each known mishearing with its term. Longer mishearings are placed first and every part of the
 * original text is used at most once, so a replacement is never replaced again. A term that is already
 * written out is left as it is, so running this twice gives the same text.
 */
export function applyVocabulary(text: string, vocab: VocabEntry[]): string {
  let out = '';
  let from = 0;
  for (const p of placements(text, vocab)) {
    out += text.slice(from, p.start) + p.with;
    from = p.end;
  }
  return out + text.slice(from);
}

/**
 * applyVocabulary for a phrase that has the start of each of its words (Phrase.words): the text, and the times
 * of the words it has now. A word takes the time of the word of the old text that its first character came
 * from, and what a replacement wrote takes the time of the first word it replaced: two words made one keep the
 * first one's time, one made two gives both its time. Without times that are one for each word of `text`, the
 * text alone.
 */
export function applyVocabularyTimed(
  text: string,
  words: readonly number[] | undefined,
  vocab: VocabEntry[],
): { text: string; words?: number[] } {
  if (words === undefined || words.length !== text.split(' ').length)
    return { text: applyVocabulary(text, vocab) };
  // Which word of the old text each character belongs to; a space belongs to the word before it.
  const wordAt: number[] = [];
  let word = 0;
  for (const c of text) {
    for (let i = 0; i < c.length; i++) wordAt.push(word);
    if (c === ' ') word++;
  }
  let out = '';
  const cameFrom: number[] = []; // for each character of `out`, the word of the old text it came from
  const take = (piece: string, wordOf: (i: number) => number) => {
    for (let i = 0; i < piece.length; i++) cameFrom.push(wordOf(i));
    out += piece;
  };
  let from = 0;
  for (const p of placements(text, vocab)) {
    const start = from;
    take(text.slice(start, p.start), (i) => wordAt[start + i] as number);
    take(p.with, () => wordAt[p.start] as number);
    from = p.end;
  }
  const rest = from;
  take(text.slice(rest), (i) => wordAt[rest + i] as number);

  const times: number[] = [];
  let at = 0;
  for (const said of out.split(' ')) {
    const source = cameFrom[Math.min(at, cameFrom.length - 1)];
    times.push(words[source ?? 0] ?? 0);
    at += said.length + 1;
  }
  return { text: out, words: times };
}

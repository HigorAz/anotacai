import { stem, widens } from '../core/search/stem.ts';
import { cutAt } from './text.ts';

/** Text as it is compared: without case, accents and how it is spaced. */
export function fold(text: string): string {
  const plain = /[^\0-\x7f]/.test(text)
    ? text
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .replace(/[\u2018\u2019]/g, "'")
    : text;
  return plain.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Scripts that are written without spaces between words. */
const SCRIPTS = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\u30FC`;
const NO_SPACES = new RegExp(`[${SCRIPTS}]`, 'u');
const RUNS = new RegExp(`[${SCRIPTS}]+|[^${SCRIPTS}]+`, 'gu');

/** Longer words are told apart by their beginning only. */
const MAX_WORD = 64;

/**
 * The words of a text as they are compared. In scripts without spaces it is every two characters that follow each
 * other, and the last one, so that each character starts something.
 */
export function wordsOf(text: string): string[] {
  const words: string[] = [];
  for (const word of fold(text).split(/[^\p{L}\p{N}\p{M}]+/u)) {
    if (word === '') continue;
    const runs = NO_SPACES.test(word) ? (word.match(RUNS) ?? []) : [word];
    for (const run of runs) {
      if (!NO_SPACES.test(run)) {
        words.push(cutAt(run, MAX_WORD));
        continue;
      }
      const characters = Array.from(run);
      for (const [i, character] of characters.entries()) words.push(character + (characters[i + 1] ?? ''));
    }
  }
  return words;
}

/** Whether a note is also found by words that start with this one. */
export const isStart = (word: string): boolean => word.length > 2 || NO_SPACES.test(word);

/** What is kept of a text for search: each of its words once, and the stem of each that has one of its own. */
export function termsOf(words: string[]): string[] {
  const own = new Set(words);
  const terms = new Set(own);
  for (const word of own) terms.add(stem(word));
  return [...terms];
}

/** A word of a query, with what it is compared by worked out once. */
export type Asked = { word: string; stem: string; start: boolean; wide: boolean };

/** The words of a query, each once. */
export function askedOf(query: string): Asked[] {
  return [...new Set(wordsOf(query))].map((word) => {
    const own = stem(word);
    return { word, stem: own, start: isStart(word), wide: widens(own) };
  });
}

/**
 * Whether a word of a text is what a word of a query asks for: the same word, one that starts with it, or one of
 * the same stem. The same as the search does with what termsOf kept. `own` is the stem of the word, when it is
 * known.
 */
export function matches(asked: Asked, word: string, own = stem(word)): boolean {
  const { word: a, stem: wanted, start, wide } = asked;
  if (word === a || (start && word.startsWith(a))) return true;
  return (
    own === wanted || word === wanted || (wide && own.startsWith(wanted)) || (start && own.startsWith(a))
  );
}

import type { VocabEntry } from '../../shared/types.ts';
import type { ListChange } from '../settings/lists.ts';
import { applyVocabulary, sameWords, VOCAB_LIMITS } from './vocabulary.ts';

// A word corrected from the live window (N4 b): the owner selects what the transcription got wrong in one line,
// and names the term. It becomes one more mishearing of that term in the vocabulary, through settings:list and
// its limits, as the Settings page adds one: the window can only add, never remove or replace an entry. The
// lines are then rendered again from the kept phrases with the vocabulary, in the window at once and in the file
// at its next render. Loaded by the live page too: nothing here may need node.

/**
 * Control characters (line breaks and U+0085 among them), the two Unicode line separators, and the marks that
 * turn the direction of text (U+202A to U+202E, U+2066 to U+2069, U+200E, U+200F, U+061C), which could make a line read
 * otherwise than it is.
 */
const NOT_PLAIN = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/u;

/** Text of one line, with no control character or mark of direction: what a heard text and a term may be. */
export const isPlainText = (text: string): boolean => !NOT_PLAIN.test(text);

// At the start: spaces, quotes and opening brackets. At the end: spaces, quotes, closing brackets and the
// punctuation of a sentence. A sign that is part of a name stays: "C#", ".NET", "C++".
const BEFORE = /^[\s"'\u201c\u201d\u2018\u2019\u00ab\u00bb\u201e([{<\u00bf\u00a1]+/u;
const AFTER = /[\s"'\u201c\u201d\u2018\u2019\u00ab\u00bb\u201e)\]}>.,;:!?\u2026]+$/u;

/** What was selected, without the spaces, quotes, brackets and sentence punctuation around it, one space between words. */
export const heardOf = (selected: string): string =>
  selected.replace(BEFORE, '').replace(AFTER, '').split(/\s+/).join(' ');

/** The heard text of a selection, when the vocabulary can take it as a mishearing; otherwise undefined. */
export function selectedHeard(selected: string): string | undefined {
  if (!isPlainText(selected)) return undefined;
  const heard = heardOf(selected);
  return heard === '' || heard.length > VOCAB_LIMITS.text ? undefined : heard;
}

/**
 * Why a correction was not saved. empty, too-short, too-long, not-text: of the heard text (not-text: also of the
 * term). no-term, term-too-long: of the term. nothing: the term is what was heard, by the vocabulary's own rules.
 * other-term: the heard text is a mishearing of another term already; a-term: it is another term; a-mishearing:
 * the term is itself a mishearing of another term (it would never be written). listed: it is a mishearing of this
 * term already. mishearings-full, vocabulary-full, vocabulary-too-large: the limits of the list. not-found: no
 * phrase of this meeting has it as it was heard (it runs across two phrases, or was corrected already).
 * unreadable: this meeting's phrases could not be read. settings-unreadable: the vocabulary on disk could not be
 * read, so nothing is written over it. over: the transcript can no longer be written again. changed: the settings
 * changed meanwhile. not-saved: the settings refused it.
 */
export type CorrectionRefusal =
  | 'empty'
  | 'too-short'
  | 'too-long'
  | 'not-text'
  | 'no-term'
  | 'term-too-long'
  | 'nothing'
  | 'other-term'
  | 'a-term'
  | 'a-mishearing'
  | 'listed'
  | 'mishearings-full'
  | 'vocabulary-full'
  | 'vocabulary-too-large'
  | 'not-found'
  | 'unreadable'
  | 'settings-unreadable'
  | 'over'
  | 'changed'
  | 'not-saved';

/** `term`: with other-term, a-term and a-mishearing, the term of the list it is about. */
export type CorrectionResult = { ok: true } | { ok: false; code: CorrectionRefusal; term?: string };

type Refused = Extract<CorrectionResult, { ok: false }>;
const refuse = (code: CorrectionRefusal, term?: string): Refused => ({
  ok: false,
  code,
  ...(term !== undefined && { term }),
});

/** The fewest characters of a heard text this path takes. */
export const MIN_HEARD = 2;

/** The one change of the list that adds `heard` as a mishearing of `term`, or why there is none. */
export function correctionOf(
  vocab: VocabEntry[],
  revision: string,
  heard: string,
  term: string,
): { ok: true; change: ListChange } | Refused {
  if (!isPlainText(heard) || !isPlainText(term)) return refuse('not-text');
  const h = heardOf(heard);
  const t = term.trim();
  if (h === '') return refuse('empty');
  // One letter (a stray double click on "a" or "I") would rewrite every later meeting; two make an acronym.
  if ([...h].length < MIN_HEARD) return refuse('too-short');
  if (h.length > VOCAB_LIMITS.text) return refuse('too-long');
  if (t === '') return refuse('no-term');
  if (t.length > VOCAB_LIMITS.text) return refuse('term-too-long');
  // The term of the list that is this one by the vocabulary's own comparison: written as it is there.
  const exact = vocab.findIndex((e) => e.term === t);
  const index = exact !== -1 ? exact : vocab.findIndex((e) => sameWords(e.term, t));
  const target = index === -1 ? t : (vocab[index] as VocabEntry).term;
  const entry = { term: target, mishearings: [h] };
  if (applyVocabulary(h, [entry]) === h) return refuse('nothing');
  for (const [i, e] of vocab.entries()) {
    if (e.mishearings.some((m) => sameWords(m, h)))
      return i === index ? refuse('listed') : refuse('other-term', e.term);
    if (i !== index && sameWords(e.term, h)) return refuse('a-term', e.term);
    if (i !== index && e.mishearings.some((m) => sameWords(m, target))) return refuse('a-mishearing', e.term);
  }
  const base = { key: 'vocabulary' as const, revision };
  if (index === -1) return { ok: true, change: { ...base, item: entry } };
  const found = vocab[index] as VocabEntry;
  if (found.mishearings.length >= VOCAB_LIMITS.mishearings) return refuse('mishearings-full');
  return {
    ok: true,
    change: { ...base, index, item: { term: found.term, mishearings: [...found.mishearings, h] } },
  };
}

export type CorrectionDeps = {
  /** The settings as they are on disk now (SettingsService.get), with what of them could not be used. */
  read(): { settings: { vocabulary: VocabEntry[] }; revision: string; problems: string[] };
  /** One change of the list, as the Settings page sends it (settings/lists.ts changeList). */
  change(change: ListChange): { problems: string[] };
  /** The transcript of the window's recording can still be written again from its phrases. */
  correctable(): boolean;
  /**
   * Whether the vocabulary `next` changes a line of this meeting, looking only at the phrases that may hold
   * `heard`; undefined when its phrases cannot be read.
   */
  reaches(next: VocabEntry[], heard: string): boolean | undefined;
};

/** What SettingsService.get says of a vocabulary it could not use (store.ts ReadSettings). */
const UNREADABLE = new Set(['vocabulary', 'file', 'missing']);

const SAVE_REFUSALS = new Set<string>(['vocabulary-full', 'vocabulary-too-large', 'changed']);

/** Adds the correction to the vocabulary, or says why not. Nothing is saved on a refusal. */
export function correctTranscript(deps: CorrectionDeps, heard: string, term: string): CorrectionResult {
  if (!deps.correctable()) return refuse('over');
  const { settings, revision, problems } = deps.read();
  // A vocabulary that could not be read reads as an empty one: a change made from it would write a list of one
  // over the owner's whole list. So would a file that cannot be trusted, or one that is gone.
  if (problems.some((p) => UNREADABLE.has(p))) return refuse('settings-unreadable');
  const list = settings.vocabulary;
  const made = correctionOf(list, revision, heard, term);
  if (!made.ok) return made;
  const { change } = made;
  const next =
    change.index === undefined
      ? [...list, change.item as VocabEntry]
      : list.map((e, i) => (i === change.index ? (change.item as VocabEntry) : e));
  const reaches = deps.reaches(next, heardOf(heard));
  if (reaches === undefined) return refuse('unreadable');
  if (!reaches) return refuse('not-found');
  const [problem] = deps.change(change).problems;
  if (problem === undefined) return { ok: true };
  return refuse(SAVE_REFUSALS.has(problem) ? (problem as CorrectionRefusal) : 'not-saved');
}

/** The most terms the window offers at once. */
export const TERMS_OFFERED = 8;

/** The terms of the list that have what is typed in them, each once, in the order of the list. */
export function termsLike(terms: readonly string[], typed: string, most = TERMS_OFFERED): string[] {
  const fold = (s: string) => s.normalize('NFC').toLowerCase();
  const want = fold(typed.trim());
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of terms) {
    if (out.length >= most) break;
    if (seen.has(t) || !fold(t).includes(want)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

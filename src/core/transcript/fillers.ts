import type { Phrase } from '../../shared/types.ts';
import { type Language, languageAt } from '../recording/language.ts';

// Fillers of the other language (plan item A6 (a), the owner's decision of 2026-11-27). The speech model cannot be
// told a language, so in a Portuguese meeting a short noise often comes out as an English word ("Yeah.", "Mm-hmm.",
// "So.") and in an English one as a Portuguese one ("É.", "Né.", "Tá."). With a main language set, Português or
// English, such a fragment is not written: one or two words, every one of them on the list of the OTHER language.
// So is a line with no letter or digit left, or a single letter. With Automático nothing is left out but what the
// transcript already drops everywhere (a line with nothing in it, meetingFile/format.ts renderTranscript).
//
// Conservative on purpose: when in doubt, the line stays. Never left out: three words or more, anything with a
// digit, any word of the main language. The lists hold only words that are not a real one-word answer of the main
// language. Words left off on purpose, and why:
// - ok, okay: Brazilians say them as Portuguese, and they are English: a real answer in either meeting.
// - yes, no, right, sure: real answers in English; "no" is also Portuguese, and a "No." in a Portuguese meeting
//   may be a "não" the model heard in English, which is a real answer too.
// - oh, ah, eh: interjections of both languages.
// - um: the Portuguese "one" ("Quantos? Um.").
// - sim, não, isso, beleza, certo, claro, oi: real answers in Portuguese, kept also in an English meeting.
// - hmm, hm, hum, ha, aha, off the Portuguese list: English words or noises the English model writes too, so they
//   may be lines of an English meeting.
//
// Words are compared after folding case, accents and punctuation (a hyphen inside a word goes: "Mm-hmm" is
// "mmhmm"), so "Tá", "ta" and "TÁ!" are one word. One exception keeps more lines: in a Portuguese meeting a word
// written with an accent is Portuguese (the model writes none in English), so "Só." stays while "So." goes.
//
// Pure. Only the rendering uses it (meetingFile/live.ts meetingPhrases): the journal keeps every phrase, so
// Transcribe again, a change of the main language or a later change of these lists brings a line back.

/** English fillers that turn up in Portuguese talk, folded. Left out when the main language is Português. */
export const ENGLISH_FILLERS: ReadonlySet<string> = new Set([
  'yeah',
  'yep',
  'yup',
  'yah',
  'mmhmm',
  'mhm',
  'mhmm',
  'uhhuh',
  'hmm',
  'hm',
  'mm',
  'mmm',
  'uh',
  'uhh',
  'uhm',
  'umm',
  'er',
  'erm',
  'huh',
  'so',
  'well',
]);

/** Portuguese fillers that turn up in English talk, folded. Left out when the main language is English. */
export const PORTUGUESE_FILLERS: ReadonlySet<string> = new Set([
  'e', // é
  'ne', // né
  'ta', // tá
  'aham',
  'uhum',
  'entao', // então
  'tipo',
  // Not "bom" and not "pois": "Tá bom." is how "okay" is said and "Pois é." is "exactly": real answers, and
  // "Ok" is kept in both languages.
  'opa',
  'po', // pô
]);

/** The most words a fragment that is left out may have. */
export const MAX_FILLER_WORDS = 2;

/** Single letters that stay in a Portuguese meeting: "É." is a real answer, and "E." is how it may come out. */
const PORTUGUESE_LETTERS: ReadonlySet<string> = new Set(['e']);

type Word = { folded: string; accented: boolean };

const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The words of a text: letters and digits, with hyphens and apostrophes inside a word dropped. */
function wordsOf(text: string): Word[] {
  const pieces = text.normalize('NFC').split(/[^\p{L}\p{M}\p{N}'’-]+/u);
  const words: Word[] = [];
  for (const piece of pieces) {
    const plain = piece.replace(/['’-]/g, '');
    if (plain === '') continue;
    const folded = fold(plain);
    words.push({ folded, accented: folded !== plain.toLowerCase() });
  }
  return words;
}

const hasDigit = (text: string): boolean => /\p{N}/u.test(text);

/**
 * A fragment of one or two words, each a filler of the language that is not `main`. Never true for Automático,
 * for three words or more, or for a text with a digit.
 */
export function isOtherFiller(text: string, main: Language | undefined): boolean {
  if (main !== 'pt' && main !== 'en') return false;
  if (hasDigit(text)) return false;
  const words = wordsOf(text);
  if (words.length === 0 || words.length > MAX_FILLER_WORDS) return false;
  const list = main === 'pt' ? ENGLISH_FILLERS : PORTUGUESE_FILLERS;
  return words.every((w) => list.has(w.folded) && !(main === 'pt' && w.accented));
}

/**
 * A line the transcript leaves out under `main`: a filler of the other language, nothing but punctuation, or a
 * single letter (but "É" in a Portuguese meeting). Nothing under Automático or without a language.
 */
export function isLeftOut(text: string, main: Language | undefined): boolean {
  if (main !== 'pt' && main !== 'en') return false;
  if (hasDigit(text)) return false;
  const words = wordsOf(text);
  if (words.length === 0) return true;
  const only = words.length === 1 ? words[0] : undefined;
  if (only !== undefined && [...only.folded].length === 1) {
    return !(main === 'pt' && PORTUGUESE_LETTERS.has(only.folded));
  }
  return isOtherFiller(text, main);
}

/** What the language of a recording is read from: SessionMeta's language and its changes. */
export type LanguageTimeline = { language?: unknown; languageChanges?: unknown };

/**
 * The phrases without those the main language in force at each one's start leaves out (isLeftOut), and how many
 * went. A phrase with no usable start is judged by the language the recording started with.
 */
export function withoutFillers(
  phrases: readonly Phrase[],
  timeline: LanguageTimeline | undefined,
): { kept: Phrase[]; left: number } {
  if (timeline === undefined) return { kept: [...phrases], left: 0 };
  const kept: Phrase[] = [];
  for (const phrase of phrases) {
    const at = Number.isFinite(phrase.start) ? phrase.start : Number.NEGATIVE_INFINITY;
    if (isLeftOut(phrase.text, languageAt(timeline, at))) continue;
    kept.push(phrase);
  }
  return { kept, left: phrases.length - kept.length };
}

import type { Phrase } from '../../shared/types.ts';
import { cutAt, hasWords, wordsOf } from '../transcript/cut.ts';
import { hasTime } from '../transcript/merge.ts';

// The transcript shows paragraphs, not phrases. The segmenter (stt/segmenter.ts) ends a phrase at every half second
// without speech, so one person's sentence often came out as two or three lines. Phrases of one speaker that follow
// each other with only a short pause in between are one line of the file and of the live window. Only the
// rendering joins them: the journal keeps one phrase per entry, and every line still reads `[time] who: text`, so
// the readers of the Transcript section (the speakers' names, the notes server, summaries) read it as before, and
// files written before read as before.

/**
 * The longest pause, in seconds from the end of one phrase to the start of the next, inside one paragraph. A phrase
 * ends 0.1 s after its last speech and the next begins about 0.55 s before its first (TUNING.tail, TUNING.lead and
 * the detector's wait in stt/segmenter.ts), so this gap is about 2.6 s of silence: longer than a breath or the
 * pause between two sentences, shorter than a turn that was given up. An assumption, not measured on real meetings.
 */
export const PARAGRAPH_PAUSE_SEC = 2;

/**
 * Once a paragraph has run this long, it ends at the next end of a sentence, so one person who goes on speaking is
 * read in paragraphs of about half a minute that end where the punctuation ends a sentence (the owner,
 * 2026-11-30). Inside a phrase too, where its words have times (transcript/cut.ts), and there only where the
 * next word can begin a sentence.
 */
export const PARAGRAPH_SENTENCE_SEC = 30;

/**
 * The hard stop: a paragraph takes nothing that starts this many seconds or more after its first phrase, so no
 * line grows without end where no sentence ends. With word times it ends at that word, without them at a phrase.
 */
export const PARAGRAPH_MAX_SEC = 60;

/** A word that ends a sentence: a full stop, a question or exclamation mark or three dots, then closing marks. */
const SENTENCE_END = /[.!?\u2026]["'\u201d\u2019\u00bb)\]]*$/;
/** The mark has to end the word: the point inside "3.5" ends nothing. */
const endsSentence = (word: string): boolean => SENTENCE_END.test(word);
const FIRST_LETTER = /[\p{L}\p{N}]/u;
const SMALL = /\p{Ll}/u;
const CAPITAL = /\p{Lu}/u;
/** The first letter or digit of a word; undefined for a word of signs alone (a dash, an ampersand). */
const firstOf = (word: string): string | undefined => FIRST_LETTER.exec(word)?.[0];

/**
 * Whether what follows a full stop can begin a sentence: the first letter of the next word that has one is not a
 * small one. After "p.m." or "etc." a word in small letters goes on with the sentence, so the full stop before it
 * ended none; a dash or another sign in between says nothing either way. A capital, a digit and a letter of a
 * script that has no capitals can each begin one, and so can anything in a transcript that is not written with
 * capitals (`capitals` false), where a small letter says nothing. Nothing after it (the end of the phrase) begins
 * anew. A capital after an abbreviation ("Dr. Silva") still reads as a new sentence: nothing here knows the
 * language.
 */
function beginsSentence(said: readonly string[], from: number, capitals: boolean): boolean {
  if (!capitals) return true;
  for (let i = from; i < said.length; i++) {
    const first = firstOf(said[i] as string);
    if (first !== undefined) return !SMALL.test(first);
  }
  return true;
}

/**
 * Whether a transcript is written with capitals: of the words where a sentence can begin (the first of each
 * phrase, and each one after a full stop), at least a quarter begin with one. Not "a capital somewhere": one
 * name with a capital, put in by the vocabulary into a transcript that has none, would have turned the rule
 * around for the whole file. A transcriber that writes capitals begins nearly every sentence with one, and its
 * phrases that begin in the middle of a sentence are the smaller part.
 */
function writtenWithCapitals(phrases: readonly Phrase[]): boolean {
  let capital = 0;
  let places = 0;
  for (const phrase of phrases) {
    const said = wordsOf(phrase.text);
    for (let i = 0; i < said.length; i++) {
      if (i > 0 && !endsSentence(said[i - 1] as string)) continue;
      const first = firstOf(said[i] as string);
      if (first === undefined) continue;
      places++;
      if (CAPITAL.test(first)) capital++;
    }
  }
  return capital > 0 && capital * 4 >= places;
}

/**
 * Where a phrase that goes on a paragraph begun at `first` is cut, as the number of its first word that belongs
 * to the next paragraph: after the first word that ends a sentence once the paragraph has run
 * PARAGRAPH_SENTENCE_SEC, or before the first word that starts PARAGRAPH_MAX_SEC after it began, whichever
 * comes first. The number of its words when the paragraph ends with the phrase, and undefined when it goes on.
 * `capitals`: the transcript is written with capital letters (beginsSentence).
 */
function cutPlace(
  phrase: Phrase & { words: number[] },
  first: number,
  capitals: boolean,
): number | undefined {
  const said = wordsOf(phrase.text);
  for (let i = 0; i < said.length; i++) {
    const starts = phrase.start + (phrase.words[i] as number);
    if (i > 0 && starts - first >= PARAGRAPH_MAX_SEC) return i;
    const next = phrase.words[i + 1];
    const ends = next === undefined ? phrase.end : phrase.start + next;
    // The last word of a phrase is followed by a silence or the phrase's limit: what comes after begins anew.
    if (
      ends - first >= PARAGRAPH_SENTENCE_SEC &&
      endsSentence(said[i] as string) &&
      beginsSentence(said, i + 1, capitals)
    )
      return i + 1;
  }
  return undefined;
}

/**
 * The phrases in paragraphs, in their order. `whoOf` is the label the line shows; a new label (another speaker,
 * the other side, an echo mark) starts a new paragraph, and so does a pause longer than PARAGRAPH_PAUSE_SEC. One
 * speaker who goes on gets a new paragraph at the end of a sentence after PARAGRAPH_SENTENCE_SEC, and at
 * PARAGRAPH_MAX_SEC at the latest: a phrase with word times is cut there into two phrases, one without them ends
 * a paragraph only at its own end. A phrase without a usable start (merge.ts hasTime) has no pause to measure: it
 * stays a paragraph of its own, as its line was before, and the phrase after it starts a new one.
 */
export function paragraphsOf(phrases: readonly Phrase[], whoOf: (phrase: Phrase) => string): Phrase[][] {
  const out: Phrase[][] = [];
  let who = '';
  let first = 0; // the start of its first phrase
  let end = 0; // the latest end in it
  let timed = false; // every phrase in it has a start
  let over = false; // a sentence ended it: what comes next starts a new one
  let next = 0;
  // Whether what is rendered is written with capitals: without them, a small letter after a full stop does
  // not say that the sentence goes on (beginsSentence).
  const capitals = writtenWithCapitals(phrases);
  // What is left of phrases that were cut, by start. It goes where its start puts it among the phrases to come,
  // so what the other side said meanwhile stays before it and no line is earlier than the one above it. A phrase
  // without a time stays behind the phrase it followed, the rest of that phrase included.
  const rests: Phrase[] = [];
  const take = (): Phrase | undefined => {
    const coming = phrases[next];
    const rest = rests[0];
    if (rest !== undefined && (coming === undefined || !hasTime(coming) || coming.start >= rest.start))
      return rests.shift();
    if (coming !== undefined) next++;
    return coming;
  };
  for (let phrase = take(); phrase !== undefined; phrase = take()) {
    const label = whoOf(phrase);
    const current = out.at(-1);
    const own = hasTime(phrase);
    const joins =
      timed &&
      own &&
      !over &&
      label === who &&
      phrase.start - end <= PARAGRAPH_PAUSE_SEC &&
      phrase.start - first < PARAGRAPH_MAX_SEC;
    if (current === undefined || !joins) {
      who = label;
      first = phrase.start;
      end = phrase.start;
      timed = own;
      over = false;
    }
    let taken = phrase;
    if (own && hasWords(phrase)) {
      const place = cutPlace(phrase, first, capitals);
      const parts = place === undefined ? undefined : cutAt(phrase, place);
      over = place !== undefined;
      if (parts) {
        taken = parts[0];
        rests.push(parts[1]);
        rests.sort((a, b) => a.start - b.start);
      }
    } else if (own && Number.isFinite(phrase.end)) {
      over = phrase.end - first >= PARAGRAPH_SENTENCE_SEC && endsSentence(wordsOf(phrase.text).at(-1) ?? '');
    }
    if (current !== undefined && joins) current.push(taken);
    else out.push([taken]);
    if (own && Number.isFinite(taken.end)) end = Math.max(end, taken.end);
  }
  return out;
}

import { hasTime, mergeChannels } from '../../../../src/core/transcript/merge.ts';
import type { Phrase } from '../../../../src/shared/types.ts';

// Not used by the app. The echo rule as it was when echoes were still dropped (src/core/transcript/merge.ts at
// f373f19, word for word from here on, apart from the name of the function at the end), to prove that marking
// finds the same phrases.

// Echo removal. A Me phrase is dropped only when every rule below says it is the other side coming out of the
// speakers into the microphone. When in doubt it stays: a line twice is better than a line lost. So its words have
// to be exactly a run of words of one Others phrase. An echo with a misheard word stays.

/** One Others phrase covers at least this share of the time of the Me phrase. */
const ECHO_MIN_COVER = 0.8;
/** Me does not start more than this before that Others phrase: an echo cannot come first. */
const ECHO_MAX_LEAD_SEC = 0.3;
/** A shorter Me phrase is never an echo. */
const ECHO_MIN_WORDS = 6;
/** Nor is one with fewer different words than this, not counting REPLY_WORDS. */
const ECHO_MIN_DIFFERENT = 4;
/**
 * Each Me word is said at most this long before and after its Others word. Word times are estimated by
 * spreading the words of a phrase evenly over it.
 */
const WORD_MAX_EARLY_SEC = 0.3;
const WORD_MAX_LATE_SEC = 0.8;
/** A longer Me phrase, or more Others words around it, is not compared, and the Me phrase stays. */
const MAX_ME_WORDS = 200;
const MAX_OTHERS_WORDS = 1000;

// Words people use to agree or acknowledge. Any number of them in a row is a reply, not an echo.
const REPLY_WORDS = new Set(
  `sim nao ok okay certo claro beleza ta bom boa isso exato entendi perfeito fechado aham uhum hum ne show
   yes yeah yep no sure right good great mhm hmm uh huh got it exactly agreed perfect thanks`.split(/\s+/),
);

/** Words without letter case, accents and apostrophes. A minus or plus sign stays with its number. */
const wordsOf = (text: string): string[] =>
  text
    .normalize('NFD')
    .replace(/[\p{M}'’]/gu, '')
    .replace(/\u2212/g, '-')
    .toLowerCase()
    .match(/(?:(?<![\p{L}\p{N}])[-+](?=\p{N}))?[\p{L}\p{N}]+/gu) ?? [];

type Spoken = { phrase: Phrase; words: string[] };
type Candidate = Spoken & { over: Spoken[] };

// Times are sums of fractions: 10 - 9.7 is a little more than 0.3.
const ROUNDING = 1e-6;

function isEchoOf({ phrase: me, words }: Spoken, { phrase, words: theirs }: Spoken): boolean {
  const covered = Math.min(me.end, phrase.end) - Math.max(me.start, phrase.start);
  if (covered < (me.end - me.start) * ECHO_MIN_COVER - ROUNDING) return false;
  if (phrase.start - me.start > ECHO_MAX_LEAD_SEC + ROUNDING) return false;

  // How much later than theirs the middle of my first and last word is, if my words were their first words.
  // Further on in their phrase it is `perWord` less for each word. In between it changes evenly.
  const perWord = (phrase.end - phrase.start) / theirs.length;
  const slower = (me.end - me.start) / words.length - perWord;
  const first = me.start - phrase.start + 0.5 * slower;
  const last = first + (words.length - 1) * slower;
  const from = Math.ceil((Math.max(first, last) - WORD_MAX_LATE_SEC - ROUNDING) / perWord);
  const to = Math.floor((Math.min(first, last) + WORD_MAX_EARLY_SEC + ROUNDING) / perWord);
  if (to - from + words.length > MAX_OTHERS_WORDS) return false;
  for (let at = from; at <= to; at++) {
    if (words.every((word, i) => word === theirs[at + i])) return true;
  }
  return false;
}

const canBeEcho = (words: string[]): boolean =>
  words.length >= ECHO_MIN_WORDS &&
  words.length <= MAX_ME_WORDS &&
  new Set(words.filter((w) => !REPLY_WORDS.has(w))).size >= ECHO_MIN_DIFFERENT;

/**
 * Removes Me phrases that are an echo of one Others phrase (see the rules above).
 *
 * One pass over the phrases by start time. Each step looks only at phrases still being spoken, so the cost
 * follows the number of real overlaps, not the square of the meeting.
 */
export function dropEchoedPhrasesReference(phrases: Phrase[]): Phrase[] {
  const usable = phrases.filter((p) => hasTime(p) && Number.isFinite(p.end) && p.end > p.start);
  let openMe: Candidate[] = [];
  let openOthers: Spoken[] = [];
  const candidates: Candidate[] = [];
  for (const phrase of mergeChannels(usable)) {
    const words = wordsOf(phrase.text);
    if (phrase.channel === 'me') {
      if (!canBeEcho(words)) continue;
      openOthers = openOthers.filter((o) => o.phrase.end > phrase.start);
      const candidate = { phrase, words, over: [...openOthers] };
      openMe.push(candidate);
      candidates.push(candidate);
    } else if (words.length > 0) {
      openMe = openMe.filter((m) => m.phrase.end > phrase.start);
      const spoken = { phrase, words };
      openOthers.push(spoken);
      for (const m of openMe) m.over.push(spoken);
    }
  }
  const echoes = new Set(
    candidates.filter((c) => c.over.some((other) => isEchoOf(c, other))).map((c) => c.phrase),
  );
  return phrases.filter((p) => !echoes.has(p));
}

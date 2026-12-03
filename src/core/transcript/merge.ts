import type { Phrase } from '../../shared/types.ts';

/** A phrase whose start can be placed in the recording. */
export const hasTime = (p: Phrase): boolean => Number.isFinite(p.start) && p.start >= 0;

/** An end that is not a number sorts last among phrases that start together. */
const endOf = (p: Phrase): number => (Number.isFinite(p.end) ? p.end : Number.MAX_VALUE);

function byTime(a: Phrase, b: Phrase): number {
  return (
    a.start - b.start || endOf(a) - endOf(b) || (a.channel === b.channel ? 0 : a.channel === 'me' ? -1 : 1)
  );
}

/**
 * Both channels in one list, by start time. The input is not changed. A phrase without a usable start (not a
 * number, infinite or negative) stays right after the phrase with a time that came before it in the input.
 */
export function mergeChannels(phrases: Phrase[]): Phrase[] {
  const groups: { head: Phrase; rest: Phrase[] }[] = [];
  const first: Phrase[] = [];
  for (const phrase of phrases) {
    if (hasTime(phrase)) groups.push({ head: phrase, rest: [] });
    else (groups.at(-1)?.rest ?? first).push(phrase);
  }
  groups.sort((a, b) => byTime(a.head, b.head));
  return [...first, ...groups.flatMap((g) => [g.head, ...g.rest])];
}

// Echo marks. A Me phrase is marked only when every rule below says it is the other side coming out of the speakers
// into the microphone. Nothing is ever dropped (the owner's decision of 2026-11-24). When in doubt there is no mark,
// so its words have to be exactly a run of words of one Others phrase. An echo with a misheard word is not marked.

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
/** A longer Me phrase, or more Others words around it, is not compared, and the Me phrase is not marked. */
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
 * Every phrase, in the same order. Me phrases that are an echo of one Others phrase (see the rules above) have
 * `echo: true` and no other phrase has the key, also when it came in with one. The input is not changed.
 *
 * One pass over the phrases by start time. Each step looks only at phrases still being spoken, so the cost
 * follows the number of real overlaps, not the square of the meeting.
 */
export function markEchoedPhrases(phrases: Phrase[]): Phrase[] {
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
  return phrases.map((phrase) => {
    if (echoes.has(phrase)) return { ...phrase, echo: true };
    if (!('echo' in phrase)) return phrase;
    const { echo: _, ...plain } = phrase;
    return plain;
  });
}

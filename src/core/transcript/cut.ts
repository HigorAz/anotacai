import type { Phrase } from '../../shared/types.ts';
import { hasTime } from './merge.ts';

// A phrase is what the recognizer heard between two silences, up to 25 s of it, so one phrase can hold the end
// of a sentence and the start of the next, or two people. Where its words have times (Phrase.words), its text
// can be cut at a word into two phrases that say the same.

/** The words of a phrase's text, as its word times count them. */
export const wordsOf = (text: string): string[] => text.split(' ');

/** Whether the phrase has a usable time for each of its words. */
export function hasWords(phrase: Phrase): phrase is Phrase & { words: number[] } {
  return (
    phrase.words !== undefined &&
    hasTime(phrase) &&
    phrase.words.length === wordsOf(phrase.text).length &&
    phrase.words.every((at) => Number.isFinite(at))
  );
}

/**
 * The phrase in two, cut before its word number `word` (counted from 0): the first part ends where that word
 * starts and the second begins there, each with its own words and their times. Everything else of the phrase is
 * on both. Undefined when there is nothing to cut: no word times, or a place that is not between two words.
 */
export function cutAt(phrase: Phrase, word: number): [Phrase, Phrase] | undefined {
  if (!hasWords(phrase)) return undefined;
  const said = wordsOf(phrase.text);
  if (!Number.isInteger(word) || word <= 0 || word >= said.length) return undefined;
  const from = phrase.words[word] as number;
  const at = phrase.start + from;
  return [
    { ...phrase, end: at, text: said.slice(0, word).join(' '), words: phrase.words.slice(0, word) },
    {
      ...phrase,
      start: at,
      text: said.slice(word).join(' '),
      words: phrase.words.slice(word).map((w) => Math.round((w - from) * 1000) / 1000),
    },
  ];
}

/**
 * The phrases with one phrase for each voice: a phrase that voices share (Phrase.voices) is cut before the first
 * word that starts at or after each voice began, and each part has that voice as its speaker. The words may have
 * changed since the voices were told (the vocabulary): a voice that began before the first word that is left of
 * the part before it takes that part, and one with no word at or after it is passed over.
 * Without word times the phrase stays whole, with the voice that speaks longest in it. No phrase that comes back
 * has a voices list.
 */
export function cutVoices(phrases: readonly Phrase[]): Phrase[] {
  return phrases.flatMap((given) => {
    if (given.voices === undefined) return [given];
    const { voices, ...phrase } = given;
    if (voices.length < 2 || !hasWords(phrase)) return [phrase];
    const said = wordsOf(phrase.text);
    const { words } = phrase;
    // The word each part begins at and its voice, in one pass over the words: a voice begins at the first word
    // at or after its time. One that begins at the word the part before it begins at takes that part.
    const parts: { word: number; speaker: string | undefined }[] = [
      { word: 0, speaker: voices[0]?.speaker ?? phrase.speaker },
    ];
    let word = 0;
    for (const voice of voices.slice(1)) {
      while (word < words.length && (words[word] as number) < voice.from - 0.0005) word++;
      // No word left of its own, nor for any voice after it: the voices come in the order of their times
      // (transcript/speakers.ts assignSpeakers makes them from the words in order).
      if (word >= words.length) break;
      const last = parts.at(-1) as { word: number; speaker: string | undefined };
      if (word === last.word) last.speaker = voice.speaker;
      else parts.push({ word, speaker: voice.speaker });
    }
    return parts.map(({ word: from, speaker }, i) => {
      const to = parts[i + 1]?.word ?? words.length;
      const began = words[from] as number;
      return {
        ...phrase,
        start: from === 0 ? phrase.start : phrase.start + began,
        end: to === words.length ? phrase.end : phrase.start + (words[to] as number),
        text: said.slice(from, to).join(' '),
        words:
          from === 0
            ? words.slice(0, to)
            : words.slice(from, to).map((w) => Math.round((w - began) * 1000) / 1000),
        ...(speaker !== undefined && { speaker }),
      };
    });
  });
}

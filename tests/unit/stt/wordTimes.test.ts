import { describe, expect, test } from 'vitest';
import { wordStarts } from '../../../src/core/stt/wordTimes.ts';

// The tokens and times a recognizer gives for a phrase, and the start of each word of its text.
const TOKENS = [' Bom', ' di', 'a', ',', ' pes', 'so', 'al', '.'];
const TIMES = [0.16, 0.4, 0.48, 0.56, 0.8, 0.96, 1.04, 1.2];
const TEXT = 'Bom dia, pessoal.';

describe('the start of each word of a phrase', () => {
  test('a token that begins with a space starts a word, which takes the time of that token', () => {
    expect(wordStarts(TEXT, TOKENS, TIMES, 2)).toEqual([0.16, 0.4, 0.8]);
  });

  test('the mark of a word start of the other models counts too, and so does the first token without one', () => {
    const tokens = ['Bom', '▁di', 'a', ',', '▁pes', 'so', 'al', '.'];
    expect(wordStarts(TEXT, tokens, TIMES, 2)).toEqual([0.16, 0.4, 0.8]);
  });

  test('a token of nothing but space ends a word and starts none', () => {
    expect(wordStarts('a b', ['a', ' ', 'b'], [0.1, 0.2, 0.3], 1)).toEqual([0.1, 0.3]);
  });

  test('a token of nothing at all is no end of a word', () => {
    expect(wordStarts('hello you', [' hel', '', 'lo', '', ' you'], [0.1, 0.2, 0.3, 0.4, 0.5], 1)).toEqual([
      0.1, 0.5,
    ]);
  });

  test('runs of spaces between tokens are one space, as in the text of a phrase', () => {
    expect(wordStarts('a b', ['  a', '   b '], [0.1, 0.3], 1)).toEqual([0.1, 0.3]);
  });

  test('times are kept to the thousandth of a second', () => {
    expect(wordStarts('a b', [' a', ' b'], [0.1234567, 0.30004], 1)).toEqual([0.123, 0.3]);
  });

  test.each([
    ['no tokens', TEXT, undefined, TIMES, 2],
    ['no times', TEXT, TOKENS, undefined, 2],
    ['an empty list', TEXT, [], [], 2],
    ['fewer times than tokens', TEXT, TOKENS, TIMES.slice(1), 2],
    ['a text that was cut short', 'Bom dia,', TOKENS, TIMES, 2],
    ['a text with other words', 'Bom dia, gente.', TOKENS, TIMES, 2],
    ['a word that starts after the end of the phrase', TEXT, TOKENS, TIMES, 0.7],
    ['a time before the one before it', TEXT, TOKENS, [0.16, 0.4, 0.48, 0.56, 0.3, 0.96, 1.04, 1.2], 2],
    ['a time that is no number', TEXT, TOKENS, [0.16, Number.NaN, 0.48, 0.56, 0.8, 0.96, 1.04, 1.2], 2],
    ['a time below zero', TEXT, TOKENS, [-0.1, 0.4, 0.48, 0.56, 0.8, 0.96, 1.04, 1.2], 2],
  ])('%s gives none', (_name, text, tokens, times, seconds) => {
    expect(wordStarts(text, tokens, times, seconds)).toBeUndefined();
  });
});

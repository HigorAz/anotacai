import { expect, test } from 'vitest';
import { cutAt, cutVoices } from '../../../../src/core/transcript/cut.ts';
import type { Phrase } from '../../../../src/shared/types.ts';

const said: Phrase = {
  channel: 'others',
  start: 10,
  end: 14,
  text: 'We moved it. What changed after that?',
  lang: 'en',
  speaker: 'Speaker 1',
  words: [0.25, 0.5, 1, 1.5, 2, 2.5, 3],
};

test('a phrase is cut before a word: each part has its words, its times and the rest of the phrase', () => {
  expect(cutAt(said, 3)).toEqual([
    { ...said, end: 11.5, text: 'We moved it.', words: [0.25, 0.5, 1] },
    { ...said, start: 11.5, text: 'What changed after that?', words: [0, 0.5, 1, 1.5] },
  ]);
});

test('the two parts say what the phrase said, and the phrase is not changed', () => {
  const before = structuredClone(said);
  for (let word = 1; word < 7; word++) {
    const parts = cutAt(said, word);
    expect(parts?.map((p) => p.text).join(' ')).toBe(said.text);
    expect(parts?.[0].end).toBe(parts?.[1].start);
  }
  expect(said).toEqual(before);
});

test.each([
  ['before its first word', said, 0],
  ['after its last word', said, 7],
  ['at a place that is no word', said, 2.5],
  ['a phrase without word times', { ...said, words: undefined }, 3],
  ['a phrase whose word times are not one for each word', { ...said, words: [0.25, 0.5] }, 1],
  ['a phrase without a usable start', { ...said, start: Number.NaN }, 3],
])('nothing is cut %s', (_name, phrase, word) => {
  expect(cutAt(phrase as Phrase, word)).toBeUndefined();
});

// A phrase that the voices of the meeting share (transcript/speakers.ts) becomes one phrase for each.

const shared: Phrase = {
  channel: 'others',
  start: 10,
  end: 18,
  text: 'a b c d e f g h',
  speaker: 'Speaker 1',
  words: [0, 1, 2, 3, 4, 5, 6, 7],
  voices: [
    { from: 0, speaker: 'Speaker 1' },
    { from: 3, speaker: 'Ana Souza' },
    { from: 6, speaker: 'Speaker 1' },
  ],
};

test('a phrase is cut where the voice changes, and each part has its voice', () => {
  const out = cutVoices([shared]);
  expect(out.map((p) => [p.start, p.end, p.speaker, p.text, p.words])).toEqual([
    [10, 13, 'Speaker 1', 'a b c', [0, 1, 2]],
    [13, 16, 'Ana Souza', 'd e f', [0, 1, 2]],
    [16, 18, 'Speaker 1', 'g h', [0, 1]],
  ]);
  for (const p of out) expect(p).not.toHaveProperty('voices');
});

test('where the words changed since, a part begins at the first word at or after its voice began', () => {
  // The vocabulary made one word of "c d": the second voice began inside it, so it begins at the next word.
  const fixed: Phrase = { ...shared, text: 'a b cd e f g h', words: [0, 1, 2, 4, 5, 6, 7] };
  expect(cutVoices([fixed]).map((p) => [p.speaker, p.text])).toEqual([
    ['Speaker 1', 'a b cd'],
    ['Ana Souza', 'e f'],
    ['Speaker 1', 'g h'],
  ]);
});

test('a voice with no word left of its own is passed over', () => {
  const fixed: Phrase = { ...shared, text: 'a b c defgh', words: [0, 1, 2, 3] };
  expect(cutVoices([fixed]).map((p) => [p.speaker, p.text])).toEqual([
    ['Speaker 1', 'a b c'],
    ['Ana Souza', 'defgh'],
  ]);
});

test('a voice that began before the first word left of the part before it takes that part', () => {
  // "d e f g" became one word that starts at 4 s: the second voice began at 3 s and the third at 3.5 s.
  const fixed: Phrase = {
    ...shared,
    text: 'a b c defg h',
    words: [0, 1, 2, 4, 7],
    voices: [
      { from: 0, speaker: 'Speaker 1' },
      { from: 3, speaker: 'Ana Souza' },
      { from: 3.5, speaker: 'Speaker 3' },
    ],
  };
  expect(cutVoices([fixed]).map((p) => [p.speaker, p.text])).toEqual([
    ['Speaker 1', 'a b c'],
    ['Speaker 3', 'defg h'],
  ]);
});

test('a phrase without word times stays whole with its main voice, and no phrase keeps a voices list', () => {
  const { words: _, ...plain } = shared;
  const single: Phrase = { channel: 'me', start: 0, end: 1, text: 'oi' };
  const out = cutVoices([plain, single]);
  expect(out).toEqual([
    { channel: 'others', start: 10, end: 18, text: 'a b c d e f g h', speaker: 'Speaker 1' },
    single,
  ]);
});

test('cutVoices changes nothing it is given', () => {
  const before = structuredClone(shared);
  cutVoices([shared]);
  expect(shared).toEqual(before);
});

test('a phrase of many voices is cut in one pass over its words', () => {
  // 5,000 voices of four words each in one phrase: cut again and again from what is left this took 4.2 s, and
  // in one pass 3 ms (measured 2026-11-30), so a second is a limit only the old way fails.
  const words = Array.from({ length: 20_000 }, (_, i) => i * 0.25);
  const phrase: Phrase = {
    channel: 'others',
    start: 0,
    end: 5000,
    text: words.map((_, i) => `w${i}`).join(' '),
    words,
    speaker: 'Speaker 1',
    voices: Array.from({ length: 5000 }, (_, v) => ({
      from: words[v * 4] as number,
      speaker: `Speaker ${(v % 3) + 1}`,
    })),
  };
  const began = performance.now();
  const out = cutVoices([phrase]);
  expect(performance.now() - began).toBeLessThan(1000);
  expect(out).toHaveLength(5000);
  expect(out.slice(0, 3).map((p) => [p.start, p.speaker, p.text, p.words])).toEqual([
    [0, 'Speaker 1', 'w0 w1 w2 w3', [0, 0.25, 0.5, 0.75]],
    [1, 'Speaker 2', 'w4 w5 w6 w7', [0, 0.25, 0.5, 0.75]],
    [2, 'Speaker 3', 'w8 w9 w10 w11', [0, 0.25, 0.5, 0.75]],
  ]);
  expect(out.at(-1)?.end).toBe(5000);
  expect(out.map((p) => p.text).join(' ')).toBe(phrase.text);
});

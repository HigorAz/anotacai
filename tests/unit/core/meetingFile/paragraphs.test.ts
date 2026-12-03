import { expect, test } from 'vitest';
import {
  PARAGRAPH_MAX_SEC,
  PARAGRAPH_PAUSE_SEC,
  PARAGRAPH_SENTENCE_SEC,
  paragraphsOf,
} from '../../../../src/core/meetingFile/paragraphs.ts';
import type { Phrase } from '../../../../src/shared/types.ts';

const me = (start: number, end: number, text: string): Phrase => ({ channel: 'me', start, end, text });
const them = (start: number, end: number, text: string, speaker?: string): Phrase => ({
  channel: 'others',
  start,
  end,
  text,
  ...(speaker === undefined ? {} : { speaker }),
});
const whoOf = (p: Phrase): string =>
  p.channel === 'me' ? (p.echo ? 'Me (possible echo)' : 'Me') : (p.speaker ?? 'Others');
const texts = (phrases: Phrase[]): string[][] =>
  paragraphsOf(phrases, whoOf).map((g) => g.map((p) => p.text));

test.each<[string, Phrase[], string[][]]>([
  ['nothing', [], []],
  ['one phrase', [me(1, 2, 'one')], [['one']]],
  ['one speaker with a short pause joins', [me(1, 3, 'first'), me(3.5, 5, 'second')], [['first', 'second']]],
  [
    'a pause of exactly the limit still joins',
    [them(0, 2, 'first'), them(2 + PARAGRAPH_PAUSE_SEC, 6, 'second')],
    [['first', 'second']],
  ],
  [
    'a longer pause splits',
    [me(0, 2, 'first'), me(2 + PARAGRAPH_PAUSE_SEC + 0.1, 8, 'second')],
    [['first'], ['second']],
  ],
  ['the other side splits', [me(0, 2, 'mine'), them(2.2, 4, 'theirs')], [['mine'], ['theirs']]],
  [
    'another speaker on the same side splits',
    [them(0, 2, 'first', 'S1'), them(2.1, 4, 'second', 'S2')],
    [['first'], ['second']],
  ],
  [
    'an echo mark splits',
    [me(0, 2, 'mine'), { ...me(2.1, 4, 'heard'), echo: true }, me(4.1, 5, 'mine again')],
    [['mine'], ['heard'], ['mine again']],
  ],
  [
    'order is kept, and a speaker who comes back starts again',
    [them(0, 2, 'a'), me(2.1, 3, 'b'), them(3.1, 4, 'c'), them(4.2, 5, 'd')],
    [['a'], ['b'], ['c', 'd']],
  ],
  ['overlapping phrases of one speaker join', [me(0, 5, 'long'), me(4, 6, 'overlap')], [['long', 'overlap']]],
  [
    'a phrase without a start has no pause to measure: it stays alone',
    [me(0, 2, 'timed'), me(Number.NaN, Number.NaN, 'untimed'), me(2.5, 3, 'after')],
    [['timed'], ['untimed'], ['after']],
  ],
  [
    'a paragraph takes no phrase that starts a minute after its first',
    [
      me(0, 20, 'a'),
      me(20.5, 45, 'b'),
      me(45.5, PARAGRAPH_MAX_SEC - 0.5, 'c'),
      me(PARAGRAPH_MAX_SEC, PARAGRAPH_MAX_SEC + 5, 'd'),
    ],
    [['a', 'b', 'c'], ['d']],
  ],
])('%s', (_name, phrases, expected) => {
  expect(texts(phrases)).toEqual(expected);
});

test('the input is not changed', () => {
  const phrases = [me(0, 1, 'a'), me(1.2, 2, 'b')];
  const copy = structuredClone(phrases);
  paragraphsOf(phrases, whoOf);
  expect(phrases).toEqual(copy);
});

// One speaker who goes on: the paragraph ends at a sentence end once it has run PARAGRAPH_SENTENCE_SEC.

/** A phrase of one word a second from `start`, with the time of each word. */
const timed = (start: number, text: string): Phrase => {
  const words = text.split(' ').map((_, i) => i);
  return { channel: 'others', start, end: start + words.length, text, words };
};

test('the limits are half a minute for a sentence end and a minute at most', () => {
  expect([PARAGRAPH_SENTENCE_SEC, PARAGRAPH_MAX_SEC]).toEqual([30, 60]);
});

test('before half a minute a sentence end does not end the paragraph', () => {
  const phrases = [timed(0, 'a b. c d. e f g h i j'), timed(10, 'k l. m n o p q r s t')];
  expect(texts(phrases)).toEqual([['a b. c d. e f g h i j', 'k l. m n o p q r s t']]);
});

test('after half a minute the paragraph ends at the next sentence end, inside the phrase', () => {
  const phrases = [
    timed(0, 'a1 a2 a3 a4 a5 a6 a7 a8 a9 a10.'),
    timed(10, 'b1 b2 b3 b4 b5 b6 b7 b8 b9 b10.'),
    // Its fourth word ends 25 s in, too early; its ninth ends at 30 s.
    timed(21, 'c1 c2 c3 c4. C5 c6 c7 c8 c9? C10 c11 c12'),
    timed(33, 'd1 d2 d3.'),
  ];
  const out = paragraphsOf(phrases, whoOf);
  expect(out.map((g) => g.map((p) => p.text))).toEqual([
    ['a1 a2 a3 a4 a5 a6 a7 a8 a9 a10.', 'b1 b2 b3 b4 b5 b6 b7 b8 b9 b10.', 'c1 c2 c3 c4. C5 c6 c7 c8 c9?'],
    ['C10 c11 c12', 'd1 d2 d3.'],
  ]);
  // The new paragraph begins where its first word does, which is the time its line shows.
  expect(out[1]?.[0]?.start).toBe(30);
  expect(out[0]?.[2]?.end).toBe(30);
});

test('a sentence that ends with the phrase ends the paragraph, and the next phrase starts one', () => {
  const phrases = [
    timed(0, 'a b c d e f g h i j k l m n o p q r s t'),
    timed(20, 'u v w x y z a b c d e.'),
    timed(31, 'f g.'),
  ];
  expect(texts(phrases)).toEqual([
    ['a b c d e f g h i j k l m n o p q r s t', 'u v w x y z a b c d e.'],
    ['f g.'],
  ]);
});

test.each([
  ['a full stop', 'e.'],
  ['a question mark', 'e?'],
  ['an exclamation mark', 'e!'],
  ['three dots', 'e...'],
  ['the sign of three dots', 'e\u2026'],
  ['a full stop inside closing quotes', 'e."'],
  ['a question mark inside a bracket', 'e?)'],
])('%s ends a sentence', (_name, word) => {
  const phrases = [
    timed(0, 'a b c d e f g h i j k l m n o p q r s t'),
    timed(20, `u v w x y z a b c d ${word} F g`),
  ];
  expect(texts(phrases)[1]).toEqual(['F g']);
});

test.each([
  ['a comma', 'e,'],
  ['a colon', 'e:'],
  ['a number with a point in it', '3.5'],
  ['a plain word', 'e'],
])('%s ends none', (_name, word) => {
  const phrases = [
    timed(0, 'a b c d e f g h i j k l m n o p q r s t'),
    timed(20, `u v w x y z a b c d ${word} F g`),
  ];
  expect(texts(phrases)).toHaveLength(1);
});

test('with no sentence end the paragraph ends at the word that starts a minute after it began', () => {
  const long = (start: number, n: number) =>
    timed(start, Array.from({ length: n }, (_, i) => `w${start + i}`).join(' '));
  const out = paragraphsOf([long(0, 25), long(25, 25), long(50, 20)], whoOf);
  expect(out.map((g) => g.length)).toEqual([3, 1]);
  expect(out[0]?.[2]?.text.split(' ').at(-1)).toBe('w59');
  expect(out[1]?.[0]?.text.split(' ')[0]).toBe('w60');
  expect(out[1]?.[0]?.start).toBe(60);
});

test('phrases without word times end a paragraph only at their own end', () => {
  const plain = (start: number, end: number, text: string) => them(start, end, text);
  // The second phrase has a sentence end inside it past half a minute, but nothing says when: it stays whole.
  const phrases = [
    plain(0, 20, 'a b c'),
    plain(20, 40, 'd e. f g'),
    plain(40, 50, 'h i.'),
    plain(50, 55, 'j k'),
  ];
  expect(texts(phrases)).toEqual([['a b c', 'd e. f g', 'h i.'], ['j k']]);
});

test('another speaker still ends a paragraph, and the half minute counts again from there', () => {
  const phrases = [
    timed(0, 'a b c d e f g h i j k l m n o p q r s t.'),
    { ...timed(21, 'u v w x y z a b c d e f.'), speaker: 'Speaker 2' },
    timed(33, 'g h. i j'),
  ];
  expect(texts(phrases)).toEqual([
    ['a b c d e f g h i j k l m n o p q r s t.'],
    ['u v w x y z a b c d e f.'],
    ['g h. i j'],
  ]);
});

test('a pause still ends a paragraph of phrases with word times, and the half minute counts again from there', () => {
  const after = 20 + PARAGRAPH_PAUSE_SEC + 0.5;
  const phrases = [
    timed(0, 'a b c d e f g h i j k l m n o p q r s t'),
    timed(after, 'u v w x y z a b c d. E f'),
  ];
  // Without the pause the second phrase would be cut after its tenth word, which ends 32.5 s in.
  expect(texts(phrases)).toEqual([['a b c d e f g h i j k l m n o p q r s t'], ['u v w x y z a b c d. E f']]);
  expect(texts([phrases[0] as Phrase, timed(20, 'u v w x y z a b c d. E f')])[1]).toEqual(['E f']);
});

test('what the other side said inside a phrase that is cut stays before the rest of that phrase', () => {
  const phrases = [
    timed(0, 'a b c d e f g h i j k l m n o p q r s t'),
    timed(20, 'u v w x y z a b c d e f g. H i j k l m'),
    me(25, 27, 'yes I agree'),
    { ...me(36, 38, 'the same words'), echo: true as const },
    timed(40, 'n o p'),
  ];
  const out = paragraphsOf(phrases, whoOf);
  expect(out.map((g) => g.map((p) => p.text))).toEqual([
    ['a b c d e f g h i j k l m n o p q r s t', 'u v w x y z a b c d e f g.'],
    ['yes I agree'],
    ['H i j k l m'],
    ['the same words'],
    ['n o p'],
  ]);
  // No line is at a time before the line above it.
  expect(out.map((g) => g[0]?.start ?? 0)).toEqual([0, 25, 33, 36, 40]);
});

test('a phrase without a time that came after a phrase that is cut stays after the rest of it', () => {
  const phrases = [
    timed(0, 'a b c d e f g h i j k l m n o p q r s t'),
    timed(20, 'u v w x y z a b c d e f g. H i'),
    me(Number.NaN, Number.NaN, 'untimed'),
  ];
  expect(texts(phrases)).toEqual([
    ['a b c d e f g h i j k l m n o p q r s t', 'u v w x y z a b c d e f g.'],
    ['H i'],
    ['untimed'],
  ]);
});

test('cutting a phrase does not change what was given', () => {
  const phrases = [
    timed(0, 'a b c d e f g h i j k l m n o p q r s t'),
    timed(20, 'u v w x y z a b c d e. F g'),
  ];
  const copy = structuredClone(phrases);
  paragraphsOf(phrases, whoOf);
  expect(phrases).toEqual(copy);
});

// A full stop after an abbreviation: the sentence goes on when the next word does not begin one.
test.each([
  ['a small letter', 'p.m. and then', 1],
  ['a small letter after a short form', 'etc. e depois', 1],
  ['a capital', 'etc. Then we', 2],
  ['a digit', 'done. 3 items', 2],
  ['a capital inside an opening quote', 'said. "Then we', 2],
  ['a capital after an abbreviation, which nothing tells from a new sentence', 'Dr. Silva said', 2],
  // A sign in front of the capital, or a word of its own before it, does not hide the new sentence.
  ['a capital after a sign', 'done. *Then we', 2],
  ['a dash and then a capital', 'done. \u2014 Then we', 2],
  // A sign alone says nothing: the word after it does.
  ['a dash and then a small letter', 'etc. \u2014 and so on', 1],
  ['a sign and then a small letter', 'approx. & more of it', 1],
  // A script without capitals cannot show a new sentence by one: its full stop is taken at its word.
  ['a word of a script that has no capitals', 'done. \u062b\u0645 \u0645\u0627\u0630\u0627', 2],
  ['a picture sign and then a small letter', 'done. \u{1F600} and', 1],
  ['a picture sign and then a capital', 'done. \u{1F600} And', 2],
])('past half a minute, a full stop followed by %s', (_name, tail, paragraphs) => {
  const [stopped, ...rest] = tail.split(' ');
  const phrases = [
    // With a capital: this transcript is written with them, so a small letter after a full stop means it goes on.
    timed(0, 'A b c d e f g h i j k l m n o p q r s t'),
    timed(20, `u v w x y z a b c d ${stopped} ${rest.join(' ')}`),
  ];
  expect(texts(phrases)).toHaveLength(paragraphs);
});

test('a full stop on the last word of a phrase ends the sentence: what follows a silence begins another', () => {
  const phrases = [
    timed(0, 'a b c d e f g h i j k l m n o p q r s t'),
    timed(20, 'u v w x y z a b c d etc.'),
    timed(31, 'and so on'),
  ];
  expect(texts(phrases)).toEqual([
    ['a b c d e f g h i j k l m n o p q r s t', 'u v w x y z a b c d etc.'],
    ['and so on'],
  ]);
});

test('in a transcript written without any capital, every full stop past half a minute ends the paragraph', () => {
  // A model that writes no capitals: a small letter after a full stop says nothing, and waiting for a capital
  // would leave every paragraph to run to the stop at a minute.
  const phrases = [
    timed(0, 'a b c d e f g h i j k l m n o p q r s t'),
    timed(20, 'u v w x y z a b c d fim. ent\u00e3o depois'),
  ];
  expect(texts(phrases)).toEqual([
    ['a b c d e f g h i j k l m n o p q r s t', 'u v w x y z a b c d fim.'],
    ['ent\u00e3o depois'],
  ]);
  // A name written with a capital in the middle of it (a term of the vocabulary, a correction by the owner)
  // does not make it a transcript written with capitals: one word would have undone the rule for the whole file.
  const named = [
    timed(0, 'a b c d e f g h i j k l m n o p q r s t'),
    timed(20, 'u v w x Anota\u00e7a\u00ed z a b c d fim. ent\u00e3o depois'),
  ];
  expect(texts(named)).toHaveLength(2);
  // Where sentences do begin with capitals, a small letter after a full stop means the sentence goes on.
  const opening =
    'Bom dia a todos. Vamos come\u00e7ar j\u00e1. Hoje temos tr\u00eas pontos e pouco tempo para eles';
  const first = `${opening} ${Array.from({ length: 27 - opening.split(' ').length }, () => 'e').join(' ')}`;
  const written = [timed(0, first), timed(27, 'Primeiro o or\u00e7amento etc. e depois o resto')];
  // "etc." ends 31 s in, past the half minute, and the paragraph goes on through it.
  expect(texts(written)).toEqual([[first, 'Primeiro o or\u00e7amento etc. e depois o resto']]);
});

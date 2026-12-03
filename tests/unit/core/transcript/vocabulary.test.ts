import { expect, test } from 'vitest';
import { applyVocabulary, applyVocabularyTimed } from '../../../../src/core/transcript/vocabulary.ts';
import type { VocabEntry } from '../../../../src/shared/types.ts';

const v = (term: string, ...mishearings: string[]): VocabEntry => ({ term, mishearings });

test.each([
  // [input, vocabulary, expected]
  ['Fala com a Ana Sousa.', [v('Ana Souza', 'Ana Sousa')], 'Fala com a Ana Souza.'],
  ['fala com a ana sousa', [v('Ana Souza', 'Ana Sousa')], 'fala com a Ana Souza'],
  ['ANA SOUSA disse', [v('Ana Souza', 'ana sousa')], 'Ana Souza disse'],
  ['Cuber  netes caiu', [v('Kubernetes', 'cuber netes')], 'Kubernetes caiu'],
  [
    'Planilia nova, planilia velha, PLANILIA',
    [v('planilha', 'planilia')],
    'Planilha nova, planilha velha, PLANILHA',
  ],
  ['ana, banana, Anabela e ana', [v('Hana', 'ana')], 'Hana, banana, Anabela e Hana'],
  // Letters with accents are letters.
  ['são, sãos e assão', [v('SAO', 'são')], 'SAO, sãos e assão'],
  ['ação reação ação', [v('AÇÃO', 'ação')], 'AÇÃO reação AÇÃO'],
  ['o é e até', [v('E', 'é')], 'o E e até'],
  ['cafe café', [v('Kafe', 'cafe')], 'Kafe café'],
  // Digits and underscores are part of a word.
  ['h2 h2o _h2', [v('H two', 'h2')], 'H two h2o _h2'],
  ["Ana's plan", [v('Hana', 'ana')], "Hana's plan"],
] as [string, VocabEntry[], string][])(
  'replaces known mishearings on word boundaries only, case preserved: %s',
  (text, vocab, expected) => {
    expect(applyVocabulary(text, vocab)).toBe(expected);
  },
);

test('a decomposed mishearing matches composed text and the other way round', () => {
  const nfd = 'ação'.normalize('NFD');
  expect(applyVocabulary('a ação', [v('X1', nfd)])).toBe('a X1');
  expect(applyVocabulary(`a ${nfd}`, [v('X1', 'ação')])).toBe('a X1');
  expect(applyVocabulary('cafe\u0301 bom', [v('X1', 'cafe')])).toBe('cafe\u0301 bom');
});

test('terms and mishearings are data, never patterns', () => {
  expect(applyVocabulary('a.c abc', [v('X1', 'a.c')])).toBe('X1 abc');
  expect(applyVocabulary('uso c++ aqui', [v('Cpp', 'c++')])).toBe('uso Cpp aqui');
  expect(applyVocabulary('(a|b)* ok', [v('X1', '(a|b)*')])).toBe('X1 ok');
  expect(applyVocabulary('valor', [v('$& $1 $$ \\n', 'valor')])).toBe('$& $1 $$ \\n');
  expect(applyVocabulary('x[y', [v('X1', '[y'), v('X2', '\\')])).toBe('x[y');
});

test('every ASCII punctuation character can be part of a mishearing', () => {
  for (const c of '!"#$%&\'()*+,-./:;<=>?@[\\]^`{|}~') {
    expect(applyVocabulary(`um a${c}b dois`, [v('X1', `a${c}b`)])).toBe('um X1 dois');
  }
});

test('longer mishearings win, wherever they start and in whatever order they are listed', () => {
  const a = v('A1', 'power');
  const b = v('Power BI', 'power bi ai');
  expect(applyVocabulary('o power bi ai caiu', [a, b])).toBe('o Power BI caiu');
  expect(applyVocabulary('o power bi ai caiu', [b, a])).toBe('o Power BI caiu');
  expect(applyVocabulary('um dois tres quatro', [v('S1', 'um dois'), v('L1', 'dois tres quatro')])).toBe(
    'um L1',
  );
});

test('a replacement is not replaced again', () => {
  expect(applyVocabulary('alfa beta', [v('beta', 'alfa'), v('gama', 'beta')])).toBe('beta gama');
});

test('a term already written correctly is not extended, so a second run changes nothing', () => {
  const vocab = [v('Ana Souza', 'Souza', 'Ana Sousa')];
  expect(applyVocabulary('Ana Souza e Souza', vocab)).toBe('Ana Souza e Ana Souza');
  const once = applyVocabulary('ana sousa, Souza', vocab);
  expect(applyVocabulary(once, vocab)).toBe(once);
});

test('blank mishearings, an empty list and text without matches change nothing', () => {
  const text = '  Olá,\tpessoal \u{1F600}\r\n';
  expect(applyVocabulary(text, [])).toBe(text);
  expect(applyVocabulary(text, [v('X', '', '  ')])).toBe(text);
  expect(applyVocabulary(text, [v('X', 'nada')])).toBe(text);
});

// The start of each word of a phrase follows its text through a replacement (meetingFile/live.ts meetingView).
test.each<[string, string, number[], VocabEntry[], string, number[]]>([
  ['no replacement', 'um dois tres', [0, 1, 2], [v('X1', 'nada')], 'um dois tres', [0, 1, 2]],
  ['one word for one', 'o cuber caiu', [0, 1, 2], [v('Kubernetes', 'cuber')], 'o Kubernetes caiu', [0, 1, 2]],
  [
    'two words made one: it takes the time of the first',
    'o cuber netes caiu hoje',
    [0, 1, 2, 3, 4],
    [v('Kubernetes', 'cuber netes')],
    'o Kubernetes caiu hoje',
    [0, 1, 3, 4],
  ],
  [
    'one word made two: both take its time',
    'o powerbi caiu',
    [0, 1, 2],
    [v('Power BI', 'powerbi')],
    'o Power BI caiu',
    [0, 1, 1, 2],
  ],
  [
    'the marks around a replaced word stay with it',
    'fala (ana sousa), agora',
    [0, 1, 2, 3],
    [v('Ana Souza', 'ana sousa')],
    'fala (Ana Souza), agora',
    [0, 1, 1, 3],
  ],
  [
    'two replacements in one phrase',
    'a ana sousa usa cuber netes sempre',
    [0, 1, 2, 3, 4, 5, 6],
    [v('Ana Souza', 'ana sousa'), v('Kubernetes', 'cuber netes')],
    'a Ana Souza usa Kubernetes sempre',
    [0, 1, 1, 3, 4, 6],
  ],
])('word times with %s', (_name, text, words, vocab, expected, times) => {
  expect(applyVocabularyTimed(text, words, vocab)).toEqual({ text: expected, words: times });
  expect(applyVocabulary(text, vocab)).toBe(expected);
});

test('without word times, or with times that are not one for each word, the text alone comes back', () => {
  const vocab = [v('Kubernetes', 'cuber netes')];
  expect(applyVocabularyTimed('o cuber netes caiu', undefined, vocab)).toEqual({ text: 'o Kubernetes caiu' });
  expect(applyVocabularyTimed('o cuber netes caiu', [0, 1], vocab)).toEqual({ text: 'o Kubernetes caiu' });
});

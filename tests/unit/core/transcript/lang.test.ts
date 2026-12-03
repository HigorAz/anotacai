import { expect, test } from 'vitest';
import { detectLang, dominantLanguages } from '../../../../src/core/transcript/lang.ts';
import type { Phrase } from '../../../../src/shared/types.ts';

const PT = [
  'Vamos fechar o contrato amanhã',
  'A gente precisa alinhar com o time de vendas',
  'Você consegue me mandar a planilha até sexta?',
  'Não tenho certeza se o prazo está correto',
  'Eu acho que o orçamento ficou alto demais',
  'O deploy da release no Kubernetes deu erro de novo',
  'Preciso do acesso ao Power BI e ao Salesforce',
  'Bom dia, pessoal, tudo bem com vocês?',
  'Quem ficou de falar com o cliente?',
  'Fechado, então eu mando o convite pelo Teams',
  'Tem que subir o pull request no GitHub hoje',
  'Isso é com o Bruno, ele cuida do marketing',
  'A reunião foi adiada para quinta-feira',
  'Vou compartilhar a minha tela',
  'Nós vamos fazer o follow-up com o fornecedor',
  'Obrigado pela ajuda de ontem',
  'nao sei se voce recebeu o email',
  'O faturamento cresceu doze por cento',
  'Qual é o status do roadmap?',
  'Deixa eu ver aqui no dashboard',
  'Ficou combinado que a Ana Souza revisa o documento',
  'Me manda o link do Figma, por favor',
  'Estamos aguardando a aprovação jurídica',
  'O time to market precisa melhorar',
];
const EN = [
  'Let me share my screen',
  'We need to close the contract tomorrow',
  'Can you send me the spreadsheet by Friday?',
  'I am not sure the deadline is right',
  'The deployment to Kubernetes failed again',
  'João will send the invoice to the São Paulo office',
  'Who is going to talk to the client?',
  "That's a good point, thanks",
  "I don't think we have the budget for this",
  'Our revenue grew twelve percent this quarter',
  'Please add it to the Jira board',
  'What is the status of the roadmap?',
  'She moved the meeting to Thursday',
  'They are waiting for legal approval',
  'It depends on the Mac OS version',
  'Sounds good, see you next week',
  'Could you open the pull request today?',
  'Ana Souza owns the action item',
  'How much time do you need?',
  'Let’s go over the numbers once more',
];

test.each(PT)('detects pt and en on short phrases from fixtures: %s', (text) => {
  expect(detectLang(text)).toBe('pt');
});
test.each(EN)('detects pt and en on short phrases from fixtures: %s', (text) => {
  expect(detectLang(text)).toBe('en');
});
test('names with Portuguese letters do not decide the language', () => {
  expect(detectLang('José met João, Antônio, Inês and Conceição there')).toBe('en');
});
test('a balanced mix is undefined', () => {
  expect(detectLang('the report com the cliente para and você')).toBeUndefined();
});
test.each(PT)('detects %s in decomposed Unicode form too', (text) => {
  expect(detectLang(text.normalize('NFD'))).toBe('pt');
});

test.each(['', '   ', 'sim', 'Muito obrigado', 'Thank you', 'não sei', "I don't", '... ok!'])(
  'returns undefined under 3 words: %s',
  (text) => {
    expect(detectLang(text)).toBeUndefined();
  },
);

test.each([
  'GitHub Salesforce Kubernetes Figma',
  'ha ha ha ha',
  '10 20 30 40',
  'Ana Bruno Carla Diego',
  'https://example.com/the/and/for realcompany.com/com/de/que ana@example.com',
])('returns undefined when unsure: %s', (text) => {
  expect(detectLang(text)).toBeUndefined();
});

const say = (text: string, lang?: Phrase['lang']): Phrase => ({
  channel: 'me',
  start: 0,
  end: 1,
  text,
  ...(lang ? { lang } : {}),
});

test('languages ordered by share', () => {
  expect(dominantLanguages([say('one two three', 'en'), say('um dois três quatro', 'pt')])).toEqual([
    'pt',
    'en',
  ]);
  expect(
    dominantLanguages([say('um dois', 'pt'), say('one two three', 'en'), say('four five six', 'en')]),
  ).toEqual(['en', 'pt']);
});

test('a phrase without a tag is detected from its text', () => {
  expect(dominantLanguages([say('Vamos fechar o contrato amanhã'), say('sim')])).toEqual(['pt']);
});

test('a stray phrase in another language does not count as a meeting language', () => {
  const list = [
    ...Array.from({ length: 50 }, () => say('vamos falar do projeto novo', 'pt')),
    say('oh well', 'en'),
  ];
  expect(dominantLanguages(list)).toEqual(['pt']);
});

test('no phrases or no known language gives an empty list', () => {
  expect(dominantLanguages([])).toEqual([]);
  expect(dominantLanguages([say('GitHub')])).toEqual([]);
});

test.each([
  // pt scores 3 against 2, then 4 against 3; the ratio is 1.5.
  ['para com porque the and', 'pt'],
  ['para com porque que the and they', undefined],
  // 10 against 7 is under 1.5 and over 1.4.
  ['para com porque que muito quando onde hoje agora depois the and they with from were this', undefined],
  ['the and they para com', 'en'],
  ['the and they with para com porque', undefined],
  // One stop word scores 1, an ending less.
  ['figma para jira', 'pt'],
  ['figma rapidamente jira', undefined],
])('ratio and minimum score: %s', (text, expected) => {
  expect(detectLang(text)).toBe(expected);
});

test('a language counts from 5 percent of the words', () => {
  const many = (n: number, lang: 'pt' | 'en') => say(Array.from({ length: n }, () => 'x').join(' '), lang);
  expect(dominantLanguages([many(19, 'pt'), many(1, 'en')])).toEqual(['pt', 'en']);
  expect(dominantLanguages([many(20, 'pt'), many(1, 'en')])).toEqual(['pt']);
});

test('only the first 20,000 characters decide', () => {
  const pt = 'vamos falar do projeto com o cliente '.repeat(540).slice(0, 19_990);
  expect(detectLang(`${pt} ${'the and they with '.repeat(5000)}`)).toBe('pt');
  expect(detectLang(`${'the and they with '.repeat(10)}${' '.repeat(20_000)}${pt}`)).toBe('en');
});

test('one huge word is read in one pass', () => {
  const before = performance.now();
  for (const c of ['a', '.', '@', "a'", 'a.']) detectLang(c.repeat(1_000_000));
  expect(performance.now() - before).toBeLessThan(4000);
});

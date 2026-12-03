import { expect, test } from 'vitest';
import { markEchoedPhrases, mergeChannels } from '../../../../src/core/transcript/merge.ts';
import type { Channel, Phrase } from '../../../../src/shared/types.ts';
import { shown, sized } from '../../seeds.ts';
import { dropEchoedPhrasesReference } from './dropEchoedReference.ts';

const p = (channel: Channel, start: number, end: number, text: string): Phrase => ({
  channel,
  start,
  end,
  text,
});
const me = (start: number, end: number, text: string) => p('me', start, end, text);
const others = (start: number, end: number, text: string) => p('others', start, end, text);

test('interleaves channels by start time', () => {
  const input = [me(0, 2, 'a'), me(10, 12, 'd'), others(3, 5, 'b'), others(6, 8, 'c')];
  const copy = structuredClone(input);
  expect(mergeChannels(input).map((x) => x.text)).toEqual(['a', 'b', 'c', 'd']);
  expect(input).toEqual(copy);
});

test('ties keep a fixed order whatever order the phrases arrive in', () => {
  const a = me(1, 3, 'a');
  const b = others(1, 2, 'b');
  expect(mergeChannels([a, b])).toEqual(mergeChannels([b, a]));
});

/** The phrases of the list that get marked. Every phrase comes back, in the same order, otherwise unchanged. */
const marked = (list: Phrase[]): Phrase[] => {
  const out = markEchoedPhrases(list);
  expect(out).toHaveLength(list.length);
  out.forEach((phrase, i) => {
    expect(phrase).toStrictEqual('echo' in phrase ? { ...list[i], echo: true } : list[i]);
  });
  return list.filter((_, i) => out[i] && 'echo' in out[i]);
};

const said = others(10, 15, 'Vamos fechar o relatório do trimestre até sexta-feira');

test('a Me phrase that repeats the same words as an overlapping Others phrase is marked', () => {
  const echo = me(10.2, 15.2, 'vamos fechar o relatorio do trimestre até sexta');
  expect(marked([said, echo])).toEqual([echo]);
  expect(marked([echo, said])).toEqual([echo]);
});

test('an echo of two Others phrases in one Me phrase is not marked: neither covers enough of it', () => {
  const list = [
    others(0, 3, 'we need the numbers from the sales team'),
    others(3.4, 6, 'before we can send the proposal to the client'),
    me(0.2, 6.2, 'We need the numbers from the sales team, before we can send the proposal to the client.'),
  ];
  expect(marked(list)).toEqual([]);
});

test('an echo of one part of a long Others phrase is marked', () => {
  const list = [
    others(
      0,
      12,
      'first we look at the budget then the hiring plan and then we talk about the new office in Recife',
    ),
    me(6.5, 12.2, 'and then we talk about the new office in Recife'),
  ];
  expect(marked(list)).toEqual(list.slice(1));
});

test('a Me phrase that overlaps but says something different is not marked', () => {
  const list = [said, me(10.2, 15.2, 'Eu prefiro adiar a entrega para a semana que vem')];
  expect(marked(list)).toEqual([]);
});

test('the same words in another order are not an echo', () => {
  const list = [
    others(0, 4, 'the client wants the report before the demo'),
    me(0, 4, 'before the demo the report wants the client the'),
  ];
  expect(marked(list)).toEqual([]);
});

test('a Me phrase that repeats an Others phrase later, without overlap, is not marked', () => {
  const list = [said, me(15, 20, said.text)];
  expect(marked(list)).toEqual([]);
});

test('a phrase that mixes an echo with the owner speaking is not marked', () => {
  const list = [
    others(0, 6, 'the migration is ready and we can start on Monday with the first two teams in the list'),
    me(
      0,
      7,
      'the migration is ready and we can start on Monday with the first two teams hold on please wait',
    ),
  ];
  expect(marked(list)).toEqual([]);
});

test.each([
  'sim',
  'Ok.',
  'yes',
  'Sim, sim, sim, sim!',
  'ok ok ok ok ok',
  'Sim, claro, perfeito, beleza',
  'yes yeah sure right okay',
  'é isso aí',
  'bom dia pessoal',
])('short reply %s on Me is never marked', (text) => {
  const list = [others(0, 5, text), me(0, 5, text)];
  expect(marked(list)).toEqual([]);
});

test('Others phrases are never marked', () => {
  const list = [me(0, 5, said.text), others(0, 5, said.text), others(1, 4, said.text)];
  expect(marked(list)).toEqual(list.slice(0, 1));
});

test('a word on Me matches one word on Others only once', () => {
  const list = [
    others(0, 5, 'projeto novo'),
    me(0, 5, 'projeto novo projeto novo projeto novo cliente prazo'),
  ];
  expect(marked(list)).toEqual([]);
});

test('phrases without usable times or words are not marked', () => {
  const list = [
    others(Number.NaN, Number.NaN, said.text),
    me(Number.NaN, 4, said.text),
    me(1, 2, ''),
    others(0, 9, '...'),
  ];
  expect(marked(list)).toEqual([]);
});

// Counts how often phrase times are read. Comparing each phrase with every other would read them millions of times.
test('each phrase is compared only with the few that overlap it, over a three hour meeting', () => {
  let reads = 0;
  const counted = (x: Phrase): Phrase => ({
    channel: x.channel,
    text: x.text,
    get start() {
      reads++;
      return x.start;
    },
    get end() {
      reads++;
      return x.end;
    },
  });
  const list = Array.from({ length: 1350 }, (_, i) => [
    others(i * 8, i * 8 + 7, `topic ${i} is about the plan for the next release`),
    me(i * 8 + 2, i * 8 + 6, `my answer number ${i} is something else entirely`),
  ])
    .flat()
    .map(counted);
  const out = markEchoedPhrases(list);
  const readByThen = reads;
  expect(out).toHaveLength(list.length);
  expect(out.filter((x) => 'echo' in x)).toEqual([]);
  expect(readByThen).toBeGreaterThan(list.length);
  expect(readByThen).toBeLessThan(list.length * 40);
});

test('a single Others phrase covering three hours stays cheap and marks nothing by accident', () => {
  const words = Array.from({ length: 27_000 }, (_, i) => `word${i % 300}`);
  const list = [
    others(0, 10_800, words.join(' ')),
    ...Array.from({ length: 2700 }, (_, i) => me(i * 4, i * 4 + 3, `answer ${i} with five more terms`)),
  ];
  const before = performance.now();
  const out = markEchoedPhrases(list);
  expect(performance.now() - before).toBeLessThan(3000);
  expect(out).toHaveLength(list.length);
  expect(out.filter((x) => 'echo' in x)).toEqual([]);
});

/** Different words without digits; neighbours share fewer than 60 percent of their letters. */
const word = (i: number): string =>
  [
    [i, 4],
    [Math.floor(i / 26), 2],
    [Math.floor(i / 676), 1],
    [Math.floor(i / 17576), 1],
  ]
    .map(([n = 0, times = 0]) => String.fromCharCode(97 + (n % 26)).repeat(times))
    .join('');
const words = (from: number, count: number): string =>
  Array.from({ length: count }, (_, i) => word(from + i)).join(' ');

test('words said at another moment of a three hour Others phrase are not an echo', () => {
  const list = [
    others(0, 10_800, words(0, 27_000)),
    me(10, 13, words(20_000, 6)), // said around second 8000
    me(4000.1, 4003.3, words(10_000, 8)), // said around second 4000: an echo
  ];
  expect(marked(list)).toEqual(list.slice(2));
});

const near = (i: number): string => `${word(i)}x`; // close in spelling, same first letter

const isMarked = (o: Phrase, m: Phrase): boolean => {
  const found = marked([o, m]);
  expect(found).not.toContain(o);
  return found.length === 1;
};
const TALK = 'we should sign the new contract with the client before the end of the week';

// Ruling O. Each pair is the owner speaking, except where `true` says it is an echo.
test.each<[string, Phrase, Phrase, boolean]>([
  ['the same phrase at the same time', others(10, 15, TALK), me(10.1, 15.1, TALK), true],
  ['the same words, overlapping for 0.1 s', others(10, 15, TALK), me(14.9, 19.9, TALK), false],
  ['Me first, then Others repeating it', others(12, 17, TALK), me(10, 15, TALK), false],
  [
    'a negation Others did not say',
    others(10, 15, TALK),
    me(10, 15, TALK.replace('should', 'should not')),
    false,
  ],
  [
    'a negation Me did not say',
    others(10, 15, TALK.replace('should', 'should not')),
    me(10, 15, TALK),
    false,
  ],
  ['a contracted negation', others(10, 15, TALK), me(10, 15, TALK.replace('should', "shouldn't")), false],
  [
    'another number word',
    others(10, 15, 'the final price for the whole project is fifty thousand with taxes included'),
    me(10, 15, 'the final price for the whole project is sixty thousand with taxes included'),
    false,
  ],
  [
    'another number',
    others(10, 15, 'the final price for the whole project is 50 thousand with taxes included'),
    me(10, 15, 'the final price for the whole project is 60 thousand with taxes included'),
    false,
  ],
  [
    'another sign',
    others(10, 15, 'the result for the whole quarter was 5 percent with taxes included'),
    me(10, 15, 'the result for the whole quarter was -5 percent with taxes included'),
    false,
  ],
  [
    'another sign, with the long minus character',
    others(10, 15, 'the result for the whole quarter was -5 percent with taxes included'),
    me(10, 15, 'the result for the whole quarter was \u22125 percent with taxes included'),
    true,
  ],
  ['a tail', others(10, 15, TALK), me(10, 15, `${TALK} I disagree strongly`), false],
  ['a head', others(10, 15, TALK), me(10, 15, `hold on ${TALK}`), false],
  [
    'a word that turns it around',
    others(10, 15, 'I agree with the plan that the team wrote for the next release'),
    me(10, 15, 'I disagree with the plan that the team wrote for the next release'),
    false,
  ],
  [
    'pt: a negation Others did not say',
    others(10, 15, 'a gente deve assinar o contrato novo com o cliente antes do fim da semana'),
    me(10, 15, 'a gente não deve assinar o contrato novo com o cliente antes do fim da semana'),
    false,
  ],
  [
    'pt: another number word',
    others(10, 15, 'o preço final do projeto inteiro ficou em cinquenta mil com impostos incluídos'),
    me(10, 15, 'o preço final do projeto inteiro ficou em sessenta mil com impostos incluídos'),
    false,
  ],
  [
    'pt: a tail',
    others(10, 15, 'a gente deve assinar o contrato novo com o cliente antes do fim da semana'),
    me(
      10,
      15,
      'a gente deve assinar o contrato novo com o cliente antes do fim da semana discordo totalmente',
    ),
    false,
  ],
  [
    'pt: discordo against concordo',
    others(10, 15, 'eu concordo com o plano que a equipe escreveu para a próxima versão'),
    me(10, 15, 'eu discordo com o plano que a equipe escreveu para a próxima versão'),
    false,
  ],
  [
    'pt: the same phrase',
    others(10, 15, 'não vamos assinar os dois contratos com o cliente antes do fim da semana'),
    me(10.2, 15.2, 'Nao vamos assinar os dois contratos com o cliente, antes do fim da semana'),
    true,
  ],
])('ruling O: %s', (_name, o, m, expected) => {
  expect(isMarked(o, m)).toBe(expected);
});

// Ruling AG. Same time on both channels; each pair differs in one thing.
const same = (a: string, b: string): [Phrase, Phrase] => [others(10, 15, a), me(10.2, 15.2, b)];
test.each([
  ['we should accept the offer from the new supplier before the end of the month', 'accept', 'reject'],
  ['the team will send the final version of the report to the client on Monday', 'Monday', 'Friday'],
  ['the team will send the final version of the report to the client by March', 'March', 'April'],
  ['the team will send the final version of the report to the client on Tuesday', 'Tuesday', 'Thursday'],
  ['we want to aceitar a proposta do novo fornecedor antes do fim do projeto', 'aceitar', 'recusar'],
  ['a equipe vai mandar a versão final do contrato para o cliente em janeiro', 'janeiro', 'março'],
  ['a equipe vai mandar a versão final do contrato para o cliente em junho', 'junho', 'julho'],
  ['a equipe vai mandar a versão final do contrato para o cliente na segunda', 'segunda', 'quarta'],
  ['somebody on the team told the client about the new price of the project', 'somebody', 'nobody'],
  ['everybody here always said the client would pay for the whole new project', 'always', 'never'],
  ['we said something to the client about the new price of the whole project', 'something', 'nothing'],
  ['alguém da equipe avisou o cliente sobre o novo valor do projeto inteiro ontem', 'alguém', 'ninguém'],
  ['o cliente sempre pediu desconto para a equipe no novo valor do projeto', 'sempre', 'nunca'],
  ['o cliente disse tudo para a equipe sobre o novo valor do projeto', 'tudo', 'nada'],
  ['we have to include the support team in the new contract with the client', 'include', 'exclude'],
  ['the board will approve the new contract with the client this time around', 'approve', 'disapprove'],
  ['o contrato novo foi aprovado pela equipe do cliente na reunião de ontem', 'aprovado', 'reprovado'],
])('ruling AG: "%s" with %s read as %s is the owner speaking', (text, from, to) => {
  expect(isMarked(...same(text, text.replace(from, to)))).toBe(false);
  expect(isMarked(...same(text.replace(from, to), text))).toBe(false);
  expect(isMarked(...same(text, text))).toBe(true);
});

test.each([
  'not',
  'never',
  'nobody',
  'nothing',
  'hardly',
  'não',
  'nunca',
  'ninguém',
  'nada',
  'nem',
  'Friday',
  'Monday',
  'Sunday',
  'domingo',
  'julho',
  'renovar',
  'remover',
  'your',
  'our',
  'maior',
  'he',
  'ela',
  'March',
  'sábado',
  'terça',
  'março',
  'agosto',
  'ten',
  'dez',
  '2026',
  'Q3',
])('ruling AG: a phrase that differs only by a missing "%s" is the owner speaking', (key) => {
  const [before, after] = [words(0, 8), words(8, 8)];
  expect(isMarked(...same(`${before} ${key} ${after}`, `${before} ${after}`))).toBe(false);
  expect(isMarked(...same(`${before} ${key} ${after}`, `${before} ${key} ${after}`))).toBe(true);
  expect(isMarked(...same(`${before} maybe ${after}`, `${before} ${after}`))).toBe(false);
});

test.each([
  ['2025', '2026'],
  ['Monday', 'Sunday'],
  ['quarta', 'quinta'],
])('ruling AG: %s against %s is not a misheard word', (a, b) => {
  expect(isMarked(...same(`${words(0, 8)} ${a} ${words(8, 8)}`, `${words(0, 8)} ${b} ${words(8, 8)}`))).toBe(
    false,
  );
});

test('ruling AG: the owner reading back what was said a moment ago is not marked', () => {
  const o = others(
    0,
    9,
    'please send the signed report to the client by thursday and then call the vendor about the invoice for the new office',
  );
  expect(isMarked(o, me(3.4, 5.4, 'send the signed report to the client by thursday'))).toBe(false);
  // The same words at the time they were said are an echo.
  expect(isMarked(o, me(0.6, 4.2, 'send the signed report to the client by thursday'))).toBe(true);
});

// Ruling AK.
test.each<[string, Phrase, Phrase]>([
  [
    'four words of a longer phrase',
    others(0, 4.41, 'use the blue template for every slide in the deck that goes to the board'),
    me(1.28, 2.45, 'use the blue template'),
  ],
  [
    'five words of a longer phrase',
    others(0, 5, 'reserva a sala grande para a oficina com o time de vendas todo no local'),
    me(1.43, 2.77, 'reserva a sala grande'),
  ],
  [
    'six words read back 1 s later',
    others(0, 5, 'reserva a sala grande para a oficina com o time de vendas todo no local'),
    me(1.1, 3.1, 'reserva a sala grande para a'),
  ],
  [
    'hire read as fire',
    others(0, 5, 'I think that we want to hire the new person for the project this year'),
    me(0.4, 5.4, 'I think that we want to fire the new person for the project this year'),
  ],
])('ruling AK: %s is the owner speaking', (_name, o, m) => {
  expect(isMarked(o, m)).toBe(false);
});

test.each([
  ['your', 'our'],
  ['he', 'she'],
  ['his', 'her'],
  ['these', 'those'],
  ['maximum', 'minimum'],
  ['major', 'minor'],
  ['more', 'most'],
  ['hire', 'fire'],
  ['include', 'exclude'],
  ['import', 'export'],
  ['accept', 'except'],
  ['maior', 'menor'],
  ['maiores', 'menores'],
  ['mais', 'menos'],
  ['máximo', 'mínimo'],
  ['renovar', 'remover'],
  ['renovado', 'removido'],
  ['renovou', 'removeu'],
  ['ele', 'ela'],
  ['eles', 'elas'],
  ['dele', 'dela'],
  ['nosso', 'nossa'],
  ['meu', 'teu'],
  ['ratificar', 'retificar'],
  ['deferir', 'diferir'],
  ['ativo', 'inativo'],
  ['antes', 'depois'],
])('ruling AK: %s against %s is not a misheard word', (a, b) => {
  const phrase = (w: string) => `${words(0, 8)} ${w} ${words(8, 8)}`;
  expect(isMarked(...same(phrase(a), phrase(b)))).toBe(false);
  expect(isMarked(...same(phrase(b), phrase(a)))).toBe(false);
  expect(isMarked(...same(phrase(a), phrase(a)))).toBe(true);
});

test.each([
  ['schedule', 'schedules', false],
  ['schedule', 'skedule', false],
  ['schedule', 'chedule', false],
  ['Época', 'epoca', true],
  ['época', 'epoco', false],
  ['sexta-feira', 'sexta feira', true],
  ["it's", 'its', true],
])('ruling AN: %s heard as %s is the same word: %s', (a, b, expected) => {
  const phrase = (w: string) => `${words(0, 8)} ${w} ${words(8, 8)}`;
  expect(isMarked(...same(phrase(a), phrase(b)))).toBe(expected);
});

test.each([6, 7, 8, 9, 10, 12, 20])('ruling AK: a full echo of %d words is marked', (n) => {
  for (const late of [0.1, 0.35, 0.6]) {
    const o = others(30, 30 + n * 0.5, words(0, n));
    expect(isMarked(o, me(30 + late, 30 + n * 0.5 + late, words(0, n)))).toBe(true);
    const heard = `${words(0, 3)} ${near(3)} ${words(4, n - 4)}`; // one misheard word
    expect(isMarked(o, me(30 + late, 30 + n * 0.5 + late, heard))).toBe(false);
  }
});

test('ruling AG: words scattered over a longer phrase are not marked', () => {
  const o = others(
    0,
    6,
    'I really think that the whole team would need some more time to carefully check the budget again',
  );
  expect(isMarked(o, me(0.2, 5.8, 'I think the team need time to check budget'))).toBe(false);
});

// Ruling AN. Exactly one run of the same words inside one Others phrase, at the right time.
test.each([
  [
    'the employer covers the travel costs for everyone who joins the workshop in person',
    'employer',
    'employee',
  ],
  ['the lawyer said the lessor is responsible for the repairs to the office roof', 'lessor', 'lessee'],
  ['nós fizemos a entrega do módulo de cobrança para o ambiente de homologação', 'fizemos', 'faremos'],
  [
    'a empresa contratante assume o custo da viagem e da hospedagem do consultor',
    'contratante',
    'contratada',
  ],
  ['a equipe de vendas pediu uma prévia do produto para mostrar aos clientes', 'produto', 'projeto'],
  ['o cliente quer pagar a fatura da consultoria por transferência na conta do grupo', 'pagar', 'pegar'],
  ['a Mariana vai apresentar os resultados da pesquisa para o grupo de marketing', 'Mariana', 'Marina'],
  ['a gente combinou de publicar o comunicado interno logo que o texto estiver pronto', 'texto', 'teste'],
  ['we are almost ready to present the survey results at the company event in town', 'almost ', ''],
  ['we have to review the delivery schedule with the client again tomorrow', 'schedule', 'schedules'],
  ['we have to review the delivery schedule with the client again tomorrow', 'again ', ''],
])('ruling AN: "%s" with %s read as "%s" is not marked', (text, from, to) => {
  expect(isMarked(...same(text, text.replace(from, to)))).toBe(false);
  expect(isMarked(...same(text.replace(from, to), text))).toBe(false);
  expect(isMarked(...same(text, text))).toBe(true);
});

test.each([
  [0.1, 3],
  [0.3, 4.5],
  [0.6, 6],
])(
  'ruling AN: a full echo %d s late, %d s long, is marked, and with one misheard word of 12 not marked',
  (late, length) => {
    const text = 'we have to review the delivery schedule with the client again tomorrow';
    const echo = (heard: string) =>
      isMarked(others(20, 20 + length, text), me(20 + late, 20 + late + length, heard));
    expect(echo(text)).toBe(true);
    expect(echo('We have to review the Delivery Schedule, with the client, again tomorrow!')).toBe(true);
    for (const [from, to] of [
      ['schedule', 'schedules'],
      ['delivery', 'delivary'],
      ['we ', 'he '],
    ] as const) {
      expect(echo(text.replace(from, to))).toBe(false);
    }
  },
);

test.each([6, 8, 12, 20, 40])('ruling AN: an exact echo of %d words, 3 s or longer, is marked', (n) => {
  for (const length of [3, 4.5, 6, 10]) {
    for (const late of [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]) {
      expect(isMarked(others(7, 7 + length, words(0, n)), me(7 + late, 7 + length + late, words(0, n)))).toBe(
        true,
      );
    }
  }
});

test.each<[string, number, number, number, boolean]>([
  ['the last words cut', 0, 9, 0.2, true],
  ['the first words cut', 3, 9, 0.2, true],
  ['the first and last words cut', 3, 6, 0.6, true],
  ['the last words cut, 1 s late', 0, 9, 1, false],
  ['the first words cut, 1 s late', 1, 8, 1, false],
  ['the first and last words cut, 0.5 s early', 3, 6, -0.5, false],
])('ruling AN: an exact run with %s', (_name, from, count, late, expected) => {
  const start = 40 + from * 0.5 + late;
  expect(isMarked(others(40, 46, words(0, 12)), me(start, start + count * 0.5, words(from, count)))).toBe(
    expected,
  );
});

test.each<[string, string, string]>([
  ['in two pieces', words(0, 12), `${words(0, 5)} ${words(6, 6)}`],
  ['with a word between that Others did not say', words(0, 12), `${words(0, 6)} xx ${words(6, 6)}`],
  ['with two words swapped', words(0, 12), `${words(0, 5)} ${word(6)} ${word(5)} ${words(7, 5)}`],
  ['with one word said twice', words(0, 12), `${words(0, 6)} ${word(5)} ${words(6, 6)}`],
  ['with another first word', words(0, 12), `xx ${words(1, 11)}`],
  ['with another last word', words(0, 12), `${words(0, 11)} xx`],
  ['with one more word after the end of Others', words(0, 12), `${words(1, 11)} xx`],
  ['with one more word before the start of Others', words(0, 12), `xx ${words(0, 11)}`],
  ['with the last word cut short', words(0, 12), `${words(0, 11)} ${word(11).slice(0, -1)}`],
])('ruling AN: the same words %s are not marked', (_name, o, m) => {
  expect(isMarked(...same(o, m))).toBe(false);
});

test('ruling AN: words said twice are compared with the time that fits', () => {
  // The run is said at 0 s and at 5 s; 10 words a second, so that several places are close enough.
  const o = others(0, 6.2, `${words(0, 12)} ${words(50, 38)} ${words(0, 12)}`);
  expect(isMarked(o, me(5.1, 6.3, words(0, 12)))).toBe(true);
  expect(isMarked(o, me(0.1, 1.3, words(0, 12)))).toBe(true);
  expect(isMarked(o, me(3, 4.2, words(0, 12)))).toBe(false);
});

test('ruling AN: a run that starts again and again is found at its last start', () => {
  // Ten words a second. Words 4 and 8 are both close enough in time; only from word 8 on do all words match.
  const o = others(0, 1.4, 'one two three four one two three four one two three four five six');
  expect(isMarked(o, me(0.85, 1.45, 'one two three four five six'))).toBe(true);
});

// Both sides of every threshold.
test.each<[string, Phrase, Phrase, boolean]>([
  ['covers 80 percent', others(0, 2.4, words(0, 8)), me(0, 3, words(0, 8)), true],
  ['covers 79 percent', others(0, 2.37, words(0, 8)), me(0, 3, words(0, 8)), false],
  // Me is a little slower, so that its words stay within the time allowed for each.
  ['Me leads by 0.3 s', others(10, 14, words(0, 8)), me(9.7, 14.5, words(0, 8)), true],
  ['Me leads by 0.35 s', others(10, 14, words(0, 8)), me(9.65, 14.45, words(0, 8)), false],
  // Ruling AN: any word that differs, is missing or is one too many.
  ['9 of 10 words', others(0, 5, words(0, 10)), me(0, 5, `${words(0, 4)} ${near(4)} ${words(5, 5)}`), false],
  ['8 of 9 words', others(0, 5, words(0, 9)), me(0, 5, `${words(0, 4)} ${near(4)} ${words(5, 4)}`), false],
  ['9 of 10 Others words', others(0, 5, words(0, 10)), me(0, 5, `${words(0, 4)} ${words(5, 5)}`), false],
  ['8 of 9 Others words', others(0, 5, words(0, 9)), me(0, 5, `${words(0, 4)} ${words(5, 4)}`), false],
  [
    'one misheard word at the start',
    others(0, 5, words(0, 30)),
    me(0, 5, `${near(0)} ${words(1, 29)}`),
    false,
  ],
  [
    'two misheard words at the start',
    others(0, 5, words(0, 30)),
    me(0, 5, `${near(0)} ${near(1)} ${words(2, 28)}`),
    false,
  ],
  [
    'one misheard word in the middle',
    others(0, 5, words(0, 30)),
    me(0, 5, `${words(0, 9)} ${near(9)} ${words(10, 20)}`),
    false,
  ],
  [
    'two misheard words in the middle',
    others(0, 5, words(0, 30)),
    me(0, 5, `${words(0, 9)} ${near(9)} ${near(10)} ${words(11, 19)}`),
    false,
  ],
  [
    'two misheard words apart',
    others(0, 5, words(0, 30)),
    me(0, 5, `${words(0, 9)} ${near(9)} ${words(10, 1)} ${near(11)} ${words(12, 18)}`),
    false,
  ],
  [
    'one misheard word at the end',
    others(0, 5, words(0, 30)),
    me(0, 5, `${words(0, 29)} ${near(29)}`),
    false,
  ],
  [
    'two misheard words at the end',
    others(0, 5, words(0, 30)),
    me(0, 5, `${words(0, 28)} ${near(28)} ${near(29)}`),
    false,
  ],
  ['one missing word', others(0, 5, words(0, 30)), me(0, 5, `${words(0, 9)} ${words(10, 20)}`), false],
  [
    'two missing words in a row',
    others(0, 5, words(0, 30)),
    me(0, 5, `${words(0, 9)} ${words(11, 19)}`),
    false,
  ],
  ['an own word at the start', others(0, 5, words(0, 30)), me(0, 5, `xx ${words(0, 30)}`), false],
  [
    'an own word in the middle',
    others(0, 5, words(0, 30)),
    me(0, 5, `${words(0, 9)} xx ${words(9, 21)}`),
    false,
  ],
  ['an own word at the end', others(0, 5, words(0, 30)), me(0, 5, `${words(0, 30)} xx`), false],
  ['another word', others(0, 5, words(0, 30)), me(0, 5, `${words(0, 9)} xx ${words(10, 20)}`), false],
  [
    '3 of 5 letters',
    others(0, 5, `${words(0, 9)} house ${words(10, 9)}`),
    me(0, 5, `${words(0, 9)} houxx ${words(10, 9)}`),
    false,
  ],
  [
    '4 of 7 letters',
    others(0, 5, `${words(0, 9)} houseqq ${words(10, 9)}`),
    me(0, 5, `${words(0, 9)} housxxx ${words(10, 9)}`),
    false,
  ],
  ['6 words', others(0, 5, words(0, 6)), me(0, 5, words(0, 6)), true],
  ['5 words', others(0, 5, words(0, 5)), me(0, 5, words(0, 5)), false],
  ...(
    [
      ['projeto novo cliente novo prazo novo', true], // 4 different words
      ['projeto novo cliente novo projeto novo', false],
      ['projeto novo cliente prazo sim ok', true], // replies do not count as different words
      ['projeto novo cliente sim ok claro', false],
    ] as [string, boolean][]
  ).map(([t, e]): [string, Phrase, Phrase, boolean] => [t, others(0, 5, t), me(0, 5, t), e]),
  // 200 words in 100 s. The 8 words from number 100 on are said from 50 to 54 s.
  ['each word 0.8 s late', others(0, 100, words(0, 200)), me(50.8, 54.8, words(100, 8)), true],
  ['each word 0.81 s late', others(0, 100, words(0, 200)), me(50.81, 54.81, words(100, 8)), false],
  ['each word 0.3 s early', others(0, 100, words(0, 200)), me(49.7, 53.7, words(100, 8)), true],
  ['each word 0.31 s early', others(0, 100, words(0, 200)), me(49.69, 53.69, words(100, 8)), false],
  ['only the last word late', others(0, 4, words(0, 8)), me(0, 4.8, words(0, 8)), true],
  ['only the last word too late', others(0, 4, words(0, 8)), me(0, 4.95, words(0, 8)), false],
  // The time of a word is its middle, so slower or faster speech moves even the first word. Others says a word
  // each 0.5 s. At the end, or the start, of each word these would give the other answer.
  ['slower: the last word 0.79 s late', others(0, 4, words(0, 8)), me(0, 4.84, words(0, 8)), true],
  ['slower: the last word 0.825 s late', others(0, 4, words(0, 8)), me(0, 4.88, words(0, 8)), false],
  ['faster: the last word 0.295 s early', others(0, 4, words(0, 8)), me(0, 3.685, words(0, 8)), true],
  ['faster: the last word 0.309 s early', others(0, 4, words(0, 8)), me(0, 3.67, words(0, 8)), false],
  ['slower: the first word 0.29 s early', others(0, 10, words(0, 20)), me(4.68, 9.16, words(10, 8)), true],
  ['slower: the first word 0.31 s early', others(0, 10, words(0, 20)), me(4.66, 9.14, words(10, 8)), false],
  ['faster: the first word 0.79 s late', others(0, 10, words(0, 20)), me(5.82, 9.34, words(10, 8)), true],
  ['faster: the first word 0.81 s late', others(0, 10, words(0, 20)), me(5.84, 9.36, words(10, 8)), false],
  ['a key word 3 words before', others(0, 6, `not xx yy ${words(0, 9)}`), me(1.5, 6, words(0, 9)), true],
  ['a key word 2 words before', others(0, 5.5, `not yy ${words(0, 9)}`), me(1, 5.5, words(0, 9)), true],
  ['a key word 3 words after', others(0, 6, `${words(0, 9)} xx yy ten`), me(0, 4.5, words(0, 9)), true],
  ['a key word 2 words after', others(0, 5.5, `${words(0, 9)} yy ten`), me(0, 4.5, words(0, 9)), true],
  // Slow speech, 2 s a word.
  [
    'a key word 2 words before, in slow speech',
    others(0, 20, `xx not yy ${words(0, 7)}`),
    me(6, 20, words(0, 7)),
    true,
  ],
  ['200 words', others(0, 90, words(0, 200)), me(0, 90, words(0, 200)), true],
  ['201 words', others(0, 90, words(0, 201)), me(0, 90, words(0, 201)), false],
  ['1000 words to compare with', others(0, 1.375, words(0, 1000)), me(0.8, 1.075, words(582, 200)), true],
  // 1.1 s is now the time of 801 words, so one more place to compare with.
  [
    '1001 words to compare with',
    others(0, (1001 * 1.1) / 801, words(0, 1001)),
    me(0.8, 0.8 + (200 * 1.1) / 801, words(582, 200)),
    false,
  ],
])('threshold: %s', (_name, o, m, expected) => {
  expect(isMarked(o, m)).toBe(expected);
});

test('a word exactly 0.8 s late or 0.3 s early counts, whatever the fractions add up to', () => {
  for (let i = 0; i < 200; i++) {
    const from = i * 0.7;
    const o = others(from, from + 10, words(0, 20));
    expect(isMarked(o, me(from + 0.8, from + 10.8, words(0, 20)))).toBe(true);
    expect(isMarked(o, me(from - 0.3 < 0 ? from : from - 0.3, from + 9.7, words(0, 20)))).toBe(true);
  }
});

test('a misheard first word is not looked for further back, where it was really said', () => {
  const o = others(0, 3.75, `${near(0)} ${words(20, 2)} ${words(0, 12)}`);
  expect(isMarked(o, me(0.75, 3.75, `${near(0)} ${words(1, 11)}`))).toBe(false);
  expect(isMarked(o, me(0.75, 3.75, words(0, 12)))).toBe(true);
});

test('hostile repeated words stay cheap: the same few words all the time, different only at the end', () => {
  const again = (n: number): string => Array.from({ length: n }, (_, i) => 'abcd'[i % 4]).join(' ');
  const list = [
    others(0, 100, again(60_000)),
    ...Array.from({ length: 1000 }, (_, i) => me(i * 0.09, i * 0.09 + 0.33, `${again(199)} end`)),
  ];
  const before = performance.now();
  const out = markEchoedPhrases(list);
  expect(performance.now() - before).toBeLessThan(3000);
  expect(out).toHaveLength(list.length);
  expect(out.filter((x) => 'echo' in x)).toEqual([]);
});

test('two phrases of 30,000 words are not marked: they are not compared', () => {
  const list = [others(0, 10_000, words(0, 30_000)), me(0, 10_000, words(0, 30_000))];
  expect(marked(list)).toEqual([]);
});

test('an echo is found whichever of the overlapping Others phrases it repeats', () => {
  const a = others(0, 6, words(100, 12));
  const b = others(0.5, 6.5, words(0, 12));
  const c = others(1, 7, words(200, 12));
  const echo = me(0.8, 6.8, words(0, 12)); // of b
  for (const list of [
    [a, b, echo],
    [b, a, echo],
    [a, b, c, echo],
    [echo, c, b, a],
  ]) {
    expect(marked(list)).toEqual([echo]);
    expect(marked(list.filter((x) => x !== b))).toEqual([]);
  }
  // Both start while Me is being spoken.
  const early = me(10, 14.8, words(0, 8));
  const late = [others(10.1, 14.1, words(100, 8)), others(10.2, 14.2, words(0, 8))];
  expect(marked([early, ...late])).toEqual([early]);
  expect(marked([early, ...late.slice(0, 1)])).toEqual([]);
});

test('a mark that comes in is worked out again, not trusted, and the input is not changed', () => {
  const echo = me(10.2, 15.2, 'vamos fechar o relatorio do trimestre até sexta');
  const own = me(20, 22, 'outra coisa');
  const speaker = { ...said, speaker: 'Ana Souza', lang: 'pt' as const };
  const plain = [speaker, echo, own];
  const list = plain.map((x) => ({ ...x, echo: true as const }));
  const copy = structuredClone(list);
  expect(markEchoedPhrases(list)).toStrictEqual([speaker, { ...echo, echo: true }, own]);
  expect(list).toStrictEqual(copy);
  // Even a key without a value is taken off.
  const empty = plain.map((x) => ({ ...x, echo: undefined }) as Phrase);
  expect(markEchoedPhrases(empty)).toStrictEqual([speaker, { ...echo, echo: true }, own]);
  expect(markEchoedPhrases(markEchoedPhrases(plain))).toStrictEqual(markEchoedPhrases(plain));
  expect(marked([])).toEqual([]);
});

/** Random numbers from 0 to 1 that are the same on every run. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Phrases of both channels, some of Me copied from Others with small changes of time and words. */
function randomList(random: () => number): Phrase[] {
  const below = (n: number): number => Math.floor(random() * n);
  const pick = <T>(from: readonly T[]): T => from[below(from.length)] as T;
  const list: Phrase[] = [];
  const add = (phrase: Phrase) => {
    if (random() < 0.15) phrase.echo = true; // never to be trusted
    if (random() < 0.15) phrase.speaker = 'Ana Souza';
    list.splice(below(list.length + 1), 0, Object.freeze(phrase));
  };
  for (let n = below(4); n > 0; n--) {
    const start = random() * 8;
    const count = 4 + below(12);
    const heard = words(below(3) * 5, count).split(' ');
    const end = start + count * 0.4;
    add(others(start, end, heard.join(' ')));
    if (random() < 0.8) {
      const from = random() < 0.6 ? 0 : below(count);
      const own = heard.slice(from, random() < 0.6 ? count : from + below(count));
      if (random() < 0.15) own[below(own.length)] = pick(['sim', 'xx', word(3)]);
      const late = pick([-0.3, -0.31, 0, 0.2, 0.4, 0.6, 0.8, 0.81, random() * 2 - 0.5]);
      const at = start + from * 0.4 + late;
      const pace = pick([1, 1, 1, 0.95, 1.05, 1.3]);
      add(me(at, at + own.length * 0.4 * pace, own.join(' ')));
    }
    if (random() < 0.2) add(pick([me, others])(random() * 8, random() * 14, words(below(9), below(9))));
    if (random() < 0.05) {
      const bad = pick([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1]);
      add(pick([me(bad, end, heard.join(' ')), me(start, bad, heard.join(' ')), others(bad, bad, 'a')]));
    }
    if (random() < 0.05) list.push(pick(list)); // the same phrase twice
  }
  return Object.freeze(list) as Phrase[];
}

// 100,000 lists with ANOTACAI_SEEDS set, 10,000 otherwise.
const LISTS = sized(100_000, 10_000);
test(`${shown(LISTS)} random lists keep every phrase in order, marked exactly when the old code dropped it`, () => {
  const random = seeded(20);
  const wrong: { list: Phrase[]; why: string }[] = [];
  let echoes = 0;
  let longCandidates = 0;
  let withoutAny = 0;
  for (let n = 0; n < LISTS; n++) {
    const list = randomList(random);
    const left = new Set(dropEchoedPhrasesReference(list));
    const out = markEchoedPhrases(list);
    if (out.length !== list.length) wrong.push({ list, why: 'length' });
    let found = 0;
    list.forEach((before, i) => {
      const after = out[i];
      const isEcho = !left.has(before);
      if (isEcho) found++;
      else if (before.channel === 'me' && before.text.split(' ').length >= 6) longCandidates++;
      if (!after || 'echo' in after !== isEcho || after.echo !== (isEcho ? true : undefined)) {
        wrong.push({ list, why: `mark of ${i}` });
      }
      const keys = (x: Phrase | undefined): string[] => Object.keys(x ?? {}).filter((k) => k !== 'echo');
      const same = (k: string) => Object.is(before[k as keyof Phrase], after?.[k as keyof Phrase]);
      if (keys(before).join() !== keys(after).join() || !keys(before).every(same)) {
        wrong.push({ list, why: `phrase ${i}` });
      }
    });
    echoes += found;
    if (found === 0) withoutAny++;
  }
  expect(wrong.slice(0, 3)).toEqual([]);
  // The lists hold plenty of both.
  expect(echoes).toBeGreaterThan(LISTS * 0.2);
  expect(longCandidates).toBeGreaterThan(LISTS * 0.2);
  expect(withoutAny).toBeGreaterThan(LISTS * 0.2);
});

// Ruling S.
test.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1])(
  'a phrase that starts at %d stays after the last finite time before it, and the others keep their order',
  (bad) => {
    const list = [
      me(bad, 1, 'first'),
      me(5, 6, 'b'),
      me(bad, 1, 'after b'),
      others(bad, 1, 'after b too'),
      others(1, 2, 'a'),
      me(bad, 1, 'after a'),
      me(9, 10, 'c'),
    ];
    expect(mergeChannels(list).map((x) => x.text)).toEqual([
      'first',
      'a',
      'after a',
      'b',
      'after b',
      'after b too',
      'c',
    ]);
  },
);

test('an end that is not a number does not disturb the order', () => {
  const list = [me(3, Number.NaN, 'c'), me(1, Number.NaN, 'a'), others(3, 4, 'd'), me(2, 2.5, 'b')];
  expect(mergeChannels(list).map((x) => x.text)).toEqual(['a', 'b', 'd', 'c']);
});

test('phrases that start together have one order, whatever order they arrive in', () => {
  const [a, b, c] = [me(3, 4, 'a'), others(3, 5, 'b'), me(3, Number.NaN, 'c')];
  for (const list of [
    [a, b, c],
    [a, c, b],
    [b, a, c],
    [b, c, a],
    [c, a, b],
    [c, b, a],
  ]) {
    expect(mergeChannels(list).map((x) => x.text)).toEqual(['a', 'b', 'c']);
  }
});

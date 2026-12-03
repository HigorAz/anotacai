import { describe, expect, test } from 'vitest';
import {
  ENGLISH_FILLERS,
  isLeftOut,
  isOtherFiller,
  PORTUGUESE_FILLERS,
  withoutFillers,
} from '../../../../src/core/transcript/fillers.ts';
import type { Phrase } from '../../../../src/shared/types.ts';

describe('in a Portuguese meeting', () => {
  test.each([
    'Yeah.',
    'yeah',
    'YEAH!',
    'Yep.',
    'Yup',
    'Mm-hmm.',
    'Mm hmm.',
    'mhm',
    'Uh-huh.',
    'Hmm...',
    'Uh,',
    'So.',
    'So?',
    'Well.',
    'Huh?',
    'Yeah, yeah.',
    'Yeah. So.',
    'Mm. Well,',
    ' "Yeah." ',
  ])('%s is left out', (text) => {
    expect(isOtherFiller(text, 'pt')).toBe(true);
    expect(isLeftOut(text, 'pt')).toBe(true);
  });

  test.each([
    ['Sim.', 'a one-word answer'],
    ['Não.', 'a one-word answer'],
    ['É.', 'a one-word answer, though a single letter'],
    ['E.', 'how É may come out'],
    ['Isso.', 'a one-word answer'],
    ['Beleza.', 'a one-word answer'],
    ['Certo.', 'a one-word answer'],
    ['Tá bom.', 'Portuguese'],
    ['Né?', 'Portuguese'],
    ['Um.', 'the Portuguese "one"'],
    ['Um, uh.', '"um" is Portuguese'],
    ['Só.', 'written with an accent: Portuguese "only"'],
    ['Ok.', 'shared by both languages: kept'],
    ['Okay.', 'shared by both languages: kept'],
    ['Yes.', 'a real answer, kept'],
    ['No.', 'also Portuguese, and may be a "não": kept'],
    ['Right.', 'a real answer, kept'],
    ['Sure.', 'a real answer, kept'],
    ['Oh.', 'an interjection of both'],
    ['Ah.', 'an interjection of both'],
    ['Yeah, yeah, yeah.', 'three words'],
    ['Yeah, so well.', 'three words'],
    ['Yeah, 2.', 'a digit'],
    ['3', 'a digit'],
    ['Yeah, é.', 'a word of the main language'],
    ['So, vamos.', 'a word of the main language'],
    ['vamos começar a reunião', 'a sentence'],
  ])('%s stays (%s)', (text) => {
    expect(isOtherFiller(text, 'pt')).toBe(false);
    expect(isLeftOut(text, 'pt')).toBe(false);
  });
});

describe('in an English meeting', () => {
  test.each([
    'É.',
    'é',
    'Né?',
    'né.',
    'NÉ!',
    'Tá.',
    'Ta.',
    'É, né?',
    'Tá, tá.',
    'Aham.',
    'Uhum.',
    'Então.',
    'Entao...',
    'Tipo.',
    'Opa.',
    'Pô.',
  ])('%s is left out', (text) => {
    expect(isOtherFiller(text, 'en')).toBe(true);
    expect(isLeftOut(text, 'en')).toBe(true);
  });

  test.each([
    ['Yes.', 'a one-word answer'],
    ['Tá bom.', 'how "okay" is said in Portuguese: a real answer, as Ok is'],
    ['Pois é.', '"exactly" in Portuguese: a real answer'],
    ['Bom.', 'good'],
    ['No.', 'a one-word answer'],
    ['Right.', 'a one-word answer'],
    ['Yeah.', 'English'],
    ['So.', 'English'],
    ['Okay.', 'shared: kept'],
    ['Ok.', 'shared: kept'],
    ['Hmm.', 'a noise the English model writes'],
    ['Hum.', 'an English word'],
    ['Ha.', 'English laughter'],
    ['Sim.', 'a real Portuguese answer: kept'],
    ['Não.', 'a real Portuguese answer: kept'],
    ['Isso.', 'a real Portuguese answer: kept'],
    ['Beleza.', 'a real Portuguese answer: kept'],
    ['Tá, tá, tá.', 'three words'],
    ['É 10.', 'a digit'],
    ['Tá, okay.', 'a word that is not a Portuguese filler'],
    ['we can start now', 'a sentence'],
  ])('%s stays (%s)', (text) => {
    expect(isOtherFiller(text, 'en')).toBe(false);
    expect(isLeftOut(text, 'en')).toBe(false);
  });
});

test('empty, punctuation alone and single letters go with a main language, and É stays in Portuguese', () => {
  for (const main of ['pt', 'en'] as const) {
    for (const text of ['', '  ', '...', '?', '-', 'A.', 'o', 'I.', 'à']) {
      expect(isLeftOut(text, main), `${main} ${JSON.stringify(text)}`).toBe(true);
    }
    expect(isLeftOut('5', main)).toBe(false);
    expect(isLeftOut('Ok', main)).toBe(false);
  }
  expect(isLeftOut('É.', 'pt')).toBe(false);
  expect(isLeftOut('É.', 'en')).toBe(true);
});

test('Automático and no language leave out nothing', () => {
  for (const text of ['Yeah.', 'É.', 'Né?', 'Mm-hmm.', '', '...', 'A.']) {
    expect(isOtherFiller(text, 'auto')).toBe(false);
    expect(isLeftOut(text, 'auto')).toBe(false);
    expect(isLeftOut(text, undefined)).toBe(false);
  }
});

test('no word of one list is a real one-word answer the other keeps, and the lists share none', () => {
  const answers = ['ok', 'okay', 'yes', 'no', 'right', 'sure', 'sim', 'nao', 'isso', 'um', 'oh', 'ah', 'hmm'];
  for (const word of answers) {
    expect(ENGLISH_FILLERS.has(word) && PORTUGUESE_FILLERS.has(word), word).toBe(false);
  }
  for (const word of ['ok', 'okay', 'yes', 'no', 'um', 'oh', 'ah'])
    expect(ENGLISH_FILLERS.has(word)).toBe(false);
  for (const word of ['sim', 'nao', 'isso', 'hmm', 'hum', 'ha'])
    expect(PORTUGUESE_FILLERS.has(word)).toBe(false);
  expect([...ENGLISH_FILLERS].filter((w) => PORTUGUESE_FILLERS.has(w))).toEqual([]);
});

const at = (start: number, text: string, channel: Phrase['channel'] = 'others'): Phrase => ({
  channel,
  start,
  end: start + 1,
  text,
});

test('each phrase is judged by the language in force at its start', () => {
  const phrases = [at(1, 'Yeah.'), at(2, 'Né?'), at(30, 'Yeah.'), at(31, 'Né?'), at(60, 'Yeah.')];
  const timeline = {
    language: 'pt',
    languageChanges: [
      { atSec: 30, language: 'en' },
      { atSec: 50, language: 'auto' },
    ],
  };
  const { kept, left } = withoutFillers(phrases, timeline);
  expect(kept.map((p) => `${p.start} ${p.text}`)).toEqual(['2 Né?', '30 Yeah.', '60 Yeah.']);
  expect(left).toBe(2);
  expect(withoutFillers(phrases, undefined)).toEqual({ kept: phrases, left: 0 });
  expect(withoutFillers(phrases, {}).left).toBe(0); // a session of an older version
  // A phrase with no usable start: the language it started with.
  expect(withoutFillers([{ ...at(0, 'Yeah.'), start: Number.NaN }], timeline).left).toBe(1);
});

// A made-up Portuguese meeting of 60 lines: 10 English fillers among real talk and real short answers.
const MEETING: [Phrase['channel'], string][] = [
  ['me', 'Bom dia, pessoal, vamos começar.'],
  ['others', 'Bom dia.'],
  ['others', 'Yeah.'], // filler
  ['me', 'A pauta de hoje tem três pontos.'],
  ['others', 'Ok.'],
  ['me', 'Primeiro, o cronograma da entrega.'],
  ['others', 'Mm-hmm.'], // filler
  ['others', 'A entrega ficou para sexta?'],
  ['me', 'Sim.'],
  ['others', 'Certo.'],
  ['me', 'O time de dados ainda precisa revisar.'],
  ['others', 'So.'], // filler
  ['others', 'Quem revisa a parte do relatório?'],
  ['me', 'Eu.'],
  ['others', 'É.'],
  ['me', 'Mas preciso do acesso ao painel.'],
  ['others', 'Yeah, yeah.'], // filler
  ['others', 'Eu peço o acesso hoje.'],
  ['me', 'Beleza.'],
  ['others', 'Não.'],
  ['others', 'Espera, o acesso já foi liberado ontem.'],
  ['me', 'Isso.'],
  ['me', 'Então segundo ponto, o orçamento.'],
  ['others', 'Uh-huh.'], // filler
  ['others', 'O orçamento fechou em 40 mil.'],
  ['me', 'Só?'],
  ['others', 'Só.'],
  ['me', 'Tá bom.'],
  ['others', 'Hmm.'], // filler
  ['me', 'Dá para cortar alguma coisa?'],
  ['others', 'Talvez a viagem.'],
  ['me', 'Um.'],
  ['others', 'Um o quê?'],
  ['me', 'Um ponto a mais na pauta, desculpa.'],
  ['others', 'Well.'], // filler
  ['others', 'Pode falar.'],
  ['me', 'A viagem pode ser em março.'],
  ['others', 'Okay.'],
  ['me', 'No.'],
  ['me', 'Quer dizer, não, em abril.'],
  ['others', 'Yep.'], // filler
  ['others', 'Abril funciona.'],
  ['me', 'Terceiro ponto, a contratação.'],
  ['others', 'Yes.'],
  ['others', 'Duas vagas abertas.'],
  ['me', 'Né?'],
  ['others', 'Isso, duas.'],
  ['me', 'Huh?'], // filler
  ['me', 'Achei que era uma só.'],
  ['others', 'Eram três, uma fechou.'],
  ['me', 'Ah.'],
  ['me', 'Entendi.'],
  ['others', 'Mais alguma coisa?'],
  ['me', 'Não, era isso.'],
  ['others', 'Uh.'], // filler
  ['others', 'Obrigado a todos.'],
  ['me', 'Valeu.'],
  ['others', 'Tchau.'],
  ['me', 'Tchau, até semana que vem.'],
  ['others', 'Yeah, yeah, yeah.'], // three words: kept
];
const FILLERS = MEETING.filter(([, text]) =>
  ['Yeah.', 'Mm-hmm.', 'So.', 'Yeah, yeah.', 'Uh-huh.', 'Hmm.', 'Well.', 'Yep.', 'Huh?', 'Uh.'].includes(
    text,
  ),
);
const SHORT_ANSWERS = [
  'Ok.',
  'Sim.',
  'Certo.',
  'Eu.',
  'É.',
  'Beleza.',
  'Não.',
  'Isso.',
  'Só?',
  'Só.',
  'Tá bom.',
  'Um.',
  'Okay.',
  'No.',
  'Yes.',
  'Né?',
  'Ah.',
  'Valeu.',
  'Tchau.',
];

test('the made-up Portuguese meeting: the 10 English fillers go, every real answer stays', () => {
  expect(MEETING).toHaveLength(60);
  expect(FILLERS).toHaveLength(10);
  const phrases = MEETING.map(([channel, text], i) => at(i * 5, text, channel));
  const { kept, left } = withoutFillers(phrases, { language: 'pt' });
  expect(left).toBe(10);
  expect(kept).toHaveLength(50);
  const keptTexts = kept.map((p) => p.text);
  for (const answer of SHORT_ANSWERS) expect(keptTexts, answer).toContain(answer);
  expect(keptTexts).toContain('Yeah, yeah, yeah.');
  for (const [, text] of FILLERS) expect(keptTexts).not.toContain(text);
  // The same meeting under Automático keeps all 60, and under English it loses only its Portuguese fillers.
  expect(withoutFillers(phrases, { language: 'auto' }).left).toBe(0);
  const english = withoutFillers(phrases, { language: 'en' });
  expect(phrases.filter((p) => !english.kept.includes(p)).map((p) => p.text)).toEqual(['É.', 'Né?']);
});

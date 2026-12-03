import { expect, test } from 'vitest';
import { stem } from '../../../../src/core/search/stem.ts';
import { askedOf, matches, wordsOf } from '../../../../src/mcp/words.ts';

// Words go through wordsOf first, as in the search: lower case, no accents.
const stemOf = (word: string): string => stem(wordsOf(word)[0] ?? '');
/** Whether the forms all have one stem. */
const together = (...forms: string[]): void => {
  expect([forms, new Set(forms.map(stemOf)).size]).toEqual([forms, 1]);
};
const apart = (one: string, other: string): void => {
  expect([one, other, stemOf(one) === stemOf(other)]).toEqual([one, other, false]);
};

test('Portuguese plurals meet their singular, accents or none', () => {
  together('decisão', 'decisões', 'decisao', 'DECISÕES');
  together('alemão', 'alemães');
  together('irmão', 'irmãos');
  together('final', 'finais');
  together('papel', 'papéis');
  together('lençol', 'lençóis');
  together('mensagem', 'mensagens');
  together('item', 'itens');
  together('ordem', 'ordens');
  together('homem', 'homens');
  together('valor', 'valores');
  together('mulher', 'mulheres');
  together('vez', 'vezes');
  together('contrato', 'contratos');
  together('reunião', 'reuniões');
  together('cliente', 'clientes');
});

/** Whether a query of the first word finds each of the others, as the search does. */
const finds = (query: string, ...words: string[]): void => {
  const [asked] = askedOf(query);
  for (const word of words) {
    const folded = wordsOf(word)[0] ?? '';
    expect([query, word, asked !== undefined && matches(asked, folded)]).toEqual([query, word, true]);
  }
};
const missesIn = (query: string, ...words: string[]): void => {
  const [asked] = askedOf(query);
  for (const word of words) {
    const folded = wordsOf(word)[0] ?? '';
    expect([query, word, asked !== undefined && matches(asked, folded)]).toEqual([query, word, false]);
  }
};

test('Portuguese verb forms meet: the finite ones together, and they find the participle and the gerund', () => {
  together('aprovar', 'aprovou', 'aprovamos', 'aprovaram', 'aprovei', 'aprovavam');
  together('aprovado', 'aprovada', 'aprovados', 'aprovadas');
  finds('aprovar', 'aprovado', 'aprovada', 'aprovados', 'aprovando');
  finds('aprovou', 'aprovado', 'aprovando');
  together('decidir', 'decidiu', 'decidimos', 'decidiram');
  finds('decidir', 'decidindo', 'decidido', 'decidida');
  together('resolveu', 'resolvemos', 'resolveram');
  finds('resolveu', 'resolvendo', 'resolvido');
  together('arquivar', 'arquivou');
  finds('arquivar', 'arquivado', 'arquivando');
  together('enviar', 'enviou');
  finds('enviar', 'enviado', 'enviando');
});

test('a participle or a gerund finds only its own kind: nouns and names that look like them do not flood', () => {
  // estado (state) is no form of estou or estamos, partido (party) none of partiu, Armando none of armar.
  missesIn('estado', 'estou', 'estamos', 'estar', 'estando');
  finds('estado', 'estados', 'estada');
  finds('estar', 'estado', 'estando');
  missesIn('partido', 'partiu', 'partir', 'partimos');
  missesIn('Armando', 'armar', 'armou', 'armado');
  missesIn('Rolando', 'rolou', 'rolar');
  missesIn('Aparecida', 'apareceu');
  missesIn('Furtado', 'furtar', 'furtou');
  missesIn('tornado', 'tornar', 'tornou');
  missesIn('mandado', 'mandou', 'mandaram', 'mandando');
  finds('mandar', 'mandado', 'mandando');
  finds('mandado', 'mandada', 'mandados');
});

test('the short verbs of every meeting meet in all their forms: infinitive, participle, gerund and the past', () => {
  // The infinitive, he did, I did, they did, we do or did meet; each of them finds the participle and the gerund.
  for (const [verb, did] of [
    ['mandar', 'mandei'],
    ['falar', 'falei'],
    ['pagar', 'paguei'],
    ['chegar', 'cheguei'],
    ['ficar', 'fiquei'],
    ['levar', 'levei'],
    ['deixar', 'deixei'],
    ['passar', 'passei'],
    ['marcar', 'marquei'],
    ['fechar', 'fechei'],
  ] as const) {
    const root = verb.slice(0, -2);
    const finite = [verb, `${root}ou`, did, `${root}aram`, `${root}amos`];
    together(...finite);
    together(`${root}ado`, `${root}ada`, `${root}ados`);
    for (const query of finite) finds(query, `${root}ado`, `${root}ada`, `${root}ados`, `${root}ando`);
  }
});

test('English plurals and verb forms meet', () => {
  together('company', 'companies');
  together('box', 'boxes');
  together('branch', 'branches');
  together('push', 'pushes');
  together('plan', 'plans', 'planned', 'planning');
  together('feature', 'features');
  together('case', 'cases');
  together('decided', 'deciding');
  together('review', 'reviews', 'reviewed', 'reviewing');
  together('launch', 'launches', 'launched', 'launching');
  together('change', 'changes');
  together('changed', 'changing');
  together('discuss', 'discussed', 'discussing');
  together('meeting', 'meetings');
});

test('unrelated words stay apart: no gender, no final vowel, no stem under four letters', () => {
  apart('casa', 'caso');
  apart('casas', 'casos');
  apart('porta', 'porto');
  apart('conta', 'conto');
  apart('home', 'homem');
  apart('care', 'car');
  apart('news', 'new');
  apart('customer', 'custom');
  apart('evening', 'even');
  apart('planet', 'plan');
  apart('united', 'unit');
  apart('partido', 'part');
  apart('sentido', 'sent');
  apart('mais', 'mal');
  apart('class', 'clas');
  apart('status', 'statu');
  apart('analysis', 'analysi');
  // English words with a Portuguese ending, and Portuguese words of other meanings.
  apart('cellar', 'cells');
  apart('pillar', 'pills');
  apart('dollars', 'dolls');
  apart('collar', 'coll');
  apart('tornados', 'torn');
  apart('commando', 'comms');
  apart('comprido', 'comprar');
  apart('calçada', 'calcar');
  apart('obrigado', 'obrigar');
  apart('cores', 'core');
  apart('colorado', 'color');
  apart('chapeu', 'chaps');
  apart('salada', 'sal');
  apart('parada', 'par');
  // A verb's forms meet only other forms of a verb of their kind.
  apart('comprido', 'comprou');
  apart('partido', 'parts');
});

test('what is not a plain word of a to z, or is short, is left as it is', () => {
  for (const word of ['abc', 'is', 'ok', 'r2d2', '会议', 'x1s', 'naïve'.normalize('NFC')]) {
    expect(stem(word)).toBe(word);
  }
});

test('a query word matches the forms of a word, and not the forms of others', () => {
  const said = wordsOf('As decisões foram aprovadas pelos fornecedores; the companies planned two launches');
  const hits = (asked: string): string[] => {
    const [one] = askedOf(asked);
    return one === undefined ? [] : said.filter((w) => matches(one, w));
  };
  expect(hits('decisão')).toEqual(['decisoes']);
  expect(hits('aprovado')).toEqual(['aprovadas']);
  expect(hits('fornecedor')).toEqual(['fornecedores']);
  expect(hits('company')).toEqual(['companies']);
  expect(hits('planning')).toEqual(['planned']);
  expect(hits('launch')).toEqual(['launches']);
  // As before: the beginning of a word finds it.
  expect(hits('decis')).toEqual(['decisoes']);
  for (const asked of ['caso', 'pelo', 'plane', 'planet', 'thirds', 'foi', 'companhia']) {
    expect([asked, hits(asked)]).toEqual([asked, asked === 'pelo' ? ['pelos'] : []]);
  }
});

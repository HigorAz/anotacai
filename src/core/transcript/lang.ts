import type { Phrase } from '../../shared/types.ts';

type Lang = 'pt' | 'en';

// Common words of one language only. Words that are also common in the other ("a", "as", "do", "no", "me", "for",
// "time", "come", "use") are left out.
const PT = new Set(
  `o os um uma uns umas da das dos na nas nos em ao aos à às pelo pela pelos pelas num numa e é que se com sem
   por para pra pro eu você vocês voce voces ele ela eles elas nós gente meu minha meus minhas seu sua seus suas
   nosso nossa nossos nossas dele dela deles delas isso isto aquilo esse essa esses essas este esta estes estas
   aquele aquela aqueles aquelas não nao sim já ja também tambem só mais mas muito muita muitos muitas bem bom boa
   tudo todo toda todos todas nada algo alguém ninguém cada outro outra outros outras mesmo mesma
   quando onde como quem qual quais quanto quantos porque porquê pois então entao até ate ainda agora hoje ontem
   amanhã amanha depois antes aqui aí ali lá cá sobre entre desde durante contra
   ser sou somos são era eram foi foram está estou estão estamos estava tá tô tava ter tem tenho temos têm tinha
   vai vou vamos vão ir fica ficou ficar faz fazer fiz fez feito pode posso podem podemos consegue consigo
   preciso precisa precisamos quer quero queria acho acha sei sabe deve deixa deixar dá dar dou deu manda mandar mando
   ver vejo vem veio dia semana mês ano reunião favor obrigado obrigada né cara pessoal tipo ficaria seria
   falar fala disse dizer temos haver há houve dois duas três quatro cinco segunda terça quarta quinta sexta`.split(
    /\s+/,
  ),
);
const EN = new Set(
  `the an and of to in on at by from with without into is are was were be been being am have has had does did
   will would can could should shall might must not i you he she it we they him us them my your his her its our
   their this that these those there here what which who whom whose when where why how if or but so because
   than then also just only very much many more most some any all each every other another about after before
   over under again still already yet now today tomorrow yesterday next last week month year let let's please
   thanks thank yes yeah well good need needs want wants think know get got go going make makes made see say says
   said send take give tell ask like up out off down back
   i'm i've i'll i'd it's that's there's what's we're we've we'll you're you'll they're don't doesn't didn't
   isn't aren't wasn't can't couldn't won't wouldn't shouldn't haven't hasn't one two three four five six
   monday tuesday wednesday thursday friday`.split(/\s+/),
);

const PT_LETTERS = /[ãõçáâêôàéíóú]/u;
const PT_ENDING = /(?:nh[oa]s?|lh[oa]s?|mente|ando|endo|indo|agem|dade)$/u;
const EN_ENDING = /(?:tion|tions|ght|ould|ing|ness|th)$/u;
const ADDRESS = /@|:\/\/|[\p{L}\p{N}_]\.[\p{L}\p{N}_]/u;
const WORD = /[\p{L}\p{N}]+(?:['-][\p{L}\p{N}]+)*/gu;

/** Only this much of a text is looked at: more would not change the answer, and no text can make it slow. */
const MAX_CHARS = 20_000;
/** The winner needs this score, and this many times the score of the other language. */
const MIN_SCORE = 1;
const MIN_RATIO = 1.5;

const wordsOf = (text: string): string[] => text.normalize('NFC').replace(/’/g, "'").match(WORD) ?? [];

/**
 * Portuguese, English, or undefined when there are under 3 words or the evidence is weak or balanced. A stop
 * word scores 1, letters and endings typical of one language score less. Capitalized words score only as stop
 * words, so names and products (João, São Paulo, Salesforce) do not decide the language, and words in all
 * capitals (OS, BI) do not score at all unless everything is in capitals.
 */
export function detectLang(text: string): Lang | undefined {
  const spoken = text
    .slice(0, MAX_CHARS)
    .split(/\s+/)
    .filter((part) => !ADDRESS.test(part));
  const words = wordsOf(spoken.join(' '));
  if (words.length < 3) return undefined;
  const shouting = words.every((w) => w === w.toUpperCase());
  let pt = 0;
  let en = 0;
  for (const word of words) {
    const lower = word.toLowerCase();
    if (!shouting && word.length > 1 && word === word.toUpperCase()) continue;
    if (PT.has(lower)) pt += 1;
    else if (EN.has(lower) && !(word === 'i')) en += 1;
    else if (shouting || word === lower) {
      if (PT_LETTERS.test(lower)) pt += 1;
      else if (PT_ENDING.test(lower)) pt += 0.5;
      else if (EN_ENDING.test(lower)) en += 0.4; // weak: "marketing" and "meeting" are used in Portuguese too
    }
  }
  if (pt >= MIN_SCORE && pt >= en * MIN_RATIO) return 'pt';
  if (en >= MIN_SCORE && en >= pt * MIN_RATIO) return 'en';
  return undefined;
}

/** A language below this share of the words is a stray phrase or a wrong guess, not a meeting language. */
const MIN_SHARE = 0.05;

/** The languages of a meeting, most spoken first, by number of words. */
export function dominantLanguages(phrases: Phrase[]): string[] {
  const counts = new Map<Lang, number>();
  for (const phrase of phrases) {
    const lang = phrase.lang ?? detectLang(phrase.text);
    if (lang) counts.set(lang, (counts.get(lang) ?? 0) + wordsOf(phrase.text).length);
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  return [...counts]
    .filter(([, n]) => n > 0 && n / total >= MIN_SHARE)
    .sort((a, b) => b[1] - a[1])
    .map(([lang]) => lang);
}

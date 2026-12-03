// A light stemmer for Portuguese and English words, as search compares them. It is used beside the word itself,
// never instead of it: a note is found by the word as it is written, by its beginning, and also by this stem. So a
// stem that is not quite right costs a miss, never a find that was there before.
//
// What it folds, on a word that fold() already made lower case and without accents:
// - plurals: decisoes, decisaes and decisaos to decisao; finais to final, papeis to papel, lencois to lencol;
//   viagens, itens, ordens, homens, jovens to viagem, item, ordem, homem, jovem; companies to company; boxes,
//   branches, pushes, vezes to box, branch, push, vez; cases to case (and so meses to mese); valores and features
//   to valor and featur (and feature to featur, so the two meet), but a short word in -res is left as it is
//   (cores is not core); any other final s, but not after s, u or i (class, status, analysis).
// - verb forms of Portuguese, with at least three letters before the ending, all forms of a verb alike: of -ar
//   verbs the infinitive, participle (-ado, -ada), gerund (-ando), and -ou, -ei, -aram, -amos, -avam (mandar,
//   mandado, mandando, mandou, mandei, mandaram, mandamos to one stem; paguei, cheguei, fiquei, marquei with the
//   spelling of their verb); of -er and -ir verbs -ido, -ida, -endo, -indo, -eu, -iu, -eram, -iram, -emos, -imos and
//   the infinitive in -ir. Not -er, which is how many English nouns end (customer, number). A verb's stem carries
//   a mark of its kind (`~a` or `~i`), which no word of a text has: so it never equals a plain word, English or
//   not (cellar is not cells, dollars not dolls, tornados not torn, commando not comms, colorado not color, chapeu
//   not chaps, salada not sal, comprido not comprar). A noun or a name that looks like a verb form gets the mark
//   all the same (estado, partido, Armando, Aparecida), so the participle and the gerund have a class of their own
//   after it (`p`, `g`): a query in such a form finds only that class (estado finds estados and estada, not estou;
//   Armando not armar), while a query in the infinitive or a finite form finds all forms of its verb (estar finds
//   estado; mandou finds mandado and mandando). Obrigado and calçada are left as they are (not obrigar, not calcar).
// - verb forms of English: -ed and -ing, with five letters before them, and a doubled last letter made single
//   (planned, planning to plan).
// What it never does: take a final a, o or e that is not a plural (casa and caso stay apart, home and homem too),
// or leave a plural stem shorter than four letters (news stays news, not new). A word with any letter outside a
// to z, or of fewer than four letters, is left as it is.

const PLAIN = /^[a-z]+$/;
/** Words that look like a form of a verb and are a word of their own. */
const KEEP = /^(?:obrigad|calcad)[ao]s?$/;

/** Ending, what takes its place, and the fewest letters that must be left before what takes its place. */
type Rule = readonly [ending: string, instead: string, least: number];

// The first one that fits is used. Longer endings come before the shorter ones they end with.
const PLURALS: readonly Rule[] = [
  ['oes', 'ao', 3],
  ['aes', 'ao', 3],
  ['aos', 'ao', 2],
  ['ais', 'al', 3],
  ['eis', 'el', 3],
  ['ois', 'ol', 3],
  ['gens', 'gem', 3],
  ['tens', 'tem', 1],
  ['dens', 'dem', 2],
  ['mens', 'mem', 2],
  ['vens', 'vem', 2],
  ['ies', 'y', 3],
  ['shes', 'sh', 2],
  ['ches', 'ch', 3],
  ['xes', 'x', 2],
  ['zes', 'z', 2],
];

/** The marks of a Portuguese verb's stem: no word of a text has them. */
const AR = '~a';
const ER = '~i';
/**
 * The forms that are also nouns and names (estado, partido, Armando) have a class of their own after the mark: `p`
 * for the participle, `g` for the gerund. A query in such a form finds only that class; a query in the infinitive
 * or a finite form finds all of its verb (widens).
 */
const PART = 'p';
const GER = 'g';
/** Letters before the ending of every form of a Portuguese verb (fal-, pag-, fic-, lev-). */
const VERB = 3;

/** Verb forms that end in s, and so come before the plurals. */
const PERSONS: readonly Rule[] = [
  ['amos', AR, VERB],
  ['emos', ER, VERB],
  ['imos', ER, VERB],
];

const PORTUGUESE: readonly Rule[] = [
  ['guei', `g${AR}`, VERB - 1],
  ['quei', `c${AR}`, VERB - 1],
  ['aram', AR, VERB],
  ['avam', AR, VERB],
  ['eram', ER, VERB],
  ['iram', ER, VERB],
  ['ando', AR + GER, VERB],
  ['endo', ER + GER, VERB],
  ['indo', ER + GER, VERB],
  ['ado', AR + PART, VERB],
  ['ada', AR + PART, VERB],
  ['ido', ER + PART, VERB],
  ['ida', ER + PART, VERB],
  ['ou', AR, VERB],
  ['ei', AR, VERB],
  ['eu', ER, VERB],
  ['iu', ER, VERB],
  ['ar', AR, VERB],
  ['ir', ER, VERB],
];

const ENGLISH: readonly Rule[] = [
  ['ing', '', 5],
  ['ed', '', 5],
];

function apply(word: string, rules: readonly Rule[]): string | undefined {
  for (const [ending, instead, least] of rules) {
    if (word.endsWith(ending) && word.length - ending.length >= least) {
      return word.slice(0, word.length - ending.length) + instead;
    }
  }
  return undefined;
}

/** Two of the same consonant at the end, as English doubles it before -ed and -ing. Not ll, ss and zz. */
const DOUBLED = /([b-df-hj-km-np-rtv-xz])\1$/;

function plural(word: string): string {
  const replaced = apply(word, PLURALS);
  if (replaced !== undefined) return replaced;
  // valores to valor, features to featur; short ones stay (cores is not core).
  if (word.endsWith('res')) return word.length - 2 >= 5 ? word.slice(0, -2) : word;
  if (word.endsWith('s') && !/[sui]s$/.test(word) && word.length - 1 >= 4) return word.slice(0, -1);
  return word;
}

/** The stem of one folded word. The word itself when nothing fits. */
export function stem(word: string): string {
  if (word.length < 4 || !PLAIN.test(word) || KEEP.test(word)) return word;
  const person = apply(word, PERSONS);
  if (person !== undefined) return person;
  let w = plural(word);
  // feature to featur, as features is.
  if (w === word && w.endsWith('re') && w.length - 1 >= 5) return w.slice(0, -1);
  const english = apply(w, ENGLISH);
  if (english !== undefined) return DOUBLED.test(english) ? english.slice(0, -1) : english;
  w = apply(w, PORTUGUESE) ?? w;
  return w;
}

/**
 * Whether a stem also finds the stems that start with it: one of the infinitive or a finite form of a Portuguese
 * verb (mandar, mandou) finds its participle and gerund too (mandado, mandando). A participle or a gerund finds only
 * its own class, so that estado does not find estou, nor Armando armar.
 */
export const widens = (stem: string): boolean => stem.endsWith(AR) || stem.endsWith(ER);

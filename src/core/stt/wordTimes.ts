import { validWords } from './protocol.ts';

// When each word of a phrase begins. A recognizer that can tells the pieces of words it heard (tokens) and when
// each began; a piece that begins with a space begins a word (the models of the Parakeet family write it as a
// plain space, others as U+2581). Kept with the phrase, so its text can later be cut where the voice changes or
// where a sentence ends (transcript/cut.ts).

const MARK = /\u2581/g;

/**
 * The start of each word of `text` (the phrase's text as the engine cleaned it: one space between words, none
 * around), in seconds from the start of the phrase, to the thousandth. Undefined unless the tokens say exactly
 * that text and the times fit a phrase of `seconds` (protocol.ts validWords): a text that was cut short, a
 * model that tells no times, or times that make no sense leave the phrase without them.
 */
export function wordStarts(
  text: string,
  tokens: readonly string[] | undefined,
  times: readonly number[] | undefined,
  seconds: number,
): number[] | undefined {
  if (!tokens || !times || tokens.length === 0 || tokens.length !== times.length) return undefined;
  const pieces = tokens.map((token) => String(token).replace(MARK, ' '));
  if (pieces.join('').replace(/\s+/g, ' ').trim() !== text) return undefined;
  const words: number[] = [];
  let open = false; // a word is being said: the next piece goes on with it unless it begins with a space
  pieces.forEach((piece, i) => {
    if (piece === '') return; // says nothing: the word that is open goes on
    if (piece.trim() === '') {
      open = false;
      return;
    }
    if (!open || /^\s/.test(piece)) words.push(Math.round((times[i] as number) * 1000) / 1000);
    open = !/\s$/.test(piece);
  });
  return validWords(text, words, seconds) ? words : undefined;
}

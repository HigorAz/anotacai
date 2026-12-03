import { giveWay } from '../core/giveWay.ts';
import { transcriptChunks } from '../core/meetingFile/transcriptChunks.ts';
import { stem } from '../core/search/stem.ts';
import { excerptAround } from './text.ts';
import { askedOf, matches, wordsOf } from './words.ts';

/** Characters of what is said in a transcript that are looked at, for the search and for what it shows: some ten hours of talk. */
export const MAX_SAID = 600_000;
/** Chunks that are looked at before other work has its turn and the time is looked at. */
const CHUNKS_PER_TURN = 200;
const TOKEN = /[\p{L}\p{N}\p{M}]+/gu;

/**
 * The stretches of talk with words of a query, as lines with their time, and how many there are. `whole` is false
 * when there was no time to look at all of the transcript: then there may be more.
 */
export type Said = { lines: string[]; count: number; whole: boolean };

/**
 * The chunks of a transcript (core/meetingFile/transcriptChunks.ts) with the most words of the query, at most
 * `max`, in the order of the meeting, each as `[time] speaker: what was said`, of at most `width` characters: the
 * words around the first word that was asked for when the chunk is longer (excerptAround, as a quoted phrase is
 * shown). At most MAX_SAID characters are looked at, and the time is looked at between steps.
 */
export async function saidWith(
  transcript: string,
  query: string,
  max: number,
  width: number,
  inTime: () => boolean = () => true,
): Promise<Said> {
  const asked = askedOf(query);
  const found: { at: number; words: number; line: string }[] = [];
  let at = 0;
  let whole = true;
  for (const chunk of transcriptChunks(transcript, MAX_SAID)) {
    if (++at % CHUNKS_PER_TURN === 0) {
      await giveWay();
      if (!inTime()) {
        whole = false;
        break;
      }
    }
    const seen = new Set<string>();
    let first: number | undefined;
    for (const token of chunk.said.matchAll(TOKEN)) {
      for (const word of wordsOf(token[0])) {
        const own = stem(word);
        for (const one of asked) {
          if (!matches(one, word, own)) continue;
          seen.add(one.word);
          // In a script without spaces a run of characters is one token: the place is where the word is in it.
          first ??= token.index + Math.max(0, token[0].indexOf(word));
        }
      }
    }
    if (first === undefined) continue;
    const head = `[${chunk.time}] ${chunk.speaker}: `;
    const line = excerptAround(head + chunk.said, head.length, first / Math.max(1, chunk.said.length), width);
    found.push({ at, words: seen.size, line });
  }
  const best = found
    .toSorted((a, b) => b.words - a.words || a.at - b.at)
    .slice(0, max)
    .sort((a, b) => a.at - b.at);
  return { lines: best.map(({ line }) => line), count: found.length, whole };
}

import type { Turn } from './speakers.ts';

// The voices of the other side while a recording runs. The split after the meeting (stt/voices.ts) hears all of
// the audio at once and takes minutes; this one works as the phrases come. The speech process makes a voice print
// of each piece of a phrase (a few seconds), and here each print is put with the voice it is most like, or opens
// a new one. What it finds is shown at once and is not the last word: the split after the meeting writes the
// file again (transcript/speakerFlow.ts).
//
// Measured on 2026-11-28/30 with the CAM++ model the app installs: two pieces of one voice
// are 0.45 to 0.67 alike (tenth to ninetieth in a hundred), two of different voices -0.02 to 0.16. At 0.35 to
// 0.45 four meetings with 2, 3, 4 and 6 known speakers had the right speaker 98.8% of the time or more; at 0.30
// two of four speakers became one.

export const LIVE = {
  /** Two prints at least this alike (the cosine of their angle) are one voice. */
  same: 0.4,
  /**
   * Only a piece at least this long opens a voice or moves what a voice sounds like: a shorter print says little.
   * But for the first piece of a recording, which opens the first voice whatever its length: if its print is a
   * poor one, the speaker's next long piece opens a voice of its own and the first stays one nobody is shown as.
   */
  newVoiceSec: 2,
  /** A voice is shown once it was heard for this long in all; before, its words go with the voice beside them. */
  shownSec: 5,
  /** Turns of one voice this close together are one turn. */
  joinSec: 0.5,
  /** The most voices one recording opens; what is like none of them then goes with the one it is most like. */
  most: 20,
} as const;

/** A piece of the audio of the other side with its voice print. Times in seconds of that audio. */
export type Piece = { start: number; end: number; print: readonly number[] };
/** A piece and the voice it was taken for: 1, 2, ... in the order they were first heard. */
export type LiveTurn = { start: number; end: number; voice: number };

/** The print at length one, or undefined when it is none: no numbers, one that is no number, nothing but zeros. */
function unit(print: readonly number[]): number[] | undefined {
  if (!Array.isArray(print) || print.length === 0) return undefined;
  let sum = 0;
  for (const x of print) {
    if (typeof x !== 'number' || !Number.isFinite(x)) return undefined;
    sum += x * x;
  }
  const length = Math.sqrt(sum);
  return length > 0 && Number.isFinite(length) ? print.map((x) => x / length) : undefined;
}

/** The voices of one recording. Kept in memory only: a print is voice data and never goes to disk from here. */
export class LiveVoices {
  /** For each voice, its prints added up: what it sounds like is the direction of the sum. */
  readonly #centres: number[][] = [];
  /** For each voice, how long it was heard in all, in seconds. */
  readonly #seconds: number[] = [];

  /** How many voices were opened. */
  get count(): number {
    return this.#centres.length;
  }

  /**
   * What each voice sounds like (a print of length one, a copy) and how long it was heard, for voice memory to
   * know a voice by (transcript/speakerFlow.ts). For use in memory only: this is voice data, never written.
   */
  heardVoices(): { voice: number; seconds: number; print: number[] }[] {
    return this.#centres.map((centre, i) => {
      const length = Math.hypot(...centre) || 1;
      return { voice: i + 1, seconds: this.#seconds[i] ?? 0, print: centre.map((x) => x / length) };
    });
  }

  /** The voice of each piece, in the order given. A piece whose print is none is passed over. */
  add(pieces: readonly Piece[]): LiveTurn[] {
    const turns: LiveTurn[] = [];
    for (const piece of pieces) {
      const voice = this.#hear(piece);
      if (voice === undefined) continue;
      this.#seconds[voice - 1] = (this.#seconds[voice - 1] ?? 0) + piece.end - piece.start;
      turns.push({ start: piece.start, end: piece.end, voice });
    }
    return turns;
  }

  #hear(piece: Piece): number | undefined {
    const print = unit(piece.print);
    const first = this.#centres[0];
    if (!print || (first !== undefined && first.length !== print.length)) return undefined;
    if (!(piece.end > piece.start)) return undefined;
    const long = piece.end - piece.start >= LIVE.newVoiceSec;
    let best = -1;
    let most = Number.NEGATIVE_INFINITY;
    this.#centres.forEach((centre, i) => {
      let dot = 0;
      let sum = 0;
      for (let k = 0; k < centre.length; k++) {
        dot += (centre[k] as number) * (print[k] as number);
        sum += (centre[k] as number) ** 2;
      }
      const alike = sum > 0 ? dot / Math.sqrt(sum) : 0;
      if (alike > most) {
        most = alike;
        best = i;
      }
    });
    if (best < 0) return this.#open(print);
    if (most >= LIVE.same) {
      if (long) {
        const centre = this.#centres[best] as number[];
        for (let k = 0; k < centre.length; k++) centre[k] = (centre[k] as number) + (print[k] as number);
      }
      return best + 1;
    }
    if (long && this.#centres.length < LIVE.most) return this.#open(print);
    // Too short to open a voice, or no room for one: the voice it is most like. Measured on the four meetings
    // with known speakers: right for 99.9% of pieces of 1 s and 85.9% of pieces of 0.5 s.
    return best + 1;
  }

  #open(print: number[]): number {
    this.#centres.push([...print]);
    return this.#centres.length;
  }
}

const byTime = (turns: readonly LiveTurn[]): LiveTurn[] =>
  turns
    .filter((t) => Number.isFinite(t.start) && t.start >= 0 && t.end > t.start)
    .toSorted((a, b) => a.start - b.start || a.end - b.end);

/**
 * The label of each voice that has one, in the order they got it: a voice has a label once it was heard for
 * LIVE.shownSec in all, and the numbers go by who reached that first. Turns come in the order they were said (the
 * phrases of a recording are heard in order), so as a recording goes on a voice that has a number keeps it.
 */
export function voiceLabels(turns: readonly LiveTurn[]): Map<number, string> {
  const heard = new Map<number, number>();
  const label = new Map<number, string>();
  for (const turn of byTime(turns)) {
    const total = (heard.get(turn.voice) ?? 0) + turn.end - turn.start;
    heard.set(turn.voice, total);
    if (total >= LIVE.shownSec && !label.has(turn.voice)) label.set(turn.voice, `S${label.size + 1}`);
  }
  return label;
}

/**
 * The turns as a transcript shows them, by time, with the labels the split after the meeting uses (S1, S2, ...,
 * shown as Speaker 1, Speaker 2; voiceLabels says which voice has which). What a voice without a label said is
 * shown with the voice before it (the next, at the very start), which is what keeps a print that fitted nowhere
 * from becoming a speaker. Nothing while no voice has a label.
 */
export function shownTurns(turns: readonly LiveTurn[]): Turn[] {
  const sorted = byTime(turns);
  const label = voiceLabels(sorted);
  if (label.size === 0) return [];
  const first = sorted.map((t) => label.get(t.voice)).find((l) => l !== undefined) as string;
  const out: Turn[] = [];
  let before = first;
  for (const turn of sorted) {
    const speaker = label.get(turn.voice) ?? before;
    before = speaker;
    const last = out.at(-1);
    if (last && last.speaker === speaker && turn.start - last.end <= LIVE.joinSec)
      last.end = Math.max(last.end, turn.end);
    else out.push({ start: turn.start, end: turn.end, speaker });
  }
  return out;
}

/** More pairs of turns than this are not looked at: the figure is for a log line, never worth a wait. */
const MOST_COMPARED = 2_000_000;

/**
 * How far two tellings of the voices of one recording agree: of the time both have a voice for, the share on which
 * they are the same voice, each voice of the first being one voice of the second and no two the same one (the pairs
 * that share the most time first). The labels need not be alike. The turns are walked once by time, so a meeting of
 * hours is compared in a moment. Undefined when they share no time, or when so many turns lie on each other (or
 * under one that is hours long) that the pairs to look at are too many.
 */
export function sameShare(first: readonly Turn[], second: readonly Turn[]): number | undefined {
  const others = second.toSorted((a, b) => a.start - b.start || a.end - b.end);
  const shared = new Map<string, Map<string, number>>();
  let all = 0;
  let pairs = 0;
  let from = 0; // every turn of `others` before this one ended before the turn being looked at began
  let open: Turn[] = []; // turns of `others` that began before it and may still go on
  for (const a of first.toSorted((x, y) => x.start - y.start || x.end - y.end)) {
    // Every turn that is held against this one counts, whether they share time or not.
    pairs += open.length;
    if (pairs > MOST_COMPARED) return undefined;
    open = open.filter((b) => b.end > a.start);
    while (from < others.length && (others[from] as Turn).start < a.end) {
      const b = others[from++] as Turn;
      if (b.end > a.start) open.push(b);
    }
    for (const b of open) {
      const time = Math.min(a.end, b.end) - Math.max(a.start, b.start);
      if (!(time > 0)) continue;
      all += time;
      const row = shared.get(a.speaker) ?? new Map<string, number>();
      row.set(b.speaker, (row.get(b.speaker) ?? 0) + time);
      shared.set(a.speaker, row);
    }
  }
  if (!(all > 0)) return undefined;
  const found = [...shared].flatMap(([a, row]) => [...row].map(([b, time]) => ({ a, b, time })));
  found.sort((x, y) => y.time - x.time);
  const taken = { a: new Set<string>(), b: new Set<string>() };
  let same = 0;
  for (const pair of found) {
    if (taken.a.has(pair.a) || taken.b.has(pair.b)) continue;
    taken.a.add(pair.a);
    taken.b.add(pair.b);
    same += pair.time;
  }
  return Math.round((same / all) * 1000) / 1000;
}

/**
 * The live turns kept in a session folder, one a line as JSON (`{"start":3,"end":6,"voice":1}`): when a voice
 * spoke and which, never a print. A line that is no such turn is left out: the last one may be cut off by a crash.
 */
export function parseLiveTurns(text: string): LiveTurn[] {
  const turns: LiveTurn[] = [];
  for (const line of text.split('\n')) {
    if (line === '') continue;
    let found: unknown;
    try {
      found = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof found !== 'object' || found === null || Array.isArray(found)) continue;
    const { start, end, voice, ...rest } = found as Record<string, unknown>;
    if (Object.keys(rest).length > 0) continue;
    if (typeof start !== 'number' || typeof end !== 'number' || typeof voice !== 'number') continue;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || !(end > start)) continue;
    if (!Number.isInteger(voice) || voice < 1 || voice > LIVE.most) continue;
    turns.push({ start, end, voice });
  }
  return turns;
}

/**
 * The names voice memory gave the voices of a recording (speakerFlow.ts), kept in the same file as its live turns,
 * one a line as JSON (`{"voice":1,"name":"Ana Souza"}`). By the number of the voice; the first name a voice was
 * given stands. A line that is no such name is left out, the lines of the turns among them.
 */
export function parseLiveNames(text: string): Map<number, string> {
  const names = new Map<number, string>();
  for (const line of text.split('\n')) {
    if (line === '' || !line.includes('"name"')) continue;
    let found: unknown;
    try {
      found = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof found !== 'object' || found === null || Array.isArray(found)) continue;
    const { voice, name, ...rest } = found as Record<string, unknown>;
    if (Object.keys(rest).length > 0) continue;
    if (typeof voice !== 'number' || !Number.isInteger(voice) || voice < 1 || voice > LIVE.most) continue;
    if (typeof name !== 'string' || name.length === 0 || name.length > 200) continue;
    if (!names.has(voice)) names.set(voice, name);
  }
  return names;
}

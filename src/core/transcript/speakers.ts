import { isDeepStrictEqual } from 'node:util';
import { isAlias, isScalar, isSeq, type Scalar } from 'yaml';
import { z } from 'zod';
import type { Phrase, VoiceRun } from '../../shared/types.ts';
import { MeetingFileError } from '../meetingFile/errors.ts';
import { BLANK_LETTERS, otherName, plainLetters, sameLook, updateFront } from '../meetingFile/format.ts';
import { findShortFront, parseYaml, readYaml } from '../meetingFile/frontmatter.ts';
import { commentsIn } from '../meetingFile/frontPatch.ts';
import { readOwnedSection, replaceOwnedSection } from '../meetingFile/sections.ts';
import { hasWords } from './cut.ts';
import { hasTime } from './merge.ts';

// Who spoke on the Others channel. The voices come from the diarization of the Others audio after the meeting,
// labelled S1, S2, ... by first speech (core/stt/voices.ts); the owner may give each label a name. Me is the
// microphone and is never relabelled. Everything here is pure: the caller reads and writes the files.

export type Turn = { start: number; end: number; speaker: string };
/**
 * What a session folder keeps of its voices: the turns of the diarization and the names of the labels. byVoice: the
 * labels whose name voice memory gave (speakerFlow.ts) and the owner has not confirmed; every other name the owner
 * gave. Absent when there is none. byInvite: the labels shown with the name of the only other person on the
 * invite (speakerFlow.ts asOnePerson); worked out each time it is shown and never kept in the folder. byWindow:
 * the labels shown with the name of who the window of the call showed as speaking (speakerFlow.ts
 * asSeenInWindow); worked out each time too, and never kept.
 */
export type SpeakerFile = {
  turns: Turn[];
  names: Record<string, string>;
  byVoice?: string[];
  byInvite?: string[];
  byWindow?: string[];
};

/** Labels Anotaçaí writes for the owner, which no other speaker may take or lose. */
const OWNER_LABELS = new Set(['Me', 'Me (possible echo)']);

/**
 * A voice heard for less than this between two parts of one other voice, inside one phrase, does not get a part of
 * its own: its words stay with that voice, so a "yeah" or a "right" said while someone speaks does not break the
 * paragraph (the owner, 2026-11-30). Between two different voices it is a turn and keeps its part. At the start or
 * the end of a phrase a voice keeps its part however short, because it may come from the phrase before or go on in
 * the next; and a phrase of its own is never taken away, so a short answer after a question stays the answerer's.
 */
export const VOICE_MIN_SEC = 1.5;
/** How far a short phrase without a voice may be from the phrases around it and still go with them: a paragraph's pause. */
const VOICE_NEAR_SEC = 2;

/** Turns by start, and for each place the latest end up to it, so the turns that reach a time are found at once. */
type Timeline = { turns: Turn[]; ends: number[] };
function timelineOf(turns: readonly Turn[]): Timeline {
  const sorted = turns.toSorted((a, b) => a.start - b.start || a.end - b.end);
  let latest = Number.NEGATIVE_INFINITY;
  return { turns: sorted, ends: sorted.map((t) => (latest = Math.max(latest, t.end))) };
}

/**
 * More turns than this reach no phrase that voices can be told apart in: a phrase is 25 s at most. One that more
 * reach takes one voice whole, so that a speaker file full of turns, made wrong or changed by hand, cannot make
 * every word look at all of them.
 */
const MAX_PHRASE_TURNS = 64;

/** The turns that share time with the span, by start. */
function reaching(start: number, end: number, { turns, ends }: Timeline): Turn[] {
  // The first turn that can still be going at `start`: none before it ends after that.
  let low = 0;
  let high = turns.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((ends[mid] as number) > start) high = mid;
    else low = mid + 1;
  }
  const found: Turn[] = [];
  for (let i = low; i < turns.length; i++) {
    const t = turns[i] as Turn;
    if (t.start >= end) break; // by start: none after this one reaches the span
    if (t.end > start) found.push(t);
  }
  return found;
}

/** The label of the turn that shares the most time with the span (the earlier turn on a tie), if any does. */
function voiceOf(start: number, end: number, turns: readonly Turn[]): string | undefined {
  let best: string | undefined;
  let most = 0;
  for (const t of turns) {
    const shared = Math.min(end, t.end) - Math.max(start, t.start);
    if (shared > most) {
      most = shared;
      best = t.speaker;
    }
  }
  return best;
}

type Run = { word: number; from: number; to: number; speaker: string };

/**
 * The voices of a phrase with word times, word by word, as runs of one voice, given the turns that reach the
 * phrase. None when no turn touches a word of it.
 */
function runsOf(phrase: Phrase & { words: number[] }, turns: readonly Turn[]): Run[] {
  const starts = phrase.words.map((at) => phrase.start + at);
  const labels = starts.map((at, i) => voiceOf(at, starts[i + 1] ?? phrase.end, turns));
  const first = labels.find((l) => l !== undefined);
  if (first === undefined) return [];
  const runs: Run[] = [];
  let before = first; // a word no turn covers goes with the word before it; the first ones with the next
  labels.forEach((label, i) => {
    const speaker = label ?? before;
    before = speaker;
    const to = starts[i + 1] ?? phrase.end;
    const last = runs.at(-1);
    if (last?.speaker === speaker) last.to = to;
    else runs.push({ word: i, from: starts[i] as number, to, speaker });
  });
  // A short voice between two parts of one other voice joins them (VOICE_MIN_SEC). The shortest goes first, so
  // a blink of the split inside what someone says mends that voice before its length is looked at.
  for (;;) {
    let pick = -1;
    let least = VOICE_MIN_SEC;
    for (let i = 1; i < runs.length - 1; i++) {
      const length = (runs[i] as Run).to - (runs[i] as Run).from;
      if (length < least && runs[i - 1]?.speaker === runs[i + 1]?.speaker) {
        least = length;
        pick = i;
      }
    }
    if (pick < 0) return runs;
    (runs[pick - 1] as Run).to = (runs[pick + 1] as Run).to;
    runs.splice(pick, 2);
  }
}

/**
 * Who speaks in each Others phrase, by the turns of the voices. A phrase whose words have times is given word by
 * word: each word takes the turn it shares the most time with, and where more than one voice speaks in the
 * phrase it gets `voices`, each with the second of the phrase its first word starts at (VOICE_MIN_SEC says which
 * short ones get none), and `speaker` is the voice that speaks longest in it. A phrase without word times, or one
 * that more than MAX_PHRASE_TURNS turns reach, takes whole the turn it overlaps most (the earlier turn on a tie);
 * a short one that no turn overlaps may take the voice around it (betweenOneVoice). One that no turn overlaps is left as it is. Me
 * phrases are never touched. The input is not changed and the order is kept.
 */
export function assignSpeakers(phrases: Phrase[], turns: Turn[]): Phrase[] {
  const timeline = timelineOf(turns);
  const out = phrases.map((phrase) => {
    if (phrase.channel !== 'others' || !hasTime(phrase) || !Number.isFinite(phrase.end)) return phrase;
    const near = reaching(phrase.start, phrase.end, timeline);
    if (!hasWords(phrase) || near.length > MAX_PHRASE_TURNS) {
      const speaker = voiceOf(phrase.start, phrase.end, near);
      return speaker === undefined ? phrase : { ...phrase, speaker };
    }
    const runs = runsOf(phrase, near);
    if (runs.length === 0) return phrase;
    const time = new Map<string, number>();
    for (const run of runs) time.set(run.speaker, (time.get(run.speaker) ?? 0) + run.to - run.from);
    const [speaker] = [...time].reduce((most, next) => (next[1] > most[1] ? next : most));
    if (runs.length === 1) return { ...phrase, speaker };
    const voices = runs.map((run, i) => ({
      from: i === 0 ? 0 : (phrase.words[run.word] as number),
      speaker: run.speaker,
    }));
    return { ...phrase, speaker, voices };
  });
  return betweenOneVoice(out);
}

/**
 * A short phrase that no turn covers (too short for a voice print, or said where the split heard nothing), between
 * two phrases of one voice, takes that voice: the rule of VOICE_MIN_SEC for a phrase of its own. Several such
 * phrases in a row are judged as one: the whole run takes the voice or none of it does. The run must begin within
 * VOICE_NEAR_SEC of the phrase before it, end within that of the phrase after it, and have no longer silence
 * inside it. Between two different voices, or with nothing on one side yet, it stays without a voice: nothing
 * says whose it is.
 */
function betweenOneVoice(phrases: Phrase[]): Phrase[] {
  const theirs = phrases
    .map((phrase, at) => ({ phrase, at }))
    .filter(({ phrase: p }) => p.channel === 'others' && hasTime(p) && Number.isFinite(p.end))
    .toSorted((a, b) => a.phrase.start - b.phrase.start || a.phrase.end - b.phrase.end);
  const short = (p: Phrase): boolean => p.speaker === undefined && p.end - p.start < VOICE_MIN_SEC;
  const out = [...phrases];
  for (let i = 0; i < theirs.length; i++) {
    if (!short((theirs[i] as { phrase: Phrase }).phrase)) continue;
    // The run of such phrases, and the phrases with a voice on each side of it.
    let last = i;
    while (last + 1 < theirs.length && short((theirs[last + 1] as { phrase: Phrase }).phrase)) last++;
    const run = theirs.slice(i, last + 1).map((t) => t.phrase);
    const before = theirs[i - 1]?.phrase;
    const after = theirs[last + 1]?.phrase;
    const voice = before?.voices?.at(-1)?.speaker ?? before?.speaker;
    const same = voice !== undefined && voice === (after?.voices?.[0]?.speaker ?? after?.speaker);
    const near =
      before !== undefined &&
      after !== undefined &&
      (run[0] as Phrase).start - before.end <= VOICE_NEAR_SEC &&
      after.start - (run.at(-1) as Phrase).end <= VOICE_NEAR_SEC &&
      run.every((p, k) => k === 0 || p.start - (run[k - 1] as Phrase).end <= VOICE_NEAR_SEC);
    if (same && near)
      for (let k = i; k <= last; k++) {
        const { phrase, at } = theirs[k] as { phrase: Phrase; at: number };
        out[at] = { ...phrase, speaker: voice };
      }
    i = last;
  }
  return out;
}

/**
 * A label Anotaçaí writes itself, which no name may take: Me, Others and the labels of the voices, as they are
 * kept (S1) and as they are shown (Speaker 1, shownLabel).
 */
const RESERVED_NAME = /^(?:me|me \(possible echo\)|others|s\p{Nd}+|speaker \p{Nd}+)(?: \(other\))?$/iu;
/**
 * The same labels as a name that only looks like one is read (sameLook: l for I and 1, o for 0). The number of
 * a voice may then be made of such letters, "Speaker l". The short form is left out: S and a letter (So, Sol)
 * is somebody's name, and it is refused above when its number is one.
 */
const RESERVED_LOOK = new RegExp(
  `^(?:${['Me', 'Me (possible echo)', 'Others'].map((l) => sameLook(l).replace(/[()]/g, '\\$&')).join('|')}|${sameLook('Speaker')} [\\p{Nd}lo]+)(?: \\(other\\))?$`,
  'u',
);
/**
 * Whether a name reads like a label of the app: without the marks nobody sees and the accents stuck onto it,
 * which could dress it as one, and with letters of another script that look like the label's read as those
 * (plainLetters). A letter that shows as a blank (the Hangul fillers, the blank of Braille) shows as a space in
 * one font and as nothing in another, so the name is read both ways.
 */
export const readsAsLabel = (name: string): boolean =>
  [' ', ''].some((blank) => {
    const base = name.normalize('NFD').replace(BLANK_LETTERS, blank);
    // Read as plain letters first, then without marks: a mark may itself be a look-alike of a letter.
    const read = (plain: (text: string) => string): string =>
      plain(base)
        .replace(/[\p{M}\p{Cf}]/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
    return RESERVED_NAME.test(read(plainLetters)) || RESERVED_LOOK.test(read(sameLook));
  });

/**
 * The name the owner gave a label, if any. A label is any text, so it is never looked up as more than a key. A
 * name that reads like a label of the app is as no name: a build from before 2026-11-30 let "Speaker 1" be saved,
 * which on another label would join two voices under one line.
 */
export const nameOf = (file: SpeakerFile, label: string): string | undefined => {
  const name = (Object.hasOwn(file.names, label) ? file.names[label]?.trim() : undefined) || undefined;
  return name !== undefined && readsAsLabel(otherName(name)) ? undefined : name;
};

/** What a label of the voices is shown as: S1 is Speaker 1. A name, or anything else, as it is. */
export const shownLabel = (label: string): string => label.replace(/^S(\d+)$/, 'Speaker $1');

/**
 * assignSpeakers, then what each voice is shown as: the name the owner gave its label, or Speaker and its number.
 * Voices that follow each other in a phrase under one name are one.
 */
export function labelPhrases(phrases: Phrase[], file: SpeakerFile): Phrase[] {
  const shown = (label: string): string => nameOf(file, label) ?? shownLabel(label);
  return assignSpeakers(phrases, file.turns).map((p) => {
    if (p.channel !== 'others' || p.speaker === undefined) return p;
    const { voices: heard, ...phrase } = p;
    const voices: VoiceRun[] = [];
    // How long each name speaks in the phrase: its main voice is the name that speaks longest, which two labels
    // with one name are together.
    const time = new Map<string, number>();
    (heard ?? []).forEach((voice, i) => {
      const speaker = shown(voice.speaker);
      const until = heard?.[i + 1]?.from ?? p.end - p.start;
      time.set(speaker, (time.get(speaker) ?? 0) + until - voice.from);
      if (voices.at(-1)?.speaker !== speaker) voices.push({ from: voice.from, speaker });
    });
    const most = [...time].reduce<[string, number] | undefined>(
      (a, b) => (a && a[1] >= b[1] ? a : b),
      undefined,
    );
    return {
      ...phrase,
      speaker: most?.[0] ?? shown(p.speaker),
      ...(voices.length > 1 && { voices }),
    };
  });
}

/** The labels of the turns, in the order they first speak. */
export function speakerLabels(turns: Turn[]): string[] {
  const sorted = turns.toSorted((a, b) => a.start - b.start || a.end - b.end);
  return [...new Set(sorted.map((t) => t.speaker))];
}

const MAX_SEC = 24 * 3600;
const turnSchema = z
  .strictObject({
    start: z.number().min(0).max(MAX_SEC),
    end: z.number().min(0).max(MAX_SEC),
    speaker: z.string().min(1).max(100),
  })
  .refine((t) => t.end > t.start);
const fileSchema = z.strictObject({
  turns: z.array(turnSchema).max(100_000),
  names: z.record(z.string().min(1).max(100), z.string().max(200)),
  byVoice: z.array(z.string().min(1).max(100)).max(100).optional(),
});

/** A speaker file as written by JSON.stringify, or undefined when it is not one. */
export function parseSpeakerFile(text: string): SpeakerFile | undefined {
  try {
    const found = fileSchema.safeParse(JSON.parse(text));
    return found.success ? found.data : undefined;
  } catch {
    return undefined;
  }
}

// --- renaming in a meeting file --------------------------------------------------------------------------------

const LINE = /^(\[\d{2,}:\d{2}:\d{2}\] )(.*?): /;

function renameLines(text: string, from: string, to: string): string {
  const body = readOwnedSection(text, 'Transcript');
  const lines = body.split('\n').map((line) => {
    const found = LINE.exec(line);
    return found?.[2] === from ? `${found[1]}${to}: ${line.slice(found[0].length)}` : line;
  });
  const next = lines.join('\n');
  return next === body ? text : replaceOwnedSection(text, 'Transcript', next);
}

const RESERVED = /^(?:y|n|yes|no|true|false|on|off|null|~)$/i;
const PLAIN = /^\p{L}[\p{L}\p{M}\p{N} .'_-]*$/u;

/** The ways to write a name in YAML, the plainest first. */
const spellings = (name: string): string[] =>
  PLAIN.test(name) && !/ $/.test(name) && !RESERVED.test(name)
    ? [name, JSON.stringify(name)]
    : [JSON.stringify(name)];

const sortedComments = (yaml: string): string =>
  JSON.stringify(
    commentsIn(yaml)
      .map((c) => c.text)
      .sort(),
  );

/** Each entry of the speakers list with the old name takes the new one, in place: what stands around it, comments too, stays. */
function renameInFront(text: string, from: string, to: string): string {
  const { yamlStart, yamlEnd } = findShortFront(text);
  const yaml = text.slice(yamlStart, yamlEnd);
  const { map } = parseYaml(yaml);
  const pair = map.items.find((p) => isScalar(p.key) && p.key.value === 'speakers');
  const list = pair?.value;
  if (!isSeq(list)) return text;
  if (list.items.some((item) => isAlias(item) || (isScalar(item) && item.anchor)))
    throw new MeetingFileError('update-refused', 'The speakers list uses an anchor.');
  const hits = list.items.filter((item): item is Scalar => isScalar(item) && item.value === from);
  if (hits.length === 0) return text;
  const before = readYaml(yaml).speakers as unknown[];
  const wanted = before.map((s) => (s === from ? to : s));
  for (const spelling of spellings(to)) {
    let next = yaml;
    for (const item of hits.toReversed()) {
      const [start, end] = item.range ?? [0, 0];
      next = next.slice(0, start) + spelling + next.slice(end);
    }
    let read: unknown;
    try {
      read = readYaml(next).speakers;
    } catch {
      continue;
    }
    if (!isDeepStrictEqual(read, wanted) || sortedComments(next) !== sortedComments(yaml)) continue;
    const whole = text.slice(0, yamlStart) + next + text.slice(yamlEnd);
    const once = [...new Set(wanted)];
    return once.length === wanted.length ? whole : updateFront(whole, { speakers: once as string[] });
  }
  throw new MeetingFileError('update-refused', 'The speaker could not be renamed in the frontmatter.');
}

/**
 * The speaker named by the second argument takes the name of the third in the Transcript section and in the frontmatter key `speakers`, and nothing
 * else changes: My notes, headings of the owner and every other key stay byte for byte. Me is never renamed, and
 * a name is written as the Transcript writes it, so none can pass for Me. Throws MeetingFileError when the file
 * cannot be changed safely (see replaceOwnedSection and updateFront).
 */
export function renameSpeaker(text: string, from: string, to: string): string {
  const name = otherName(to);
  if (OWNER_LABELS.has(from) || name === 'Others' || name === from) return text;
  return renameLines(renameInFront(text, from, name), from, name);
}

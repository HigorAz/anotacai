import type { ModelStep } from '../../core/firstRun/modelSetup.ts';
import type { RulePreview } from '../../core/rules/edit.ts';
import type { FullRule, RuleMatch } from '../../core/rules/rules.ts';
// Only types come from service.ts, so this has no Node in it.
import { LIST_LIMITS, type ListChange, type ListKey } from '../../core/settings/lists.ts';
import { readOwnDomains } from '../../core/settings/ownDomains.ts';
import type { Settings } from '../../core/settings/schema.ts';
import { isPlainText } from '../../core/transcript/correction.ts';
import { sameWords, VOCAB_LIMITS } from '../../core/transcript/vocabulary.ts';
import type { MicrophoneList, SettingsPatch } from '../../shared/ipc.ts';
import type { Rule, VocabEntry } from '../../shared/types.ts';

// The Rules, Recording and Vocabulary pages. The main process checks every rule (rules/edit.ts): a page only
// turns what was typed into the shape of a rule, and shows what main says of it.

export const RULE_EFFECTS: { effect: Rule['effect']; label: string }[] = [
  { effect: 'never-record', label: 'Never record' },
  { effect: 'auto-record', label: 'Record by itself' },
  { effect: 'full-screen-alert', label: 'Full-screen alert' },
  { effect: 'allow-summary', label: 'Summarize without asking' },
  { effect: 'block-summary', label: 'Never summarize' },
];

// eventId and seriesId come from the never-record switch (rules/switch.ts): the form carries them, never shows them.
const TEXT_FIELDS = [
  'titlePattern',
  'attendeeEmail',
  'attendeeDomain',
  'calendarId',
  'eventId',
  'seriesId',
] as const;
const SIZE_FIELDS = ['minAttendees', 'maxAttendees'] as const;

// Goal 4: starred (high importance, as the calendar says it) and has a meeting link; and someone on the invite is
// outside the owner's mail domains (rules/reach.ts). True or left out.
const MARK_FIELDS = ['starred', 'hasLink', 'outsideAttendee'] as const;

export type RuleForm = { effect: Rule['effect'] } & Record<
  (typeof TEXT_FIELDS)[number] | (typeof SIZE_FIELDS)[number],
  string
> &
  Record<(typeof MARK_FIELDS)[number], boolean>;

export const EMPTY_RULE_FORM: RuleForm = {
  effect: 'never-record',
  titlePattern: '',
  attendeeEmail: '',
  attendeeDomain: '',
  calendarId: '',
  eventId: '',
  seriesId: '',
  minAttendees: '',
  maxAttendees: '',
  starred: false,
  hasLink: false,
  outsideAttendee: false,
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A rule as the form shows it. What the form cannot show is left empty. */
export function formOfRule(rule: unknown): RuleForm {
  if (!isRecord(rule)) return EMPTY_RULE_FORM;
  const match = isRecord(rule.match) ? rule.match : {};
  const effect = RULE_EFFECTS.find((e) => e.effect === rule.effect)?.effect ?? EMPTY_RULE_FORM.effect;
  const form: RuleForm = { ...EMPTY_RULE_FORM, effect };
  for (const k of [...TEXT_FIELDS, ...SIZE_FIELDS]) {
    const v = match[k];
    if (typeof v === 'string' || typeof v === 'number') form[k] = String(v);
  }
  for (const k of MARK_FIELDS) form[k] = match[k] === true;
  return form;
}

/** The rule of a form, with only the fields that were filled. A size is a number however it was typed. */
export function ruleOfForm(id: string, form: RuleForm): FullRule {
  const match: RuleMatch = {};
  for (const k of TEXT_FIELDS) if (form[k].trim() !== '') match[k] = form[k].trim();
  for (const k of SIZE_FIELDS) if (form[k].trim() !== '') match[k] = Number(form[k].trim());
  for (const k of MARK_FIELDS) if (form[k]) match[k] = true;
  return { id, effect: form.effect, match };
}

/** `rule-N`, with the smallest N above those in use. */
export { newRuleId } from '../../core/rules/limits.ts';

/** One rule to main, and where it goes: added at the end, or in place of the one at `index`. */
export const ruleSave = (index: number | undefined, rule: Rule, revision: string): ListChange => ({
  key: 'rules',
  revision,
  ...(index !== undefined && { index }),
  item: rule,
});

export const listRemove = (key: ListKey, index: number, revision: string): ListChange => ({
  key,
  revision,
  remove: index,
});

/** What a rule does, in words. Undefined when its effect or match cannot be read. */
export function ruleSummary(rule: unknown): string | undefined {
  if (!isRecord(rule) || !isRecord(rule.match)) return undefined;
  const effect = RULE_EFFECTS.find((e) => e.effect === rule.effect);
  if (!effect) return undefined;
  const m = rule.match;
  const parts = [
    m.titlePattern !== undefined && `title matches "${String(m.titlePattern)}"`,
    m.attendeeEmail !== undefined && `with ${String(m.attendeeEmail)}`,
    m.attendeeDomain !== undefined && `with someone at ${String(m.attendeeDomain)}`,
    m.calendarId !== undefined && `calendar ${String(m.calendarId)}`,
    m.eventId !== undefined && 'one meeting (set from its row or reminder)',
    m.seriesId !== undefined && 'every meeting of one series (set from its row or reminder)',
    m.starred === true && 'starred (high importance)',
    m.hasLink === true && 'with a meeting link',
    m.outsideAttendee === true && 'with someone outside your mail domains',
    m.minAttendees !== undefined && `at least ${String(m.minAttendees)} attendees`,
    m.maxAttendees !== undefined && `at most ${String(m.maxAttendees)} attendees`,
  ].filter((p) => typeof p === 'string');
  return `${effect.label}: ${parts.join(', ')}`;
}

/**
 * Beside the field "someone outside my mail domains": without own domains no meeting can be checked, so the rule
 * is treated as not known for every meeting (rules/rules.ts). Undefined when there are some.
 */
export function outsideNote(ownDomains: readonly string[]): string | undefined {
  return ownDomains.length > 0
    ? undefined
    : 'Your mail domains are not set (Recording page), so this cannot be checked for any meeting: a Never record rule then stops recording by itself, a Never summarize rule stops summaries, and the other effects do nothing.';
}

/** Rules written by hand that share an id, named by what they say, with how to fix it. */
export function twinLines(rules: unknown[]): string[] {
  const byId = new Map<string, string[]>();
  for (const rule of rules) {
    const summary = ruleSummary(rule);
    const id = isRecord(rule) && typeof rule.id === 'string' ? rule.id.trim() : '';
    if (summary === undefined || id === '') continue;
    byId.set(id, [...(byId.get(id) ?? []), summary]);
  }
  return [...byId]
    .filter(([, named]) => named.length > 1)
    .map(
      ([id, named]) =>
        `${named.length === 2 ? 'Two' : named.length} rules have the id "${id}": ${named.join(', and ')}. Remove one of them, or change its id in settings.json.`,
    );
}

/** What the page says when main would not check the rule at all: it is larger than the channel takes. */
export const PREVIEW_REFUSED: RulePreview = {
  problem: 'This rule is too long to check. Make a field shorter.',
  matches: [],
  unsure: [],
};

/** The preview of a rule, or why main would not make one. */
export const askPreview = (
  preview: (rule: Record<string, unknown>) => Promise<RulePreview>,
  rule: Record<string, unknown>,
): Promise<RulePreview> => preview(rule).catch(() => PREVIEW_REFUSED);

/** What a change came to, or `refused` when main took it nowhere: its answer never goes missing. */
export const orRefused = <T>(answer: Promise<T>, refused: () => T): Promise<T> => answer.catch(refused);

/** What the preview says, in lines. None while there is none, or while the rule cannot be used. */
export function previewLines(preview: RulePreview | undefined): string[] {
  if (!preview || preview.problem !== undefined) return [];
  const titles = (list: RulePreview['matches']) => list.map((m) => m.title).join(', ');
  const lines =
    preview.matches.length === 0
      ? ["It matches none of today's meetings."]
      : [`Today it matches: ${titles(preview.matches)}.`];
  if (preview.unsure.length > 0)
    lines.push(
      `It cannot tell, as the calendar did not say who is invited or gave only part of the title: ${titles(preview.unsure)}.`,
    );
  return lines;
}

const DAYS = 7;

const SILENCE_SECS = [30, 60, 120, 300];
const silenceLabel = (sec: number) =>
  sec % 60 === 0 ? (sec === 60 ? '1 minute' : `${sec / 60} minutes`) : `${sec} seconds`;

/** How long nobody must have spoken before a stop is suggested: a few lengths, and one set by hand. */
export function silenceChoices(current: Settings['silenceStopSec']): { value: string; label: string }[] {
  const all = SILENCE_SECS.includes(current)
    ? SILENCE_SECS
    : [...SILENCE_SECS, current].sort((a, b) => a - b);
  return all.map((sec) => ({ value: String(sec), label: silenceLabel(sec) }));
}

export function silencePatch(value: string): SettingsPatch {
  return { silenceStopSec: Number(value) };
}

/** 7 days, for ever, or until the transcript is written; and a number of days set by hand. */
export function retentionChoices(current: Settings['audioRetention']): { value: string; label: string }[] {
  const days = (n: number) => ({ value: String(n), label: n === 1 ? '1 day' : `${n} days` });
  return [
    days(DAYS),
    ...(typeof current === 'number' && current !== DAYS ? [days(current)] : []),
    { value: 'forever', label: 'Forever' },
    { value: 'delete-after-transcript', label: 'Delete after the transcript' },
  ];
}

export function retentionPatch(value: string): SettingsPatch {
  return { audioRetention: /^\d+$/.test(value) ? Number(value) : value };
}

const SYSTEM_MICROPHONE = "The system's microphone";

/**
 * The system's own choice first, then each microphone that is connected. The chosen one stays in the list when
 * it is not connected, and says so. names undefined: not known yet, so nothing is called missing.
 */
export function microphoneChoices(
  chosen: string,
  names: readonly string[] | undefined,
): { value: string; label: string }[] {
  const missing = chosen !== '' && !(names ?? []).includes(chosen);
  return [
    { value: '', label: SYSTEM_MICROPHONE },
    ...(names ?? []).map((name) => ({ value: name, label: name })),
    ...(missing ? [{ value: chosen, label: names ? `${chosen} (not connected)` : chosen }] : []),
  ];
}

export const microphonePatch = (name: string): SettingsPatch => ({ microphone: name });

/** The names for the choice: not known while the system hides them (an empty list nobody asked for). */
export function microphonesKnown(list: MicrophoneList | undefined): string[] | undefined {
  if (!list || (list.names.length === 0 && !list.asked)) return undefined;
  return list.names;
}

/** What the page shows after a look: a look that shows no names keeps the names an earlier one gave. */
export function microphoneLook(shown: MicrophoneList | undefined, look: MicrophoneList): MicrophoneList {
  return shown && look.names.length === 0 && !look.asked ? shown : look;
}

/**
 * What to say when no names came. Opening the page never turns the microphone on, and the system may hide the
 * names until it is: only after a look the owner asked for is an empty list said to be no microphone.
 */
export function microphoneHint(list: MicrophoneList | undefined): string | undefined {
  if (!list || list.names.length > 0) return undefined;
  return list.asked
    ? "No microphone was found. If one is connected, allow the microphone for Anotaçaí in the system's settings, then look again."
    : 'The names of the microphones are not shown yet. Look again asks the system for them, which turns the microphone on for a moment.';
}

/**
 * The own domains as typed (core/settings/ownDomains.ts): the patch, nothing when they are the same as before,
 * or why they are not kept.
 */
export function ownDomainsPatch(
  typed: string,
  before: readonly string[],
): { patch: SettingsPatch } | { problem: string } | Record<string, never> {
  const read = readOwnDomains(typed);
  if ('problem' in read) return read;
  return read.domains.join(',') === before.join(',') ? {} : { patch: { ownDomains: read.domains } };
}

/** Empty is no Gong address. */
export const gongPatch = (text: string): SettingsPatch => ({ gongAddress: text.trim() });

const MAX_VOCAB_TEXT = VOCAB_LIMITS.text;
const MAX_MISHEARINGS = VOCAB_LIMITS.mishearings;

/** A term and its mishearings, written one per comma. */
export function vocabEntryOf(term: string, mishearings: string): { entry: VocabEntry } | { problem: string } {
  const t = term.trim();
  if (t === '') return { problem: 'Write the term.' };
  if (t.length > MAX_VOCAB_TEXT) return { problem: `The term is over ${MAX_VOCAB_TEXT} characters.` };
  const list = mishearings
    .split(',')
    .map((m) => m.trim())
    .filter((m) => m !== '');
  if (list.some((m) => m.length > MAX_VOCAB_TEXT))
    return { problem: `A mishearing is over ${MAX_VOCAB_TEXT} characters.` };
  if (list.length > MAX_MISHEARINGS) return { problem: `A term has at most ${MAX_MISHEARINGS} mishearings.` };
  return { entry: { term: t, mishearings: list } };
}

/**
 * A term typed that is not added: over the length of a term, typed twice in the same add (by the vocabulary's own
 * matching: case and spaces aside), already a term of the list, past the most terms the list may have, or with a
 * tab or another control character in it.
 */
export type NotTaken = { term: string; why: 'too-long' | 'twice' | 'listed' | 'too-many' | 'not-text' };

/**
 * The terms typed in Add a term: one a line, or one per comma, each a term alone. One term takes the mishearings
 * typed beside it, as before; several take none. What cannot be added is said, and the others are added.
 */
export function termsToAdd(
  typed: string,
  mishearings: string,
  list: readonly VocabEntry[],
): { entries: VocabEntry[]; notTaken: NotTaken[] } | { problem: string } {
  const terms = typed
    .split(/[\r\n,]/)
    .map((t) => t.trim())
    .filter((t) => t !== '');
  if (terms.length === 0) return { problem: 'Write the term.' };
  let heard: string[] = [];
  if (terms.length > 1 && mishearings.trim() !== '')
    return { problem: 'Mishearings go with one term: type one term to give it its mishearings.' };
  if (terms.length === 1) {
    // The mishearings as the page has always checked them; the term is checked below with the others.
    const one = vocabEntryOf('-', mishearings);
    if ('problem' in one) return one;
    heard = one.entry.mishearings;
  }
  const entries: VocabEntry[] = [];
  const notTaken: NotTaken[] = [];
  const room = LIST_LIMITS.vocabulary - list.length;
  for (const term of terms) {
    const why: NotTaken['why'] | undefined =
      term.length > MAX_VOCAB_TEXT
        ? 'too-long'
        : !isPlainText(term)
          ? 'not-text'
          : entries.some((e) => sameWords(e.term, term))
            ? 'twice'
            : list.some((e) => sameWords(e.term, term))
              ? 'listed'
              : entries.length >= room
                ? 'too-many'
                : undefined;
    if (why) notTaken.push({ term, why });
    else entries.push({ term, mishearings: heard });
  }
  return { entries, notTaken };
}

const NOT_TAKEN: Record<NotTaken['why'], string> = {
  'too-long': `over ${MAX_VOCAB_TEXT} characters`,
  twice: 'typed twice',
  listed: 'already in the list (Edit changes a term)',
  'too-many': `the list has ${LIST_LIMITS.vocabulary} terms, the most it can have`,
  'not-text': 'a tab or another control character in it',
};

/** A term as the page shows it in a sentence: on one line, and cut when it is too long to read. */
const shown = (term: string): string => {
  const line = term.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ');
  return line.length > 40 ? `${line.slice(0, 40)}...` : line;
};

/**
 * What the page says after an add: how many terms went in, and each kind of term that did not. `stopped`: terms
 * the main process did not take, when it refused one (problemLines says why).
 */
export function addedLines(added: number, notTaken: readonly NotTaken[], stopped = 0): string[] {
  const lines = added > 0 ? [`Added ${added} ${added === 1 ? 'term' : 'terms'}.`] : [];
  for (const why of Object.keys(NOT_TAKEN) as NotTaken['why'][]) {
    const terms = notTaken.filter((n) => n.why === why).map((n) => shown(n.term));
    if (terms.length === 0) continue;
    const list = terms.join(', ');
    lines.push(`Not added, ${NOT_TAKEN[why]}: ${list}${list.endsWith('...') ? '' : '.'}`);
  }
  if (stopped > 0) lines.push(`${stopped} more ${stopped === 1 ? 'was' : 'were'} not added.`);
  return lines;
}

export const vocabSave = (index: number | undefined, entry: VocabEntry, revision: string): ListChange => ({
  key: 'vocabulary',
  revision,
  ...(index !== undefined && { index }),
  item: entry,
});

const PROBLEMS: Record<string, string> = {
  rules: 'The rules were not saved: a rule cannot be used, or another rule has its id.',
  changed: 'The settings changed meanwhile. Try again.',
  gongAddress: 'The Gong address must be one email address.',
  ownDomains: 'Your mail domains were not saved: write each as example.com, at most 20.',
  vocabulary: 'The vocabulary was not saved: a term is empty or too long, or the list is too long.',
  audioRetention: 'The audio retention was not saved.',
  disk: 'The settings could not be written to disk.',
  'rules-full': `There are ${LIST_LIMITS.rules} rules already. Remove one before adding another.`,
  'vocabulary-full': `There are ${LIST_LIMITS.vocabulary} terms already. Remove one before adding another.`,
  refused: 'The change was not saved: it is larger than the settings take.',
  'rules-too-large': 'The rules are full: remove some rules first.',
  'vocabulary-too-large': 'The vocabulary is full: remove some entries first.',
};

/** Why main refused a change of these pages, in words. Keys of other pages are told by the page frame. */
export function problemLines(problems: string[]): string[] {
  return [...new Set(problems.flatMap((p) => (PROBLEMS[p] ? [PROBLEMS[p]] : [])))];
}

/** The size of Whisper turbo's download (core/models/catalog.ts; a test keeps them the same). */
export const TURBO_SIZE = '564 MB';

/** What the Recording page says of the second speech model, and the button it offers. */
export function turboLines(step: ModelStep): { text: string; button?: string } {
  switch (step.state) {
    case 'ready':
      return { text: 'Transcribe again uses Whisper large-v3-turbo.' };
    case 'downloading': {
      const share = step.total > 0 ? Math.floor((100 * step.done) / step.total) : 0;
      return { text: `Downloading Whisper turbo... ${Math.min(100, share)}%`, button: 'Pause' };
    }
    case 'paused':
      return { text: 'The download of Whisper turbo is paused.', button: 'Resume' };
    case 'failed':
      return { text: step.sentence, button: 'Try again' };
    default:
      return {
        text: `Transcribe again uses Parakeet until Whisper large-v3-turbo is downloaded (${TURBO_SIZE}). It is better at names and numbers, and slower.`,
        button: 'Download Whisper turbo',
      };
  }
}

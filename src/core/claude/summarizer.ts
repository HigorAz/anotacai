import type { CalendarEvent } from '../../shared/types.ts';
import {
  type BriefNote,
  buildBriefPrompt,
  buildCombinePrompt,
  buildPartPrompt,
  buildSummaryPrompt,
  PART_CHARS,
  type SummaryPrompt,
  type SummaryPromptInput,
  type SummaryText,
  SYNTHESIS_CHARS,
} from './prompt.ts';
import { SummaryError } from './summaryError.ts';
import { cleaned, isRefused, madeSafe, safeTasks } from './summaryText.ts';

export interface SummarizerBackend {
  /** `used` is told what the call used, when the answer says so, also when the answer is then refused. */
  summarize(
    p: { system: string; user: string },
    signal: AbortSignal,
    used?: (usage: Usage) => void,
  ): Promise<SummaryText>;
}

// Usage

/** What one call used, as the service counted it: numbers and the id of the model, nothing of the text. */
export type Usage = { model: string; inputTokens: number; outputTokens: number };

// What a model is called by the service or by Claude Code: small letters, digits and a few marks, with the
// family's name in it. Not any word: the id is read from an answer, and nothing of a title or a name that came
// back in its place may reach a log.
const MODEL_ID = /^(?=[a-z0-9.:@-]*claude)[a-z0-9][a-z0-9.:@-]{0,99}$/;
/** The id of a model as it may go into a log, or `unknown`. */
export const modelId = (model: unknown): string =>
  typeof model === 'string' && MODEL_ID.test(model) ? model : 'unknown';
const count = (n: unknown): number => (Number.isSafeInteger(n) && (n as number) >= 0 ? (n as number) : 0);

/**
 * A Usage from what a backend was told. Input counts every part the service names (new, written to and read from
 * its cache), so that it means the same for both backends. Undefined when the answer said nothing about it.
 */
export function usageOf(model: unknown, input: unknown[], output: unknown): Usage | undefined {
  if (!input.some((n) => typeof n === 'number') && typeof output !== 'number') return undefined;
  return {
    model: modelId(model),
    inputTokens: input.reduce<number>((sum, n) => sum + count(n), 0),
    outputTokens: count(output),
  };
}

/** The one log line of a summary: the sums of its calls, the models that answered and how long it took. */
export function usageLine(usages: readonly Usage[], ms: number): string | undefined {
  if (usages.length === 0) return undefined;
  const sum = (key: 'inputTokens' | 'outputTokens') => usages.reduce((total, u) => total + u[key], 0);
  const models = [...new Set(usages.map((u) => u.model))].join('+');
  const took = Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : 0;
  return `summary: tokens in=${sum('inputTokens')} out=${sum('outputTokens')} model=${models} calls=${usages.length} ms=${took}`;
}

/** The form every backend asks for. */
export const SUMMARY_SCHEMA = {
  type: 'object',
  properties: { summary: { type: 'string' }, actionItems: { type: 'string' } },
  required: ['summary', 'actionItems'],
  additionalProperties: false,
} as const;

// Permission

declare const mayCall: unique symbol;
/** Says that one meeting may be sent to Claude, for one summary and soon. Only mayCallSummarizer makes one. */
export type SummaryPermission = { readonly [mayCall]: true };

const given = new WeakMap<object, { meetingId: string; at: number }>();
/** How soon a permission has to be used, and how long the run it was used for may take. */
const PERMISSION_MS = 10 * 60_000;
const RUN_MS = 60 * 60_000;
/** Also false when the clock went back or makes no sense. */
const isWithin = (from: number, now: number, limit: number): boolean =>
  now - from >= 0 && now - from <= limit;

/**
 * Whether the meeting may be sent. `setting` is the summaries switch, `decision` comes from RuleDecision and
 * `clicked` says that the owner asked for a summary of this meeting. With the switch off nothing is sent, whatever
 * the rules say; on, an allow rule needs no click and a meeting no rule speaks about does. Anything that is not
 * known means no. `now` is in milliseconds, from the same clock summarizeMeeting gets.
 */
export function mayCallSummarizer(p: {
  setting: unknown;
  decision: unknown;
  clicked: unknown;
  meetingId: string;
  now: number;
}): SummaryPermission | undefined {
  if (p.setting !== 'ask') return undefined;
  if (p.decision !== 'allow' && !(p.decision === 'ask' && p.clicked === true)) return undefined;
  if (typeof p.meetingId !== 'string' || p.meetingId === '' || !Number.isFinite(p.now)) return undefined;
  const permission = Object.freeze({});
  given.set(permission, { meetingId: p.meetingId, at: p.now });
  return permission as SummaryPermission;
}

// Output

const MAX_TEXT = 50_000;
/** Two texts of the largest size, with every character written as a JSON escape. */
const MAX_RAW = 2 * 6 * MAX_TEXT + 1_000;

const TOO_LONG = 'The answer was longer than a summary may be.';
const NOT_JSON = 'The answer was not one JSON object.';
const WRONG_FIELDS = 'The answer did not have exactly the two texts it should have.';

/** Answers that were checked, so that what a backend checked is not escaped twice. */
const checked = new WeakSet<object>();

/** What a backend answered, made safe for the file. An error says nothing of the answer. */
export function checkSummary(value: unknown): SummaryText | { error: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { error: NOT_JSON };
  const keys = Object.keys(value).sort().join(',');
  const { summary, actionItems } = value as Record<string, unknown>;
  if (keys !== 'actionItems,summary' || typeof summary !== 'string' || typeof actionItems !== 'string')
    return { error: WRONG_FIELDS };
  if (summary.length > MAX_TEXT || actionItems.length > MAX_TEXT) return { error: TOO_LONG };
  if (cleaned(summary) === '') return { error: 'The answer had no summary.' };
  if (isRefused(summary) || isRefused(actionItems))
    return { error: 'The answer had a heading or a mark that belongs to the meeting file.' };
  const summaryText = madeSafe(cleaned(summary));
  const tasks = safeTasks(cleaned(actionItems));
  if (summaryText === undefined || tasks === undefined)
    return { error: 'The answer could not be made safe for a meeting file.' };
  const result = Object.freeze({ summary: summaryText, actionItems: tasks });
  checked.add(result);
  return result;
}

export function parseSummaryOutput(raw: string): SummaryText | { error: string } {
  if (raw.length > MAX_RAW) return { error: TOO_LONG };
  try {
    return checkSummary(JSON.parse(raw));
  } catch {
    return { error: NOT_JSON };
  }
}

/** The answer as a backend returns it. */
export function acceptSummary(result: SummaryText | { error: string }): SummaryText {
  if ('error' in result) throw new SummaryError('bad-output');
  return result;
}

// Summarizing

const MAX_CHARS = 400_000;
const MAX_PARTS = 20;
/** Where a phrase starts in a Transcript section. */
const PHRASE = /^(?=\[\d{2,}:\d\d:\d\d\] )/m;

const size = (p: SummaryPrompt): number => p.system.length + p.user.length;

/** One call, with every failure a SummaryError and the answer checked once. */
async function askBackend(
  backend: SummarizerBackend,
  prompt: SummaryPrompt,
  signal: AbortSignal,
  used?: (usage: Usage) => void,
): Promise<SummaryText> {
  let answer: unknown;
  let onAbort = () => {};
  // Not waited for past the signal, also when the backend does not listen to it.
  const stopped = new Promise<never>((_, reject) => {
    onAbort = () => reject(new SummaryError('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    answer = await Promise.race([backend.summarize(prompt, signal, used), stopped]);
  } catch (e) {
    if (signal.aborted) throw new SummaryError('aborted');
    throw e instanceof SummaryError ? e : new SummaryError('unexpected');
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  if (signal.aborted) throw new SummaryError('aborted');
  if (typeof answer === 'object' && answer !== null && checked.has(answer)) return answer as SummaryText;
  return acceptSummary(checkSummary(answer));
}

/** Uses up a permission, which must be for `meetingId` and still fresh. */
function spendPermission(permission: SummaryPermission, meetingId: string, now: number): void {
  const permitted = given.get(permission);
  given.delete(permission); // one run, whatever becomes of it
  if (permitted === undefined || permitted.meetingId !== meetingId) throw new SummaryError('not-allowed');
  if (!isWithin(permitted.at, now, PERMISSION_MS)) throw new SummaryError('permission-expired');
}

/**
 * The synthesis paragraph of a brief (buildBriefPrompt), for a meeting the permission was given for by its event id.
 * Only the summary of the answer is used. An answer far longer than it was asked for is refused, never cut.
 */
export async function synthesizeBrief(p: {
  ev: CalendarEvent;
  notes: BriefNote[];
  language: 'pt' | 'en';
  backend: SummarizerBackend;
  permission: SummaryPermission;
  signal: AbortSignal;
  now: () => number;
  newCode?: () => string;
}): Promise<string> {
  spendPermission(p.permission, p.ev.id, p.now());
  const prompt = buildBriefPrompt({ ev: p.ev, notes: p.notes, language: p.language }, p.newCode);
  if (size(prompt) > MAX_CHARS) throw new SummaryError('too-long');
  if (p.signal.aborted) throw new SummaryError('aborted');
  const { summary } = await askBackend(p.backend, prompt, p.signal);
  if (summary.length > 2 * SYNTHESIS_CHARS) throw new SummaryError('bad-output');
  return summary;
}

/** Whole phrases, as many in each part as fit in `room`. Joined with line breaks the parts are the transcript. */
function split(transcript: string, room: number): string[] {
  const parts: string[] = [];
  let part: string | undefined;
  for (const found of transcript.split(PHRASE)) {
    const phrase = found.replace(/\n$/, '');
    if (part !== undefined && part.length + 1 + phrase.length <= room) part += `\n${phrase}`;
    else {
      if (part !== undefined) parts.push(part);
      part = phrase;
    }
    if (part.length > room) throw new SummaryError('too-long');
  }
  return part === undefined ? parts : [...parts, part];
}

/**
 * Summarizes one meeting. `maxChars` limits what one call sends, system text included. A longer meeting is
 * summarized in parts that are combined once. Nothing is ever left out: what does not fit is a SummaryError, and
 * so is every other failure. `newCode` is for tests.
 */
export async function summarizeMeeting(p: {
  input: SummaryPromptInput;
  backend: SummarizerBackend;
  permission: SummaryPermission;
  signal: AbortSignal;
  maxChars?: number;
  /** The clock the permission was given by, in milliseconds. */
  now: () => number;
  newCode?: () => string;
  /** Told what each call used. */
  used?: (usage: Usage) => void;
}): Promise<SummaryText> {
  const { input, backend, signal, newCode, used, maxChars = MAX_CHARS } = p;
  const startedAt = p.now();
  spendPermission(p.permission, input.front.id, startedAt);

  const ask = async (prompt: SummaryPrompt): Promise<SummaryText> => {
    if (size(prompt) > maxChars) throw new SummaryError('too-long');
    if (signal.aborted) throw new SummaryError('aborted');
    if (!isWithin(startedAt, p.now(), RUN_MS)) throw new SummaryError('run-too-long');
    return askBackend(backend, prompt, signal, used);
  };

  if (input.transcript.trim() === '' && input.notes.trim() === '')
    throw new SummaryError('nothing-to-summarize');
  if (!Number.isFinite(maxChars)) throw new SummaryError('bad-input');
  const whole = buildSummaryPrompt(input, newCode);
  if (size(whole) <= maxChars) return ask(whole);

  const empty = buildPartPrompt(input, { text: '', number: MAX_PARTS, of: MAX_PARTS }, newCode);
  const texts = split(input.transcript, maxChars - size(empty));
  if (texts.length > MAX_PARTS) throw new SummaryError('too-long');
  // Checked before the first call, with every part as long as it is allowed to be, so that nothing is sent for a
  // meeting whose parts could not be combined.
  const longest = { summary: 'x'.repeat(PART_CHARS), actionItems: '' };
  if (
    size(
      buildCombinePrompt(
        input,
        texts.map(() => longest),
        newCode,
      ),
    ) > maxChars
  )
    throw new SummaryError('too-long');

  const parts: SummaryText[] = [];
  for (const [i, text] of texts.entries()) {
    parts.push(await ask(buildPartPrompt(input, { text, number: i + 1, of: texts.length }, newCode)));
  }
  const last = buildCombinePrompt(input, parts, newCode);
  if (size(last) > maxChars) throw new SummaryError('parts-too-long'); // a part was longer than it was told
  return ask(last);
}

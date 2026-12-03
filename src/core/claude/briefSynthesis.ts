import type { CalendarEvent, RuleDecision } from '../../shared/types.ts';
import type { BriefNote } from './prompt.ts';
import { mayCallSummarizer, type SummarizerBackend, synthesizeBrief } from './summarizer.ts';
import { SummaryError } from './summaryError.ts';
import type { SummarySetting } from './summaryRunner.ts';

// Claude's short synthesis at the top of a brief. It is the one other thing besides a summary that sends text out,
// so it goes through the same permission: only when the summaries setting is on and the rules allow the meeting.
// What it is given is chosen by the brief runner: only past notes that were summarized by Claude already and are
// not held. A failure, or no answer in time, means a brief without it.

export type PastNote = BriefNote & { languages: string[] };

/** The brief waits for it, and it is due 10 minutes before the meeting. */
export const SYNTHESIS_TIMEOUT_MS = 3 * 60_000;

export type BriefSynthesisDeps = {
  setting(): SummarySetting;
  /** Throws SummaryError when there is none to use. */
  backend(): Promise<SummarizerBackend>;
  now(): number;
  after(ms: number, then: () => void): () => void;
  timeoutMs?: number;
  /** Codes only. */
  log(line: string): void;
};

export type Synthesize = (
  ev: CalendarEvent,
  decision: RuleDecision,
  notes: PastNote[],
) => Promise<string | undefined>;

export function createBriefSynthesis(deps: BriefSynthesisDeps): Synthesize {
  return async (ev, decision, notes) => {
    if (decision.summary !== 'allow' || notes.length === 0) return undefined;
    const permission = mayCallSummarizer({
      setting: deps.setting(),
      decision: decision.summary,
      clicked: false,
      meetingId: ev.id,
      now: deps.now(),
    });
    if (permission === undefined) return undefined;
    const stop = new AbortController();
    const cancel = deps.after(deps.timeoutMs ?? SYNTHESIS_TIMEOUT_MS, () => stop.abort());
    try {
      const backend = await deps.backend();
      return await synthesizeBrief({
        ev,
        notes: notes.map(({ languages: _languages, ...note }) => note),
        language: notes[0]?.languages[0] === 'pt' ? 'pt' : 'en',
        backend,
        permission,
        signal: stop.signal,
        now: deps.now,
      });
    } catch (error) {
      deps.log(`briefs: no synthesis (${error instanceof SummaryError ? error.code : 'unexpected'})`);
      return undefined;
    } finally {
      cancel();
    }
  };
}

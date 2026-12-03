import type { CalendarEvent, MeetingFront, Rule, RuleDecision } from '../../shared/types.ts';
import { parseMeeting } from '../meetingFile/format.ts';
import { ownerNotesOf } from '../meetingFile/index.ts';
import type { RuleFacts } from '../meetingFile/live.ts';
import type { WriteResult } from '../meetingFile/safeFolder.ts';
import { ownedSections } from '../meetingFile/sections.ts';
import type { MeetingChange } from '../meetingFile/writer.ts';
import { matchRules } from '../rules/rules.ts';
import { eventOfMeeting } from './digestRunner.ts';
import type { SummaryPromptInput } from './prompt.ts';
import {
  mayCallSummarizer,
  type SummarizerBackend,
  summarizeMeeting,
  type Usage,
  usageLine,
} from './summarizer.ts';
import { SummaryError } from './summaryError.ts';

// The summary of each meeting file that is finished (design section 11, goal 16). The rules and the summaries
// setting decide: block makes no call, ask waits for the owner's Yes, allow runs at once. Only the Summary and
// Action items sections and the `summary` key are ever written, after the file is read again. Nothing of a meeting
// goes into a log line or a notice: those hold codes and fixed sentences only.

/** The summaries switch: 'ask' is on, 'off' is off (settings/schema.ts). */
export type SummarySetting = 'ask' | 'off';
/** offer: summarized only on a click of the owner, whatever the setting, and offered without a notice. */
export type SummaryDecision = Pick<RuleDecision, 'summary' | 'uncheckedRules'> & { offer?: true };

/** The notice of an ask. It may show on a locked screen, so it never names the meeting. */
export const SUMMARY_ASK_TEXT = 'A meeting can be summarized by Claude. Open Anotaçaí to choose.';
const EDITED =
  'The Summary or Action items of this meeting already hold text, so Anotaçaí did not replace them. Empty both to let it write a summary.';
const NOT_WRITTEN = 'The summary could not be written into the meeting file, so it was left as it was.';
const NOT_READ = 'The meeting file could not be read, so no summary was made.';
/** Longer than any summary may take; the backends stop each call much sooner. */
export const SUMMARY_TIMEOUT_MS = 65 * 60_000;

/**
 * What the rules say of summarizing a meeting, from what its file says and, when it is still in the calendar, from
 * its event. A block in either wins, and so does a never-record rule. Allow needs both to allow, and a meeting without an event is never allowed
 * by a rule. An import is never allowed by a rule either: it is asked (ruling of the import lane).
 */
export function summaryDecision(p: {
  front: MeetingFront;
  /** What app data keeps of the meeting's event (live.ts savedRuleFacts). */
  facts?: RuleFacts;
  /** The owner kept its recording after a never-record rule held it (sessionDir.ts OWNER_KEPT). */
  kept?: boolean;
  live?: CalendarEvent;
  rules: unknown;
  gongAddress?: string;
  /** The setting of that name, for a rule by outsideAttendee. */
  ownDomains?: readonly unknown[];
}): SummaryDecision {
  const rules = p.rules as Rule[];
  const decide = (ev: CalendarEvent) => matchRules(ev, rules, p.gongAddress, p.ownDomains ?? []);
  const decisions = [decide(eventOfMeeting(p.front, p.facts))];
  if (p.live) decisions.push(decide(p.live));
  const uncheckedRules = [...new Set(decisions.flatMap((d) => d.uncheckedRules))];
  if (decisions.some((d) => d.summary === 'block')) return { summary: 'block', uncheckedRules };
  // A meeting that is never recorded is never summarized either: it is not even asked. One whose recording the
  // owner kept is offered, and runs only on a click.
  if (decisions.some((d) => d.record === 'never'))
    return p.kept ? { summary: 'ask', offer: true, uncheckedRules } : { summary: 'block', uncheckedRules };
  const byEvent = p.front.calendar_event_id !== undefined && p.front.source !== 'import';
  const allowed = byEvent && decisions.every((d) => d.summary === 'allow');
  return { summary: allowed ? 'allow' : 'ask', uncheckedRules };
}

export type SummaryItem = {
  id: string;
  title: string;
  /**
   * ask: waits for Yes or Not this one. offer: summaries are off, and a click summarizes it. failed: `message` says
   * why, and Yes tries again. A Not this one to any of them is final: the file says `summary: declined`.
   */
  state: 'ask' | 'offer' | 'running' | 'failed';
  message?: string;
};

export type SummaryFiles = { update(id: string, change: MeetingChange): Promise<WriteResult> };

export type SummaryRunnerDeps = {
  setting(): SummarySetting;
  vocabulary(): string[];
  decide(front: MeetingFront): SummaryDecision;
  /** Whether the recording session is held. Anything but a clear no counts as yes. */
  held(meeting: { id: string; dir?: string }): boolean;
  /** The writer of the meetings folder in use. */
  files(): SummaryFiles;
  /** The backend of the settings. Throws SummaryError when there is none to use. */
  backend(): Promise<SummarizerBackend>;
  /** Milliseconds. */
  now(): number;
  after(ms: number, then: () => void): () => void;
  timeoutMs?: number;
  /** A notice for the owner, with a fixed sentence. */
  tell(what: { kind: 'ask' | 'failed'; text: string }): void;
  /** What items() gives has changed. */
  changed(): void;
  /** Codes only. */
  log(line: string): void;
  /**
   * The runs a quit cut off, kept in app data between starts. A run is in it while it runs; only a quit leaves it
   * there. Without it, nothing is kept.
   */
  cut?: { add(id: string): void; remove(id: string): void; has(id: string): boolean };
};

export type SummaryRunner = {
  /** A meeting file is finished in the folder. */
  finished(meeting: { id: string; dir?: string }): Promise<void>;
  /**
   * At the start of the app: the meetings of the folder whose summary is pending, or off while summaries are off,
   * decided again. Asks come back (one notice for all), a run that a quit cut off runs again once, offers show.
   */
  restore(meetings: { id: string; dir?: string }[]): Promise<void>;
  /** The owner's Yes or Not this one. False when nothing was asked of that meeting. */
  answer(id: string, yes: boolean): Promise<boolean>;
  /** The meetings that wait for the owner, run, or failed. */
  items(): SummaryItem[];
  /** The owner deleted the recording: what waits for it goes, and one that runs stops without a word. */
  forget(id: string): void;
  /** Stops every summary that runs, when the app quits. */
  stop(): void;
  /** Waits for what was started so far. */
  settled(): Promise<void>;
};

type Item = SummaryItem & { dir?: string };
type Read = { ok: true; text: string; front: MeetingFront } | { ok: false; code: string };

const codeOf = (error: unknown): string =>
  error instanceof SummaryError ? error.code : ((error as { code?: unknown })?.code as string) || 'unknown';

/** Both sections are empty. A file whose sections cannot be found is not one to write. */
function untouched(text: string | undefined): boolean {
  if (text === undefined) return false;
  try {
    const owned = ownedSections(text);
    return owned.read('Summary').trim() === '' && owned.read('Action items').trim() === '';
  } catch {
    return false;
  }
}

export function createSummaryRunner(deps: SummaryRunnerDeps): SummaryRunner {
  const items = new Map<string, Item>();
  /** Ids being read or decided, so that a second call for one waits for nothing and sends nothing. */
  const busy = new Set<string>();
  const kept = new Set<string>();
  const cut = deps.cut ?? {
    add: (id) => kept.add(id),
    remove: (id) => kept.delete(id),
    has: (id) => kept.has(id),
  };
  const safely = (work: () => void): void => {
    try {
      work();
    } catch {
      deps.log('summary: cut-off runs not kept');
    }
  };
  let quitting = false;
  const running = new Map<string, AbortController>();
  const forgotten = new Set<string>(); // deleted by the owner in this run: never asked, written or told again
  const work = new Set<Promise<void>>();

  const track = (job: Promise<void>): Promise<void> => {
    const done = job.catch(() => {});
    work.add(done);
    void done.finally(() => work.delete(done));
    return done;
  };

  const held = (meeting: { id: string; dir?: string }): boolean => {
    try {
      return deps.held(meeting) !== false;
    } catch {
      return true;
    }
  };

  async function read(id: string): Promise<Read> {
    let seen: string | undefined;
    const result = await deps.files().update(id, {
      when: (text) => {
        seen = text;
        return false;
      },
    });
    if (!result.ok) return { ok: false, code: result.code };
    if (seen === undefined) return { ok: false, code: 'not-found' };
    try {
      return { ok: true, text: seen, front: parseMeeting(seen).front };
    } catch (error) {
      return { ok: false, code: codeOf(error) };
    }
  }

  async function setKey(id: string, summary: MeetingFront['summary']): Promise<void> {
    const result = await deps.files().update(id, { front: { summary } });
    if (!result.ok) deps.log(`summary: key not written (${result.code})`);
  }

  function fail(item: SummaryItem, code: string, message: string): void {
    if (forgotten.has(item.id)) return;
    item.state = 'failed';
    item.message = message;
    deps.log(`summary: failed (${code})`);
    deps.tell({ kind: 'failed', text: message });
    deps.changed();
  }

  /**
   * Runs when the setting and the rules allow it now. `mode`: auto when a file was just finished, restore at the
   * start of the app (no notice for each), yes for the owner's click. A click on an offer (summaries off, "off until
   * clicked") is the one click that counts while summaries are off.
   */
  async function decideAndRun(item: Item, mode: 'auto' | 'restore' | 'yes'): Promise<void> {
    const file = await read(item.id);
    if (forgotten.has(item.id)) return;
    if (!file.ok) {
      items.delete(item.id);
      deps.log(`summary: not read (${file.code})`);
      deps.changed();
      return;
    }
    const drop = (): void => {
      items.delete(item.id);
      deps.changed();
    };
    // A run a quit cut off goes on by itself, once: the mark goes now, and its run does not set it again.
    let resumed = false;
    if (mode === 'restore') {
      try {
        resumed = cut.has(item.id);
      } catch {
        resumed = false;
      }
      if (resumed) safely(() => cut.remove(item.id));
    }
    const clicked = mode === 'yes' || resumed;
    const offered = mode === 'yes' && item.state === 'offer';
    // Anything else that is pending at a start is asked: a setting or a rule that came later does not send it.
    const asked = mode === 'restore' && !resumed;
    // Done, or the owner said Not this one: nothing asks, offers or rewrites it, whatever the switch and the rules.
    if (held(item) || file.front.summary === 'done' || file.front.summary === 'declined') return drop();
    const decision = deps.decide(file.front);
    if (decision.summary === 'block') {
      drop();
      if (file.front.summary !== 'off') await setKey(item.id, 'off');
      return;
    }
    item.title = file.front.title;
    // An offer of the rules (summaryDecision) waits for a click whatever the setting, without a notice.
    if (decision.offer && !clicked) {
      item.state = 'offer';
      items.set(item.id, item);
      deps.changed();
      return;
    }
    const setting = deps.setting();
    if (setting === 'off' && !offered) {
      // Final, whatever the rules say, and a Yes to an ask from before does not count. A meeting that just ended
      // or is in the folder is offered instead, without a notice: it is summarized only on a click.
      if (clicked) return drop();
      if (file.front.summary === 'pending') await setKey(item.id, 'off');
      item.state = 'offer';
      items.set(item.id, item);
      deps.changed();
      return;
    }
    // One that is off (the switch when it ended, a rule, a Not this one of a build before) is not asked again.
    if (file.front.summary === 'off' && !offered) return drop();
    // An import always needs the owner's Yes, whatever a rule says.
    const imported = file.front.source === 'import';
    const permission = mayCallSummarizer({
      setting: imported || offered || asked ? 'ask' : setting,
      decision: (imported || asked) && decision.summary === 'allow' ? 'ask' : decision.summary,
      clicked,
      meetingId: item.id,
      now: deps.now(),
    });
    if (permission === undefined) {
      if (clicked) return drop();
      item.state = 'ask';
      items.set(item.id, item);
      if (mode === 'auto') deps.tell({ kind: 'ask', text: SUMMARY_ASK_TEXT });
      deps.changed();
      return;
    }
    if (!untouched(file.text)) {
      items.set(item.id, item);
      fail(item, 'edited', EDITED);
      return;
    }

    item.state = 'running';
    delete item.message;
    items.set(item.id, item);
    deps.changed();
    const stop = new AbortController();
    running.set(item.id, stop);
    if (!resumed) safely(() => cut.add(item.id));
    let timedOut = false;
    const usages: Usage[] = [];
    const began = deps.now();
    const cancel = deps.after(deps.timeoutMs ?? SUMMARY_TIMEOUT_MS, () => {
      timedOut = true;
      stop.abort();
    });
    try {
      const front = file.front;
      const owned = ownedSections(file.text);
      const input: SummaryPromptInput = {
        front,
        notes: ownerNotesOf(file.text),
        transcript: owned.read('Transcript'),
        vocabulary: deps.vocabulary(),
        language: front.languages[0] === 'pt' ? 'pt' : 'en',
      };
      const backend = await deps.backend();
      const text = await summarizeMeeting({
        input,
        backend,
        permission,
        signal: stop.signal,
        now: deps.now,
        used: (usage) => usages.push(usage),
      });
      const result = await deps.files().update(item.id, {
        front: { summary: 'done' },
        sections: { Summary: text.summary, 'Action items': text.actionItems },
        when: (now) =>
          untouched(now) && !held(item) && !forgotten.has(item.id) && (offered || deps.setting() !== 'off'),
      });
      if (!result.ok) return fail(item, result.code, NOT_WRITTEN);
      if (!result.changed) return fail(item, 'edited', EDITED);
      items.delete(item.id);
      deps.log('summary: written');
      deps.changed();
    } catch (error) {
      const code = timedOut ? 'timeout' : codeOf(error);
      const sentence =
        error instanceof SummaryError && !timedOut ? error.message : new SummaryError('timeout').message;
      fail(item, code, timedOut || error instanceof SummaryError ? sentence : NOT_READ);
    } finally {
      // Once per summary, whatever became of it: what its calls used, in numbers only.
      const line = usageLine(usages, deps.now() - began);
      if (line !== undefined) deps.log(line);
      cancel();
      running.delete(item.id);
      if (!quitting) safely(() => cut.remove(item.id));
    }
  }

  /** Decides one meeting unless it is decided or listed already. True when it was started. */
  function start(meeting: { id: string; dir?: string }, mode: 'auto' | 'restore'): Promise<void> | undefined {
    if (items.has(meeting.id) || busy.has(meeting.id) || forgotten.has(meeting.id)) return undefined;
    busy.add(meeting.id);
    const item: Item = { id: meeting.id, title: '', state: 'ask', ...(meeting.dir && { dir: meeting.dir }) };
    return track(decideAndRun(item, mode).finally(() => busy.delete(meeting.id)));
  }

  return {
    finished: (meeting) => start(meeting, 'auto') ?? Promise.resolve(),
    async restore(meetings) {
      const before = new Set([...items.values()].filter((i) => i.state === 'ask').map((i) => i.id));
      await Promise.all(meetings.map((m) => start(m, 'restore')));
      // One notice for all the asks that came back, never one for each.
      if ([...items.values()].some((i) => i.state === 'ask' && !before.has(i.id)))
        deps.tell({ kind: 'ask', text: SUMMARY_ASK_TEXT });
    },
    async answer(id, yes) {
      const item = items.get(id);
      if (!item || item.state === 'running' || busy.has(id)) return false;
      if (!yes) {
        items.delete(id);
        deps.changed();
        // Its own word, not `off`: with summaries off, a file that says off is offered again at every start.
        await track(setKey(id, 'declined'));
        return true;
      }
      busy.add(id);
      void track(decideAndRun(item, 'yes').finally(() => busy.delete(id)));
      return true;
    },
    items: () => [...items.values()].map(({ dir: _dir, ...item }) => ({ ...item })),
    forget(id) {
      forgotten.add(id);
      running.get(id)?.abort();
      if (items.delete(id)) deps.changed();
    },
    stop() {
      quitting = true;
      for (const controller of running.values()) controller.abort();
    },
    async settled() {
      while (work.size > 0) await Promise.all([...work]);
    },
  };
}

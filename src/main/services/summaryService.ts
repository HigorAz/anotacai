import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { anthropicApiBackend } from '../../core/claude/backends/anthropicApi.ts';
import { checkCliPath, claudeCliBackend } from '../../core/claude/backends/claudeCli.ts';
import { createBriefSynthesis, type Synthesize } from '../../core/claude/briefSynthesis.ts';
import { findClaudeCli } from '../../core/claude/cliPath.ts';
import { heldMeeting } from '../../core/claude/digestRunner.ts';
import type { SummarizerBackend } from '../../core/claude/summarizer.ts';
import { SummaryError } from '../../core/claude/summaryError.ts';
import { createSummaryRunner, type SummaryItem, summaryDecision } from '../../core/claude/summaryRunner.ts';
import { sameId } from '../../core/meetingFile/frontLimits.ts';
import { type FinishedMeeting, savedRuleFacts } from '../../core/meetingFile/live.ts';
import { MeetingWriter } from '../../core/meetingFile/writer.ts';
import { realDisk, replaceFile } from '../../core/recording/disk.ts';
import { isDeleted, isHeld, isOwnerKept, isSafeName } from '../../core/recording/sessionDir.ts';
import { matchRules } from '../../core/rules/rules.ts';
import type { SecretStore } from '../../core/secrets.ts';
import type { SettingsService } from '../../core/settings/service.ts';
import type { ClaudeView } from '../../shared/ipc.ts';
import type { CalendarEvent, MeetingIndex, Rule } from '../../shared/types.ts';
import { anthropicSender } from '../claude/anthropicSdk.ts';

// Summaries and the brief synthesis in the app: core/claude/summaryRunner.ts and briefSynthesis.ts decide; this
// gives them the settings, the calendar, the session folders, the meeting files and the backend of the settings.
// The API key lives in the SecretStore only. It goes in through setKey and is never given back: answers say only
// whether there is one. No electron here: app.ts shows the notices.

export const API_KEY_SECRET = 'claude-api-key';
const BAD_KEY = 'That is not an API key: it has spaces or characters a key does not have.';
const KEY = /^[\x21-\x7e]{1,500}$/;
/** How far back the asks and offers of the folder come back at the start. */
const RESTORE_MS = 14 * 86_400_000;

export type SummaryParts = {
  settings: SettingsService;
  secrets: Pick<SecretStore, 'read' | 'write' | 'remove'>;
  events: () => CalendarEvent[];
  meetingsFolder: () => string;
  sessionsRoot: string;
  /** In app data: the ids of the runs a quit cut off. */
  cutFile: string;
  platform: NodeJS.Platform;
  /** What Claude Code is looked for with, and the few names it is given. */
  env: Record<string, string | undefined>;
  tell: (what: { kind: 'ask' | 'failed'; text: string }) => void;
  changed: () => void;
  /** Codes only. */
  log: (line: string) => void;
  /** The index of a meetings folder (IndexKeeper), for the asks and offers at the start. */
  index: (folder: string) => Promise<MeetingIndex>;
  /** The dialog of Choose...: a file the owner picked, or undefined. */
  choose?: () => Promise<string | undefined>;
  /** The test build: the API on 127.0.0.1, and no real Claude Code is ever looked for. */
  test?: { apiFetch?: typeof fetch; findCli?: () => Promise<string | undefined> };
};

export function startSummaries(parts: SummaryParts) {
  const writers = new Map<string, MeetingWriter>();
  const writer = (): MeetingWriter => {
    const folder = parts.meetingsFolder();
    let found = writers.get(folder);
    if (!found) {
      found = new MeetingWriter(folder);
      writers.set(folder, found);
    }
    return found;
  };

  const lookForCli = (): Promise<string | undefined> =>
    parts.test?.findCli
      ? parts.test.findCli()
      : findClaudeCli(parts.platform, parts.env, (path) => checkCliPath(path, parts.platform));

  /** The stored path, else the one found now, which is then stored. */
  async function cliPath(): Promise<string | undefined> {
    const stored = parts.settings.current().claudePath;
    if (stored !== undefined) return stored;
    const found = await lookForCli();
    if (found !== undefined) parts.settings.set({ claudePath: found });
    return found;
  }

  /**
   * The stored Claude Code, checked now. One that is gone is looked for once more, and what is found is stored.
   * Throws the SummaryError of the check.
   */
  async function usableCli(): Promise<string> {
    const path = await cliPath();
    if (path === undefined) throw new SummaryError('cli-missing');
    try {
      await checkCliPath(path, parts.platform);
      return path;
    } catch (error) {
      if (!(error instanceof SummaryError) || error.code !== 'cli-missing') throw error;
    }
    const found = await lookForCli();
    if (found === undefined || found === path) throw new SummaryError('cli-missing');
    parts.settings.set({ claudePath: found });
    return found;
  }

  async function backend(): Promise<SummarizerBackend> {
    const s = parts.settings.current();
    if (s.summaryBackend === 'api') {
      const key = await parts.secrets.read(API_KEY_SECRET);
      if (key.state !== 'found') throw new SummaryError('no-key');
      const send = anthropicSender({
        apiKey: key.text,
        ...(parts.test?.apiFetch && { fetch: parts.test.apiFetch }),
      });
      return anthropicApiBackend(send, s.summaryModel);
    }
    const path = await usableCli();
    return claudeCliBackend({ path, model: s.summaryModel, env: parts.env, platform: parts.platform });
  }

  // A recording the owner deleted is held from Claude for good: nothing of it is read, sent or written.
  const sessionHeld = (id: string, dir?: string): boolean => {
    const at = dir ?? (isSafeName(id) ? join(parts.sessionsRoot, id) : undefined);
    return at !== undefined && (isHeld(at) || isDeleted(at));
  };

  const ownerKept = (id: string): boolean => isSafeName(id) && isOwnerKept(join(parts.sessionsRoot, id));

  const after = (ms: number, then: () => void) => {
    const timer = setTimeout(then, ms);
    return () => clearTimeout(timer);
  };

  /** The runs a quit cut off, as a JSON list of ids. One that cannot be read holds none. */
  const readCut = (): string[] => {
    try {
      const ids: unknown = JSON.parse(readFileSync(parts.cutFile, 'utf8'));
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  };
  const writeCut = (ids: string[]): void => replaceFile(realDisk, parts.cutFile, JSON.stringify(ids));
  const cut = {
    add: (id: string) => writeCut([...new Set([...readCut(), id])]),
    remove: (id: string) => {
      const ids = readCut();
      if (ids.includes(id)) writeCut(ids.filter((other) => other !== id));
    },
    has: (id: string) => readCut().includes(id),
  };

  const runner = createSummaryRunner({
    cut,
    setting: () => parts.settings.current().summaries,
    vocabulary: () => parts.settings.current().vocabulary.map((v) => v.term),
    decide(front) {
      const { rules, gongAddress, ownDomains } = parts.settings.current();
      const id = front.calendar_event_id;
      const live = id === undefined ? undefined : parts.events().find((e) => sameId(e.id, id));
      const facts = savedRuleFacts(parts.sessionsRoot, front.id);
      return summaryDecision({
        front,
        ...(facts && { facts }),
        kept: ownerKept(front.id),
        ...(live && { live }),
        rules,
        ...(gongAddress !== undefined && { gongAddress }),
        ownDomains,
      });
    },
    held: (meeting) => sessionHeld(meeting.id, meeting.dir),
    files: writer,
    backend,
    now: () => Date.now(),
    after,
    tell: parts.tell,
    changed: parts.changed,
    log: parts.log,
  });

  const synthesize: Synthesize = createBriefSynthesis({
    setting: () => parts.settings.current().summaries,
    backend,
    now: () => Date.now(),
    after,
    log: parts.log,
  });

  /** A past note held from Claude: its session is held, or a rule never records or does not summarize it. */
  const heldNote = (meeting: MeetingIndex['meetings'][number]): boolean =>
    heldMeeting(meeting, {
      sessionHeld: (id) => sessionHeld(id),
      facts: (id) => savedRuleFacts(parts.sessionsRoot, id),
      ownerKept,
      decide: (ev) =>
        matchRules(
          ev,
          parts.settings.current().rules as Rule[],
          parts.settings.current().gongAddress,
          parts.settings.current().ownDomains,
        ),
    });

  async function view(problem?: string): Promise<ClaudeView> {
    const key = await parts.secrets.read(API_KEY_SECRET);
    const path =
      parts.settings.current().summaryBackend === 'cli'
        ? await cliPath()
        : parts.settings.current().claudePath;
    return {
      keySet: key.state === 'found',
      cliFound: path !== undefined,
      ...(path !== undefined && { cliPath: path }),
      ...(problem !== undefined && { problem }),
    };
  }

  return {
    /**
     * At the start of the app: the meetings of the last 14 days whose summary is pending come back as asks (or run,
     * when the rules allow them); with summaries off, those that are off are offered. One the owner said Not this
     * one to (`declined`) is neither.
     */
    async restore(now: number): Promise<void> {
      const index = await parts.index(parts.meetingsFolder());
      const off = parts.settings.current().summaries === 'off';
      const recent = index.meetings.filter((m) => {
        const at = Date.parse(m.start);
        return (
          at <= now && now - at <= RESTORE_MS && (m.summary === 'pending' || (off && m.summary === 'off'))
        );
      });
      await runner.restore(recent.map((m) => ({ id: m.id })));
    },
    finished(meeting: FinishedMeeting): void {
      void runner.finished({ id: meeting.id, dir: meeting.dir });
    },
    /** The owner's Yes or Not this one. False when nothing waits for an answer. */
    answer(id: string, yes: boolean): boolean {
      const item = runner.items().find((i) => i.id === id);
      if (!item || item.state === 'running') return false;
      void runner.answer(id, yes);
      return true;
    },
    items: (): SummaryItem[] => runner.items(),
    /** The owner deleted the recording: its ask or offer goes, and a summary that runs is stopped. */
    forget: (id: string) => runner.forget(id),
    synthesize,
    heldNote,
    stop: () => runner.stop(),
    settled: () => runner.settled(),
    handlers: {
      view: () => view(),
      /** The key goes into the store. Only whether there is one comes back. */
      async setKey(text: string): Promise<ClaudeView> {
        const key = text.trim();
        if (!KEY.test(key)) return view(BAD_KEY);
        const saved = await parts.secrets.write(API_KEY_SECRET, key);
        if (saved !== 'saved') parts.log(`summary: key not saved (${saved})`);
        return view(saved === 'saved' ? undefined : 'The key could not be saved on this computer.');
      },
      async removeKey(): Promise<ClaudeView> {
        await parts.secrets.remove(API_KEY_SECRET);
        return view();
      },
      /** Looks for Claude Code again, in place of the path stored. */
      async findCli(): Promise<ClaudeView> {
        const found = await lookForCli();
        if (found !== undefined) parts.settings.set({ claudePath: found });
        return view(found === undefined ? 'Claude Code was not found. Choose where it is.' : undefined);
      },
      /** The file the owner chose, once the check accepts it. */
      async chooseCli(): Promise<ClaudeView> {
        const chosen = await parts.choose?.();
        if (chosen === undefined) return view();
        try {
          await checkCliPath(chosen, parts.platform);
        } catch (error) {
          return view(
            error instanceof SummaryError ? error.message : new SummaryError('cli-not-runnable').message,
          );
        }
        parts.settings.set({ claudePath: chosen });
        return view();
      },
    },
  };
}

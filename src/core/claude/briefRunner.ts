import { lstat, realpath } from 'node:fs/promises';
import { dirname, extname, sep } from 'node:path';
import type { CalendarEvent, MeetingIndex, RuleDecision } from '../../shared/types.ts';
import type { ReminderView } from '../display/reminderDesk.ts';
import { storedId } from '../meetingFile/frontLimits.ts';
import { type ReadMeetingResult, readMeeting } from '../meetingFile/index.ts';
import type { WriteResult } from '../meetingFile/safeFolder.ts';
import { BriefWriter, buildBrief, loadActionItems, type Related, relatedMeetings } from './brief.ts';
import type { PastNote, Synthesize } from './briefSynthesis.ts';

const MINUTE = 60_000;
/** A brief that could not be written is tried again after this long, while its meeting has not started. */
export const BRIEF_RETRY_MS = 5 * MINUTE;

export type BriefSettings = { on: boolean; leadMin: number; meetingsFolder: string };

export type BriefRunnerDeps = {
  settings: () => BriefSettings;
  /** The zone of the owner now. */
  zone: () => string;
  /** The addresses of the owner. */
  owner: () => ReadonlySet<string>;
  /** What the rules say of a meeting. */
  decide: (ev: CalendarEvent) => RuleDecision;
  /** The index of the meetings folder (IndexKeeper). */
  index: (folder: string) => Promise<MeetingIndex>;
  read?: (path: string) => Promise<ReadMeetingResult>;
  writer?: (meetingsFolder: string) => {
    write(ev: CalendarEvent, text: string, zone: string): Promise<WriteResult>;
    /** Puts `after` in place of `before`, only while the file holds `before`. */
    replace?(path: string, before: string, after: string): Promise<WriteResult>;
  };
  /** A line with codes only: never a title, a person or text of a meeting. */
  log: (line: string) => void;
  /** A brief is there that was not before: the card can link it. */
  changed: () => void;
  /** Claude's paragraph (briefSynthesis.ts), asked only when the rules allow the meeting. */
  synthesize?: Synthesize;
  /** A past meeting that is held: a rule blocks or never records it, or its session is held. Never sent. */
  heldNote?: (meeting: MeetingIndex['meetings'][number]) => boolean;
};

export type BriefRunner = {
  /** Writes the briefs that are due among the meetings that are shown. Ticks while one runs are run after it. */
  tick(events: CalendarEvent[], now: Date): Promise<void>;
  /** The brief of an event, once it is there. */
  pathFor(eventId: string): string | undefined;
  /** Waits for the briefs and the paragraphs asked for so far. */
  settled(): Promise<void>;
};

/**
 * The shown meetings whose brief is due: between `leadMin` minutes before the start and the start. After a sleep through
 * that point a brief is written late, and not at all once the meeting has started. All-day events and cancelled
 * meetings get none.
 */
export function dueForBrief(
  events: CalendarEvent[],
  now: Date,
  leadMin: number,
  done: ReadonlySet<string>,
): CalendarEvent[] {
  const t = now.getTime();
  return events.filter((ev) => {
    const start = Date.parse(ev.start);
    return (
      !ev.isAllDay &&
      ev.status !== 'cancelled' &&
      !done.has(storedId(ev.id)) &&
      start - leadMin * MINUTE <= t &&
      t < start
    );
  });
}

/** The addresses of the owner: the organizer of the meetings the calendar says the owner organizes. */
export function ownerAddresses(events: CalendarEvent[]): Set<string> {
  const found = new Set<string>();
  for (const ev of events) {
    const mail = ev.myResponse === 'organizer' ? ev.organizer?.email?.trim().toLowerCase() : undefined;
    if (mail) found.add(mail);
  }
  return found;
}

/** A meeting that a rule protects: its brief holds only what the invite says, and links no other note. */
const isHeld = (decision: RuleDecision): boolean =>
  decision.record === 'never' || decision.summary === 'block';

const NO_INDEX: MeetingIndex = { meetings: [], skipped: [] };

const codeOf = (error: unknown): string => {
  if (error instanceof RangeError) return 'zone';
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[\w-]{1,40}$/.test(code) ? code : 'unknown';
};

export function createBriefRunner(deps: BriefRunnerDeps): BriefRunner {
  const read = deps.read ?? ((path: string) => readMeeting(path));
  const writers = new Map<string, ReturnType<NonNullable<BriefRunnerDeps['writer']>>>();
  const writerFor = (folder: string) => {
    let writer = writers.get(folder);
    if (!writer) {
      writer = deps.writer?.(folder) ?? new BriefWriter(folder);
      writers.set(folder, writer);
    }
    return writer;
  };
  /** By stored event id, with the folder it was written for. */
  const paths = new Map<string, { folder: string; path: string }>();
  const failed = new Map<string, { at: number; code: string }>();
  /** Paragraphs that are still to come. */
  const later = new Set<Promise<void>>();

  /** What the synthesis may see of the past notes: only those Claude summarized already, and none that is held. */
  async function pastNotes(related: Related[]): Promise<PastNote[]> {
    const notes: PastNote[] = [];
    for (const { meeting } of related) {
      if (meeting.summary !== 'done') continue;
      let held = true;
      try {
        held = deps.heldNote?.(meeting) !== false;
      } catch {
        // held
      }
      if (held) continue;
      const result = await read(meeting.path);
      if (!result.ok || result.meeting.problems.length > 0) continue;
      notes.push({
        title: meeting.title,
        start: meeting.start,
        summary: result.meeting.summary,
        openItems: result.meeting.actionItems.filter((item) => !item.done).map((item) => item.text),
        languages: meeting.languages,
      });
    }
    return notes;
  }

  async function writeOne(ev: CalendarEvent, now: Date, settings: BriefSettings): Promise<void> {
    const id = storedId(ev.id);
    const zone = deps.zone();
    let result: WriteResult;
    try {
      const owner = deps.owner();
      const decision = deps.decide(ev);
      const held = isHeld(decision);
      const index = held ? NO_INDEX : await deps.index(settings.meetingsFolder);
      const related = relatedMeetings(ev, index, now, { owner, zone });
      const actionItems = await loadActionItems(related, read);
      const options = { owner, zone, folder: settings.meetingsFolder, actionItems };
      const text = buildBrief(ev, index, now, options);
      const writer = writerFor(settings.meetingsFolder);
      result = await writer.write(ev, text, zone);
      // The brief is there on time. Claude's paragraph is added when it comes, never waited for here.
      if (result.ok && result.changed && !held && decision.summary === 'allow' && deps.synthesize) {
        const { synthesize } = deps;
        const path = result.path;
        const job = (async () => {
          const notes = await pastNotes(related);
          if (notes.length === 0) return;
          const synthesis = await synthesize(ev, decision, notes).catch(() => undefined);
          if (synthesis === undefined || !writer.replace) return;
          const added = await writer.replace(
            path,
            text,
            buildBrief(ev, index, now, { ...options, synthesis }),
          );
          if (!added.ok || !added.changed) deps.log('briefs: synthesis not added (changed)');
        })().catch(() => deps.log('briefs: synthesis not added (unknown)'));
        later.add(job);
        void job.finally(() => later.delete(job));
      }
    } catch (error) {
      result = { ok: false, code: codeOf(error) as never, warning: '' };
    }
    if (result.ok) {
      failed.delete(id);
      paths.set(id, { folder: settings.meetingsFolder, path: result.path });
      deps.changed();
      return;
    }
    if (failed.get(id)?.code !== result.code) deps.log(`briefs: not written (${result.code})`);
    failed.set(id, { at: now.getTime(), code: result.code });
  }

  async function once(events: CalendarEvent[], now: Date): Promise<void> {
    const settings = deps.settings();
    if (!settings.on) return;
    const done = new Set<string>();
    for (const [id, { folder }] of paths) if (folder === settings.meetingsFolder) done.add(id);
    for (const [id, { at }] of failed)
      if (now.getTime() >= at && now.getTime() - at < BRIEF_RETRY_MS) done.add(id);
    for (const ev of dueForBrief(events, now, settings.leadMin, done)) await writeOne(ev, now, settings);
  }

  let running: Promise<void> | undefined;
  let next: { events: CalendarEvent[]; now: Date } | undefined;
  async function loop(job: { events: CalendarEvent[]; now: Date }): Promise<void> {
    try {
      for (let at: typeof next = job; at !== undefined; at = next, next = undefined) {
        try {
          await once(at.events, at.now);
        } catch (error) {
          deps.log(`briefs: failed (${codeOf(error)})`);
        }
      }
    } finally {
      running = undefined;
    }
  }

  return {
    tick(events, now) {
      if (running) {
        next = { events, now };
        return running;
      }
      running = loop({ events, now });
      return running;
    },
    async settled() {
      while (running || later.size > 0) await Promise.all([running, ...later]);
    },
    pathFor(eventId) {
      const found = paths.get(storedId(eventId));
      return found?.folder === deps.settings().meetingsFolder ? found.path : undefined;
    },
  };
}

/** The card with a Brief link on the rows whose meeting has a brief. */
export function withBriefs(view: ReminderView, has: (eventId: string) => boolean): ReminderView {
  return { ...view, rows: view.rows.map((row) => (has(row.eventId) ? { ...row, brief: true } : row)) };
}

/**
 * The real path when it is a brief that may be opened: a Markdown file, not a link, right in the briefs folder by its
 * real path. Undefined for anything else.
 */
export async function briefToOpen(path: string, briefsFolder: string): Promise<string | undefined> {
  try {
    if (extname(path).toLowerCase() !== '.md') return undefined;
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) return undefined;
    const root = await realpath(briefsFolder);
    const real = await realpath(path);
    const inside = real.startsWith(root.endsWith(sep) ? root : root + sep) && dirname(real) === root;
    return inside ? real : undefined;
  } catch {
    return undefined;
  }
}

import type { ActionItem, MeetingFront, MeetingIndex, RuleDecision } from '../../shared/types.ts';
import { isoInZone } from '../calendar/zone.ts';
import { type ReadMeetingResult, readMeeting } from '../meetingFile/index.ts';
import type { IndexKeeper } from '../meetingFile/indexKeeper.ts';
import type { RuleFacts } from '../meetingFile/live.ts';
import type { WriteResult } from '../meetingFile/safeFolder.ts';
import { isSafeName } from '../recording/sessionDir.ts';
import type { RuleEvent } from '../rules/rules.ts';
import { type DigestMeeting, DigestWriter, meetingsOnDay, renderDigestBlock } from './digest.ts';
import { knownZone } from './localTime.ts';

/** The local time of day the digest is written at, besides the start of the app and each finished meeting. */
export const DIGEST_AT = '18:00';

export type DigestSettings = {
  on: boolean;
  dailyFolder: string;
  /** Whether a missing daily folder is made: for the default folder, not for one the owner chose. */
  createFolder: boolean;
  meetingsFolder: string;
};

export type DigestRunnerDeps = {
  settings: () => DigestSettings;
  zone: () => string;
  index: (folder: string) => Promise<MeetingIndex>;
  read?: (path: string) => Promise<ReadMeetingResult>;
  writer?: (folder: string) => {
    write(day: string, block: string, options: { createFolder?: boolean }): Promise<WriteResult>;
  };
  /** A meeting that is left out of the digest, title and all (heldMeeting). */
  held?: (meeting: MeetingIndex['meetings'][number]) => boolean;
  /** Tells the owner of a daily note that was left as it is. Once per note and reason, until it is written. */
  tell: (message: string) => void;
  /** A line with codes only. */
  log: (line: string) => void;
};

export type DigestRunner = {
  /** At every display tick: writes today's digest at the first tick and at DIGEST_AT. */
  tick(now: Date): Promise<void>;
  /** A meeting file was finished: writes today's digest, and that of the day the meeting started. */
  meetingFinished(now: Date, start?: string): Promise<void>;
};

/** The local date (`2026-11-24`) of a time in a zone. Throws RangeError for a zone nobody knows. */
export const localDay = (now: Date, zone: string): string =>
  isoInZone(now.getTime(), knownZone(zone)).slice(0, 10);
const localTime = (now: Date, zone: string): string =>
  isoInZone(now.getTime(), knownZone(zone)).slice(11, 16);

/** What makes the file one Anotaçaí does not write until the owner mends it. */
const REFUSALS = new Set([
  'marker-missing',
  'marker-duplicated',
  'marker-out-of-order',
  'marker-hidden',
  'open-code-block',
  'update-refused',
  'not-utf8',
  'not-a-file',
]);

const codeOf = (error: unknown): string => {
  if (error instanceof RangeError) return 'zone';
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[\w-]{1,40}$/.test(code) ? code : 'unknown';
};

export function createDigestRunner(deps: DigestRunnerDeps): DigestRunner {
  const read = deps.read ?? ((path: string) => readMeeting(path));
  const writers = new Map<string, ReturnType<NonNullable<DigestRunnerDeps['writer']>>>();
  const writerFor = (folder: string) => {
    let writer = writers.get(folder);
    if (!writer) {
      writer = deps.writer?.(folder) ?? new DigestWriter(folder);
      writers.set(folder, writer);
    }
    return writer;
  };
  let started = false;
  let setTimeDone: string | undefined; // the day whose DIGEST_AT run was made
  const told = new Set<string>(); // `${folder} ${day} ${code}`
  let queue: Promise<void> = Promise.resolve();

  async function blockFor(day: string, settings: DigestSettings, zone: string): Promise<string> {
    const index = await deps.index(settings.meetingsFolder);
    const meetings: DigestMeeting[] = [];
    const items: ActionItem[] = [];
    const shown = index.meetings.filter((m) => !deps.held?.(m));
    for (const m of meetingsOnDay(day, shown, zone)) {
      const result = await read(m.path);
      if (result.ok) {
        const problems = new Set(result.meeting.problems.map((p) => p.section));
        meetings.push(problems.has('Summary') ? m : { ...m, summaryText: result.meeting.summary });
        if (!problems.has('Action items')) items.push(...result.meeting.actionItems);
      } else meetings.push(m);
    }
    return renderDigestBlock(day, meetings, items, { zone, folder: settings.dailyFolder });
  }

  async function write(day: string, settings: DigestSettings, zone: string): Promise<void> {
    const block = await blockFor(day, settings, zone);
    // A day without meetings only changes a block that is there, so it makes no folder.
    const createFolder = settings.createFolder && block !== '';
    const result = await writerFor(settings.dailyFolder).write(day, block, { createFolder });
    if (!result.ok && block === '' && result.code === 'folder-missing') return;
    const key = (code: string) => `${settings.dailyFolder}\n${day}\n${code}`;
    if (result.ok) {
      for (const k of [...told]) if (k.startsWith(key(''))) told.delete(k);
      return;
    }
    if (told.has(key(result.code))) return;
    told.add(key(result.code));
    deps.log(`digest: not written (${result.code})`);
    if (REFUSALS.has(result.code)) deps.tell(`The daily note ${day}.md was left as it is: ${result.warning}`);
  }

  /** Runs after what is queued, one write at a time. */
  function run(days: (zone: string) => string[]): Promise<void> {
    queue = queue.then(async () => {
      const settings = deps.settings();
      if (!settings.on) return;
      try {
        const zone = deps.zone();
        for (const day of new Set(days(zone))) await write(day, settings, zone);
      } catch (error) {
        deps.log(`digest: failed (${codeOf(error)})`);
      }
    });
    return queue;
  }

  return {
    tick(now) {
      return run((zone) => {
        const day = localDay(now, zone);
        const days: string[] = [];
        if (!started) days.push(day);
        started = true;
        if (localTime(now, zone) >= DIGEST_AT && setTimeDone !== day) {
          setTimeDone = day;
          days.push(day);
        }
        return days;
      });
    },
    meetingFinished(now, start) {
      return run((zone) => {
        const days = [localDay(now, zone)];
        const at = start === undefined ? Number.NaN : Date.parse(start);
        if (!Number.isNaN(at)) days.push(localDay(new Date(at), zone));
        return days;
      });
    },
  };
}

/**
 * What the meeting files are given for a finished file: the index is built again when next asked, and the digest
 * of the day is written. `digest` is asked when it comes, so the app can make the digest after the meeting files.
 */
export function meetingFileHook(parts: {
  keeper: Pick<IndexKeeper, 'changed'>;
  digest: () => Pick<DigestRunner, 'meetingFinished'> | undefined;
  now: () => Date;
}): (meeting: { start: string }) => void {
  return (meeting) => {
    parts.keeper.changed();
    void parts.digest()?.meetingFinished(parts.now(), meeting.start);
  };
}

/**
 * A meeting as the rules see it from its file: what the file says of its event, and its calendar from the facts
 * kept in app data. A meeting without an event (ad hoc, import) is known to be in no calendar; a calendar
 * meeting whose facts are not there has a calendar nobody knows.
 */
export function eventOfMeeting(meeting: MeetingFront, facts?: RuleFacts): RuleEvent {
  const own = meeting.source !== 'calendar';
  return {
    id: meeting.calendar_event_id ?? meeting.id,
    providerId: 'ics',
    calendarId: own ? '' : (facts?.calendarId ?? ''),
    ...(own && { noCalendar: true as const }),
    ...(facts?.starred === true && { starred: true as const }),
    ...(meeting.series_id !== undefined && { seriesId: meeting.series_id }),
    title: meeting.title,
    start: meeting.start,
    end: meeting.end ?? meeting.start,
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'unknown',
    ...(meeting.organizer !== undefined && { organizer: meeting.organizer }),
    attendees: meeting.attendees,
    attendeesKnown: true,
    ...(meeting.join_url !== undefined && { joinUrl: meeting.join_url }),
  };
}

/**
 * Whether a meeting is held from the digest: its recording session is held, or a rule says never to record it or
 * not to summarize it. The rules see the meeting as its file has it, with the facts of its session. Only an id
 * that can be a session folder is looked up as a session.
 */
export function heldMeeting(
  meeting: MeetingFront,
  deps: {
    sessionHeld: (sessionId: string) => boolean;
    decide: (ev: RuleEvent) => RuleDecision;
    facts?: (sessionId: string) => RuleFacts | undefined;
    /** The owner kept the session after a never-record rule held it: that rule no longer holds it back. */
    ownerKept?: (sessionId: string) => boolean;
  },
): boolean {
  const session = isSafeName(meeting.id);
  if (session && deps.sessionHeld(meeting.id)) return true;
  const ev = eventOfMeeting(meeting, session ? deps.facts?.(meeting.id) : undefined);
  const decision = deps.decide(ev);
  const kept = session && deps.ownerKept?.(meeting.id) === true;
  return (decision.record === 'never' && !kept) || decision.summary === 'block';
}

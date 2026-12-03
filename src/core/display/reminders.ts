import type { Agenda, CalendarEvent } from '../../shared/types.ts';
import { agendaEvents, currentUntil } from '../calendar/agenda.ts';
import { joinUrlFor } from '../calendar/join.ts';
import { byStartThenTitle, findOverlaps, startMs } from '../calendar/overlap.ts';
import { isoLike } from '../calendar/zone.ts';
import { displayTitle, NO_TITLE } from './title.ts';

const LATEST = 5 * 60_000; // after the start, such as after wake
const TOGETHER = 60_000;

const MOVED = 5 * 60_000; // starts further apart are two, and a meeting moved by more reminds again

const keyOf = (id: string, start: number): string => `${id}@${start}`;

/**
 * A meeting to remind of. `start` is the one that is due, the first when two are, and may be that of a copy.
 * All `keys` go into `fired`.
 */
export type Reminder = { event: CalendarEvent; start: string; keys: string[] };

const idsOf = (e: CalendarEvent) => new Set([e.id, ...(e.copies ?? []).map((c) => c.id)]);

/** Whether a meeting reminded, under any of its ids, at about this start. */
function firedBefore(fired: ReadonlySet<string>): (e: CalendarEvent, start: number) => boolean {
  const starts = new Map<string, number[]>();
  for (const key of fired) {
    const at = key.lastIndexOf('@');
    const id = key.slice(0, at);
    starts.set(id, [...(starts.get(id) ?? []), Number(key.slice(at + 1))]);
  }
  return (e, start) => [...idsOf(e)].some((id) => starts.get(id)?.some((s) => Math.abs(s - start) <= MOVED));
}

type Span = { start: number; until: number };
type Occurrence = Span & { event: CalendarEvent };

/** When a meeting takes place by each of its copies that counts, earliest first. Starts close to each other are one. */
function occurrences(event: CalendarEvent, counts: (span: Span) => boolean): Occurrence[] {
  const found: Occurrence[] = [];
  const spans = [event, ...(event.copies ?? [])].map((c) => ({ start: startMs(c), until: currentUntil(c) }));
  for (const span of spans.filter(counts).sort((a, b) => a.start - b.start)) {
    const last = found.at(-1);
    if (last && span.start - last.start <= MOVED) last.until = Math.max(last.until, span.until);
    else found.push({ event, ...span });
  }
  return found;
}

const startOf = (o: Occurrence) => ({ ...o.event, start: isoLike(o.start, o.event.start) });

/**
 * The meetings to remind of now, by start: those that start within `leadSec` or started at most 5 minutes
 * ago and are not over, and those that overlap one of them and are due within the next 60 seconds. A merged
 * meeting reminds before every start its copies name. The caller adds the `keys` of each to `fired`, and
 * never takes one out while the app runs.
 */
export function dueReminders(
  agenda: Agenda,
  now: Date,
  leadSec: number,
  fired: ReadonlySet<string>,
): Reminder[] {
  const at = now.getTime();
  const dueAt = (o: Occurrence) => o.start - leadSec * 1000;
  const hasFired = firedBefore(fired);
  const open = agendaEvents(agenda)
    .filter((e) => !e.isAllDay)
    .flatMap((e) =>
      occurrences(e, ({ start, until }) => at - start <= LATEST && at < until && !hasFired(e, start)),
    );
  const due = open.filter((o) => dueAt(o) <= at);
  const chosen = open.filter((o) => dueAt(o) - at <= TOGETHER && due.some((d) => o.start < d.until));
  const reminders = new Map<string, Reminder>();
  for (const o of chosen.sort((a, b) => byStartThenTitle(startOf(a), startOf(b)))) {
    const { event } = o;
    const { start, keys } = reminders.get(event.id) ?? { start: startOf(o).start, keys: [] };
    const more = [...idsOf(event)].map((id) => keyOf(id, o.start));
    reminders.set(event.id, { event, start, keys: [...keys, ...more] });
  }
  return [...reminders.values()];
}

/** The starts that copies name, more than 5 minutes from the one shown and from each other. */
function otherStarts(e: CalendarEvent): string[] {
  return occurrences(e, ({ start }) => Math.abs(start - startMs(e)) > MOVED).map((o) => startOf(o).start);
}

export type CardEffect =
  | { type: 'open-url'; url: string }
  | { type: 'start-recording'; eventId: string }
  | { type: 'dismiss'; key: string };

/** A button that is not enabled does nothing. The effects run in order on a click. */
export type CardButton = {
  id: 'join' | 'join-and-record' | 'dismiss';
  label: string;
  enabled: boolean;
  effects: CardEffect[];
};

export type CardRow = {
  key: string;
  eventId: string;
  title: string;
  start: string;
  end: string;
  otherStarts?: string[]; // what other calendars show
  dueStart: string; // the start this row is about
  isDue: boolean; // false for one listed only because it collides with one that is due
  linkHost?: string; // where Join leads, when it is no meeting service we know
  buttons: CardButton[];
};

export type CardOptions = {
  teamsDesktop: boolean;
  recordingAllowed: (e: CalendarEvent) => boolean;
};

function cardRow(e: CalendarEvent, dueStart: string, isDue: boolean, opts: CardOptions): CardRow {
  const key = keyOf(e.id, Date.parse(dueStart));
  const others = otherStarts(e);
  const url = joinUrlFor(e, opts);
  const dismiss: CardEffect = { type: 'dismiss', key };
  const join: CardEffect[] = url === undefined ? [] : [{ type: 'open-url', url }];
  const canRecord = url !== undefined && opts.recordingAllowed(e);
  const button = (id: CardButton['id'], label: string, enabled: boolean, effects: CardEffect[]) => ({
    id,
    label,
    enabled,
    effects: enabled ? [...effects, dismiss] : [],
  });
  return {
    key,
    eventId: e.id,
    title: displayTitle(e.title) || NO_TITLE,
    start: e.start,
    end: e.end,
    ...(others.length > 0 && { otherStarts: others }),
    dueStart,
    isDue,
    ...(url !== undefined && e.platform === 'other' && { linkHost: new URL(url).host }),
    buttons: [
      button('join', 'Join', url !== undefined, join),
      button('join-and-record', 'Join and record', canRecord, [
        ...join,
        { type: 'start-recording', eventId: e.id },
      ]),
      button('dismiss', 'Dismiss', true, []),
    ],
  };
}

/** One row per due meeting and per meeting of the agenda that collides with one and is not over, by start. */
export function reminderCard(
  due: Reminder[],
  agenda: Agenda,
  now: Date,
  opts: CardOptions,
): { rows: CardRow[] } {
  const dueIds = new Set(due.map((r) => r.event.id));
  const others = agendaEvents(agenda).filter((e) => !dueIds.has(e.id) && now.getTime() < currentUntil(e));
  const atDue = due.map((r) => ({ ...r.event, start: r.start }));
  const colliding = findOverlaps([...atDue, ...others])
    .filter((group) => group.some((e) => dueIds.has(e.id)))
    .flat();
  const listed = [...new Set([...atDue, ...colliding])].sort(byStartThenTitle);
  const shown = new Map(due.map((r) => [r.event.id, r.event]));
  return { rows: listed.map((e) => cardRow(shown.get(e.id) ?? e, e.start, dueIds.has(e.id), opts)) };
}

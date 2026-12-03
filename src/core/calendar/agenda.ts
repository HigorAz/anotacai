import type { Agenda, CalendarEvent } from '../../shared/types.ts';
import { ownTimes, type Times, withCopies } from './copies.ts';
import { byStartThenTitle, findOverlaps, startMs } from './overlap.ts';
import { addDays, isoInZone, isoLike, localToIso } from './zone.ts';

/** When an event stops being current. One without length is current for 5 minutes. */
export function currentUntil(e: Times): number {
  const end = Date.parse(e.end);
  return end === startMs(e) ? end + 5 * 60_000 : end;
}

/** One event per id: a copy with a join link, then one with known attendees, then the first given. It holds what rules need of the others. */
function onePerId(events: CalendarEvent[]): CalendarEvent[] {
  const rank = (e: CalendarEvent) => (e.joinUrl ? 2 : 0) + (e.attendeesKnown ? 1 : 0);
  const copies = new Map<string, CalendarEvent[]>();
  for (const e of events) {
    const held = copies.get(e.id);
    if (held) held.push(e);
    else copies.set(e.id, [e]);
  }
  return [...copies.values()].flatMap((same) => {
    const [kept, ...others] = same.sort((a, b) => rank(b) - rank(a));
    return kept ? [withCopies(kept, others)] : [];
  });
}

function running(events: CalendarEvent[], now: number): CalendarEvent[] {
  return events.filter((e) => !e.isAllDay && startMs(e) <= now && now < currentUntil(e));
}

/** The first start of a meeting after now: the one shown, or that of the kept copy, which may be later. */
export function nextStart(e: CalendarEvent, now: number): number | undefined {
  return [startMs(e), startMs(ownTimes(e))].find((start) => start > now);
}

/**
 * The event that starts next together with the events that overlap its start. One that is running, but not by
 * the times of its kept copy yet, is here at that start.
 */
function upcoming(events: CalendarEvent[], now: number): CalendarEvent[] {
  const ahead = events
    .flatMap((e) => {
      const start = e.isAllDay ? undefined : nextStart(e, now);
      if (start === undefined) return [];
      return start === startMs(e) ? e : { ...e, start: isoLike(start, e.start) };
    })
    .sort(byStartThenTitle);
  const first = ahead[0];
  if (!first) return [];
  return findOverlaps(ahead).find((g) => g[0] === first) ?? [first];
}

/** First and last local date an event covers. Its offset must already be the local one. */
function dates(e: Times & Pick<CalendarEvent, 'isAllDay'>, zone: string): [string, string] {
  const first = e.start.slice(0, 10);
  if (e.isAllDay) {
    const last = addDays(e.end.slice(0, 10), -1);
    if (last > first) return [first, last];
    return [first, first];
  }
  return [first, isoInZone(Math.max(Date.parse(e.end) - 1, startMs(e)), zone).slice(0, 10)];
}

/** The local dates of an event and of its copies. */
function spansOf(e: CalendarEvent, zone: string): [string, string][] {
  if (e.isAllDay) return [dates(e, zone)];
  const times = new Map([e, ...(e.copies ?? [])].map((c) => [`${c.start} ${c.end}`, c]));
  return [...times.values()].map(({ start, end }) => {
    const local = { start: isoInZone(startMs({ start }), zone), end: isoInZone(Date.parse(end), zone) };
    return dates({ ...local, isAllDay: false }, zone);
  });
}

/**
 * Sorts events into the lists the tray and popover show. Timed events come back with start and end
 * written in `timeZone`; ids do not change. All-day events keep their date, whatever the zone. A merged event
 * is in the list of each day that any of its copies names.
 * Copies of one event collapse into one. An event that started before today and runs into it is in `today`. `tomorrow` holds timed events that
 * start tomorrow and all-day events that cover it.
 */
export function buildAgenda(events: CalendarEvent[], now: Date, timeZone: string, stale: boolean): Agenda {
  const local = onePerId(events).map((e) =>
    e.isAllDay
      ? e
      : { ...e, start: isoInZone(startMs(e), timeZone), end: isoInZone(Date.parse(e.end), timeZone) },
  );
  // An all-day event sorts at local midnight, so it comes first on its day.
  const key = new Map(
    local.map((e) => [e, e.isAllDay ? Date.parse(localToIso(e.start.slice(0, 19), timeZone)) : startMs(e)]),
  );
  local.sort((a, b) => (key.get(a) ?? 0) - (key.get(b) ?? 0) || byStartThenTitle(a, b));

  const nowMs = now.getTime();
  const today = isoInZone(nowMs, timeZone).slice(0, 10);
  const tomorrow = addDays(today, 1);
  const spans = new Map(local.map((e) => [e, spansOf(e, timeZone)]));
  const covers = (e: CalendarEvent, date: string) =>
    (spans.get(e) ?? []).some(([first, last]) => first <= date && date <= last);
  const starts = (e: CalendarEvent, date: string) => (spans.get(e) ?? []).some(([first]) => first === date);
  const current = running(local, nowMs);
  const next = upcoming(local, nowMs);
  const freeUntil = current.length === 0 ? next[0]?.start : undefined;
  return {
    current,
    next,
    today: local.filter((e) => covers(e, today)),
    tomorrow: local.filter((e) => (e.isAllDay ? covers(e, tomorrow) : starts(e, tomorrow))),
    ...(freeUntil !== undefined && { freeUntil }),
    stale,
  };
}

/** Every event an agenda holds, once each, by start. */
export function agendaEvents(agenda: Agenda): CalendarEvent[] {
  const pool: CalendarEvent[] = [];
  for (const list of [agenda.current, agenda.next, agenda.today, agenda.tomorrow]) {
    const seen = new Set(pool.map((e) => e.id));
    pool.push(...list.filter((e) => !seen.has(e.id)));
  }
  return pool.sort(byStartThenTitle);
}

/** `current` and `next` of an agenda for a clock that moved on since it was built, such as after sleep. */
export function agendaAt(agenda: Agenda, now: Date): Pick<Agenda, 'current' | 'next'> {
  const pool = agendaEvents(agenda);
  return { current: running(pool, now.getTime()), next: upcoming(pool, now.getTime()) };
}

import type { Agenda, CalendarEvent } from '../../shared/types.ts';
import { agendaEvents, currentUntil, nextStart } from './agenda.ts';
import { ownTimes } from './copies.ts';
import { isHostOf, meetingAt, parseAddress } from './links.ts';
import { startMs } from './overlap.ts';

/**
 * The address that joins a meeting, or undefined when there is none that may be opened. Only https to a
 * plain public host comes out, one of the platform itself when the meeting is of a known one, or with
 * `teamsDesktop` the same address under msteams: when it is a Teams meeting.
 */
export function joinUrlFor(ev: CalendarEvent, opts: { teamsDesktop: boolean }): string | undefined {
  const url = parseAddress(ev.joinUrl ?? '');
  if (!url) return undefined;
  if (ev.platform && ev.platform !== 'other' && !isHostOf(ev.platform, url.hostname)) return undefined;
  const isTeams = opts.teamsDesktop && meetingAt(url)?.platform === 'teams';
  return isTeams ? url.href.replace('https:', 'msteams:') : url.href;
}

const NEXT_WITHIN = 15 * 60_000;

/**
 * The running meeting that started last, else the next one within 15 minutes. Both need a link. A merged
 * meeting starts when it is shown to, and again when its kept copy does.
 */
export function pickJoinTarget(agenda: Agenda, now: Date): CalendarEvent | undefined {
  const at = now.getTime();
  const open = agendaEvents(agenda).filter(
    (e) => !e.isAllDay && joinUrlFor(e, { teamsDesktop: false }) !== undefined,
  );
  const first = (list: { e: CalendarEvent; start: number }[]) =>
    list.reduce<{ e: CalendarEvent; start: number } | undefined>(
      (best, x) => (best && best.start <= x.start ? best : x),
      undefined,
    )?.e;
  const running = open.flatMap((e) => {
    const started = [startMs(e), startMs(ownTimes(e))].filter((start) => start <= at);
    return started.length > 0 && at < currentUntil(e) ? { e, start: -Math.max(...started) } : [];
  });
  const next = open.flatMap((e) => {
    const start = nextStart(e, at);
    return start !== undefined && start - at <= NEXT_WITHIN ? { e, start } : [];
  });
  return first(running) ?? first(next);
}

import type { Agenda, CalendarEvent, RecordingStatus } from '../../shared/types.ts';
import { agendaAt, currentUntil } from '../calendar/agenda.ts';
import { addDays } from '../calendar/zone.ts';
import { cutTitle, displayTitle } from './title.ts';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const startMs = (e: CalendarEvent) => Date.parse(e.start);
const pad = (n: number) => String(n).padStart(2, '0');

/** Rounds up: `45s`, `12m`, `60m`, `1h 20m`, `2h`. */
function duration(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes <= 60) return `${minutes}m`;
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/**
 * Local time of an event, with its day when that is not today: `15:00`, `Tomorrow 09:15`, `Fri 09:15`
 * within six days, else `30 Nov 09:15`. Local means the offset written in the event.
 */
function when(e: CalendarEvent, now: Date): string {
  const date = e.start.slice(0, 10);
  const time = e.start.slice(11, 16);
  const offset = /([+-])(\d{2}):(\d{2})$/.exec(e.start);
  const sign = offset?.[1] === '-' ? -1 : 1;
  const shift = sign * (Number(offset?.[2] ?? 0) * 60 + Number(offset?.[3] ?? 0)) * 60_000;
  const today = new Date(now.getTime() + shift).toISOString().slice(0, 10);
  if (date === today) return time;
  if (date === addDays(today, 1)) return `Tomorrow ${time}`;
  const day = new Date(Date.parse(`${date}T00:00:00Z`));
  if (date <= addDays(today, 6)) return `${DAYS[day.getUTCDay()]} ${time}`;
  return `${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]} ${time}`;
}

const HOURS_12 = 12 * 3_600_000;

function nextText(next: CalendarEvent[], now: Date, maxTitle: number): string | undefined {
  const first = next[0];
  if (!first) return undefined;
  const wait = startMs(first) - now.getTime();
  const name = next.length > 1 ? String(next.length) : cutTitle(first.title, maxTitle);
  if (next.length === 1 && wait <= HOURS_12) return `${name} in ${duration(wait)}`;
  const at = when(first, now);
  const isToday = !at.includes(' ');
  return isToday || wait <= HOURS_12 ? `${name} at ${at.slice(-5)}` : `${name} · ${at}`;
}

function recordingText(rec: RecordingStatus, now: Date, maxTitle: number): string {
  const title = displayTitle(rec.title ?? '') ? ` · ${cutTitle(rec.title ?? '', maxTitle)}` : '';
  // The status does not say how long it was paused, so only a running recording shows a time.
  if (rec.state === 'paused') return `● PAUSED${title}`;
  if (rec.state === 'stopping') return `● SAVING${title}`;
  const elapsed = Math.floor((now.getTime() - Date.parse(rec.startedAt ?? '')) / 1000);
  if (Number.isNaN(elapsed)) return `● REC${title}`;
  const s = Math.max(0, elapsed);
  const hours = Math.floor(s / 3600);
  const clock = `${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  return `● REC ${hours > 0 ? `${hours}:` : ''}${clock}${title}`;
}

const NEXT_WINS = 5 * 60_000;

/** What the tray is about: the next meeting when nothing runs or it starts within 5 minutes, else the running one. */
function shown(agenda: Agenda, now: Date): Pick<Agenda, 'current' | 'next'> {
  const { current, next } = agendaAt(agenda, now);
  const soon = next[0] !== undefined && startMs(next[0]) - now.getTime() <= NEXT_WINS;
  return current.length === 0 || soon ? { current: [], next } : { current, next: [] };
}

/** With several meetings running, until the first of them ends. */
const firstEnd = (current: CalendarEvent[]) => Math.min(...current.map(currentUntil));

/**
 * One line for the menu bar. Recording comes first, then what `shown` picks. `known: false`: no calendar has answered
 * yet, so nothing is known of the meetings.
 */
export function trayText(
  agenda: Agenda,
  rec: RecordingStatus,
  now: Date,
  opts: { maxTitle: number; known?: boolean },
): string {
  if (rec.state !== 'idle') return recordingText(rec, now, opts.maxTitle);
  if (opts.known === false) return 'Anotaçaí';
  const { current, next } = shown(agenda, now);
  const running = current[0];
  if (!running) return nextText(next, now, opts.maxTitle) ?? 'No more meetings';
  const name = current.length > 1 ? `${current.length} now` : cutTitle(running.title, opts.maxTitle);
  return `${name} · ${duration(firstEnd(current) - now.getTime())} left`;
}

/**
 * The number on the Windows tray icon, for the same meeting as the text: minutes left of a running
 * one, else minutes to the next start, rounded up. Nothing above 99, which does not fit.
 */
export function trayIconNumber(agenda: Agenda, now: Date): number | undefined {
  const { current, next } = shown(agenda, now);
  const target = current.length > 0 ? firstEnd(current) : next[0] && startMs(next[0]);
  if (target === undefined) return undefined;
  const minutes = Math.ceil(Math.ceil((target - now.getTime()) / 1000) / 60);
  return minutes <= 99 ? minutes : undefined;
}

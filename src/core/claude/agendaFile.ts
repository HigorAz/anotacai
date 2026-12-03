import { z } from 'zod';
import { isIsoTime } from '../meetingFile/frontmatter.ts';

/** In the data folder of the app, not among the notes, which may be shared or synced. Only the owner may read it. */
export const AGENDA_FILE = 'agenda.json';
export const MAX_AGENDA_EVENTS = 1000;

const time = z.string().max(40).refine(isIsoTime);

/** A part of CalendarEvent: no text of the invite, no link to join and nobody who is invited. */
const agendaEvent = z.object({
  id: z.string().min(1),
  title: z.string(),
  start: time,
  end: time,
  isAllDay: z.boolean(),
  organizer: z.object({ name: z.string().optional(), email: z.string().optional() }).optional(),
  location: z.string().optional(),
  platform: z.enum(['teams', 'zoom', 'meet', 'webex', 'other']).optional(),
});

/** What the app writes for programs that read while it is closed: the events until `until`, as they were at `writtenAt`. */
export const agendaSchema = z.object({
  version: z.literal(1),
  writtenAt: time,
  until: time,
  events: z.array(agendaEvent).max(MAX_AGENDA_EVENTS),
});
export type AgendaFile = z.infer<typeof agendaSchema>;

/** Undefined for text that is not an agenda. */
export function parseAgenda(text: string): AgendaFile | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^\ufeff/, ''));
  } catch {
    return undefined;
  }
  return agendaSchema.safeParse(value).data;
}

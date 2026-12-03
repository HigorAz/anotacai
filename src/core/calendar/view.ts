import type { Agenda, CalendarEvent } from '../../shared/types.ts';
import type { AccountActions, AccountId } from './accounts.ts';
import type { ProviderReport } from './agendaState.ts';
import { joinUrlFor } from './join.ts';

/**
 * An event as windows get it: without the other copies, whose guests only rules need, and without the text of the
 * invite. `joinUrl` is one that may be opened.
 */
export type EventView = Pick<
  CalendarEvent,
  | 'id'
  | 'providerId'
  | 'calendarId'
  | 'seriesId'
  | 'title'
  | 'titleCut'
  | 'start'
  | 'end'
  | 'isAllDay'
  | 'status'
  | 'myResponse'
  | 'organizer'
  | 'attendees'
  | 'attendeesKnown'
  | 'location'
  | 'joinUrl'
  | 'platform'
>;
export type AgendaView = Pick<Agenda, 'freeUntil' | 'stale'> &
  Record<'current' | 'next' | 'today' | 'tomorrow', EventView[]>;

/** What the owner can do about a calendar now, and the accounts signed in to, by service. */
export type CalendarActions = {
  allow: boolean;
  accounts: Record<AccountId, AccountActions>;
};

/** What windows know of the calendars. */
export type CalendarView = {
  agenda: AgendaView;
  providers: ProviderReport[];
  actions: CalendarActions;
  staleSince?: string;
};

/** Field by field, so that what a provider adds later does not reach a window by itself. */
export function eventView(e: CalendarEvent): EventView {
  const joinUrl = joinUrlFor(e, { teamsDesktop: false });
  return {
    id: e.id,
    providerId: e.providerId,
    calendarId: e.calendarId,
    ...(e.seriesId !== undefined && { seriesId: e.seriesId }),
    title: e.title,
    ...(e.titleCut && { titleCut: e.titleCut }),
    start: e.start,
    end: e.end,
    isAllDay: e.isAllDay,
    status: e.status,
    myResponse: e.myResponse,
    ...(e.organizer && { organizer: e.organizer }),
    attendees: e.attendees,
    attendeesKnown: e.attendeesKnown,
    ...(e.location !== undefined && { location: e.location }),
    ...(joinUrl !== undefined && { joinUrl }),
    ...(e.platform !== undefined && { platform: e.platform }),
  };
}

export function agendaViewOf({ current, next, today, tomorrow, freeUntil, stale }: Agenda): AgendaView {
  return {
    current: current.map(eventView),
    next: next.map(eventView),
    today: today.map(eventView),
    tomorrow: tomorrow.map(eventView),
    ...(freeUntil !== undefined && { freeUntil }),
    stale,
  };
}

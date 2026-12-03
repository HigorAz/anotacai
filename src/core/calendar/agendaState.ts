import type { CalendarEvent, ProviderId, ProviderStatus } from '../../shared/types.ts';
import { mergeEvents, PROVIDER_ORDER } from './merge.ts';

type Asked = {
  providerId: ProviderId;
  request: number; // rises with every request of this provider; `off` and `removed` carry the last one given out
};

export type AgendaAction =
  | (Asked & { type: 'ok'; at: string; events: CalendarEvent[]; attendeesKnown: boolean; detail?: string })
  // `events` when it failed in part: what there is, its last copies included, instead of what it gave before
  | (Asked & {
      type: 'failed';
      at: string;
      state: 'error' | 'needs-auth';
      reason: string;
      events?: CalendarEvent[];
      attendeesKnown?: boolean;
      lastSync?: string; // when a part of it last worked
    })
  | (Asked & { type: 'off' | 'removed' })
  // a calendar is gone, the others are not; `detail` is what those say
  | (Asked & { type: 'forgotten'; calendarId: string; detail?: string | undefined });

/** A provider that is off or removed stays here, so an answer still under way is not taken. */
type Slot = {
  request: number;
  shown: boolean;
  status: ProviderStatus;
  events: CalendarEvent[];
  staleSince?: string;
};

export type AgendaState = Readonly<Partial<Record<ProviderId, Slot>>>;

export const EMPTY_AGENDA_STATE: AgendaState = {};

/** `staleSince` is the first failure after the last good answer. */
export type ProviderReport = ProviderStatus & { id: ProviderId; staleSince?: string };

export type AgendaView = {
  events: CalendarEvent[];
  stale: boolean;
  staleSince?: string; // the earliest of the providers
  providers: ProviderReport[];
};

/** The later of two times. A failure may answer late: stale never starts before the last good answer. */
function later(at: string, lastSync: string | undefined): string {
  return lastSync !== undefined && Date.parse(lastSync) > Date.parse(at) ? lastSync : at;
}

function settle(old: Slot | undefined, action: Exclude<AgendaAction, { type: 'forgotten' }>): Slot {
  const { request } = action;
  if (action.type === 'ok') {
    const { at, events, attendeesKnown, detail } = action;
    const status = { state: 'ok' as const, ...(detail && { detail }), attendeesKnown, lastSync: at };
    return { request, shown: true, status, events };
  }
  if (action.type === 'failed') {
    const last = old?.status.lastSync;
    const lastSync = action.lastSync === undefined ? last : later(action.lastSync, last);
    return {
      request,
      shown: true,
      status: {
        state: action.state,
        detail: action.reason,
        attendeesKnown: action.attendeesKnown ?? old?.status.attendeesKnown ?? false,
        ...(lastSync !== undefined && { lastSync }),
      },
      events: action.events ?? old?.events ?? [],
      staleSince: old?.staleSince ?? later(action.at, lastSync),
    };
  }
  return {
    request: Math.max(old?.request ?? request, request),
    shown: action.type === 'off',
    status: { state: 'off', attendeesKnown: false },
    events: [],
  };
}

/** The same object comes back when the action changes nothing: an answer to a request not newer than the last one taken. */
export function reduceAgenda(state: AgendaState, action: AgendaAction): AgendaState {
  const old = state[action.providerId];
  if (action.type === 'forgotten') {
    if (!old) return state;
    const events = old.events.filter((e) => e.calendarId !== action.calendarId);
    const { detail: _, ...rest } = old.status;
    const status =
      'detail' in action
        ? { ...rest, ...(action.detail !== undefined && { detail: action.detail }) }
        : old.status;
    if (events.length === old.events.length && status.detail === old.status.detail) return state;
    return { ...state, [action.providerId]: { ...old, events, status } };
  }
  const isAnswer = action.type === 'ok' || action.type === 'failed';
  if (isAnswer && old && !(action.request > old.request)) return state;
  return { ...state, [action.providerId]: settle(old, action) };
}

/** Events of every provider merged, before the filters. A failed provider counts with what it last gave. */
export function agendaView(state: AgendaState): AgendaView {
  const slots = PROVIDER_ORDER.flatMap((id) => {
    const slot = state[id];
    return slot ? [{ id, slot }] : [];
  });
  const [staleSince] = slots
    .flatMap(({ slot }) => slot.staleSince ?? [])
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return {
    events: mergeEvents(slots.map(({ slot }) => slot.events)),
    stale: staleSince !== undefined,
    ...(staleSince !== undefined && { staleSince }),
    providers: slots
      .filter(({ slot }) => slot.shown)
      .map(({ id, slot }) => ({
        id,
        ...slot.status,
        ...(slot.staleSince !== undefined && { staleSince: slot.staleSince }),
      })),
  };
}

import type { Agenda, CalendarEvent, ProviderId } from '../../shared/types.ts';
import { cleanLine, cutTitle } from '../display/title.ts';
import { ACCOUNT_IDS, type AccountId } from './accounts.ts';
import { agendaEvents, currentUntil } from './agenda.ts';
import type { ProviderReport } from './agendaState.ts';
import { joinUrlFor, pickJoinTarget } from './join.ts';
import type { CalendarActions } from './view.ts';
import { isoInZone } from './zone.ts';

/** A sign-in is to one account of a service, which needs it again. Disconnecting is in Settings, Calendars. */
export type MenuAction =
  | { type: 'join'; eventId: string }
  | { type: 'refresh' | 'allow' }
  | { type: 'sign-in'; account: AccountId; id: string };

/** Without an action it cannot be clicked. */
export type MenuLine = { label: string; action?: MenuAction };

export const PROVIDER_NAMES: Record<ProviderId, string> = {
  eventkit: 'Calendar of this Mac',
  graph: 'Microsoft 365',
  google: 'Google Calendar',
  ics: 'Calendar links',
};

const SIGN_IN_NAMES: Record<AccountId, string> = { google: 'Google', graph: 'Microsoft' };

export type MenuState = {
  agenda: Agenda;
  now: Date;
  timeZone: string;
  providers: ProviderReport[];
  actions: CalendarActions;
  notices: string[];
};

const MAX_MEETINGS = 8;
const MAX_TITLE = 50;
const MAX_LINE = 140;

/** A single & in a menu marks a key. */
const plain = (text: string) => text.replaceAll('&', '&&');

/** A detail of a provider as a sentence: times as the owner's clock shows them, and cut to a line. */
function sentence(text: string, timeZone: string): string {
  const times = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
  const local = text.replace(times, (iso) =>
    isoInZone(Date.parse(iso), timeZone).slice(0, 16).replace('T', ' '),
  );
  return plain(cutTitle(cleanLine(local), MAX_LINE));
}

const isOpenNow = (e: CalendarEvent) => joinUrlFor(e, { teamsDesktop: false }) !== undefined;

/** The lines of the menu about the calendars. */
export function calendarMenu(state: MenuState): MenuLine[] {
  const { agenda, now, timeZone, providers, actions, notices } = state;
  const target = pickJoinTarget(agenda, now);
  const meetings = agenda.today
    .filter((e) => !e.isAllDay && currentUntil(e) > now.getTime())
    .slice(0, MAX_MEETINGS);
  const line = (label: string, type: 'refresh' | 'allow'): MenuLine => ({
    label,
    action: { type },
  });
  return [
    ...(target
      ? [
          {
            label: `Join ${plain(cutTitle(target.title, MAX_TITLE))}`,
            action: { type: 'join' as const, eventId: target.id },
          },
        ]
      : []),
    ...meetings.map((e) => ({
      label: `${e.start.slice(11, 16)}  ${plain(cutTitle(e.title, MAX_TITLE))}`,
      ...(isOpenNow(e) && { action: { type: 'join' as const, eventId: e.id } }),
    })),
    ...providers.flatMap(({ id, detail }) =>
      detail === undefined ? [] : [{ label: sentence(`${PROVIDER_NAMES[id]}: ${detail}`, timeZone) }],
    ),
    ...notices.map((text) => ({ label: sentence(text, timeZone) })),
    ...(actions.allow ? [line('Allow calendar...', 'allow')] : []),
    // One line for each account that needs a sign-in again, by its name.
    ...ACCOUNT_IDS.flatMap((account) =>
      actions.accounts[account].list
        .filter((a) => a.state === 'needs-auth')
        .map((a) => ({
          label: plain(
            cutTitle(`Sign in to ${SIGN_IN_NAMES[account]} again (${cleanLine(a.name)})...`, MAX_LINE),
          ),
          action: { type: 'sign-in' as const, account, id: a.id },
        })),
    ),
    line('Refresh now', 'refresh'),
  ];
}

/** What opens when the line of a meeting is clicked: only https or msteams, and only while the meeting is there. */
export function joinAddress(
  agenda: Agenda,
  eventId: string,
  opts: { teamsDesktop: boolean } = { teamsDesktop: false },
): string | undefined {
  const event = agendaEvents(agenda).find((e) => e.id === eventId);
  return event && openable(joinUrlFor(event, opts));
}

/** The address, if it is one the system may be asked to open. */
export function openable(address: string | undefined): string | undefined {
  const url = URL.parse(address ?? '');
  return url?.protocol === 'https:' || url?.protocol === 'msteams:' ? address : undefined;
}

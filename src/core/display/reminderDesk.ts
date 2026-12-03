import type { Agenda, CalendarEvent, RuleDecision } from '../../shared/types.ts';
import { agendaEvents, currentUntil } from '../calendar/agenda.ts';
import type { Language } from '../recording/language.ts';
import {
  type CardButton,
  type CardEffect,
  type CardRow,
  dueReminders,
  type Reminder,
  reminderCard,
} from './reminders.ts';
import { cutTitle } from './title.ts';

export type ReminderButtonView = Pick<CardButton, 'id' | 'label' | 'enabled'>;

/** A row as the card and the alert get it: no link, no guests, no copies. */
export type ReminderRowView = Pick<
  CardRow,
  'key' | 'eventId' | 'title' | 'start' | 'end' | 'otherStarts' | 'dueStart' | 'isDue' | 'linkHost'
> & {
  gongOnCall: boolean;
  buttons: ReminderButtonView[];
  /** The meeting has a brief, which the card links (briefRunner.ts withBriefs). */
  brief?: true;
  /** The never-record switches the row offers (rules/switch.ts withSwitches). */
  switches?: ('meeting' | 'series')[];
  /** With Join and record: the main language its recording would start with, which the owner may change. */
  language?: Language;
};

/** `full-screen` when a rule asks for the alert for any meeting that is due. */
export type ReminderView = { mode: RuleDecision['alert']; rows: ReminderRowView[] };

export type ReminderDeskDeps = {
  leadSec: () => number;
  teamsDesktop: () => boolean;
  decide: (e: CalendarEvent) => RuleDecision;
  /** Whether recording can start at all now. Without it, Join and record is not offered. */
  canRecord: () => boolean;
  /** The main language a recording of the meeting would start with (recording/languageRule.ts). */
  language?: (e: CalendarEvent) => Language;
};

/** What runs outside the desk when a button is pressed. Dismissing is the desk's own. */
export type DeskEffect = Exclude<CardEffect, { type: 'dismiss' }>;

export type ReminderDesk = {
  /** The reminders that came now, each once for the life of the desk. They join the card. */
  tick(agenda: Agenda, now: Date): Reminder[];
  /** The card, or undefined when there is nothing to show. */
  view(agenda: Agenda, now: Date): ReminderView | undefined;
  /** Undefined when the row or the button is not on the card now, or cannot be pressed. */
  press(agenda: Agenda, now: Date, key: string, button: string): DeskEffect[] | undefined;
  /** The owner closed the card: a Dismiss of every row it shows. */
  dismissAll(agenda: Agenda, now: Date): void;
};

const keyOf = (r: Reminder) => `${r.event.id}@${Date.parse(r.start)}`;

/** The reminders that are due, the card they make, and what its buttons do. `reminderCard` makes the rows. */
export function createReminderDesk(deps: ReminderDeskDeps): ReminderDesk {
  const fired = new Set<string>();
  let pending: Reminder[] = [];
  const dismissed = new Set<string>(); // rows, until their own reminder comes

  function rows(agenda: Agenda, now: Date): { rows: CardRow[]; byId: Map<string, CalendarEvent> } {
    pending = pending.filter((r) => now.getTime() < currentUntil(r.event));
    const record = deps.canRecord();
    const card = reminderCard(pending, agenda, now, {
      teamsDesktop: deps.teamsDesktop(),
      recordingAllowed: (e) => record && deps.decide(e).record !== 'never',
    });
    const byId = new Map([...agendaEvents(agenda), ...pending.map((r) => r.event)].map((e) => [e.id, e]));
    const shown = card.rows
      .filter((row) => !dismissed.has(row.key))
      .map((row) => ({
        ...row,
        buttons: row.buttons.filter((b) => record || b.id !== 'join-and-record'),
      }));
    return { rows: shown, byId };
  }

  return {
    tick(agenda, now) {
      const due = dueReminders(agenda, now, deps.leadSec(), fired);
      for (const key of due.flatMap((r) => r.keys)) fired.add(key);
      pending = [...pending, ...due];
      for (const r of due) dismissed.delete(keyOf(r));
      return due;
    },
    view(agenda, now) {
      const { rows: shown, byId } = rows(agenda, now);
      if (pending.length === 0 || shown.length === 0) return undefined;
      const decision = (id: string) => {
        const e = byId.get(id);
        return e && deps.decide(e);
      };
      const languageOf = (row: CardRow): { language?: Language } => {
        const e = byId.get(row.eventId);
        if (!deps.language || !e || !row.buttons.some((b) => b.id === 'join-and-record')) return {};
        return { language: deps.language(e) };
      };
      const fullScreen = pending.some((r) => deps.decide(r.event).alert === 'full-screen');
      return {
        mode: fullScreen ? 'full-screen' : 'card',
        rows: shown.map((row) => ({
          key: row.key,
          eventId: row.eventId,
          title: row.title,
          start: row.start,
          end: row.end,
          ...(row.otherStarts && { otherStarts: row.otherStarts }),
          dueStart: row.dueStart,
          isDue: row.isDue,
          ...(row.linkHost !== undefined && { linkHost: row.linkHost }),
          gongOnCall: decision(row.eventId)?.gongOnCall ?? false,
          buttons: row.buttons.map(({ id, label, enabled }) => ({ id, label, enabled })),
          ...languageOf(row),
        })),
      };
    },
    dismissAll(agenda, now) {
      for (const row of rows(agenda, now).rows) dismissed.add(row.key);
      pending = [];
    },
    press(agenda, now, key, button) {
      const row = rows(agenda, now).rows.find((r) => r.key === key);
      const pressed = row?.buttons.find((b) => b.id === button);
      if (!row || !pressed?.enabled) return undefined;
      const effects: DeskEffect[] = [];
      for (const effect of pressed.effects) {
        if (effect.type !== 'dismiss') effects.push(effect);
        else {
          pending = pending.filter((r) => keyOf(r) !== effect.key);
          dismissed.add(effect.key);
        }
      }
      return effects;
    },
  };
}

const MAX_TITLE = 60;

/** The system notification that comes with the card. */
export function reminderNotice(due: Reminder[]): { title: string; body: string } {
  const titles = due.map((r) => cutTitle(r.event.title, MAX_TITLE));
  const time = due[0]?.start.slice(11, 16) ?? '';
  if (due.length === 1) return { title: titles[0] ?? '', body: `Starts at ${time}` };
  return { title: `${due.length} meetings at ${time}`, body: titles.join(', ') };
}

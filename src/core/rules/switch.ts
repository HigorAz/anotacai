import { isDeepStrictEqual } from 'node:util';
import type { CalendarEvent, RuleDecision } from '../../shared/types.ts';
import type { ReminderView } from '../display/reminderDesk.ts';
import { changeList } from '../settings/lists.ts';
import type { SettingsService } from '../settings/service.ts';
import { newRuleId } from './limits.ts';
import type { FullRule } from './rules.ts';

// The per-meeting never-record switch (goal 9, design section 8): "Never record this meeting" adds a never-record
// rule by the event's id, "Never record this series" one by its series id. From then on it is a rule like any
// other: no prompt, Rec refused, a recording of it stopped and held, no summary. It is removed on the Rules page.

export type SwitchScope = 'meeting' | 'series';

export { newRuleId };

/** The rule the switch adds, or undefined when there is nothing to add: no series, or the same rule is there. */
export function neverRecordRule(
  rules: readonly unknown[],
  event: CalendarEvent,
  scope: SwitchScope,
): FullRule | undefined {
  if (scope === 'series' && event.seriesId === undefined) return undefined;
  const match = scope === 'series' ? { seriesId: event.seriesId as string } : { eventId: event.id };
  const same = rules.some((r) => {
    const rule = r as { effect?: unknown; match?: unknown } | null;
    return rule?.effect === 'never-record' && isDeepStrictEqual(rule.match, match);
  });
  return same ? undefined : { id: newRuleId(rules), effect: 'never-record', match };
}

/** Saves the switch of a meeting the calendar knows, through every check of a rule. False when nothing was added. */
export function addNeverRule(
  settings: SettingsService,
  events: readonly CalendarEvent[],
  eventId: string,
  scope: SwitchScope,
): boolean {
  const event = events.find((e) => e.id === eventId);
  if (!event) return false;
  const view = settings.get();
  const rule = neverRecordRule(view.settings.rules, event, scope);
  if (!rule) return false;
  return changeList(settings, { key: 'rules', revision: view.revision, item: rule }).problems.length === 0;
}

/** The card's rows, each with the switches it offers: none for a meeting a rule never records already. */
export function withSwitches(
  view: ReminderView,
  eventOf: (eventId: string) => CalendarEvent | undefined,
  decide: (event: CalendarEvent) => RuleDecision,
): ReminderView {
  return {
    ...view,
    rows: view.rows.map((row) => {
      const event = eventOf(row.eventId);
      if (!event || event.isAllDay || decide(event).record === 'never') return row;
      const switches: SwitchScope[] = event.seriesId === undefined ? ['meeting'] : ['meeting', 'series'];
      return { ...row, switches };
    }),
  };
}

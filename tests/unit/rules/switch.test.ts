import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { normalizeGraphEvent } from '../../../src/core/calendar/event.ts';
import type { ReminderView } from '../../../src/core/display/reminderDesk.ts';
import { matchRules } from '../../../src/core/rules/rules.ts';
import { addNeverRule, neverRecordRule, newRuleId, withSwitches } from '../../../src/core/rules/switch.ts';
import { createSettingsService } from '../../../src/core/settings/service.ts';
import type { CalendarEvent, Rule } from '../../../src/shared/types.ts';

// Goal 9: "Never record this meeting" and "Never record this series", on the popover row and the reminder card.

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

const event = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'uid-1:2026-11-24T18:00:00Z',
  providerId: 'graph',
  calendarId: 'work',
  seriesId: 'uid-1',
  title: 'Conselho',
  start: '2026-11-24T15:00:00-03:00',
  end: '2026-11-24T16:00:00-03:00',
  isAllDay: false,
  status: 'confirmed',
  myResponse: 'accepted',
  attendees: [],
  attendeesKnown: true,
  ...over,
});

test('the rule of the switch: by event id for the meeting, by series id for the series', () => {
  expect(neverRecordRule([], event(), 'meeting')).toEqual({
    id: 'rule-1',
    effect: 'never-record',
    match: { eventId: 'uid-1:2026-11-24T18:00:00Z' },
  });
  const old: Rule = { id: 'rule-4', effect: 'auto-record', match: { titlePattern: 'x' } };
  expect(neverRecordRule([old], event(), 'series')).toEqual({
    id: 'rule-5',
    effect: 'never-record',
    match: { seriesId: 'uid-1' },
  });
  const single = event();
  delete single.seriesId;
  expect(neverRecordRule([], single, 'series')).toBeUndefined();
  // A rule that says the same is there already: none is added.
  const same = { id: 'mine', effect: 'never-record', match: { eventId: 'uid-1:2026-11-24T18:00:00Z' } };
  expect(neverRecordRule([same], event(), 'meeting')).toBeUndefined();
  expect(newRuleId([{ id: 'rule-2' }, { id: 'other' }])).toBe('rule-3');
});

test('a single meeting that is moved is still that meeting: matched by its uid, not its start', () => {
  // The reviewer's input: a Graph singleInstance at 15:00 (18:00 UTC), moved to 17:00.
  const at = (hour: string, uid = 'U-single') =>
    normalizeGraphEvent({
      id: 'AAMk1',
      iCalUId: uid,
      type: 'singleInstance',
      subject: 'Conselho',
      start: { dateTime: `2026-11-24T${hour}:00:00.0000000`, timeZone: 'UTC' },
      end: { dateTime: `2026-11-24T${hour}:30:00.0000000`, timeZone: 'UTC' },
      isAllDay: false,
      attendees: [],
    });
  const before = at('18');
  const moved = at('20');
  expect(moved.id).not.toBe(before.id);
  const rule = neverRecordRule([], before, 'meeting');
  expect(rule).toBeDefined();
  const rules = rule ? [rule] : [];
  expect(matchRules(before, rules).record).toBe('never');
  expect(matchRules(moved, rules).record).toBe('never');
  // Another meeting, and an occurrence of a series on another day, are not it.
  expect(matchRules(at('18', 'U-other'), rules).record).toBe('ask');
  const weekly = event();
  const never = neverRecordRule([], weekly, 'meeting');
  expect(matchRules(event({ id: 'uid-1:2026-12-01T18:00:00Z' }), never ? [never] : []).record).toBe('ask');
});

test('the switch saves the rule in the settings, and the meeting is never recorded from then on', () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-switch-'));
  roots.push(dir);
  const settings = createSettingsService({
    dir,
    loginItem: undefined,
    onChange: () => {},
    onError: () => {},
    now: () => new Date(),
  });
  const events = [
    event(),
    event({ id: 'uid-1:2026-12-01T18:00:00Z' }),
    event({ id: 'b', seriesId: 'other' }),
  ];
  expect(addNeverRule(settings, events, 'uid-1:2026-11-24T18:00:00Z', 'meeting')).toBe(true);
  const decide = (e: CalendarEvent) => matchRules(e, settings.current().rules as Rule[]).record;
  expect(events.map(decide)).toEqual(['never', 'ask', 'ask']);
  expect(addNeverRule(settings, events, 'uid-1:2026-12-01T18:00:00Z', 'series')).toBe(true);
  expect(events.map(decide)).toEqual(['never', 'never', 'ask']);
  expect(settings.current().rules).toHaveLength(2);
  // An event that is not known, or a series of a meeting that has none, adds nothing.
  expect(addNeverRule(settings, events, 'gone', 'meeting')).toBe(false);
  const single = event({ id: 'c' });
  delete single.seriesId;
  expect(addNeverRule(settings, [single], 'c', 'series')).toBe(false);
  expect(settings.current().rules).toHaveLength(2);
});

test('the card offers the switch on each row that may be recorded, and the series one only for a series', () => {
  const series = event();
  const single = event({ id: 'single' });
  delete single.seriesId;
  const row = (eventId: string) => ({
    key: eventId,
    eventId,
    title: 't',
    start: '',
    end: '',
    dueStart: '',
    isDue: true,
    gongOnCall: false,
    buttons: [],
  });
  const view: ReminderView = {
    mode: 'card',
    rows: [row(series.id), row(single.id), row('never'), row('gone')],
  };
  const known = [series, single, event({ id: 'never', title: 'Secret' })];
  const decide = (e: CalendarEvent) =>
    matchRules(e, [{ id: 'n', effect: 'never-record', match: { titlePattern: 'secret' } }]);
  const shown = withSwitches(view, (id) => known.find((e) => e.id === id), decide);
  expect(shown.rows.map((r) => r.switches)).toEqual([
    ['meeting', 'series'],
    ['meeting'],
    undefined,
    undefined,
  ]);
});

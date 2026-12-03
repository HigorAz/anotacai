import { describe, expect, test } from 'vitest';
import { buildAgenda } from '../../../../src/core/calendar/agenda.ts';
import { applyFilters, DEFAULT_FILTERS } from '../../../../src/core/calendar/filters.ts';
import { createReminderDesk, reminderNotice } from '../../../../src/core/display/reminderDesk.ts';
import { matchRules } from '../../../../src/core/rules/rules.ts';
import type { CalendarEvent, Rule, RuleDecision } from '../../../../src/shared/types.ts';
import { event } from '../calendar/make.ts';

const LINK = 'https://teams.microsoft.com/meet/123';
const iso = (time: string) => `2026-11-24T${time.length === 5 ? `${time}:00` : time}-03:00`;
const clock = (time: string) => new Date(iso(time));
const at = (title: string, start: string, end: string, over: Partial<CalendarEvent> = {}) =>
  event(title, iso(start), iso(end), { joinUrl: LINK, platform: 'teams', ...over });
const agendaOf = (events: CalendarEvent[], time: string) =>
  buildAgenda(applyFilters(events, DEFAULT_FILTERS), clock(time), 'America/Sao_Paulo', false);

function setUp(over: { rules?: Rule[]; gong?: string; record?: boolean; lead?: number } = {}) {
  const world = { record: over.record ?? false, lead: over.lead ?? 60 };
  const desk = createReminderDesk({
    leadSec: () => world.lead,
    teamsDesktop: () => false,
    decide: (e): RuleDecision => matchRules(e, over.rules ?? [], over.gong),
    canRecord: () => world.record,
  });
  const tick = (events: CalendarEvent[], time: string) => desk.tick(agendaOf(events, time), clock(time));
  const view = (events: CalendarEvent[], time: string) => desk.view(agendaOf(events, time), clock(time));
  const press = (events: CalendarEvent[], time: string, key: string, button: string) =>
    desk.press(agendaOf(events, time), clock(time), key, button);
  return { desk, world, tick, view, press };
}

const standup = at('Standup', '15:00', '15:30');
const cadence = at('Client Cadence', '15:00', '16:00');

describe('reminder desk', () => {
  test('fires once per event at 60 s, and the card stays until it is dismissed', () => {
    const { tick, view } = setUp();
    expect(tick([standup], '14:58:59').map((r) => r.event.title)).toEqual([]);
    expect(view([standup], '14:58:59')).toBeUndefined();
    expect(tick([standup], '14:59:00').map((r) => r.event.title)).toEqual(['Standup']);
    expect(tick([standup], '14:59:01')).toEqual([]);
    expect(view([standup], '14:59:30')?.rows.map((r) => r.title)).toEqual(['Standup']);
  });

  test('the lead comes from the settings', () => {
    const { tick, world } = setUp({ lead: 300 });
    expect(tick([standup], '14:55:00').map((r) => r.event.title)).toEqual(['Standup']);
    world.lead = 60;
  });

  test('does not fire for a filtered event', () => {
    const { tick, view } = setUp();
    const declined = { ...standup, myResponse: 'declined' as const };
    expect(tick([declined], '14:59:00')).toEqual([]);
    expect(view([declined], '14:59:00')).toBeUndefined();
  });

  test('overlap produces one card with two rows', () => {
    const { tick, view } = setUp();
    tick([standup, cadence], '14:59:00');
    const shown = view([standup, cadence], '14:59:00');
    expect(shown?.mode).toBe('card');
    expect(shown?.rows.map((r) => [r.title, r.isDue])).toEqual([
      ['Client Cadence', true],
      ['Standup', true],
    ]);
  });

  test('a full-screen rule turns the card into the alert, for the whole card', () => {
    const rules: Rule[] = [{ id: 'r', effect: 'full-screen-alert', match: { titlePattern: 'Cadence' } }];
    const { tick, view } = setUp({ rules });
    tick([standup, cadence], '14:59:00');
    expect(view([standup, cadence], '14:59:00')?.mode).toBe('full-screen');
    const only = setUp({ rules });
    only.tick([standup], '14:59:00');
    expect(only.view([standup], '14:59:00')?.mode).toBe('card');
  });

  test('a row says when Gong is on the call', () => {
    const gong = { ...standup, attendees: [{ email: 'assistant@gong.io' }] };
    const { tick, view } = setUp({ gong: 'assistant@gong.io' });
    tick([gong, cadence], '14:59:00');
    expect(view([gong, cadence], '14:59:00')?.rows.map((r) => [r.title, r.gongOnCall])).toEqual([
      ['Client Cadence', false],
      ['Standup', true],
    ]);
  });

  test('Join and record is left out while recording is not available, and shown when it is', () => {
    const { tick, view, world } = setUp();
    tick([standup], '14:59:00');
    const ids = () => view([standup], '14:59:00')?.rows[0]?.buttons.map((b) => b.id);
    expect(ids()).toEqual(['join', 'dismiss']);
    world.record = true;
    expect(ids()).toEqual(['join', 'join-and-record', 'dismiss']);
    const never: Rule[] = [{ id: 'n', effect: 'never-record', match: { titlePattern: 'Standup' } }];
    const ruled = setUp({ rules: never, record: true });
    ruled.tick([standup], '14:59:00');
    expect(ruled.view([standup], '14:59:00')?.rows[0]?.buttons).toEqual([
      { id: 'join', label: 'Join', enabled: true },
      { id: 'join-and-record', label: 'Join and record', enabled: false },
      { id: 'dismiss', label: 'Dismiss', enabled: true },
    ]);
  });

  test('Join opens the link and dismisses; the card is gone when no row is left', () => {
    const { tick, view, press } = setUp();
    tick([standup, cadence], '14:59:00');
    const [first, second] = view([standup, cadence], '14:59:00')?.rows ?? [];
    expect(press([standup, cadence], '14:59:10', first?.key ?? '', 'join')).toEqual([
      { type: 'open-url', url: LINK },
    ]);
    expect(view([standup, cadence], '14:59:10')?.rows.map((r) => r.title)).toEqual(['Standup']);
    expect(press([standup, cadence], '14:59:10', second?.key ?? '', 'dismiss')).toEqual([]);
    expect(view([standup, cadence], '14:59:10')).toBeUndefined();
  });

  test('Join and record also starts the recording of that meeting', () => {
    const { tick, view, press } = setUp({ record: true });
    tick([standup], '14:59:00');
    const key = view([standup], '14:59:00')?.rows[0]?.key ?? '';
    expect(press([standup], '14:59:00', key, 'join-and-record')).toEqual([
      { type: 'open-url', url: LINK },
      { type: 'start-recording', eventId: standup.id },
    ]);
  });

  test.each([
    ['an unknown key', 'nope', 'join'],
    ['an unknown button', '', 'shell'],
    ['a button that is left out', '', 'join-and-record'],
  ])('a press of %s does nothing', (_, key, button) => {
    const { tick, view, press } = setUp();
    tick([standup], '14:59:00');
    const real = view([standup], '14:59:00')?.rows[0]?.key ?? '';
    expect(press([standup], '14:59:00', key || real, button)).toBeUndefined();
    expect(view([standup], '14:59:00')?.rows).toHaveLength(1);
  });

  test('a disabled button does nothing', () => {
    const { tick, view, press } = setUp({ record: true });
    const linkless = at('Standup', '15:00', '15:30', { joinUrl: undefined, platform: undefined });
    tick([linkless], '14:59:00');
    const key = view([linkless], '14:59:00')?.rows[0]?.key ?? '';
    expect(press([linkless], '14:59:00', key, 'join')).toBeUndefined();
    expect(press([linkless], '14:59:00', key, 'join-and-record')).toBeUndefined();
    expect(view([linkless], '14:59:00')?.rows).toHaveLength(1);
  });

  test('closing the card dismisses every row it shows, and it does not come back', () => {
    const { tick, view, desk } = setUp();
    const events = [standup, cadence];
    tick(events, '14:59:00');
    expect(view(events, '14:59:00')?.rows).toHaveLength(2);
    desk.dismissAll(agendaOf(events, '14:59:00'), clock('14:59:00'));
    expect(view(events, '14:59:01')).toBeUndefined();
    expect(tick(events, '14:59:30')).toEqual([]);
    expect(view(events, '14:59:30')).toBeUndefined();
  });

  test('a meeting on a card the owner closed stays off it when one that overlaps it reminds later', () => {
    const a = at('Long', '15:00', '15:45');
    const b = at('Later', '15:04', '15:40');
    const { tick, view, desk } = setUp();
    tick([a, b], '14:59:00');
    expect(view([a, b], '14:59:00')?.rows.map((r) => r.title)).toEqual(['Long', 'Later']);
    desk.dismissAll(agendaOf([a, b], '14:59:00'), clock('14:59:00'));
    expect(tick([a, b], '15:03:00').map((r) => r.event.title)).toEqual(['Later']);
    expect(view([a, b], '15:03:00')?.rows.map((r) => [r.title, r.isDue])).toEqual([['Later', true]]);
  });

  test('a meeting that is over leaves the card', () => {
    const { tick, view } = setUp();
    tick([standup], '14:59:00');
    expect(view([standup], '15:29:59')?.rows).toHaveLength(1);
    expect(view([standup], '15:30:00')).toBeUndefined();
  });

  test('a row dismissed while only colliding shows again when its own reminder comes', () => {
    const later = at('Later', '15:04', '15:40');
    const long = at('Long', '15:00', '15:45');
    const { tick, view, press } = setUp();
    tick([long, later], '14:59:00');
    const rows = view([long, later], '14:59:00')?.rows ?? [];
    expect(rows.map((r) => [r.title, r.isDue])).toEqual([
      ['Long', true],
      ['Later', false],
    ]);
    press([long, later], '14:59:00', rows[1]?.key ?? '', 'dismiss');
    expect(view([long, later], '14:59:00')?.rows.map((r) => r.title)).toEqual(['Long']);
    expect(tick([long, later], '15:03:00').map((r) => r.event.title)).toEqual(['Later']);
    expect(view([long, later], '15:03:00')?.rows.map((r) => [r.title, r.isDue])).toEqual([
      ['Long', true],
      ['Later', true],
    ]);
  });

  test('a window holds no copies, guests or links of the meetings', () => {
    const copy = {
      ...standup,
      providerId: 'graph' as const,
      attendees: [{ email: 'ana.souza@example.com' }],
    };
    const merged = { ...standup, attendees: [{ email: 'bruno.lima@example.com' }], copies: [copy] };
    const { tick, view } = setUp();
    tick([merged], '14:59:00');
    const text = JSON.stringify(view([merged], '14:59:00'));
    expect(text).not.toMatch(/example\.com|teams\.microsoft|copies|attendees/);
  });
});

describe('reminderNotice', () => {
  test('one meeting: its title and its time', () => {
    expect(reminderNotice([{ event: standup, start: standup.start, keys: [] }])).toEqual({
      title: 'Standup',
      body: 'Starts at 15:00',
    });
  });

  test('several: how many, and their titles', () => {
    const due = [cadence, standup].map((e) => ({ event: e, start: e.start, keys: [] }));
    expect(reminderNotice(due)).toEqual({ title: '2 meetings at 15:00', body: 'Client Cadence, Standup' });
  });

  test('a title from a stranger is cleaned', () => {
    const odd = { ...standup, title: '‮Stand\nup' };
    expect(reminderNotice([{ event: odd, start: odd.start, keys: [] }]).title).toBe('Stand up');
  });
});

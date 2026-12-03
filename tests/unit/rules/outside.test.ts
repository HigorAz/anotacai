import { describe, expect, test } from 'vitest';
import {
  normalizeEventKitEvent,
  normalizeGraphEvent,
  normalizeIcsEvent,
} from '../../../src/core/calendar/event.ts';
import { mergeEvents } from '../../../src/core/calendar/merge.ts';
import { previewRule } from '../../../src/core/rules/edit.ts';
import { type FullRule, matchRules, ruleProblem } from '../../../src/core/rules/rules.ts';
import { SettingsSchema } from '../../../src/core/settings/schema.ts';
import type { CalendarEvent, Rule } from '../../../src/shared/types.ts';

// The rule field outsideAttendee: someone on the invite is outside the owner's own domains (rules/reach.ts). Built
// from events as the calendar providers make them (calendar/event.ts, calendar/merge.ts). It fails closed as the
// attendee fields do: what cannot be checked stops auto-record and allow-summary, blocks a summary, and never
// records, alerts or summarizes by itself.

const OWN = ['example.com'];

function graph(
  attendees: { name?: string; address?: string }[],
  more: Record<string, unknown> = {},
): CalendarEvent {
  return normalizeGraphEvent({
    id: 'AAMk-outside',
    iCalUId: 'U-outside',
    type: 'singleInstance',
    subject: 'Planning',
    start: { dateTime: '2026-11-27T15:00:00.0000000', timeZone: 'UTC' },
    end: { dateTime: '2026-11-27T16:00:00.0000000', timeZone: 'UTC' },
    isAllDay: false,
    organizer: { emailAddress: { name: 'Ana Souza', address: 'ana@example.com' } },
    attendees: attendees.map((emailAddress) => ({ type: 'required', emailAddress })),
    ...more,
  });
}

function eventKit(attendees: unknown[], more: Record<string, unknown> = {}): CalendarEvent {
  return normalizeEventKitEvent({
    externalId: 'X-outside',
    eventId: 'E-outside',
    calendarId: 'mac',
    title: 'Planning',
    start: '2026-11-27T15:00:00Z',
    end: '2026-11-27T16:00:00Z',
    isAllDay: false,
    organizer: { name: 'Ana Souza', email: 'mailto:ana@example.com' },
    attendees,
    ...more,
  });
}

const feed = () =>
  normalizeIcsEvent(
    { uid: 'I-outside', start: '2026-11-27T15:00:00Z', end: '2026-11-27T16:00:00Z', title: 'Planning' },
    'feed',
  );

// The meetings of the table, each checked against what its producer says.
const external = () => graph([{ name: 'Carla Dias', address: 'carla@example.org' }]);
const externalPartial = () =>
  graph([{ name: 'Carla Dias', address: 'carla@example.org' }], { hideAttendees: true });
const internal = () => graph([{ name: 'Bruno Lima', address: 'bruno@example.com' }]);
const unreadable = () => eventKit([{ name: 'Bruno Lima' }]);

const outside = (effect: Rule['effect']): FullRule => ({
  id: `outside-${effect}`,
  effect,
  match: { outsideAttendee: true },
});

/** What one rule by outsideAttendee says of a meeting: whether it fired, or could not be checked. */
function outcome(effect: Rule['effect'], ev: CalendarEvent, own: readonly string[] = OWN) {
  const d = matchRules(ev, [outside(effect)], undefined, own);
  const fired = {
    'never-record': d.record === 'never',
    'auto-record': d.record === 'auto',
    'full-screen-alert': d.alert === 'full-screen',
    'allow-summary': d.summary === 'allow',
    'block-summary': d.summary === 'block',
  }[effect];
  return d.uncheckedRules.length > 0 ? (fired ? 'fires, unchecked' : 'unchecked') : fired ? 'fires' : 'no';
}

describe('the producers give what the table needs', () => {
  test('whole lists, a hidden list, a feed with no attendees, a name without an address', () => {
    expect(external().attendeesKnown).toBe(true);
    expect(internal().attendeesKnown).toBe(true);
    expect(externalPartial().attendeesKnown).toBe(false);
    expect(feed().attendeesKnown).toBe(false);
    expect(unreadable().attendeesKnown).toBe(true);
  });
});

describe('effect by reach', () => {
  // Reach: external (whole list), external from a list that is not whole, internal, unknown (no list, a person
  // whose address cannot be read, no own domains).
  const table: [Rule['effect'], string, string, string, string, string, string][] = [
    // effect               external  ext.partial  internal  no list      unreadable   no own domains
    ['never-record', 'fires', 'fires', 'no', 'unchecked', 'unchecked', 'unchecked'],
    ['block-summary', 'fires', 'fires', 'no', 'fires, unchecked', 'fires, unchecked', 'fires, unchecked'],
    ['full-screen-alert', 'fires', 'unchecked', 'no', 'unchecked', 'unchecked', 'unchecked'],
    ['auto-record', 'fires', 'unchecked', 'no', 'unchecked', 'unchecked', 'unchecked'],
    ['allow-summary', 'fires', 'unchecked', 'no', 'unchecked', 'unchecked', 'unchecked'],
  ];
  test.each(table)('%s', (effect, ext, partial, inside, noList, odd, noDomains) => {
    expect(outcome(effect, external())).toBe(ext);
    expect(outcome(effect, externalPartial())).toBe(partial);
    expect(outcome(effect, internal())).toBe(inside);
    expect(outcome(effect, feed())).toBe(noList);
    expect(outcome(effect, unreadable())).toBe(odd);
    expect(outcome(effect, external(), [])).toBe(noDomains);
  });

  test('an organizer from outside, read from the calendar of the Mac, is someone outside', () => {
    const ev = eventKit([{ name: 'Bruno Lima', email: 'mailto:bruno@example.com' }], {
      organizer: { name: 'Carla Dias', email: 'mailto:carla@example.org' },
    });
    expect(outcome('never-record', ev)).toBe('fires');
    expect(outcome('auto-record', ev)).toBe('fires');
  });

  test('a domain under an own one is inside', () => {
    const ev = graph([{ name: 'Bruno Lima', address: 'bruno@mail.example.com' }]);
    expect(outcome('never-record', ev)).toBe('no');
    expect(outcome('auto-record', ev)).toBe('no');
  });
});

describe('with other rules', () => {
  const autoByTitle: FullRule = { id: 'auto', effect: 'auto-record', match: { titlePattern: 'planning' } };
  const allowByTitle: FullRule = {
    id: 'allow',
    effect: 'allow-summary',
    match: { titlePattern: 'planning' },
  };

  test('a never-record rule that cannot be checked stops automatic recording; one that can, does not', () => {
    const rules = [autoByTitle, outside('never-record')];
    expect(matchRules(feed(), rules, undefined, OWN)).toMatchObject({
      record: 'ask',
      uncheckedRules: ['outside-never-record'],
    });
    expect(matchRules(internal(), rules, undefined, OWN)).toMatchObject({
      record: 'auto',
      uncheckedRules: [],
    });
    expect(matchRules(external(), rules, undefined, OWN).record).toBe('never');
    // No own domains: no meeting can be checked, so none records by itself.
    expect(matchRules(internal(), rules, undefined, []).record).toBe('ask');
  });

  test('a block-summary rule that cannot be checked blocks over allow-summary', () => {
    const rules = [allowByTitle, outside('block-summary')];
    expect(matchRules(feed(), rules, undefined, OWN).summary).toBe('block');
    expect(matchRules(internal(), rules, undefined, OWN).summary).toBe('allow');
  });

  test('every field of a rule must match: outside and a title', () => {
    const rule: FullRule = {
      id: 'r',
      effect: 'never-record',
      match: { titlePattern: 'board', outsideAttendee: true },
    };
    expect(matchRules(external(), [rule], undefined, OWN).record).toBe('ask');
    expect(
      matchRules(graph([{ address: 'carla@example.org' }], { subject: 'Board' }), [rule], undefined, OWN),
    ).toMatchObject({ record: 'never', uncheckedRules: [] });
  });
});

describe('a merged meeting', () => {
  test('one copy knows an outsider: never-record fires; auto-record needs every copy to know it', () => {
    const [merged] = mergeEvents([[external()], [feed()]]);
    expect(merged?.copies?.length).toBeGreaterThan(0);
    if (!merged) throw new Error('no meeting');
    expect(outcome('never-record', merged)).toBe('fires');
    expect(outcome('auto-record', merged)).toBe('unchecked');
  });

  test('a copy inside and a copy with no list: never-record is unchecked, auto-record does not fire', () => {
    const [merged] = mergeEvents([[internal()], [feed()]]);
    if (!merged) throw new Error('no meeting');
    expect(outcome('never-record', merged)).toBe('unchecked');
    expect(outcome('auto-record', merged)).not.toMatch(/^fires/);
  });
});

describe('the field and old rule files', () => {
  test('outsideAttendee is true or left out', () => {
    expect(ruleProblem(outside('never-record'))).toBeUndefined();
    for (const bad of [false, 'yes', 1, null])
      expect(ruleProblem({ id: 'r', effect: 'never-record', match: { outsideAttendee: bad } })).toBe(
        'The field outsideAttendee is not true.',
      );
  });

  test('the settings keep it as written', () => {
    const rules = [outside('block-summary')];
    expect(SettingsSchema.parse({ rules }).rules).toEqual(rules);
  });

  test('a rule file of before reads as it did: own domains change nothing for its rules', () => {
    const before = SettingsSchema.parse({
      rules: [
        { id: 'a', effect: 'never-record', match: { attendeeDomain: 'example.org' } },
        { id: 'b', effect: 'auto-record', match: { titlePattern: 'planning' } },
        { id: 'c', effect: 'block-summary', match: { minAttendees: 5 } },
      ],
    }).rules as FullRule[];
    for (const ev of [external(), externalPartial(), internal(), feed(), unreadable()])
      expect(matchRules(ev, before, undefined, OWN)).toEqual(matchRules(ev, before));
  });

  test('the preview of the settings page checks it with the own domains it is given', () => {
    const rule = outside('never-record');
    const ev = external();
    expect(previewRule(rule, [ev], OWN)).toEqual({
      matches: [{ id: ev.id, title: ev.title, start: ev.start }],
      unsure: [],
    });
    expect(previewRule(rule, [ev], [])).toEqual({
      matches: [],
      unsure: [{ id: ev.id, title: ev.title, start: ev.start }],
    });
  });
});

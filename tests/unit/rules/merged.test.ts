import { expect, test } from 'vitest';
import { mergeEvents } from '../../../src/core/calendar/merge.ts';
import { matchRules } from '../../../src/core/rules/rules.ts';
import type { CalendarEvent, Rule, RuleDecision } from '../../../src/shared/types.ts';
import { event } from '../core/calendar/make.ts';
import { pick, seeded } from '../core/calendar/random.ts';
import { sized } from '../seeds.ts';

// 50,000 seeds each with ANOTACAI_SEEDS set, 5,000 otherwise (seeds 1 to 5,000 are the first of the 50,000).
const SEEDS = sized(50_000, 5_000);
const SCALE = SEEDS / 50_000;

// A decision about a merged meeting against the decisions about its copies, each on its own.

const PEOPLE = [
  { email: 'ana@example.com' },
  { email: 'bruno@realcompany.com' },
  { name: 'Room' },
  { email: 'not an address' },
];
const EFFECTS = ['never-record', 'auto-record', 'allow-summary', 'block-summary'] as const;

function copies(random: () => number): CalendarEvent[] {
  const count = random() < 0.5 ? 2 : 3;
  return Array.from({ length: count }, (_, i) =>
    event(
      pick(random, ['Salary review', 'Planejamento', `${'x'.repeat(1001)} salary`]),
      '2026-11-24T15:00:00Z',
      '2026-11-24T15:30:00Z',
      {
        id: `e${i}`,
        providerId: pick(random, ['eventkit', 'graph', 'ics'] as const),
        calendarId: `${pick(random, ['work', 'home'])}${i}`,
        joinUrl: 'https://example.zoom.us/j/123456789',
        attendees: PEOPLE.filter(() => random() < 0.3),
        attendeesKnown: random() < 0.6,
        ...(random() < 0.3 && { organizer: pick(random, PEOPLE) }),
      },
    ),
  );
}

function someRules(random: () => number): Rule[] {
  return Array.from({ length: 1 + Math.floor(random() * 4) }, (_, i) => {
    const match: Rule['match'] = {
      ...(random() < 0.2 && { calendarId: pick(random, ['work0', 'home0', 'work1', 'home1']) }),
      ...(random() < 0.3 && { titlePattern: pick(random, ['salary', 'plan*', '*']) }),
      ...(random() < 0.4 && { attendeeEmail: pick(random, ['ana@example.com', 'carla@example.org']) }),
      ...(random() < 0.3 && { attendeeDomain: pick(random, ['realcompany.com', 'example.org']) }),
      ...(random() < 0.2 && { minAttendees: Math.floor(random() * 3) }),
      ...(random() < 0.2 && { maxAttendees: 2 + Math.floor(random() * 2) }),
    };
    return { id: `r${i}`, effect: pick(random, EFFECTS), match };
  });
}

const record = (d: RuleDecision) => ['auto', 'ask', 'never'].indexOf(d.record);
const summary = (d: RuleDecision) => ['allow', 'ask', 'block'].indexOf(d.summary);
const strictest = (list: RuleDecision[], of: (d: RuleDecision) => number) => Math.max(...list.map(of));

test('property: a merged meeting is never decided less strictly than any of its copies alone', () => {
  const reached = new Set<string>();
  for (let seed = 1; seed <= SEEDS; seed++) {
    const random = seeded(seed);
    const given = copies(random);
    const rules = someRules(random);
    const [merged, ...more] = mergeEvents([given]);
    if (!merged || more.length > 0) throw new Error(`seed ${seed}: not one meeting`);
    const together = matchRules(merged, rules);
    const alone = given.map((e) => matchRules(e, rules));
    if (record(together) < strictest(alone, record) || summary(together) < strictest(alone, summary)) {
      expect.fail(`seed ${seed}: ${JSON.stringify({ together, alone, given, rules })}`);
    }
    reached.add(`${together.record} ${together.summary}`);
  }
  expect(reached.size).toBe(9);
}, 120_000);

/**
 * The event as it was decided before copies, and before someone named in an incomplete list counted: a list
 * that was not known was not read.
 */
function asBefore({ copies: _, organizer, ...e }: CalendarEvent): CalendarEvent {
  if (!e.attendeesKnown) return { ...e, attendees: [] };
  return { ...e, ...(organizer && { organizer }) };
}

test('property: no event, merged or not, is decided less strictly than before, and stricter only as ruled', () => {
  const stricter = { alone: 0, merged: 0 };
  for (let seed = 1; seed <= SEEDS; seed++) {
    const random = seeded(seed);
    const given = copies(random);
    const rules = someRules(random);
    const [merged] = mergeEvents([given]);
    if (!merged) throw new Error(`seed ${seed}: not one meeting`);
    for (const e of [...given, merged]) {
      const [now, before] = [matchRules(e, rules), matchRules(asBefore(e), rules)];
      if (record(now) < record(before) || summary(now) < summary(before)) {
        expect.fail(`seed ${seed}: ${JSON.stringify({ now, before, e, rules })}`);
      }
      if (record(now) === record(before) && summary(now) === summary(before)) continue;
      stricter[e === merged ? 'merged' : 'alone']++;
      if (e === merged) continue;
      // Alone only by a rule that protects, for someone named in a list that is not known.
      const named = JSON.stringify([e.attendees, e.organizer]);
      const isNamed = ({ effect, match }: Rule) =>
        (effect === 'never-record' || effect === 'block-summary') &&
        ((match.attendeeEmail !== undefined && named.includes(match.attendeeEmail)) ||
          (match.attendeeDomain !== undefined && named.includes(match.attendeeDomain)));
      if (e.attendeesKnown || !rules.some(isNamed)) {
        expect.fail(`seed ${seed}: ${JSON.stringify({ now, before, e, rules })}`);
      }
    }
  }
  expect(Math.min(stricter.alone, stricter.merged)).toBeGreaterThan(100 * SCALE);
}, 120_000);

test('property: a copy that does not know its guests counts with the list of a copy of the same id', () => {
  let relaxed = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const random = seeded(seed);
    const [first, second, ...rest] = copies(random);
    if (!first || !second) throw new Error('two at least');
    const knows = { ...first, attendeesKnown: true };
    const asks = { ...second, id: first.id, attendeesKnown: false };
    const rules = someRules(random);
    const [merged, ...more] = mergeEvents([[knows, asks, ...rest]]);
    if (!merged || more.length > 0) throw new Error(`seed ${seed}: not one meeting`);
    const together = matchRules(merged, rules);
    const { organizer: _, ...plain } = asks;
    const told = {
      ...plain,
      attendees: knows.attendees,
      attendeesKnown: true,
      ...(knows.organizer && { organizer: knows.organizer }),
    };
    const alone = [knows, told, ...rest].map((e) => matchRules(e, rules));
    if (record(together) < strictest(alone, record) || summary(together) < strictest(alone, summary)) {
      expect.fail(`seed ${seed}: ${JSON.stringify({ together, alone, knows, asks, rest, rules })}`);
    }
    if (record(together) < record(matchRules(asks, rules))) relaxed++;
  }
  expect(relaxed).toBeGreaterThan(20 * SCALE);
}, 120_000);

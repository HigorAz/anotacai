import { describe, expect, test } from 'vitest';
import { matchRules, ruleProblem } from '../../../src/core/rules/rules.ts';
import type { CalendarEvent, Rule } from '../../../src/shared/types.ts';
import { pick, seeded } from '../core/calendar/random.ts';

function event(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'uid-1:2026-11-24T18:00:00Z',
    providerId: 'graph',
    calendarId: 'work',
    title: 'Planejamento de Integração',
    start: '2026-11-24T15:00:00-03:00',
    end: '2026-11-24T16:00:00-03:00',
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    attendees: [
      { name: 'Ana Souza', email: 'ana.souza@example.com' },
      { name: 'Bruno Lima', email: 'bruno@realcompany.com' },
    ],
    attendeesKnown: true,
    ...over,
  };
}

const unknownAttendees = event({ attendees: [], attendeesKnown: false });

type Copy = NonNullable<CalendarEvent['copies']>[number];

/** What rules need of an event. */
function copyOf(ev: CalendarEvent): Copy {
  const { providerId, calendarId, id, title, start, end, organizer, attendees, attendeesKnown } = ev;
  return { providerId, calendarId, id, title, start, end, organizer, attendees, attendeesKnown };
}

function copy(over: Partial<Copy> = {}): Copy {
  return { ...copyOf(event()), providerId: 'eventkit', ...over };
}

const PEOPLE = [
  { email: 'ana.souza@example.com' },
  { email: 'bruno@realcompany.com' },
  { name: 'Room' },
  { email: 'not an address' },
];

function randomEvent(random: () => number): CalendarEvent {
  return event({
    calendarId: pick(random, ['work', 'home', ' ', 'work']),
    title: pick(random, ['Salary review', 'Planejamento', `${'x'.repeat(1001)} salary`, '']),
    attendees: PEOPLE.filter(() => random() < 0.4),
    attendeesKnown: random() < 0.7,
    ...(random() < 0.3 && { organizer: pick(random, PEOPLE) }),
  });
}

function randomRules(random: () => number): Rule[] {
  const effects = [
    'never-record',
    'auto-record',
    'full-screen-alert',
    'allow-summary',
    'block-summary',
  ] as const;
  return Array.from({ length: 1 + Math.floor(random() * 4) }, (_, i) => {
    const match: Rule['match'] = {
      ...(random() < 0.3 && { calendarId: pick(random, ['work', 'home']) }),
      ...(random() < 0.4 && { titlePattern: pick(random, ['salary', 'plan*', '*']) }),
      ...(random() < 0.3 && { attendeeEmail: pick(random, ['ana.souza@example.com', 'carla@example.org']) }),
      ...(random() < 0.3 && { attendeeDomain: pick(random, ['realcompany.com', 'example.org']) }),
      ...(random() < 0.2 && { minAttendees: Math.floor(random() * 3) }),
      ...(random() < 0.2 && { maxAttendees: 2 + Math.floor(random() * 3) }),
    };
    return rule(`r${i}`, pick(random, effects), match);
  });
}

function rule(id: string, effect: Rule['effect'], match: Rule['match']): Rule {
  return { id, effect, match };
}

describe('precedence', () => {
  test('never-record wins over auto-record', () => {
    const auto = rule('a', 'auto-record', { titlePattern: 'planejamento*' });
    const never = rule('n', 'never-record', { calendarId: 'work' });
    expect(matchRules(event(), [auto, never]).record).toBe('never');
    expect(matchRules(event(), [never, auto]).record).toBe('never');
    expect(matchRules(event(), [auto]).record).toBe('auto');
  });

  test('block-summary wins over allow-summary', () => {
    const allow = rule('a', 'allow-summary', { calendarId: 'work' });
    const block = rule('b', 'block-summary', { calendarId: 'work' });
    expect(matchRules(event(), [allow]).summary).toBe('allow');
    expect(matchRules(event(), [allow, block]).summary).toBe('block');
    expect(matchRules(event(), [block, allow]).summary).toBe('block');
  });

  test('a full-screen rule changes only the alert', () => {
    expect(matchRules(event(), [rule('f', 'full-screen-alert', { calendarId: 'work' })])).toEqual({
      record: 'ask',
      alert: 'full-screen',
      summary: 'ask',
      gongOnCall: false,
      uncheckedRules: [],
    });
  });

  test('no rules gives the defaults', () => {
    expect(matchRules(event(), [])).toEqual({
      record: 'ask',
      alert: 'card',
      summary: 'ask',
      gongOnCall: false,
      uncheckedRules: [],
    });
  });

  test('a rule with several fields needs all of them', () => {
    const both = rule('n', 'never-record', { titlePattern: 'planejamento*', attendeeDomain: 'example.com' });
    expect(matchRules(event(), [both]).record).toBe('never');
    expect(matchRules(event({ title: 'Standup' }), [both]).record).toBe('ask');
    expect(matchRules(event({ attendees: [] }), [both]).record).toBe('ask');
  });
});

describe('fields', () => {
  test.each([
    ['realcompany.com', 'never'],
    ['RealCompany.COM', 'never'],
    ['@realcompany.com', 'never'],
    [' realcompany.com. ', 'never'],
    ['company.com', 'ask'], // a suffix of the text, not of the labels
    ['sub.realcompany.com', 'ask'],
  ] as const)('attendee domain match: %s gives %s', (attendeeDomain, record) => {
    expect(matchRules(event(), [rule('n', 'never-record', { attendeeDomain })]).record).toBe(record);
  });

  test('attendee domain match', () => {
    const r = [rule('n', 'never-record', { attendeeDomain: 'realcompany.com' })];
    const at = (email: string) => matchRules(event({ attendees: [{ email }] }), r).record;
    expect(at('ana@realcompany.com')).toBe('never');
    expect(at('Ana@Mail.RealCompany.com')).toBe('never');
    expect(at('mailto:ana@realcompany.com')).toBe('never');
    expect(at('ana@notrealcompany.com')).toBe('ask');
    expect(at('ana@realcompany.com.example.com')).toBe('ask');
    expect(at('realcompany.com')).toBe('ask'); // no mailbox, not an address
  });

  test('an international domain matches in either spelling', () => {
    const r = [rule('n', 'never-record', { attendeeDomain: 'exâmple.com' })];
    expect(matchRules(event({ attendees: [{ email: 'a@xn--exmple-xta.com' }] }), r).record).toBe('never');
  });

  test('attendee email ignores case and surrounding space', () => {
    const r = [rule('n', 'never-record', { attendeeEmail: ' Ana.Souza@Example.com ' })];
    expect(matchRules(event(), r).record).toBe('never');
    expect(matchRules(event({ attendees: [{ name: 'Ana Souza' }] }), r).record).toBe('ask');
  });

  test('the organizer counts as a person on the call', () => {
    const ev = event({ attendees: [], organizer: { email: 'ana@realcompany.com' } });
    expect(matchRules(ev, [rule('n', 'never-record', { attendeeDomain: 'realcompany.com' })]).record).toBe(
      'never',
    );
    expect(matchRules(ev, [rule('n', 'never-record', { attendeeEmail: 'ana@realcompany.com' })]).record).toBe(
      'never',
    );
  });

  test.each([
    ['planejamento de integracao', 'never'],
    ['PLANEJAMENTO DE INTEGRAÇÃO', 'never'],
    ['planejamento de integração', 'never'], // decomposed
    ['planejamento', 'never'], // anywhere in the title
    ['integracao', 'never'],
    ['mento de int', 'never'],
    ['planejamento|standup', 'ask'], // a bar is a bar
    ['^planejamento', 'ask'],
    ['*integracao*', 'never'],
    ['planejamento ?? integra*', 'never'],
    ['planejamento ? integra*', 'ask'],
    ['*', 'never'],
    ['*x*', 'ask'],
    ['planejamento.*', 'ask'], // not a regular expression
    ['(a+)+$', 'ask'],
    ['[a-z]*', 'ask'],
  ] as const)('title pattern ignores case and accents: %s gives %s', (titlePattern, record) => {
    expect(matchRules(event(), [rule('n', 'never-record', { titlePattern })]).record).toBe(record);
  });

  test('title pattern ignores case and accents', () => {
    const r = [rule('n', 'never-record', { titlePattern: 'café ?' })];
    const at = (title: string) => matchRules(event({ title }), r).record;
    expect(at('CAFE A')).toBe('never');
    expect(at('  Café é ')).toBe('never'); // odd spaces
    expect(at('Café 🎉')).toBe('never'); // ? is one character, not half of a pair
    expect(at('Café')).toBe('ask');
    expect(at('Café が')).toBe('never'); // one character again after folding
  });

  test('a hostile pattern stays fast', () => {
    const titlePattern = `${'*a'.repeat(100)}b`;
    const start = performance.now();
    expect(
      matchRules(event({ title: 'a'.repeat(5000) }), [rule('n', 'never-record', { titlePattern })]).record,
    ).toBe('ask');
    expect(performance.now() - start).toBeLessThan(2000);
  });

  test('calendar id must be equal', () => {
    expect(matchRules(event(), [rule('n', 'never-record', { calendarId: 'work' })]).record).toBe('never');
    expect(matchRules(event(), [rule('n', 'never-record', { calendarId: 'Work' })]).record).toBe('ask');
  });

  describe('a meeting seen in several calendars', () => {
    const also = (...calendarIds: string[]) =>
      event({ copies: calendarIds.map((calendarId) => copy({ calendarId })) });
    const on = (effect: Rule['effect'], ev: CalendarEvent, calendarId = 'home') =>
      matchRules(ev, [rule('r', effect, { calendarId })]);

    test('a rule that protects matches any of them', () => {
      for (const ev of [also('home'), also('other', 'home'), also('home', 'other'), also(' home ')]) {
        expect(on('never-record', ev).record).toBe('never');
        expect(on('block-summary', ev).summary).toBe('block');
      }
      expect(on('never-record', also('home'), 'work').record).toBe('never');
      expect(on('never-record', also('other')).record).toBe('ask');
      expect(on('block-summary', also('other')).summary).toBe('ask');
    });

    test('a full-screen alert matches any of them', () => {
      for (const ev of [also('home'), also('other', 'home')]) {
        expect(on('full-screen-alert', ev).alert).toBe('full-screen');
        expect(on('full-screen-alert', ev, 'work').alert).toBe('full-screen');
      }
      expect(on('full-screen-alert', also('other')).alert).toBe('card');
    });

    test('a rule that permits needs all of them', () => {
      for (const calendarId of ['work', 'home']) {
        expect(on('auto-record', also('home'), calendarId).record).toBe('ask');
        expect(on('allow-summary', also('home'), calendarId).summary).toBe('ask');
        expect(on('auto-record', also('home'), calendarId).uncheckedRules).toEqual([]);
      }
      expect(on('auto-record', also('work'), 'work').record).toBe('auto');
      expect(on('allow-summary', also('work', ' work '), 'work').summary).toBe('allow');
      expect(on('auto-record', also('work', 'home'), 'work').record).toBe('ask');
    });

    test('never-record of the other calendar beats auto-record of this one', () => {
      const rules = [
        rule('a', 'auto-record', { titlePattern: '*' }),
        rule('n', 'never-record', { calendarId: 'home' }),
      ];
      expect(matchRules(also('home'), rules).record).toBe('never');
      expect(matchRules(event(), rules).record).toBe('auto');
    });

    test('an empty list changes nothing', () => {
      expect(on('auto-record', also(), 'work').record).toBe('auto');
      expect(on('never-record', also(), 'home').record).toBe('ask');
    });

    test.each<[string, unknown]>([
      ['a blank calendar', [{ ...copy(), calendarId: ' ' }]],
      ['no calendar', [{ ...copy(), calendarId: undefined }]],
      ['a calendar that is not text', [{ ...copy(), calendarId: 4 }]],
      ['an entry that is nothing', [null]],
      ['a list that is not one', 'home'],
      ['nothing', null],
    ])('%s cannot be compared, so rules fail closed and never throw', (what, copies) => {
      const ev = event({ copies: copies as CalendarEvent['copies'] });
      const unknown = what !== 'nothing'; // null reads like no list at all
      expect(on('never-record', ev)).toMatchObject({ record: 'ask', uncheckedRules: unknown ? ['r'] : [] });
      expect(on('block-summary', ev).summary).toBe(unknown ? 'block' : 'ask');
      expect(on('auto-record', ev, 'work').record).toBe(unknown ? 'ask' : 'auto');
      expect(on('allow-summary', ev, 'work').summary).toBe(unknown ? 'ask' : 'allow');
      expect(on('never-record', ev, 'work').record).toBe('never'); // known from its own calendar
    });

    test('another field of the rule still has to match', () => {
      const r = (titlePattern: string) => [rule('n', 'never-record', { calendarId: 'home', titlePattern })];
      expect(matchRules(also('home'), r('Planejamento')).record).toBe('never');
      expect(matchRules(also('home'), r('Other')).record).toBe('ask');
    });
  });

  describe('copies that differ', () => {
    const withCopy = (over: Partial<Copy>, own: Partial<CalendarEvent> = {}) =>
      event({ ...own, copies: [copy({ calendarId: 'home', id: 'uid-2', ...over })] });
    const decide = (ev: CalendarEvent, match: Rule['match']) => ({
      never: matchRules(ev, [rule('r', 'never-record', match)]).record === 'never',
      block: matchRules(ev, [rule('r', 'block-summary', match)]).summary === 'block',
      alert: matchRules(ev, [rule('r', 'full-screen-alert', match)]).alert === 'full-screen',
      auto: matchRules(ev, [rule('r', 'auto-record', match)]).record === 'auto',
      allow: matchRules(ev, [rule('r', 'allow-summary', match)]).summary === 'allow',
      unchecked: matchRules(ev, [rule('r', 'never-record', match)]).uncheckedRules.length > 0,
    });
    const anyCopy = { never: true, block: true, alert: true, auto: false, allow: false, unchecked: false };
    const everyCopy = { ...anyCopy, auto: true, allow: true };
    const noCopy = { never: false, block: false, alert: false, auto: false, allow: false, unchecked: false };
    const carla = { name: 'Carla Dias', email: 'carla@third.example.org' };
    const two = event().attendees;

    test.each<[string, Partial<Copy>, Rule['match']]>([
      ['title', { title: 'Salary review' }, { titlePattern: 'salary' }],
      ['attendee', { attendees: [carla] }, { attendeeEmail: 'carla@third.example.org' }],
      ['attendee domain', { attendees: [...two, carla] }, { attendeeDomain: 'example.org' }],
      ['organizer', { organizer: carla }, { attendeeEmail: 'carla@third.example.org' }],
      ['size, smallest', { attendees: [...two, carla] }, { minAttendees: 3 }],
      ['size, largest', { attendees: [carla] }, { maxAttendees: 1 }],
    ])('%s of another copy: any for protecting and alert, every for permitting', (_, over, match) => {
      expect(decide(withCopy(over), match)).toEqual(anyCopy);
      expect(decide(withCopy({}, over), match)).toEqual(anyCopy); // the kept copy matches, the other does not
      expect(decide(withCopy(over, over), match)).toEqual(everyCopy);
      expect(decide(withCopy({}), match)).toEqual(noCopy);
    });

    test('a third copy counts as the second does', () => {
      const ev = event({ copies: [copy(), copy({ title: 'Salary review' })] });
      expect(decide(ev, { titlePattern: 'salary' })).toEqual(anyCopy);
      const all = event({
        title: 'Salary a',
        copies: [copy({ title: 'Salary b' }), copy({ title: 'Salary c' })],
      });
      expect(decide(all, { titlePattern: 'salary' })).toEqual(everyCopy);
    });

    test('the fields of one rule may be met by different copies, when it protects', () => {
      const ev = withCopy({ title: 'Salary review' });
      expect(decide(ev, { calendarId: 'work', titlePattern: 'salary' })).toEqual(anyCopy);
      expect(decide(ev, { calendarId: 'other', titlePattern: 'salary' })).toEqual(noCopy);
    });

    test('a size range is met by one copy, not by two halves', () => {
      const ev = withCopy({ attendees: [] }, { attendees: [...two, carla, { email: 'd@example.com' }] });
      expect(decide(ev, { minAttendees: 2, maxAttendees: 3 })).toEqual(noCopy);
    });

    const unknown = { attendees: [], attendeesKnown: false };
    const carlaRule = { attendeeEmail: 'carla@third.example.org' };

    test('attendees: a copy that does not know them leaves a protecting rule unchecked, unless one of the same id does', () => {
      for (const [own, over] of [
        [unknown, {}],
        [{}, unknown],
      ]) {
        const unsure = { ...noCopy, block: true, unchecked: true };
        expect(decide(withCopy(over ?? {}, own), carlaRule)).toEqual(unsure);
        expect(decide(withCopy({ ...over, id: event().id }, own), carlaRule)).toEqual(noCopy);
        expect(decide(withCopy({ ...over, id: '' }, { ...own, id: '' }), carlaRule)).toEqual(unsure);
        const third = event({
          ...own,
          copies: [copy({ id: 'uid-2', ...over }), copy({ id: 'uid-3', ...unknown })],
        });
        expect(decide(third, carlaRule)).toEqual(unsure);
        expect(decide(withCopy({ ...over }, own), { minAttendees: 3 })).toEqual(unsure);
        expect(decide(withCopy({ ...over, id: event().id }, own), { minAttendees: 3 })).toEqual(noCopy);
        expect(decide(withCopy(over ?? {}, own), { attendeeDomain: 'realcompany.com' })).toMatchObject({
          never: true,
          block: true,
          alert: true,
          unchecked: false,
        });
      }
    });

    test('attendees: unchecked when no copy knows them, and then it fails closed', () => {
      expect(decide(withCopy(unknown, unknown), carlaRule)).toEqual({
        ...noCopy,
        block: true,
        unchecked: true,
      });
      const rules = [rule('a', 'auto-record', { titlePattern: '*' }), rule('n', 'never-record', carlaRule)];
      expect(matchRules(withCopy(unknown, unknown), rules)).toMatchObject({
        record: 'ask',
        uncheckedRules: ['n'],
      });
      expect(matchRules(withCopy({}, unknown), rules)).toMatchObject({
        record: 'ask',
        uncheckedRules: ['n'],
      });
      expect(matchRules(withCopy({ id: event().id }, unknown), rules)).toMatchObject({
        record: 'auto',
        uncheckedRules: [],
      });
      expect(matchRules(withCopy({ attendees: [carla] }, unknown), rules).record).toBe('never');
    });

    test.each<[string, Partial<Copy>]>([
      ['an attendee', { attendees: [carla], attendeesKnown: false }],
      ['the organizer', { organizer: carla, attendees: [], attendeesKnown: false }],
    ])('a mention in a list that is not known still protects: %s', (_, over) => {
      for (const match of [carlaRule, { attendeeDomain: 'example.org' }]) {
        for (const ev of [withCopy(over), withCopy({}, over), withCopy({ ...over, id: event().id })]) {
          expect(decide(ev, match)).toEqual({ ...noCopy, never: true, block: true });
        }
      }
    });

    test('an event without copies: someone named in a list that is not known protects, no one named is unchecked', () => {
      for (const own of [{ attendees: [carla] }, { attendees: [], organizer: carla }]) {
        const ev = event({ ...own, attendeesKnown: false });
        for (const same of [ev, { ...ev, copies: [] }]) {
          for (const match of [carlaRule, { attendeeDomain: 'example.org' }]) {
            expect(decide(same, match)).toEqual({ ...noCopy, never: true, block: true });
          }
          expect(decide(same, { attendeeEmail: 'zoe@example.net' })).toEqual({
            ...noCopy,
            block: true,
            unchecked: true,
          });
          expect(decide(same, { maxAttendees: 1 })).toEqual({ ...noCopy, block: true, unchecked: true });
        }
      }
    });

    test('attendees: someone without a readable address in a known list still fails closed', () => {
      const ev = withCopy({ attendees: [{ name: 'Room' }] });
      expect(decide(ev, carlaRule)).toEqual({ ...noCopy, block: true, unchecked: true });
    });

    test('attendees: a rule that permits does not fire when one copy does not know them', () => {
      const match = { attendeeDomain: 'realcompany.com' };
      const sameId = { id: event().id };
      for (const ev of [
        withCopy(unknown),
        withCopy({}, unknown),
        withCopy({ ...unknown, ...sameId }),
        withCopy(sameId, unknown),
      ]) {
        expect(decide(ev, match)).toMatchObject({ auto: false, allow: false });
        expect(matchRules(ev, [rule('a', 'auto-record', match)]).uncheckedRules).toEqual(['a']);
      }
      expect(decide(withCopy({}), match)).toEqual(everyCopy);
    });

    test('a long title of another copy fails closed', () => {
      const ev = withCopy({ title: `${'x'.repeat(1001)} salary` });
      expect(decide(ev, { titlePattern: 'salary' })).toEqual({ ...noCopy, block: true, unchecked: true });
    });

    test.each<[string, unknown]>([
      ['nothing', null],
      ['no title', { ...copy(), title: undefined }],
      ['a title that is not text', { ...copy(), title: 4 }],
      ['attendees that are no list', { ...copy(), title: undefined, attendees: 4 }],
      ['attendees that are nothing', { ...copy(), title: undefined, attendees: [null] }],
    ])('a copy that cannot be read fails closed and never throws: %s', (_, entry) => {
      const ev = event({ copies: [entry] as CalendarEvent['copies'] });
      expect(decide(ev, { titlePattern: 'salary' })).toEqual({ ...noCopy, block: true, unchecked: true });
      expect(decide(ev, { titlePattern: 'Planejamento' })).toEqual(anyCopy);
      expect(decide(ev, { attendeeDomain: 'realcompany.com' })).toMatchObject({ never: true });
    });

    test('a guest list that cannot be read is not a known one', () => {
      const ev = withCopy({ attendees: 4 as unknown as [] }, unknown);
      expect(decide(ev, carlaRule)).toEqual({ ...noCopy, block: true, unchecked: true });
    });

    test('Gong in any copy is Gong on the call', () => {
      const gong = 'recorder@gong.example.com';
      const on = (ev: CalendarEvent) => matchRules(ev, [], gong).gongOnCall;
      expect(on(withCopy({ attendees: [{ email: gong }] }))).toBe(true);
      expect(on(withCopy({ organizer: { email: gong } }))).toBe(true);
      expect(on(withCopy({ attendees: [{ email: gong }], attendeesKnown: false }))).toBe(true);
      expect(on(withCopy({}, { attendees: [{ email: gong }] }))).toBe(true);
      expect(on(withCopy({}))).toBe(false);
    });

    test('property: no copies, an empty list and a copy that is the same decide alike; order does not matter', () => {
      for (let seed = 1; seed <= 3000; seed++) {
        const random = seeded(seed);
        const ev = randomEvent(random);
        const rules = randomRules(random);
        const gong = 'bruno@realcompany.com';
        const plain = matchRules(ev, rules, gong);
        expect(matchRules({ ...ev, copies: [] }, rules, gong), `seed ${seed}`).toEqual(plain);
        expect(matchRules({ ...ev, copies: [copyOf(ev)] }, rules, gong), `seed ${seed}`).toEqual(plain);
        const [a, b] = [copyOf(randomEvent(random)), copyOf(randomEvent(random))];
        [a.id, b.id] = [pick(random, ['uid-2', ev.id]), pick(random, ['uid-2', 'uid-3'])];
        const both = matchRules({ ...ev, copies: [a, b] }, rules, gong);
        expect(matchRules({ ...ev, copies: [b, a] }, rules, gong), `seed ${seed}`).toEqual(both);
        // Which copy is kept must not change a decision either.
        expect(matchRules({ ...ev, ...a, copies: [copyOf(ev), b] }, rules, gong), `seed ${seed}`).toEqual(
          both,
        );
      }
    });

    test('property: more copies never take protection away, nor give permission', () => {
      let protectedMore = 0;
      for (let seed = 1; seed <= 3000; seed++) {
        const random = seeded(seed);
        const ev = randomEvent(random);
        const rules = randomRules(random);
        const more = { ...ev, copies: [copyOf(randomEvent(random))] };
        const [one, two] = [matchRules(ev, rules), matchRules(more, rules)];
        if (one.record === 'never') expect(two.record, `seed ${seed}`).toBe('never');
        else if (two.record === 'never') protectedMore++;
        if (one.alert === 'full-screen') expect(two.alert, `seed ${seed}`).toBe('full-screen');
        // Permission by one rule alone; other rules may only take it away.
        for (const r of rules.filter((x) => x.effect === 'auto-record' || x.effect === 'allow-summary')) {
          const [alone, joined] = [matchRules(ev, [r]), matchRules(more, [r])];
          if (joined.record === 'auto') expect(alone.record, `seed ${seed}`).toBe('auto');
          if (joined.summary === 'allow') expect(alone.summary, `seed ${seed}`).toBe('allow');
        }
      }
      expect(protectedMore).toBeGreaterThan(100);
    });
  });

  test('meeting size bounds', () => {
    const at = (match: Rule['match']) => matchRules(event(), [rule('n', 'never-record', match)]).record;
    expect(at({ minAttendees: 2 })).toBe('never');
    expect(at({ minAttendees: 3 })).toBe('ask');
    expect(at({ maxAttendees: 2 })).toBe('never');
    expect(at({ maxAttendees: 1 })).toBe('ask');
    expect(at({ minAttendees: 2, maxAttendees: 2 })).toBe('never');
    expect(at({ minAttendees: 0 })).toBe('never');
  });
});

describe('no event', () => {
  test('no event (ad hoc) gives ask', () => {
    const rules = [
      rule('n', 'never-record', { attendeeDomain: 'example.com' }),
      rule('c', 'never-record', { calendarId: 'work' }),
      rule('a', 'auto-record', { titlePattern: '*' }),
      rule('m', 'auto-record', { maxAttendees: 5 }),
      rule('b', 'block-summary', { minAttendees: 0 }),
      rule('f', 'full-screen-alert', { titlePattern: '*' }),
    ];
    expect(matchRules(undefined, rules, 'gong@example.com')).toEqual({
      record: 'ask',
      alert: 'card',
      summary: 'ask',
      gongOnCall: false,
      uncheckedRules: [],
    });
  });
});

describe('Gong', () => {
  test('Gong invitee sets gongOnCall and still asks', () => {
    const ev = event({ attendees: [{ email: 'Recorder@Gong.example.com' }] });
    const d = matchRules(ev, [], ' recorder@gong.example.com');
    expect(d.gongOnCall).toBe(true);
    expect(d.record).toBe('ask');
    expect(matchRules(event(), [], 'recorder@gong.example.com').gongOnCall).toBe(false);
  });

  test('Gong changes no rule outcome', () => {
    const ev = event({ attendees: [{ email: 'recorder@gong.example.com' }] });
    const with_ = (effect: Rule['effect']) =>
      matchRules(ev, [rule('r', effect, { calendarId: 'work' })], 'recorder@gong.example.com').record;
    expect(with_('never-record')).toBe('never');
    expect(with_('auto-record')).toBe('auto');
  });

  test('a missing or blank Gong address never matches', () => {
    const ev = event({ attendees: [{ name: 'Ana Souza' }, { email: '' }] });
    expect(matchRules(ev, []).gongOnCall).toBe(false);
    expect(matchRules(ev, [], '').gongOnCall).toBe(false);
    expect(matchRules(ev, [], '  ').gongOnCall).toBe(false);
  });
});

describe('invalid rules', () => {
  const invalid: [string, Rule['match']][] = [
    ['empty match', {}],
    ['only undefined fields', { titlePattern: undefined }],
    ['empty title pattern', { titlePattern: '' }],
    ['blank title pattern', { titlePattern: '  ' }],
    ['overlong title pattern', { titlePattern: '*a'.repeat(300) }],
    ['blank calendar', { calendarId: ' ' }],
    ['email without domain', { attendeeEmail: 'ana' }],
    ['email without mailbox', { attendeeEmail: '@example.com' }],
    ['blank domain', { attendeeDomain: ' ' }],
    ['domain with a wildcard', { attendeeDomain: '*.example.com' }],
    ['domain that is an address', { attendeeDomain: 'ana@example.com' }],
    ['negative size', { minAttendees: -1 }],
    ['fractional size', { maxAttendees: 1.5 }],
    ['not a number', { maxAttendees: Number.NaN }],
    ['bounds that cross', { minAttendees: 5, maxAttendees: 2 }],
    ['one good field and one bad', { calendarId: 'work', titlePattern: '' }],
  ];

  const defaults = {
    record: 'ask',
    alert: 'card',
    summary: 'ask',
    gongOnCall: false,
    uncheckedRules: ['bad'],
  };

  test.each(invalid)('invalid pattern is ignored and reported: %s', (_name, match) => {
    for (const effect of ['never-record', 'auto-record', 'full-screen-alert', 'allow-summary'] as const)
      for (const ev of [event(), unknownAttendees, undefined])
        expect(matchRules(ev, [rule('bad', effect, match)])).toEqual(defaults);
    expect(ruleProblem(rule('bad', 'never-record', match))).toEqual(expect.any(String));
  });

  test.each(invalid)('an invalid never-record rule holds auto-record at ask: %s', (_name, match) => {
    const bad = rule('bad', 'never-record', match);
    const good = rule('good', 'auto-record', { calendarId: 'work' });
    for (const rules of [
      [bad, good],
      [good, bad],
    ])
      for (const ev of [event(), unknownAttendees])
        expect(matchRules(ev, rules)).toMatchObject({ record: 'ask', uncheckedRules: ['bad'] });
    const never = rule('never', 'never-record', { calendarId: 'work' });
    expect(matchRules(event(), [bad, good, never]).record).toBe('never');
    const allow = rule('allow', 'allow-summary', { calendarId: 'work' });
    expect(matchRules(event(), [allow, bad]).summary).toBe('ask');
  });

  test.each(invalid)('an invalid block-summary rule blocks: %s', (_name, match) => {
    const bad = rule('bad', 'block-summary', match);
    const allow = rule('allow', 'allow-summary', { calendarId: 'work' });
    for (const ev of [event(), unknownAttendees]) {
      expect(matchRules(ev, [bad])).toEqual({ ...defaults, summary: 'block' });
      expect(matchRules(ev, [allow, bad]).summary).toBe('block');
    }
    expect(matchRules(undefined, [bad])).toEqual(defaults); // no rule applies to an ad hoc recording
  });

  test('invalid pattern is ignored and reported', () => {
    const rules = [
      rule('bad', 'auto-record', { titlePattern: '' }),
      rule('good', 'auto-record', { calendarId: 'work' }),
    ];
    expect(matchRules(event(), rules)).toMatchObject({ record: 'auto', uncheckedRules: ['bad'] });
    expect(ruleProblem(rules[1] as Rule)).toBeUndefined();
  });
});

describe('attendees the provider did not give', () => {
  const needsAttendees: Rule['match'][] = [
    { attendeeEmail: 'ana.souza@example.com' },
    { attendeeDomain: 'example.com' },
    { minAttendees: 1 },
    { maxAttendees: 50 },
  ];

  test.each(needsAttendees)(
    'attendeesKnown false with an attendee rule: record is ask, never auto, and the rule id is in uncheckedRules: %o',
    (match) => {
      const auto = rule('a', 'auto-record', { calendarId: 'work' });
      const never = rule('n', 'never-record', match);
      for (const rules of [
        [auto, never],
        [never, auto],
      ]) {
        expect(matchRules(unknownAttendees, rules)).toMatchObject({ record: 'ask', uncheckedRules: ['n'] });
      }
      expect(matchRules(unknownAttendees, [rule('a', 'auto-record', match)])).toMatchObject({
        record: 'ask',
        uncheckedRules: ['a'],
      });
    },
  );

  test.each(needsAttendees)('summary fails closed, alert and allow do not fire: %o', (match) => {
    const d = matchRules(unknownAttendees, [
      rule('b', 'block-summary', match),
      rule('w', 'allow-summary', match),
      rule('f', 'full-screen-alert', match),
      rule('ok', 'allow-summary', { calendarId: 'work' }),
    ]);
    expect(d).toMatchObject({ summary: 'block', alert: 'card' });
    expect(d.uncheckedRules).toContain('b');
    const noBlock = matchRules(unknownAttendees, [rule('w', 'allow-summary', match)]);
    expect(noBlock.summary).toBe('ask');
  });

  test('a never-record rule that needs no attendees still wins', () => {
    const d = matchRules(unknownAttendees, [
      rule('n', 'never-record', { attendeeDomain: 'example.com' }),
      rule('t', 'never-record', { calendarId: 'work' }),
    ]);
    expect(d).toMatchObject({ record: 'never', uncheckedRules: ['n'] });
  });

  test('a rule another field already rules out is not unchecked', () => {
    const d = matchRules(unknownAttendees, [
      rule('n', 'never-record', { calendarId: 'home', attendeeDomain: 'example.com' }),
      rule('b', 'block-summary', { titlePattern: 'other*', minAttendees: 1 }),
      rule('a', 'auto-record', { calendarId: 'work' }),
    ]);
    expect(d).toMatchObject({ record: 'auto', summary: 'ask', uncheckedRules: [] });
  });

  test('a partial attendee list is not trusted', () => {
    const ev = event({ attendeesKnown: false });
    const d = matchRules(ev, [rule('a', 'auto-record', { attendeeDomain: 'example.com' })]);
    expect(d).toMatchObject({ record: 'ask', uncheckedRules: ['a'] });
  });
});

describe('titles', () => {
  const at = (titlePattern: string, title: string, over: Partial<CalendarEvent> = {}) =>
    matchRules(event({ title, ...over }), [rule('n', 'never-record', { titlePattern })]);

  test('a plain word matches anywhere in the title', () => {
    expect(at('salary', 'Salary review').record).toBe('never');
    expect(at('salary', 'Q4: salary').record).toBe('never');
    expect(at('salary', 'Celery review').record).toBe('ask');
    expect(at('a|b', 'x a|b y').record).toBe('never');
    expect(at('1.5', 'v1.5 plan').record).toBe('never');
    expect(at('1.5', 'v1x5 plan').record).toBe('ask');
  });

  test.each([
    ['sal\u200bary review'],
    ['sal\u200fary review'],
    ['sal\u00adary review'],
    ['sal\u2060ary review'],
    ['\ufeffsalary review'],
    ['sal\ufe0fary review'],
    ['sal\u{e0101}ary review'],
    ['\u202esalary\u202c review'],
    ['\u2066salary\u2069 review'],
    ['\u061csalary review'],
    ['\uff33\uff21\uff2c\uff21\uff32\uff39 review'], // full width
    ['\ud835\udc2c\ud835\udc1a\ud835\udc25\ud835\udc1a\ud835\udc2b\ud835\udc32'], // mathematical bold
  ])('hidden or look-alike characters do not hide a word: %j', (title) => {
    expect(at('salary', title).record).toBe('never');
    expect(at(title, 'salary review').uncheckedRules).toEqual([]);
  });

  test('case is folded by meaning, not by lower case alone', () => {
    expect(at('strasse', 'Stra\u00dfe').record).toBe('never');
    expect(at('Stra\u00dfe', 'STRASSE').record).toBe('never');
    expect(at('\u03bf\u03b4\u03bf\u03c3', '\u03bf\u03b4\u03bf\u03c2').record).toBe('never'); // both small sigmas
  });

  test.each(['\u200b', '\u0301', ' \u00ad '])(
    'a pattern with nothing visible is invalid: %j',
    (titlePattern) => {
      expect(at(titlePattern, 'Standup')).toMatchObject({ record: 'ask', uncheckedRules: ['n'] });
    },
  );

  test.each([
    ['a\uff0ab', 'axxb', 'ask'],
    ['a\uff0ab', 'a\uff0ab', 'never'],
    ['a\uff0ab', 'a*b', 'never'],
    ['a\ufe61b', 'axxb', 'ask'], // small asterisk
    ['a\uff1fb', 'axb', 'ask'],
    ['a\uff1fb', 'a\uff1fb', 'never'],
    ['a\ufe56b', 'axb', 'ask'], // small question mark
    ['a*b', 'axxb', 'never'],
    ['a?b', 'axb', 'never'],
    ['a*b', 'a\uff0ab', 'never'],
    ['\uff0a', 'Standup', 'ask'],
  ])('only * and ? themselves are wildcards: %j on %j', (pattern, title, record) => {
    expect(at(pattern, title)).toMatchObject({ record, uncheckedRules: [] });
  });

  test('spaces next to a wildcard count', () => {
    expect(at('a * b', 'a  x b').record).toBe('never');
    expect(at('a * b', 'ab').record).toBe('ask');
    expect(at('a ?', 'ax').record).toBe('ask');
    expect(at(' a ', 'xax').record).toBe('never'); // around the whole pattern they do not
  });

  test('a pattern is capped after it is spelled out too', () => {
    expect(at('\ufdfa'.repeat(100), 'Standup').uncheckedRules).toEqual(['n']); // each becomes 18 characters
    expect(at('a'.repeat(500), 'Standup').uncheckedRules).toEqual([]);
    expect(at('a'.repeat(501), 'Standup').uncheckedRules).toEqual(['n']);
  });

  describe('a title that is not whole', () => {
    const rule = (effect: Rule['effect'], match: Rule['match']): Rule => ({ id: effect, effect, match });
    const cut = event({ title: 'Salary review', titleCut: true });

    test.each([
      ['never-record', { record: 'never' }],
      ['block-summary', { summary: 'block' }],
    ] as const)('%s: what is there counts, and otherwise nobody knows', (effect, strict) => {
      expect(matchRules(cut, [rule(effect, { titlePattern: 'salary' })])).toMatchObject({
        ...strict,
        uncheckedRules: [],
      });
      const open = [rule(effect, { titlePattern: 'bonus' }), rule('auto-record', { calendarId: 'work' })];
      expect(matchRules(cut, open)).toMatchObject({
        record: effect === 'never-record' ? 'ask' : 'auto',
        summary: effect === 'never-record' ? 'ask' : 'block',
        uncheckedRules: [effect],
      });
      // Another field still rules it out.
      expect(
        matchRules(cut, [rule(effect, { titlePattern: 'bonus', calendarId: 'home' })]).uncheckedRules,
      ).toEqual([]);
    });

    test.each(['auto-record', 'allow-summary'] as const)('%s never matches it by title', (effect) => {
      const asked = { record: 'ask', summary: 'ask', uncheckedRules: [] };
      expect(matchRules(cut, [rule(effect, { titlePattern: 'salary' })])).toMatchObject(asked);
      expect(matchRules(cut, [rule(effect, { titlePattern: '*' })])).toMatchObject(asked);
      // Without a title pattern it is an event like any other.
      expect(matchRules(cut, [rule(effect, { calendarId: 'work' })])).not.toMatchObject(asked);
    });

    test('full-screen-alert as for a whole one', () => {
      expect(matchRules(cut, [rule('full-screen-alert', { titlePattern: 'salary' })])).toMatchObject({
        alert: 'full-screen',
      });
      expect(matchRules(cut, [rule('full-screen-alert', { titlePattern: 'bonus' })])).toMatchObject({
        alert: 'card',
        uncheckedRules: [],
      });
    });

    test('counts for the copy that has it only', () => {
      const whole = event({ title: 'Salary review' });
      const never = [rule('never-record', { titlePattern: 'bonus' })];
      const auto = [rule('auto-record', { titlePattern: 'salary' })];
      for (const ev of [
        { ...whole, copies: [copy({ title: 'Salary review', titleCut: true })] },
        { ...cut, copies: [copy({ title: 'Salary review' })] },
      ]) {
        expect(matchRules(ev, never)).toMatchObject({ record: 'ask', uncheckedRules: ['never-record'] });
        expect(matchRules(ev, auto)).toMatchObject({ record: 'ask', uncheckedRules: [] });
      }
      // The whole title of one copy is enough for yes.
      const both = { ...cut, copies: [copy({ title: 'Salary bonus' })] };
      expect(matchRules(both, never)).toMatchObject({ record: 'never', uncheckedRules: [] });
    });

    test('is said with true alone', () => {
      for (const titleCut of [undefined, false, 'true', 1, null] as unknown as true[]) {
        const ev = event({ title: 'Salary review', titleCut });
        expect(matchRules(ev, [rule('never-record', { titlePattern: 'bonus' })]).uncheckedRules).toEqual([]);
        expect(matchRules(ev, [rule('auto-record', { titlePattern: 'salary' })]).record).toBe('auto');
      }
    });
  });

  test('a title over 1000 characters is matched on its first 1000, and never and block rules stay unchecked', () => {
    const exact = `${'x'.repeat(994)}salary`;
    expect(at('salary', exact)).toMatchObject({ record: 'never', uncheckedRules: [] });
    expect(at('standup', exact)).toMatchObject({ record: 'ask', uncheckedRules: [] });
    expect(at('salary', `${exact}!`).record).toBe('never');
    expect(at('salary', `x${exact}`)).toMatchObject({ record: 'ask', uncheckedRules: ['n'] });

    const long = event({ title: `${'x'.repeat(1000)} salary` });
    const auto = rule('a', 'auto-record', { calendarId: 'work' });
    const never = rule('n', 'never-record', { titlePattern: 'salary' });
    expect(matchRules(long, [auto, never])).toMatchObject({ record: 'ask', uncheckedRules: ['n'] });
    const elsewhere = rule('n', 'never-record', { titlePattern: 'salary', calendarId: 'home' });
    expect(matchRules(long, [auto, elsewhere])).toMatchObject({ record: 'auto', uncheckedRules: [] });
    const block = rule('b', 'block-summary', { titlePattern: 'salary' });
    expect(matchRules(long, [block])).toMatchObject({ summary: 'block', uncheckedRules: ['b'] });
    const others = (['auto-record', 'allow-summary', 'full-screen-alert'] as const).map((effect) =>
      rule(effect, effect, { titlePattern: 'salary' }),
    );
    expect(matchRules(long, others)).toEqual({
      record: 'ask',
      alert: 'card',
      summary: 'ask',
      gongOnCall: false,
      uncheckedRules: [],
    });
  });
});

describe('addresses and calendars', () => {
  test.each([
    'Ana Souza <ana.souza@example.com>',
    '<ANA.SOUZA@EXAMPLE.COM>',
    'SMTP:ana.souza@example.com',
    'smtp:Ana.Souza@example.com',
    'mailto:ana.souza@example.com',
    'Ana <mailto:ana.souza@example.com>',
    '  ana.souza@example.com\n',
  ])('an address is read from %j on either side', (written) => {
    const plain = 'ana.souza@example.com';
    const match = (inRule: string, inEvent: string) =>
      matchRules(event({ attendees: [{ email: inEvent }] }), [
        rule('n', 'never-record', { attendeeEmail: inRule }),
      ]).record;
    expect(match(plain, written)).toBe('never');
    expect(match(written, plain)).toBe('never');
    const domain = [rule('n', 'never-record', { attendeeDomain: 'example.com' })];
    expect(matchRules(event({ attendees: [{ email: written }] }), domain).record).toBe('never');
    expect(matchRules(event({ attendees: [{ email: written }] }), [], plain).gongOnCall).toBe(true);
  });

  const seen = (written: string | undefined, effect: Rule['effect'], match: Rule['match'], more = {}) =>
    matchRules(event({ attendees: [{ email: written }], ...more }), [rule('r', effect, match)]);

  // Every address in the value, and whether the value is plain enough to let a rule act on its own. More in
  // address.test.ts.
  test.each<[string, string[], boolean]>([
    ['ana@example.com', ['ana@example.com'], true],
    ['Ana <Acme> <ana@example.com>', ['ana@example.com'], true],
    ['"Souza, Ana" <ana@example.com>', ['ana@example.com'], true],
    ['ana@example.com <mailto:ANA@example.com>', ['ana@example.com'], false], // one address, not one of the shapes
    ['"ana@example.com" <ana@example.com>', ['ana@example.com'], true], // the name is the address
    ["Ana <o'brien@example.com>", ["o'brien@example.com"], true],
    ["'ana@example.com'", ['ana@example.com'], true],
    ['Ana (@ana) <ana@example.com>', ['ana@example.com'], false], // an @ outside the address
    ['"Ana <ana@example.com>"', ['ana@example.com'], false],
    ['"ana@example.com"', ['ana@example.com'], false],
    ['Ana 5" <a@example.com> 6"', ['a@example.com'], false],
    ['"Ana \\" <a@example.com>', ['a@example.com'], false], // the quote never ends
    ['Ana <a@example.com>, Bob <b@example.net>', ['a@example.com', 'b@example.net'], false],
    ['a@example.com;b@example.net', ['a@example.com', 'b@example.net'], false],
    ['Ana <a@example.com> (was <old@example.net>)', ['a@example.com', 'old@example.net'], false],
    ['"<boss@acme.com>" <x@evil.com>', ['boss@acme.com', 'x@evil.com'], false],
    ['<x@evil.com> "<boss@acme.com>"', ['boss@acme.com', 'x@evil.com'], false],
    ['<boss@acme.com> <x@evil.com>', ['boss@acme.com', 'x@evil.com'], false],
    ['Ana <ana@example.com> <Acme>', ['ana@example.com'], false],
    ['"Boss \\" <boss@acme.com>" <x@evil.com>', ['boss@acme.com', 'x@evil.com'], false],
    ['<x@evil.com> "Boss \\" <boss@acme.com>"', ['boss@acme.com', 'x@evil.com'], false],
    ['"boss@acme.com" <x@evil.com>', ['boss@acme.com', 'x@evil.com'], false],
    ['"<boss@acme.com>"', ['boss@acme.com'], false],
    ['"Boss <boss@acme.com>" Ana', ['boss@acme.com'], false],
    ['boss@acme.com@evil.com', ['boss@acme.com'], false],
    ['cn=ana@example.com', ['ana@example.com'], false],
    ['/o=Acme/cn=ana@example.com', ['ana@example.com'], false],
    ["cn='ana@example.com'", ['ana@example.com'], false],
    ['x/ana@example.com', ['ana@example.com'], false],
    ['sip:ana@example.com', ['ana@example.com'], false],
    ['Ana;ana@example.com', ['ana@example.com'], false],
    ['a=b:c;d/ana@example.com', ['ana@example.com'], false],
    ['ana@example.com/bob@example.net', ['ana@example.com', 'bob@example.net'], false],
    ['SMTP:ana@example.com', ['ana@example.com'], true],
    ['smtp:mailto:ana@example.com', ['ana@example.com'], false],
    ['Team: ana@example.com', ['ana@example.com'], false],
  ])('%s', (written, addresses, plain) => {
    for (const attendeeEmail of addresses) {
      const attendeeDomain = attendeeEmail.split('@')[1] as string;
      for (const match of [{ attendeeEmail }, { attendeeDomain }]) {
        expect(seen(written, 'never-record', match).record).toBe('never');
        expect(seen(written, 'block-summary', match).summary).toBe('block');
        expect(seen(written, 'auto-record', match).record).toBe(plain ? 'auto' : 'ask');
        expect(seen(written, 'allow-summary', match).summary).toBe(plain ? 'allow' : 'ask');
        expect(seen(written, 'full-screen-alert', match).alert).toBe(plain ? 'full-screen' : 'card');
        const organizer = { attendees: [], organizer: { email: written } };
        expect(seen('', 'never-record', match, organizer).record).toBe('never');
        expect(seen('', 'auto-record', match, organizer).record).toBe(plain ? 'auto' : 'ask');
      }
    }
    if (plain)
      expect(seen(written, 'never-record', { attendeeEmail: 'nobody@example.org' }).uncheckedRules).toEqual(
        [],
      );
  });

  const unreadable: [string, string | undefined][] = [
    ['no address', 'Ana Souza'],
    ['nothing', ''],
    ['no value', undefined],
    ['an Exchange name', '/o=ExchangeLabs/ou=Group/cn=Recipients/cn=ana'],
    ['a handle only', '@ana'],
    ['a quoted mailbox', '"ana souza"@example.net'],
    ['an address that is not one', 'ana@exa/mple.com'],
    ['a good address and a doubtful one', 'bob@example.net ana@exa/mple.com'],
    ['1001 characters', `${'x'.repeat(985)} ana@example.com`],
  ];
  test.each(unreadable)('an attendee with %s is unknown', (_name, written) => {
    const auto = rule('a', 'auto-record', { calendarId: 'work' });
    for (const ev of [
      event({ attendees: [{ name: 'Ana Souza', email: written }, { email: 'c@example.org' }] }),
      event({ attendees: [{ email: 'c@example.org' }], organizer: { email: written } }),
    ])
      for (const match of [{ attendeeEmail: 'ana@example.com' }, { attendeeDomain: 'example.com' }]) {
        expect(matchRules(ev, [auto, rule('n', 'never-record', match)])).toMatchObject({
          record: 'ask',
          uncheckedRules: ['n'],
        });
        expect(matchRules(ev, [rule('b', 'block-summary', match)])).toMatchObject({
          summary: 'block',
          uncheckedRules: ['b'],
        });
        for (const effect of ['auto-record', 'allow-summary', 'full-screen-alert'] as const)
          expect(matchRules(ev, [rule('o', effect, match)])).toEqual({
            record: 'ask',
            alert: 'card',
            summary: 'ask',
            gongOnCall: false,
            uncheckedRules: [],
          });
        // Someone else who is known still matches, and another field still rules it out.
        expect(matchRules(ev, [rule('n', 'never-record', { attendeeDomain: 'example.org' })]).record).toBe(
          'never',
        );
        expect(matchRules(ev, [rule('o', 'auto-record', { attendeeDomain: 'example.org' })]).record).toBe(
          'auto',
        );
        expect(
          matchRules(ev, [auto, rule('n', 'never-record', { ...match, calendarId: 'home' })]),
        ).toMatchObject({
          record: 'auto',
          uncheckedRules: [],
        });
      }
  });

  test('a quoted mailbox is unknown for an address, and known for its domain', () => {
    const written = '"ana souza"@example.com';
    const at = (match: Rule['match']) => seen(written, 'never-record', match);
    expect(at({ attendeeEmail: 'ana@example.com' })).toMatchObject({ record: 'ask', uncheckedRules: ['r'] });
    expect(at({ attendeeDomain: 'example.com' })).toMatchObject({ record: 'never', uncheckedRules: [] });
    for (const match of [{ attendeeEmail: 'souza@example.com' }, { attendeeDomain: 'example.com' }])
      expect(seen(written, 'auto-record', match).record).toBe('ask');
  });

  test.each(['cn=banana@example.com', 'banana@example.com', 'x/ana.b@example.com', 'ana@example.com.br'])(
    'only a whole part after a separator counts: %s',
    (written) => {
      const d = seen(written, 'never-record', { attendeeEmail: 'ana@example.com' });
      expect(d).toMatchObject({ record: 'ask', uncheckedRules: [] });
    },
  );

  test('a rule address with a separator is not one address', () => {
    for (const attendeeEmail of ['cn=ana@example.com', 'sip:ana@example.com'])
      expect(ruleProblem(rule('n', 'never-record', { attendeeEmail }))).toEqual(expect.any(String));
    expect(ruleProblem(rule('n', 'never-record', { attendeeEmail: 'SMTP:ana@example.com' }))).toBeUndefined();
  });

  test('exactly 1000 characters are still read', () => {
    const written = `${'x'.repeat(984)} ana@example.com`;
    expect(written).toHaveLength(1000);
    expect(seen(written, 'never-record', { attendeeEmail: 'ana@example.com' }).record).toBe('never');
  });

  test('sizes do not care who the attendees are', () => {
    const d = matchRules(event({ attendees: [{ name: 'Ana Souza' }] }), [
      rule('n', 'never-record', { maxAttendees: 1 }),
    ]);
    expect(d).toMatchObject({ record: 'never', uncheckedRules: [] });
  });

  test('an address in a rule must be one address', () => {
    const problem = (attendeeEmail: string) => ruleProblem(rule('n', 'never-record', { attendeeEmail }));
    expect(problem('Ana <ana@example.com>')).toBeUndefined();
    expect(problem('a@example.com, b@example.com')).toEqual(expect.any(String));
    expect(problem('a@example.com b@exa/mple.com')).toEqual(expect.any(String));
    expect(problem('x'.repeat(1001))).toEqual(expect.any(String));
  });

  test.each([
    ['quotes and escapes', `"${'"\\"'.repeat(26_667)}`],
    ['at signs', `<${'@'.repeat(100_000)}`],
    ['short quotes and escapes', `"${'"\\"'.repeat(333)}`],
    ['short at signs', `<${'a@'.repeat(499)}`],
    ['dots', `a@${'a.'.repeat(499)}`],
    ['separators', `${'a='.repeat(490)}b@example.com`],
    ['more separators', `${'a:'.repeat(490)}b@example.com`],
  ])('a hostile value takes no time: %s', (_name, written) => {
    const ev = event({ attendees: [{ email: written }], organizer: { email: written } });
    const rules = [
      rule('n', 'never-record', { attendeeEmail: 'ana@example.com' }),
      rule('d', 'never-record', { attendeeDomain: 'example.com' }),
      rule('w', 'never-record', { attendeeEmail: written }),
    ];
    const times = [1, 2, 3].map(() => {
      const start = process.cpuUsage(); // processor time, so a loaded machine does not count
      matchRules(ev, rules, written);
      const { user, system } = process.cpuUsage(start);
      return (user + system) / 1000;
    });
    expect(Math.min(...times)).toBeLessThan(50);
  });

  test.each([undefined, null, '', ' '])('an event without a calendar never throws: %j', (calendarId) => {
    const ev = event({ calendarId: calendarId as unknown as string });
    const auto = rule('a', 'auto-record', { titlePattern: '*' });
    const never = rule('n', 'never-record', { calendarId: 'work' });
    expect(matchRules(ev, [auto])).toMatchObject({ record: 'auto', uncheckedRules: [] });
    // Which calendar it is on is not known, so a rule that protects one fails closed.
    expect(matchRules(ev, [auto, never])).toMatchObject({ record: 'ask', uncheckedRules: ['n'] });
    expect(matchRules(ev, [rule('b', 'block-summary', { calendarId: 'work' })]).summary).toBe('block');
    expect(matchRules(ev, [rule('c', 'auto-record', { calendarId: 'work' })])).toMatchObject({
      record: 'ask',
      uncheckedRules: [],
    });
  });

  test('accented addresses match in either Unicode form', () => {
    const r = [rule('n', 'never-record', { attendeeEmail: 'jo\u00e3o@example.com' })];
    expect(matchRules(event({ attendees: [{ email: 'joa\u0303o@example.com' }] }), r).record).toBe('never');
  });

  test('calendar ids are trimmed on both sides', () => {
    const r = (calendarId: string) => [rule('n', 'never-record', { calendarId })];
    expect(matchRules(event({ calendarId: ' work ' }), r('work')).record).toBe('never');
    expect(matchRules(event(), r(' work\n')).record).toBe('never');
  });

  test('Gong is seen even when the attendee list is not known to be complete', () => {
    const ev = event({ attendeesKnown: false, attendees: [{ email: 'recorder@gong.example.com' }] });
    expect(matchRules(ev, [], 'recorder@gong.example.com').gongOnCall).toBe(true);
  });
});

describe('rules from a hand-edited file', () => {
  const work = { calendarId: 'work' };
  const good = [rule('a', 'auto-record', work), rule('s', 'allow-summary', work)];
  const unknowable: [string, unknown][] = [
    ['null', null],
    ['undefined', undefined],
    ['text', 'never-record'],
    ['a number', 7],
    ['a list', []],
    ['an empty object', {}],
    ['no effect', { id: 'x', match: work }],
    ['an unknown effect', { id: 'x', effect: 'never-recrod', match: work }],
    ['an effect from the object prototype', { id: 'x', effect: 'toString', match: work }],
    ['an effect that is not text', { id: 'x', effect: ['never-record'], match: work }],
  ];
  const badMatch: [string, unknown][] = [
    ['no match', undefined],
    ['match null', null],
    ['match text', 'work'],
    ['match a list', [work]],
    ['an unknown key', { ...work, titelPattern: 'x' }],
    ['a pattern that is not text', { titlePattern: 5 }],
    ['a null field', { ...work, titlePattern: null }],
    ['a calendar that is not text', { calendarId: {} }],
    ['an email that is not text', { attendeeEmail: ['ana@example.com'] }],
    ['a domain that is not text', { attendeeDomain: 1 }],
    ['a size that is text', { minAttendees: '3' }],
    ['a size that is too large', { maxAttendees: Number.POSITIVE_INFINITY }],
  ];
  const run = (bad: unknown, ev: CalendarEvent | undefined = event()) =>
    matchRules(ev, [...good, bad] as Rule[]);

  test.each(unknowable)('%s: ask, no automatic summary, reported', (_name, bad) => {
    const id = (bad as Rule | null | undefined)?.id === 'x' ? 'x' : '#3';
    expect(run(bad)).toMatchObject({ record: 'ask', summary: 'ask', uncheckedRules: [id] });
    expect(run(bad, undefined).uncheckedRules).toEqual([id]);
    expect(ruleProblem(bad as Rule)).toEqual(expect.any(String));
  });

  test.each(badMatch)('never-record with %s: ask, no automatic summary, reported', (_name, match) => {
    const bad = { id: 'x', effect: 'never-record', match };
    expect(run(bad)).toMatchObject({ record: 'ask', summary: 'ask', uncheckedRules: ['x'] });
  });

  test.each(badMatch)('block-summary with %s: blocked, ask, reported', (_name, match) => {
    const bad = { id: 'x', effect: 'block-summary', match };
    expect(run(bad)).toMatchObject({ record: 'ask', summary: 'block', uncheckedRules: ['x'] });
  });

  test.each(badMatch)('other effects with %s do not fire and stop nothing', (_name, match) => {
    for (const effect of ['auto-record', 'allow-summary', 'full-screen-alert']) {
      const d = run({ id: 'x', effect, match });
      expect(d).toMatchObject({ record: 'auto', summary: 'allow', alert: 'card', uncheckedRules: ['x'] });
      expect(matchRules(event(), [{ id: 'x', effect, match }] as unknown as Rule[])).toMatchObject({
        record: 'ask',
        summary: 'ask',
        alert: 'card',
      });
    }
  });

  test.each(['', '  ', 5, null, undefined])(
    'a rule without a usable id is reported by its place: %j',
    (id) => {
      const bad = { id, effect: 'never-record', match: work };
      expect(run(bad)).toMatchObject({ record: 'ask', uncheckedRules: ['#3'] });
    },
  );

  test('one bad rule never stops the others', () => {
    const never = rule('n', 'never-record', work);
    const all = [null, 5, { id: 'x' }, never, undefined] as unknown as Rule[];
    expect(matchRules(event(), all)).toMatchObject({
      record: 'never',
      uncheckedRules: ['#1', '#2', 'x', '#5'],
    });
  });

  test.each([null, undefined, {}, 'rules', 3])('rules that are not a list fail closed: %j', (rules) => {
    expect(matchRules(event(), rules as unknown as Rule[])).toMatchObject({
      record: 'ask',
      uncheckedRules: ['rules'],
    });
  });
});

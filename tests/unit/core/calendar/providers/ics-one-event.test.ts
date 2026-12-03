import { describe, expect, test } from 'vitest';
import type { NormalizedEvent } from '../../../../../src/core/calendar/event.ts';
import { normalizeEventKitEvent, normalizeIcsEvent } from '../../../../../src/core/calendar/event.ts';
import { matchRules } from '../../../../../src/core/rules/rules.ts';
import type { Person, Rule } from '../../../../../src/shared/types.ts';
import { shown, sized } from '../../../seeds.ts';
import { event, feed, list } from './feeds.ts';
import { DEAR_ZONE, LIMITS, OFTEN, PROPERTIES } from './hostileEvent.ts';
import { leavesAlone, others } from './oneEvent.ts';

// Made up cases: 20,000 each with ANOTACAI_SEEDS set, 2,000 otherwise.
const MADE_UP = sized(20_000, 2_000);

// No single event may fail its feed, or take another event from it. More of this in ics-one-event-*.test.ts.

const alone = await others([]);
const bad = (...lines: string[]) => event('UID:hostile', 'DTSTART:20261124T130000Z', ...lines);

describe('one event leaves the 50 others as they are', () => {
  test('which are there without it', () => {
    expect(new Set(alone.map((e) => JSON.parse(e).id.split(':')[0])).size).toBe(50);
  });

  const E = 'é'.repeat(2000);
  test.each<[string, string[]]>([
    ['a link that is long once encoded, in its text', bad(`DESCRIPTION:https://zoom.us/j/1?x=${E}`)],
    ['in its place', bad(`LOCATION:https://zoom.us/j/1?x=${E}`)],
    ['in its field', bad(`CONFERENCE;VALUE=URI:https://zoom.us/j/1?x=${E}`)],
    ['in its field, of an unknown host', bad(`CONFERENCE:https://example.com/${E}`)],
    ...Object.entries(LIMITS).map(([name, lines]): [string, string[]] => [name, bad(...lines(49))]),
    ['600,001 properties', bad(...PROPERTIES(600_001))],
  ])('%s', { timeout: 60_000 }, async (_, hostile) => {
    expect(await others([hostile])).toEqual(alone);
    expect(await others([hostile], false)).toEqual(alone);
  });

  test('its zone of 10 blocks with a COUNT, which took the time of all', async () => {
    const zone = DEAR_ZONE('Z', 10, '19000101', 'BYDAY=MO,TU;COUNT=999999');
    const hostile = ['BEGIN:VEVENT', 'UID:hostile', 'DTSTART;TZID=Z:20261124T100000', ...zone, 'END:VEVENT'];
    await leavesAlone(hostile, 'zone');
  });

  test('its long title and place without a UID, hashed for each occurrence', async () => {
    const texts = [`SUMMARY:${'s '.repeat(100_000)}`, `LOCATION:${'l '.repeat(100_000)}`];
    await leavesAlone(['BEGIN:VEVENT', 'DTSTART:20261101T000000Z', OFTEN, ...texts, 'END:VEVENT'], 'no UID');
  });
});

describe('an address that would be cut does not get round a rule', () => {
  const LONG = `${'x'.repeat(188)}@company.com.evil.example`;
  const rule = (effect: Rule['effect'], match: Rule['match']): Rule => ({ id: effect, effect, match });

  test('of the organizer or of a guest: it is left out, and the list is not known', async () => {
    const one = async (...lines: string[]) =>
      (await list(feed(event('DTSTART:20261124T130000Z', ...lines)), '2026-11-24', 1))[0];
    const company = rule('auto-record', { attendeeDomain: 'company.com' });
    const ana = 'ATTENDEE:mailto:ana@example.com';
    const led = await one(`ORGANIZER;CN=Eve:mailto:${LONG}`, ana);
    expect(led).toMatchObject({ organizer: { name: 'Eve' }, attendeesKnown: false, textCut: true });
    expect(led?.organizer).not.toHaveProperty('email');
    expect(matchRules(led, [company])).toMatchObject({ record: 'ask', uncheckedRules: ['auto-record'] });
    const bare = await one(`ORGANIZER:mailto:${LONG}`, ana);
    expect(bare).not.toHaveProperty('organizer');
    expect(bare).toMatchObject({ attendees: [{ email: 'ana@example.com' }], attendeesKnown: false });
    const guest = await one(ana, `ATTENDEE;CN=Eve:mailto:${LONG}`, `ATTENDEE:mailto:${LONG}`);
    expect(guest?.attendees).toEqual([{ email: 'ana@example.com' }, { name: 'Eve' }]);
    expect(guest?.attendeesKnown).toBe(false);
    expect(matchRules(guest, [company])).toMatchObject({ record: 'ask', uncheckedRules: ['auto-record'] });
  });

  test.each(['ORGANIZER', 'ATTENDEE'])('nor one whose line was cut at 1 MB: %s', async (name) => {
    const one = async (before: number) => {
      const line = `${name};X-A=${'x'.repeat(before)}:mailto:a@company.com.evil.example`;
      const text = feed(event('DTSTART:20261124T130000Z', line, 'ATTENDEE:mailto:ana@example.com'));
      return (await list(text, '2026-11-24', 1))[0];
    };
    const rest = name.length + ';X-A=:mailto:a@company.com'.length;
    const cut = await one(1_000_000 - rest);
    expect(JSON.stringify(cut)).not.toContain('company.com');
    expect(cut).toMatchObject({ attendees: [{ email: 'ana@example.com' }], attendeesKnown: false });
    const whole = await one(999_999 - rest - '.evil.example'.length);
    expect(JSON.stringify(whole)).toContain('a@company.com.evil.example');
    expect(whole?.attendeesKnown).toBe(true);
  });

  test(`${shown(MADE_UP)} made up addresses: no decision is less strict than with all of them`, {
    timeout: 120_000,
  }, async () => {
    let state = 7;
    const int = (most: number) => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
      return Math.floor((state / 0x7fffffff) * most);
    };
    const pick = <T>(of: readonly T[]) => of[int(of.length)] as T;
    const DOMAINS = ['company.com', 'evil.example', 'partner.example'];
    /** An address of 150 to 400 characters, with a domain of a rule often where it would be cut. */
    const address = () => {
      const at = `@${pick(DOMAINS)}`;
      const before = pick([200 - at.length, 200 - at.length, 150 + int(200)]);
      const tail = pick(['', `.${pick(DOMAINS)}`, `.${pick(DOMAINS)}`, 'x.example', `,ana${at}`]);
      const local = pick(['x', 'é', 'a.', '\u{1F600}']);
      const head = local
        .repeat(Math.ceil(before / local.length))
        .slice(0, before)
        .replace(/[\ud800-\udbff]$/, 'x');
      return (head + at + tail).slice(0, 400);
    };
    const RULES = [
      ...DOMAINS.flatMap((attendeeDomain) =>
        (['never-record', 'auto-record', 'allow-summary', 'block-summary'] as const).map((effect) =>
          rule(effect, { attendeeDomain }),
        ),
      ),
      ...(['never-record', 'auto-record', 'block-summary'] as const).flatMap((effect) => [
        rule(effect, { attendeeEmail: 'ana@company.com' }),
        rule(effect, { minAttendees: 2 }),
        rule(effect, { maxAttendees: 2, attendeeDomain: 'company.com' }),
      ]),
    ].map((r, i) => ({ ...r, id: `rule${i}` }));
    let addresses = 0;
    let cut = 0;
    while (addresses < MADE_UP) {
      const given = Array.from({ length: 500 }, () => {
        const long = (): Person => ({ email: address() });
        const organizer = pick([undefined, { email: 'ana@company.com' }, long(), long()]);
        const attendees = pick([
          [long()],
          [{ email: 'ana@company.com' }],
          [{ email: 'ana@company.com' }, long()],
        ]);
        addresses += [organizer, ...attendees].filter((p) => p?.email && p.email.length > 100).length;
        return { organizer, attendees };
      });
      const text = feed(
        ...given.map(({ organizer, attendees }, i) =>
          event(
            `UID:${i}`,
            'DTSTART:20261124T130000Z',
            ...(organizer ? [`ORGANIZER:mailto:${organizer.email}`] : []),
            ...attendees.map((p) => `ATTENDEE:mailto:${p.email}`),
          ),
        ),
      );
      const events = new Map((await list(text, '2026-11-24', 1)).map((e) => [e.id.split(':')[0], e]));
      for (const [i, people] of given.entries()) {
        const raw = { uid: `${i}`, start: '2026-11-24T13:00:00Z', ...people };
        const whole: NormalizedEvent = normalizeIcsEvent(raw, 'x');
        const short = events.get(`${i}`) as NormalizedEvent;
        if (short.textCut) cut++;
        // Rules one at a time, so that a strict one hides no other, and two with one that permits.
        const auto = rule('auto-record', { titlePattern: '*' });
        const alone = Array.from({ length: 5 }, () => [pick(RULES)]);
        for (const rules of [...alone, [pick(RULES), pick(RULES), auto]]) {
          const [a, b] = [matchRules(whole, rules), matchRules(short, rules)];
          const said = JSON.stringify([people, rules, a, b]);
          // A rule that protects cannot fire without the address: it then stops auto-record and says so.
          const held =
            a.record === 'never' &&
            b.record === 'ask' &&
            rules.some((r) => matchRules(whole, [r]).record === 'never' && b.uncheckedRules.includes(r.id));
          const strict = { auto: 0, ask: 1, never: 2 };
          if (!held) expect(strict[b.record], said).toBeGreaterThanOrEqual(strict[a.record]);
          const closed = { allow: 0, ask: 1, block: 2 };
          expect(closed[b.summary], said).toBeGreaterThanOrEqual(closed[a.summary]);
        }
      }
    }
    expect(cut).toBeGreaterThan(MADE_UP / 4);
  });
});

describe('a title that is cut does not get round a rule', () => {
  const rule = (effect: Rule['effect'], titlePattern: string): Rule => ({
    id: effect,
    effect,
    match: { titlePattern },
  });
  const titled = async (title: string) =>
    (await list(feed(event('DTSTART:20261124T130000Z', `SUMMARY:${title}`)), '2026-11-24', 1))[0];
  const RULES = [rule('never-record', 'confidential'), rule('auto-record', 'weekly')];

  // What rules do not see, or see as less than it is.
  test.each<[string, string]>([
    ['letters', 'b'],
    ['spaces', ' '],
    ['accents', '\u0301'],
    ['nothing', '\u200b'],
    ['soft hyphens', '\u00ad'],
    ['parts of letters', '\u1100\u1161\u11a8'],
    ['marks that join', '\u304b\u3099'],
    ['signs that are spaces', '\u00a8'],
  ])('with a word behind many %s', async (_, filler) => {
    for (const n of [600, 1600, 60_000]) {
      const found = await titled(`Weekly${filler.repeat(n)} confidential`);
      expect(found).toMatchObject({ titleCut: true });
      expect(matchRules(found, RULES)).toMatchObject({ record: 'ask', uncheckedRules: ['never-record'] });
    }
  });

  test.each([
    ['spaces', 'SUMMARY:Weekly', ' ', 'SUMMARY:Weekly'.length, 'Weekly'],
    ['a parameter', 'SUMMARY;X-A=', 'x', 'SUMMARY;X-A=:Weekly'.length, 'Weekly'],
    ['a parameter that is all there is', 'SUMMARY;X-A=', 'x', 'SUMMARY;X-A='.length, undefined],
  ])('nor one whose line was cut at 1 MB, behind %s: it is listed', async (_, start, filler, rest, title) => {
    const end = filler === 'x' ? ':Weekly' : '';
    const line = (n: number) => `${start}${filler.repeat(n - rest)}${end} confidential`;
    const one = async (n: number) =>
      (await list(feed(event('DTSTART:20261124T130000Z', line(n))), '2026-11-24', 1))[0];
    const cut = await one(1_000_000);
    expect(cut).toMatchObject({ titleCut: true, textCut: true, ...(title && { title }) });
    expect(matchRules(cut, RULES)).toMatchObject({ record: 'ask', uncheckedRules: ['never-record'] });
    if (filler !== 'x') return;
    const whole = await one(999_900);
    expect(whole).not.toHaveProperty('titleCut');
    expect(matchRules(whole, RULES).record).toBe('never');
  });

  test(`${shown(MADE_UP)} made up titles, through both providers: no decision is less strict than with all of them`, {
    timeout: 120_000,
  }, async () => {
    let state = 11;
    const int = (most: number) => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
      return Math.floor((state / 0x7fffffff) * most);
    };
    const pick = <T>(of: readonly T[]) => of[int(of.length)] as T;
    const FILL = [
      ...[
        'b',
        'palavra ',
        ' ',
        '\u0301',
        '\u200b',
        '\u{E0001}',
        '\u1100\u1161\u11a8',
        '\u304b\u3099',
        '\u00a8',
      ],
      ...['\u3164', '\u{1F600}', '\ufdfa', '\u00df', '\u00e9', 'x\u0327\u0301', '\u2126', '\u1161'],
    ];
    const WORDS = ['confidential', 'two words', 'weekly', '\u00e9t\u00e9', '\uac00'];
    const made = () => {
      const length = 900 + int(3101);
      let title = '';
      while (title.length < length) {
        const filler = pick(FILL);
        const many = filler.repeat(1 + int(1500 / filler.length));
        title += pick([many, filler.repeat(1 + int(20)), pick(WORDS), ' ']);
      }
      const at = int(length);
      return `t${title.slice(0, at)}${pick(WORDS)}${title.slice(at)}`.slice(0, length).toWellFormed();
    };
    /** As the helper cuts it: the start, up to 2,000 units, with the mark when that is not all. */
    const kitOf = (title: string) => {
      const kept =
        title.length > 2000 ? title.slice(0, pick([2000, 2000 - int(64), int(2000)])).toWellFormed() : title;
      return normalizeEventKitEvent({
        externalId: 'U1',
        title: kept,
        ...(title.length > 2000 && { titleCut: true }),
        start: '2026-11-24T13:00:00Z',
        calendarId: 'x',
      });
    };
    const RULES_OF = (['never-record', 'auto-record', 'allow-summary', 'block-summary'] as const).flatMap(
      (effect) => WORDS.map((word) => rule(effect, word)),
    );
    let [cut, fired, held] = [0, 0, 0];
    for (let batch = 0; batch < MADE_UP / 500; batch++) {
      const titles = Array.from({ length: 500 }, made);
      const text = feed(
        ...titles.map((t, i) => event(`UID:${i}`, 'DTSTART:20261124T130000Z', `SUMMARY:${t}`)),
      );
      const events = new Map((await list(text, '2026-11-24', 1)).map((e) => [e.id.split(':')[0], e]));
      for (const [i, title] of titles.entries()) {
        const whole = normalizeIcsEvent({ uid: `${i}`, start: '2026-11-24T13:00:00Z', title }, 'x');
        for (const short of [events.get(`${i}`) as NormalizedEvent, kitOf(title)]) {
          if (short.titleCut) cut++;
          else expect(short.title).toBe(whole.title);
          for (const rules of Array.from({ length: 4 }, () => [pick(RULES_OF)]).concat([
            [pick(RULES_OF), pick(RULES_OF)],
          ])) {
            const [a, b] = [matchRules(whole, rules), matchRules(short, rules)];
            const said = JSON.stringify([title, rules, a, b]);
            // A rule that protects and cannot be checked holds auto-record and is named.
            const isHeld =
              a.record === 'never' &&
              b.record === 'ask' &&
              rules.some((r) => matchRules(whole, [r]).record === 'never' && b.uncheckedRules.includes(r.id));
            const strict = { auto: 0, ask: 1, never: 2 };
            if (isHeld) held++;
            else expect(strict[b.record], said).toBeGreaterThanOrEqual(strict[a.record]);
            if (b.record === 'never' && short.titleCut) fired++;
            const closed = { allow: 0, ask: 1, block: 2 };
            expect(closed[b.summary], said).toBeGreaterThanOrEqual(closed[a.summary]);
          }
        }
      }
    }
    expect(Math.min(cut / 10, fired, held)).toBeGreaterThan(MADE_UP / 40);
  });
});

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, normalize } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  BriefWriter,
  briefPlan,
  buildBrief,
  loadActionItems,
  readBriefId,
  relatedMeetings,
} from '../../../../src/core/claude/brief.ts';
import { cutWords, nameText, quoteText } from '../../../../src/core/claude/plainText.ts';
import { cleanLine, displayTitle, NO_TITLE } from '../../../../src/core/display/title.ts';
import { readId, serializeMeeting } from '../../../../src/core/meetingFile/format.ts';
import { storedId } from '../../../../src/core/meetingFile/frontLimits.ts';
import { buildIndex, type ReadMeetingResult } from '../../../../src/core/meetingFile/index.ts';
import type {
  ActionItem,
  CalendarEvent,
  MeetingFront,
  MeetingIndex,
  Person,
} from '../../../../src/shared/types.ts';
import { PACE } from '../../pace.ts';
import { sized as seeds, shown as show } from '../../seeds.ts';
import { event } from '../calendar/make.ts';
import { growsBy, HUGE_CHARACTERS, nasty, pick, processorTime, randomFrom, unescaped } from './nasty.ts';
import { FOREIGN, parsed, splitLinks } from './parsed.ts';

// Seeded tests: full size with ANOTACAI_SEEDS set, fewer (never under 1,000) otherwise.
const BRIEFS = seeds(2000, 1000);
const SEEDS_4K = seeds(4000, 1000);
const SEEDS_5K = seeds(5000, 1000);
const OWNER = 'Me@Example.com';
const FOLDER = join('/meetings');
const ZONE = 'America/Sao_Paulo';
const WHO = { owner: new Set([OWNER]), zone: ZONE };
const NOW = new Date('2026-11-24T17:50:00Z');
const ana = { name: 'Ana Souza', email: 'ana@realcompany.com' };
const me = { name: 'Owner', email: 'me@example.com' };
const ev = (over: Partial<CalendarEvent> = {}): CalendarEvent =>
  event('Client Cadence', '2026-11-24T15:00:00-03:00', '2026-11-24T15:30:00-03:00', {
    id: 'uid-1:2026-11-24T18:00:00Z',
    seriesId: 's1',
    organizer: ana,
    attendees: [me, ana, { name: 'Bruno Lima', email: 'bruno@realcompany.com' }],
    ...over,
  });

type Entry = MeetingIndex['meetings'][number];
const note = (id: string, day: string, over: Partial<Entry> = {}): Entry => ({
  id,
  title: `Note ${id}`,
  start: `2026-11-${day}T15:00:00-03:00`,
  source: 'calendar',
  attendees: [],
  languages: [],
  speakers: [],
  summary: 'done',
  path: join(FOLDER, `2026-11-${day} 1500 Note ${id}.md`),
  ...over,
});
const index = (...meetings: Entry[]): MeetingIndex => ({ meetings, skipped: [] });
const item = (text: string, over: Partial<ActionItem> = {}): ActionItem => ({
  text,
  done: false,
  meetingId: 'x',
  ...over,
});
/** Every linked note is read and has the items given for its id. */
const brief = (e: CalendarEvent, i: MeetingIndex, items: Record<string, ActionItem[]> = {}): string =>
  buildBrief(e, i, NOW, {
    ...WHO,
    folder: FOLDER,
    actionItems: new Map(i.meetings.map((m) => [m.path, items[m.id] ?? []])),
  });
const linked = (text: string): string[] =>
  [...text.matchAll(/^- \d{4}.*\(\.\.\/.*Note%20(\w+)\.md\)/gm)].map((m) => m[1] ?? '');
const headings = (text: string): string[] => text.split('\n').filter((l) => /^ {0,3}#{1,6}(\s|$)/.test(l));

test('links notes from the same series first', () => {
  const text = brief(
    ev(),
    index(
      note('p1', '23', { attendees: [ana] }),
      note('s1', '10', { series_id: 's1' }),
      note('s2', '17', { series_id: 's1' }),
      note('p2', '22', { attendees: [ana] }),
      note('other', '20', { series_id: 's2', attendees: [{ email: 'caio@example.com' }] }),
    ),
  );
  expect(linked(text)).toEqual(['s2', 's1', 'p1', 'p2']);
  expect(text).toContain('- 2026-11-17 [Note s2](../2026-11-17%201500%20Note%20s2.md), same series\n');
  expect(text).toContain('- 2026-11-23 [Note p1](../2026-11-23%201500%20Note%20p1.md), people in common\n');
});

test('falls back to shared attendees', () => {
  const i = index(
    note('a', '10', { attendees: [{ name: 'A. Souza', email: ' ANA@RealCompany.com ' }] }),
    note('b', '12', { organizer: { email: 'bruno@realcompany.com' } }),
    note('mine', '20', { attendees: [me] }),
    note('name', '21', { attendees: [{ name: 'Ana Souza' }] }),
    note('none', '22'),
  );
  for (const seriesId of [undefined, 'another']) {
    const text = brief(ev(seriesId === undefined ? { seriesId: undefined } : { seriesId }), i);
    expect(linked(text)).toEqual(['b', 'a']);
  }
});

test('two people without an address are not people in common', () => {
  const i = index(
    note('a', '10', { attendees: [{ name: 'Ana Souza' }] }),
    note('b', '11', { organizer: {} }),
  );
  const e = ev({ organizer: undefined, attendees: [{ name: 'Ana Souza' }, { name: 'Bruno', email: ' ' }] });
  expect(relatedMeetings(e, i, NOW, WHO)).toEqual([]);
});

test('the organizer of the event counts as one of its people', () => {
  const i = index(note('a', '10', { attendees: [ana] }));
  expect(linked(brief(ev({ attendees: [me] }), i))).toEqual(['a']);
});

test('at most 5 notes, newest first, whatever the order of the index', () => {
  const days = ['11', '18', '12', '17', '13', '16', '14'];
  const series = days.map((d) => note(`d${d}`, d, { series_id: 's1' }));
  expect(linked(brief(ev(), index(...series)))).toEqual(['d18', 'd17', 'd16', 'd14', 'd13']);
  const mixed = [
    ...series.slice(0, 4),
    note('p1', '22', { attendees: [ana] }),
    note('p2', '23', { attendees: [ana] }),
  ];
  expect(linked(brief(ev(), index(...mixed)))).toEqual(['d18', 'd17', 'd12', 'd11', 'p2']);
});

test('only past notes count, and never the note of the event itself', () => {
  const i = index(
    note('past', '10', { series_id: 's1' }),
    note('next', '30', { series_id: 's1' }),
    note('today', '24', { series_id: 's1', start: '2026-11-24T14:59:00-03:00' }), // after NOW
    note('own1', '10', { series_id: 's1', id: ev().id }),
    note('own2', '10', { series_id: 's1', calendar_event_id: ev().id }),
  );
  expect(relatedMeetings(ev(), i, NOW, WHO).map((r) => r.meeting.title)).toEqual(['Note past']);
  const later = new Date('2026-12-30T00:00:00Z'); // written late: notes after the event are not past notes
  expect(relatedMeetings(ev(), i, later, WHO).map((r) => r.meeting.title)).toEqual([
    'Note today',
    'Note past',
  ]);
});

test('no history gives an attendees-only brief', () => {
  expect(brief(ev(), index(note('x', '10')))).toBe(
    `---
brief_for: "uid-1:2026-11-24T18:00:00Z"
---
# Client Cadence

2026-11-24 15:00 to 15:30

## People

- Ana Souza, ana@realcompany.com (organizer)
- Owner, me@example.com
- Bruno Lima, bruno@realcompany.com
`,
  );
});

test('attendeesKnown false omits the people section and says why', () => {
  const i = index(note('s', '10', { series_id: 's1' }), note('p', '11', { attendees: [ana] }));
  const text = brief(ev({ attendeesKnown: false }), i);
  expect(text).not.toContain('## People');
  expect(text).not.toContain('Bruno');
  expect(text).toContain('\nPeople are left out: this calendar does not say who is invited.\n');
  expect(linked(text)).toEqual(['s']); // no people, so none in common either
  expect(brief(ev(), i)).not.toContain('left out');
});

test('a long list of people is cut and says so', () => {
  const attendees = Array.from({ length: 60 }, (_, n) => ({ email: `p${n}@example.com` }));
  const text = brief(ev({ organizer: undefined, attendees }), index());
  expect(text.match(/^- p\d+@example\.com$/gm)).toHaveLength(50);
  expect(text).toContain('- And 10 more.\n');
});

test('only the people that are shown are formatted, the others are counted once each', () => {
  const huge = '\u0915\u094d'.repeat(1000);
  const attendees = Array.from({ length: 20_000 }, (_, n) => ({
    name: `${n}${huge}`,
    email: `p${n}@example.com`,
  }));
  const again = attendees.slice(0, 100).map((p) => ({ ...p, email: p.email.toUpperCase() }));
  const blank = Array.from({ length: 100 }, () => ({ name: ' ', email: '' }));
  const e = ev({ organizer: undefined, attendees: [...attendees, ...again, ...blank] });
  let text = '';
  expect(
    processorTime(() => {
      text = brief(e, index());
    }),
  ).toBeLessThan(1500 * PACE);
  expect(text.match(/, p\d+@example\.com$/gm)).toHaveLength(50);
  expect(text).toContain('- And 19950 more.\n');
});

test('people without an address that are not shown are not formatted either', () => {
  const huge = '\u0915\u094d'.repeat(1000);
  const names = Array.from({ length: 20_000 }, (_, n) => ({ name: `${n}${huge}` }));
  const e = ev({
    organizer: undefined,
    attendees: [...names, { name: ' ' }, {}, { name: ` ${names[60]?.name}` }],
  });
  let text = '';
  expect(
    processorTime(() => {
      text = brief(e, index());
    }),
  ).toBeLessThan(1500 * PACE);
  expect(text.match(/^- \d+\u0915/gm)).toHaveLength(50);
  expect(text).toContain('- And 19950 more.\n');
});

test('the time does not grow with how many huge people and items there are', () => {
  const huge = '\u0915\u094d'.repeat(1000);
  const people = (person: (n: number) => Person) => (count: number) => {
    const e = ev({ organizer: undefined, attendees: Array.from({ length: count }, (_, n) => person(n)) });
    return () => brief(e, index());
  };
  // Formatting all of them takes 4 times as long.
  expect(
    growsBy(
      2.5,
      4000,
      people((n) => ({ name: `${n}${huge}` })),
    ),
  ).toBe(true);
  expect(
    growsBy(
      2.5,
      450,
      people((n) => ({ name: `${n}${huge}`, email: 'same@example.com' })),
    ),
  ).toBe(true);
  const i = index(note('a', '10', { series_id: 's1' }));
  const items = (count: number) => {
    const a = Array.from({ length: count }, (_, n) => item(`${n} ${huge}`, { owner: huge }));
    return () => brief(ev(), i, { a });
  };
  expect(growsBy(2.5, 4000, items)).toBe(true);
});

test('huge names that share an address are formatted once', () => {
  const huge = '\u0915\u094d'.repeat(1000);
  const attendees = Array.from({ length: 20_000 }, (_, n) => ({
    name: `${n}${huge}`,
    email: 'p@example.com',
  }));
  let text = '';
  const e = ev({ organizer: undefined, attendees });
  expect(
    processorTime(() => {
      text = brief(e, index());
    }),
  ).toBeLessThan(1500 * PACE);
  expect(text.match(/, p@example\.com$/gm)).toHaveLength(1);
  expect(text).not.toContain('more.');
});

test('a guest who is listed twice without an address is counted once, also among those not shown', () => {
  const guests = Array.from({ length: 50 }, (_, n) => ({ name: `Guest_${n} [Vendor]` }));
  const at = (more: Person[]) =>
    brief(ev({ organizer: undefined, attendees: [...guests, ...more] }), index());
  expect(at([{ name: 'Guest_0 [Vendor]' }])).not.toContain('more.');
  expect(at([{ name: ' Guest_0  [Vendor]' }, { name: 'Guest_0 [Vendor]\u200b' }])).not.toContain('more.');
  expect(at([{ name: 'Last' }, { name: 'Last ' }, { name: 'Last' }])).toContain('- And 1 more.\n');
  expect(at([{ name: '\u200b', email: '\u200b' }, { email: '\ud800' }])).not.toContain('more.');
});

test('blank people are not counted, however late they come', () => {
  const attendees = Array.from({ length: 2100 }, (_, n) => ({ name: `Guest ${n}` }));
  const text = brief(ev({ attendees: [...attendees, {}, { name: ' ' }, { email: '' }] }), index());
  expect(text).toContain('- And 2051 more.\n'); // the organizer is one of the 50
});

test('a name that starts with a number is nobody else', () => {
  const attendees = ['3 Ana', 'Ana', '5 Bruno', 'Bruno'].map((name) => ({ name }));
  const text = brief(ev({ organizer: undefined, attendees }), index());
  expect(text).toContain('## People\n\n- 3 Ana\n- Ana\n- 5 Bruno\n- Bruno\n');
});

/** As in 641bb63, which formatted everybody. */
function oldPeople(ev: CalendarEvent): string {
  const plain = (text: string): string =>
    (text.length > 1000 ? '' : text)
      .trim()
      .toLowerCase()
      .replace(/^mailto:\s*/, '');
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const [i, person] of [ev.organizer, ...ev.attendees].entries()) {
    const mail = plain(person?.email ?? '');
    const text = [nameText(person?.name ?? ''), nameText(person?.email ?? '')]
      .filter((part) => part !== '')
      .join(', ');
    if (text === '' || seen.has(mail || text)) continue;
    seen.add(mail || text);
    lines.push(i === 0 ? `${text} (organizer)` : text);
  }
  return [...lines.slice(0, 50), ...(lines.length > 50 ? [`And ${lines.length - 50} more.`] : [])]
    .map((line) => `- ${line}`)
    .join('\n');
}

test(`the people are those of before, repeats and all (${show(BRIEFS)} seeded briefs, some of 2,000 people)`, () => {
  const random = randomFrom(124);
  const words = [
    'Guest_',
    '[Vendor]',
    ' ',
    '  ',
    ', ',
    '\u200b',
    '\ud800',
    '\ufffd',
    'x@example.com',
    '*',
    ':',
    '1.',
    '(organizer)',
  ];
  const some = (max: number) => {
    let out = '';
    for (let n = Math.floor(random() * max); n >= 0; n--) out += pick(random, words);
    return out;
  };
  const person = (): Person => ({
    ...(random() < 0.8
      ? { name: random() < 0.5 ? `Guest_${Math.floor(random() * 80)} [Vendor]` : some(4) }
      : {}),
    ...(random() < 0.5
      ? {
          email:
            random() < 0.7
              ? `${pick(random, ['', 'mailto:'])}p${Math.floor(random() * 80)}@Example.com`
              : some(3),
        }
      : random() < 0.1
        ? { email: 'y'.repeat(980 + Math.floor(random() * 40)) }
        : {}),
  });
  let cut = 0;
  for (let n = 0; n < BRIEFS; n++) {
    const size = n % 400 === 0 ? 2000 : Math.floor(random() * 140);
    const attendees: Person[] = [];
    while (attendees.length < size) {
      const again = attendees.length > 0 && random() < 0.3 ? { ...pick(random, attendees) } : person();
      attendees.push(
        random() < 0.2 && again.name ? { ...again, name: ` ${again.name.replace(' ', '  ')} ` } : again,
      );
    }
    const e = ev({ attendees, organizer: random() < 0.5 ? person() : undefined });
    const expected = oldPeople(e);
    if (expected.includes('more.')) cut++;
    const text = brief(e, index());
    if (expected === '') expect(text).not.toContain('## People');
    else expect(text, JSON.stringify(attendees)).toContain(`## People\n\n${expected}\n`);
  }
  expect(cut).toBeGreaterThan(BRIEFS * 0.2);
});

test('people without an address are told apart by what their names show, as before', () => {
  const attendees = ['Ana', 'ana', ' Ana', 'An\u200ba', 'Bruno'].map((name) => ({ name }));
  const text = brief(ev({ organizer: undefined, attendees }), index());
  expect(text).toContain('## People\n\n- Ana\n- ana\n- Bruno\n');
});

test('only the action items that are shown are formatted', () => {
  const i = index(note('a', '10', { series_id: 's1' }));
  const huge = '\u0915\u094d'.repeat(5000);
  const items = Array.from({ length: 20_000 }, (_, n) =>
    item(`${n} ${huge}`, { done: n % 2 === 1, owner: huge }),
  );
  let text = '';
  expect(
    processorTime(() => {
      text = brief(ev(), i, { a: items });
    }),
  ).toBeLessThan(1500 * PACE);
  expect(text.match(/, from \[/gm)).toHaveLength(20);
  expect(text).toContain('- And 9980 more.\n');
});

test('people without a name or an address, and nobody at all', () => {
  const attendees = [{ name: 'Ana' }, { email: 'x@example.com' }, {}, { name: ' ', email: '' }];
  const text = brief(ev({ organizer: undefined, attendees }), index());
  expect(text).toContain('## People\n\n- Ana\n- x@example.com\n');
  expect(text.match(/^- /gm)).toHaveLength(2);
  expect(brief(ev({ organizer: undefined, attendees: [] }), index())).not.toContain('## People');
});

test('the action items of a sixth note are not in the brief', () => {
  const notes = ['18', '17', '16', '14', '13', '12'].map((d) => note(`d${d}`, d, { series_id: 's1' }));
  const items = Object.fromEntries(notes.map((n) => [n.id, [item(`of ${n.id}`)]]));
  const text = brief(ev(), index(...notes), items);
  expect([...text.matchAll(/^- of (d\d+), from/gm)].map((m) => m[1])).toEqual([
    'd18',
    'd17',
    'd16',
    'd14',
    'd13',
  ]);
  expect(text).not.toMatch(/d12|more\./);
});

test('the owner can have several addresses, in any letters and with or without mailto:', () => {
  const work = { email: 'ana.owner@example.com' };
  const home = { email: 'MAILTO:Owner@Example.org' };
  const i = index(
    note('work', '10', { attendees: [work] }),
    note('home', '11', { organizer: { email: 'owner@example.org' } }),
    note('ana', '12', { attendees: [{ email: 'mailto:ANA@realcompany.com' }] }),
  );
  const e = ev({ organizer: work, attendees: [work, home, ana] });
  const ids = (owner: string[]) =>
    relatedMeetings(e, i, NOW, { owner: new Set(owner), zone: ZONE }).map((r) => r.meeting.id);
  expect(ids(['', ' ANA.Owner@example.com ', 'mailto:owner@EXAMPLE.org', '  '])).toEqual(['ana']);
  expect(ids(['Mailto: ana.owner@example.com', 'OWNER@example.org'])).toEqual(['ana']);
  expect(ids(['ana.owner@example.com'])).toEqual(['ana', 'home']);
});

test.each([[[]], [['', '  ', 'mailto:']]])(
  'without an address of the owner only the series links notes, and the brief says why: %j',
  (owner) => {
    const i = index(note('s', '10', { series_id: 's1' }), note('p', '11', { attendees: [ana] }));
    const options = { owner: new Set<string>(owner), zone: ZONE, folder: FOLDER, actionItems: new Map() };
    const text = buildBrief(ev(), i, NOW, options);
    expect(linked(text)).toEqual(['s']);
    expect(text).toContain('\nNotes are not linked by people: your own address is not known.\n');
    expect(text).toContain('## People');
    expect(brief(ev(), i)).not.toContain('not linked by people');
    const unknown = buildBrief(ev({ attendeesKnown: false }), i, NOW, options);
    expect(unknown).not.toContain('not linked by people'); // the other reason is already there
  },
);

test('dates and times are those of the zone that is given', () => {
  const e = ev({
    start: '2026-11-25T01:30:00Z',
    end: '2026-11-25T03:15:00Z',
    bodyText: '',
    organizer: undefined,
    attendees: [],
  });
  const i = index(note('a', '10', { series_id: 's1', start: '2026-11-18T02:59:00+00:00' }));
  const at = (zone: string) =>
    buildBrief(e, i, NOW, {
      owner: WHO.owner,
      zone,
      folder: FOLDER,
      actionItems: new Map([[i.meetings[0]?.path ?? '', []]]),
    });
  expect(at(ZONE)).toContain('\n2026-11-24 22:30 to 2026-11-25 00:15\n');
  expect(at(ZONE)).toContain('- 2026-11-17 [Note a]');
  expect(at('E. South America Standard Time')).toBe(at(ZONE));
  expect(at('Asia/Kolkata')).toContain('\n2026-11-25 07:00 to 08:45\n');
  expect(at('Asia/Kolkata')).toContain('- 2026-11-18 [Note a]');
  expect(() => at('Nowhere/Town')).toThrow(RangeError);
});

test('an all-day event keeps its date, and what came before it is told by the local day', () => {
  const e = ev({ isAllDay: true, start: '2026-11-24T00:00:00+00:00', end: '2026-11-25T00:00:00+00:00' });
  const i = index(
    note('eve', '23', { series_id: 's1', start: '2026-11-23T23:30:00-03:00' }), // 02:30 UTC on the 24th
    note('same', '24', { series_id: 's1', start: '2026-11-24T08:00:00-03:00' }),
  );
  const text = brief(e, i);
  expect(text).toContain('\n2026-11-24, all day\n');
  expect(linked(text)).toEqual(['eve']);
});

test('the file is named by the local time', async () => {
  const e = ev({ start: '2026-11-25T01:30:00Z', end: '2026-11-25T02:00:00Z' });
  expect(briefPlan(e, [], ZONE)).toEqual({ write: true, name: '2026-11-24 2230 Client Cadence.md' });
  const bare = { name: '2026-11-24 2230 Client Cadence.md', eventId: undefined };
  expect(briefPlan(e, [bare], ZONE)).toEqual({ write: false, name: bare.name });
  expect(briefPlan(e, [], 'Nowhere/Town').name).toBe('2026-11-25 0130 Client Cadence.md');
  const result = await new BriefWriter(meetings).write(e, 'x', ZONE);
  expect(result).toMatchObject({ ok: true, path: join(briefs, '2026-11-24 2230 Client Cadence.md') });
  const allDay = ev({ isAllDay: true, start: '2026-11-24T00:00:00+00:00' });
  expect(briefPlan(allDay, [], ZONE).name).toBe('2026-11-24 0000 Client Cadence.md');
});

test('a room never links notes', () => {
  const room = { name: 'Room Aurora', email: 'aurora@example.com' };
  const i = index(
    note('byMail', '10', { attendees: [{ email: 'aurora@example.com' }] }),
    note('ana', '11', { attendees: [ana] }),
  );
  const at = (location: string | undefined, attendee = room) =>
    relatedMeetings(
      ev({ attendees: [attendee, ana], ...(location === undefined ? {} : { location }) }),
      i,
      NOW,
      WHO,
    ).map((r) => r.meeting.id);
  for (const location of [
    'Room Aurora',
    ' room  AURORA ',
    'Floor 2, Room Aurora',
    'Room Aurora; Teams',
    'x;aurora@EXAMPLE.com',
    'mailto:aurora@example.com',
    'HQ, Floor 3; Room Aurora',
  ]) {
    expect(at(location), location).toEqual(['ana']);
  }
  expect(at('Floor 2, Room 1', { name: 'Floor 2, Room 1', email: 'aurora@example.com' })).toEqual(['ana']);
  expect(at('Aurora; Room', { name: 'Aurora; Room', email: 'aurora@example.com' })).toEqual(['ana']);
  const far = (n: number) => at(`${' '.repeat(n)};Room Aurora`);
  expect([far(10_000 - 12), far(10_000 - 11)]).toEqual([['ana'], ['ana', 'byMail']]);
  const floor = { name: 'HQ, Floor 2', email: 'aurora@example.com' };
  expect(at('HQ, Floor 2; HQ, Floor 3', floor)).toEqual(['ana']);
  expect(at('HQ, Floor 2, HQ, Floor 3', floor)).toEqual(['ana', 'byMail']);
  for (const location of [undefined, '', ' , ;', 'Room Aurora 2', 'Aurora']) {
    expect(at(location), String(location)).toEqual(['ana', 'byMail']);
  }
  expect(at('', { name: '', email: 'aurora@example.com' })).toEqual(['ana', 'byMail']);
});

test.each(HUGE_CHARACTERS)('10 people with huge names take under 100 ms: %s', (_name, huge) => {
  const attendees = Array.from({ length: 10 }, (_, n) => ({
    name: `${n}${huge}`,
    email: `${huge}${n}@example.com`,
  }));
  const i = index(note('a', '10', { series_id: 's1' }));
  const e = ev({ attendees, location: 'Room 1' });
  let text = '';
  expect(processorTime(() => (text = brief(e, i)))).toBeLessThan(100);
  expect(text.match(/^- \d/gm)).toHaveLength(11); // ten people and a note
  const sized = (n: number) => {
    const people = attendees.map((p) => ({ name: p.name.slice(0, n), email: p.email.slice(0, n) }));
    return () => brief(ev({ attendees: people, location: 'Room 1' }), i);
  };
  expect(growsBy(8, 25_000, sized)).toBe(true);
});

test('an invite of exactly 4,000 characters is whole, one more is cut', () => {
  const quoted = (bodyText: string) => /^> (.*)$/m.exec(brief(ev({ bodyText }), index()))?.[1];
  expect(quoted('x'.repeat(4000))).toBe('x'.repeat(4000));
  expect(quoted('x'.repeat(4001))).toBe(`${'x'.repeat(3999)}…`);
});

test('an address of more than 1,000 characters is shown but links nothing', () => {
  for (const [size, count] of [
    [1000, 1],
    [1001, 0],
  ] as const) {
    const email = `${'x'.repeat(size - 12)}@example.com`;
    const i = index(note('a', '10', { attendees: [{ email }] }));
    const e = ev({ organizer: undefined, attendees: [{ email }] });
    expect(relatedMeetings(e, i, NOW, WHO)).toHaveLength(count);
    expect(brief(e, i)).toMatch(/^- x{199}…$/m);
  }
});

test('the organizer is never taken for a room', () => {
  const i = index(note('a', '10', { attendees: [ana] }));
  for (const location of ['Ana Souza', 'ana@realcompany.com']) {
    for (const attendees of [[me], [me, ana]]) {
      expect(relatedMeetings(ev({ location, attendees }), i, NOW, WHO)).toHaveLength(1);
    }
    expect(relatedMeetings(ev({ location, organizer: undefined, attendees: [ana] }), i, NOW, WHO)).toEqual(
      [],
    );
  }
});

test('an invite the owner wrote does not say that the organizer wrote it', () => {
  const line = 'Written by the organizer, not by you.';
  const at = (over: Partial<CalendarEvent>) => brief(ev({ bodyText: 'Hi', ...over }), index());
  expect(at({})).toContain(`## Invite\n\n${line}\n\n> Hi\n`);
  for (const over of [
    { organizer: { name: 'Owner', email: 'mailto:ME@example.com' } },
    { myResponse: 'organizer' as const },
    { myResponse: 'organizer' as const, organizer: undefined },
  ]) {
    expect(at(over)).toContain('## Invite\n\n> Hi\n');
    expect(at(over)).not.toContain(line);
  }
  expect(at({ organizer: undefined })).toContain(line);
  expect(at({ organizer: {} })).toContain(line);
});

test('a title, a name and an address have at most 200 characters, an item 500', () => {
  const long = 'x'.repeat(5000);
  const i = index(note('a', '10', { series_id: 's1', title: long }));
  const e = ev({
    title: long,
    organizer: undefined,
    attendees: [{ name: long, email: `${long}@example.com` }],
  });
  const text = brief(e, i, { a: [item(long, { owner: long })] });
  const cut = `${'x'.repeat(199)}…`;
  expect(text).toContain(`\n# ${cut}\n`);
  expect(text).toContain(`\n- ${cut}, ${cut}\n`);
  expect(text).toContain(`[${cut}](../`);
  expect(text).toContain(`\n- ${'x'.repeat(499)}… (${cut}), from [`);
  expect(text.length).toBeLessThan(2500);
});

test('an all-day or overnight event shows its dates', () => {
  expect(brief(ev({ isAllDay: true }), index())).toContain('\n2026-11-24, all day\n');
  expect(brief(ev({ end: '2026-11-25T01:00:00-03:00' }), index())).toContain(
    '\n2026-11-24 15:00 to 2026-11-25 01:00\n',
  );
});

test('the invite text is quoted, and cut at 4,000 characters on a word boundary', () => {
  const text = brief(ev({ bodyText: 'Agenda\n\n# Plan\nhttps://example.com/a' }), index());
  expect(text).toContain(
    '## Invite\n\nWritten by the organizer, not by you.\n\n> Agenda\n>\n> \\# Plan\n> <https://example.com/a>\n',
  );
  const long = brief(ev({ bodyText: 'word '.repeat(2000) }), index());
  const quoted = /^> (.*)$/m.exec(long)?.[1] ?? '';
  expect(quoted.length).toBeLessThanOrEqual(4000);
  expect(quoted).toMatch(/^(word )+word…$/);
  expect(brief(ev({ bodyText: ' \n ' }), index())).not.toContain('## Invite');
});

test('open action items of the linked notes, at most 20, each with its source', () => {
  const i = index(
    note('a', '10', { series_id: 's1' }),
    note('b', '17', { series_id: 's1' }),
    note('no', '18'),
  );
  const text = brief(ev(), i, {
    a: [item('Old one', { owner: 'Ana' }), item('Finished', { done: true })],
    b: [item('New one')],
    no: [item('Not linked')],
  });
  expect(text).toContain(`## Open action items

- New one, from [Note b](../2026-11-17%201500%20Note%20b.md)
- Old one (Ana), from [Note a](../2026-11-10%201500%20Note%20a.md)
`);
  expect(text).not.toMatch(/Finished|Not linked/);
  const many = Array.from({ length: 25 }, (_, n) => item(`Task ${n}`, { done: n === 0 }));
  const cut = brief(ev(), i, { b: many });
  expect(cut.match(/^- Task \d+, from /gm)).toHaveLength(20);
  expect(cut).toContain('- And 4 more.\n');
  expect(brief(ev(), i, { b: many.slice(0, 21) })).not.toContain('more.');
  expect(brief(ev(), i, { b: [item('Done', { done: true })] })).not.toContain('## Open action items');
});

test('notes that could not be read are still linked, and the brief says so', () => {
  const i = index(note('a', '10', { series_id: 's1' }), note('b', '17', { series_id: 's1' }));
  const text = buildBrief(ev(), i, NOW, {
    ...WHO,
    folder: FOLDER,
    actionItems: new Map([[i.meetings[0]?.path ?? '', [item('Kept')]]]),
  });
  expect(linked(text)).toEqual(['b', 'a']);
  expect(text).toContain('- Kept, from');
  expect(text).toContain('\nThe action items of 1 note could not be read.\n');
});

test('the linked notes are read, those that fail or have no readable section are left out', async () => {
  const i = index(...['a', 'b', 'c'].map((id) => note(id, '10', { series_id: 's1' })));
  const read = async (path: string): Promise<ReadMeetingResult> => {
    const front = i.meetings.find((m) => m.path === path);
    if (!front || front.id === 'b') return { ok: false, reason: 'gone' };
    const problems = front.id === 'c' ? [{ section: 'Action items' as const, reason: 'broken' }] : [];
    const actionItems = [item(`of ${front.id}`)];
    return { ok: true, meeting: { front, summary: '', notes: '', actionItems, problems } };
  };
  const found = await loadActionItems(relatedMeetings(ev(), i, NOW, WHO), read);
  expect([...found.values()]).toEqual([[item('of a')]]);
});

/** Lines the brief writes by itself, and what may stand in for the text of others in them. */
const OWN_HEADINGS = ['# ', '## People', '## Invite', '## Past notes', '## Open action items'];

test('text from others never breaks out of its place (seeded)', () => {
  const random = randomFrom(27);
  for (let n = 0; n < SEEDS_4K; n++) {
    const text = () => nasty(random);
    const i = index(
      note('a', '10', { series_id: 's1', title: text(), path: join(FOLDER, 'x (2)', 'a(1) b.md') }),
      note('b', '11', { attendees: [ana], title: text() }),
    );
    const e = ev({
      id: text(),
      title: text(),
      organizer: { name: text(), email: text() },
      attendees: [ana, { name: text(), email: text() }],
      bodyText: nasty(random, 40),
    });
    const out = brief(e, i, { a: [item(text(), { owner: text() })], b: [item(text())] });
    const seen = JSON.stringify([e, i, out]);
    expect(readBriefId(out), seen).toBe(storedId(e.id));
    expect(readId(out), seen).toEqual({ id: undefined, broken: false }); // never taken for a meeting
    const body = out.slice(out.indexOf('\n---\n') + 5);
    expect(body, seen).not.toMatch(/<!--|-->|[\r\u2028\u2029\p{Cs}\0]/u);
    const own = headings(body);
    expect(own.length, seen).toBeLessThanOrEqual(OWN_HEADINGS.length);
    for (const h of own) {
      expect(OWN_HEADINGS.slice(1).includes(h) || h === own[0], seen).toBe(true);
    }
    expect(
      own.filter((h) => !h.startsWith('## ')),
      seen,
    ).toHaveLength(1);
    const bare = unescaped(body)
      .replace(/\[[^[\]\n]*\]\(\.\.\/[\w./%-]+\)/g, '')
      .replace(/<https?:\/\/[!-;=?-~]+>/g, ' ');
    expect(bare, seen).not.toMatch(/[`*[\]~|<$]|%%/);
    expect(bare, seen).not.toMatch(/[a-z][a-z0-9+.-]*:[\w/]/i);
    for (const line of body.split('\n')) {
      expect(line, seen).toMatch(/^(?:$|#|- \S|>|2026-11-24 |The |People |Written )/);
    }
  }
});

const shown = (text: string): string => cleanLine(text.toWellFormed().replaceAll('\uFFFD', ''));
const shownTitle = (text: string): string => cutWords(shown(displayTitle(text)), 200) || NO_TITLE;

test(`a Markdown reader sees only what the template makes of a brief (${show(SEEDS_5K)} seeded briefs)`, () => {
  const random = randomFrom(627);
  for (let n = 0; n < SEEDS_5K; n++) {
    const text = () => nasty(random);
    const i = index(
      note('a', '11', { series_id: 's1', title: text(), path: join(FOLDER, 'x (2)', 'a(1) b.md') }),
      note('b', '10', { attendees: [ana], title: text() }),
    );
    const people = [{ name: text(), email: `${text()}p@example.com` }, { name: text() }];
    const e = ev({
      title: text(),
      organizer: undefined,
      attendees: [ana, ...people],
      bodyText: nasty(random, 40),
    });
    const owner = text();
    const items = [item(text(), { owner }), item(text())];
    const out = brief(e, i, { a: items, b: [item(text())] });
    const seen = JSON.stringify([e, i, items, out]);
    const all = parsed(out.slice(out.indexOf('\n---\n') + 5));
    const quote = quoteText(e.bodyText ?? '', 4000) !== '';
    expect(all.headings, seen).toEqual([
      { level: 1, text: shownTitle(e.title) },
      { level: 2, text: 'People' },
      ...(quote ? [{ level: 2, text: 'Invite' }] : []),
      { level: 2, text: 'Past notes' },
      { level: 2, text: 'Open action items' },
    ]);
    const [a = '', b = ''] = i.meetings.map((m) => shownTitle(m.title));
    expect(splitLinks(all).own, seen).toEqual([
      { to: '../x%20%282%29/a%281%29%20b.md', text: a },
      { to: '../2026-11-10%201500%20Note%20b.md', text: b },
      { to: '../x%20%282%29/a%281%29%20b.md', text: a },
      { to: '../x%20%282%29/a%281%29%20b.md', text: a },
      { to: '../2026-11-10%201500%20Note%20b.md', text: b },
    ]);
    const names = people.map((p) =>
      [cutWords(shown(p.name), 200), cutWords(shown(p.email ?? ''), 200)].filter((t) => t !== '').join(', '),
    );
    const listed = ['Ana Souza, ana@realcompany.com', ...names].filter((t) => t !== '');
    const unique = listed.length === new Set(listed).size;
    if (unique) expect(all.items.slice(0, listed.length), seen).toEqual(listed);
    if (unique) expect(all.items, seen).toHaveLength(listed.length + 5);
    expect(all.html, seen).toEqual([]);
    expect(all.counts.block_quote ?? 0, seen).toBe(quote ? 1 : 0);
    expect(all.counts.list, seen).toBe(3);
    for (const kind of FOREIGN) expect(all.counts[kind], seen).toBeUndefined();
  }
});

test('a note in a subfolder is linked where it is', async () => {
  mkdirSync(join(meetings, 'clients (1)'));
  const front: MeetingFront = { ...note('a', '10', { series_id: 's1' }) };
  writeFileSync(
    join(meetings, 'clients (1)', 'a b.md'),
    serializeMeeting(front, { 'Action items': '- [ ] x' }),
  );
  const i = await buildIndex(meetings);
  const actionItems = await loadActionItems(relatedMeetings(ev(), i, NOW, WHO));
  const text = buildBrief(ev(), i, NOW, { ...WHO, folder: meetings, actionItems });
  expect(text.match(/\]\(\.\.\/clients%20%281%29\/a%20b\.md\)/g)).toHaveLength(2);
  expect(existsSync(join(briefs, '..', 'clients (1)', 'a b.md'))).toBe(true);
});

test.each([
  ['the same event', { eventId: ev().id, name: 'renamed by me.md' }, false],
  [
    'the same event, its title changed since',
    { eventId: ev().id, name: '2026-11-24 1500 Old title.md' },
    false,
  ],
  [
    'our file, its frontmatter removed',
    { eventId: undefined, name: '2026-11-24 1500 Client Cadence.md' },
    false,
  ],
  ['our file, in other letters', { eventId: undefined, name: '2026-11-24 1500 CLIENT cadence.MD' }, false],
  [
    'another event of the same name and time',
    { eventId: 'x', name: '2026-11-24 1500 Client Cadence.md' },
    true,
  ],
  ['a file of the owner', { eventId: undefined, name: 'ideas.md' }, true],
])('written once per event: %s', (_name, existing, write) => {
  const plan = briefPlan(ev(), [{ name: 'other.md', eventId: 'other' }, existing], ZONE);
  expect(plan.write).toBe(write);
  if (!plan.write) expect(plan.name).toBe(existing.name);
  else expect(plan.name).toMatch(/^2026-11-24 1500 Client Cadence( \(2\))?\.md$/);
  if (existing.eventId === 'x') expect(plan.name).toContain('(2)');
});

test('the id of a brief is read even when the frontmatter is broken', () => {
  expect(readBriefId('---\nbrief_for: "a:b \\"c\\""\nmine: [1\n---\n')).toBe('a:b "c"');
  expect(readBriefId('---\r\nbrief_for: "a"\r\n---\r\n')).toBe('a');
  expect(readBriefId('\uFEFF---\nmy: key\nbrief_for: a\n---\n')).toBe('a');
  expect(readBriefId('brief_for: "a"\n')).toBeUndefined();
  expect(readBriefId('---\nid: a\n---\nbrief_for: "a"\n')).toBeUndefined();
  expect(readBriefId('')).toBeUndefined();
});

let root: string;
let meetings: string;
let briefs: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'anotacai-brief-'));
  meetings = join(root, 'meetings');
  briefs = join(meetings, 'briefs');
  mkdirSync(meetings);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const NAME = '2026-11-24 1500 Client Cadence.md';

test('the brief is written once, and never again after the owner edited, renamed or emptied its frontmatter', async () => {
  const writer = new BriefWriter(meetings);
  const path = join(briefs, NAME);
  expect(await writer.write(ev(), brief(ev(), index()), ZONE)).toEqual({ ok: true, path, changed: true });
  expect(readFileSync(path, 'utf8')).toBe(brief(ev(), index()));
  expect(readdirSync(briefs)).toEqual([NAME]);

  writeFileSync(path, `${readFileSync(path, 'utf8')}mine\n`);
  const edited = readFileSync(path, 'utf8');
  const moved = ev({ title: 'New title' });
  for (const e of [ev(), moved]) {
    expect(await new BriefWriter(meetings).write(e, 'other', ZONE)).toEqual({
      ok: true,
      path,
      changed: false,
    });
  }
  expect(readFileSync(path, 'utf8')).toBe(edited);

  rmSync(path);
  const renamed = join(briefs, 'mine.md');
  writeFileSync(renamed, edited);
  expect(await writer.write(ev(), 'other', ZONE)).toEqual({ ok: true, path: renamed, changed: false });
  rmSync(renamed);
  writeFileSync(path, 'only my own text');
  expect(await writer.write(ev(), 'other', ZONE)).toMatchObject({ ok: true, changed: false });
  expect(readFileSync(path, 'utf8')).toBe('only my own text');
  expect(readdirSync(briefs)).toEqual([NAME]);
});

test('several calls at once write one brief', async () => {
  const writer = new BriefWriter(meetings);
  const results = await Promise.all(
    Array.from({ length: 8 }, () => writer.write(ev(), brief(ev(), index()), ZONE)),
  );
  expect(results.filter((r) => r.ok && r.changed)).toHaveLength(1);
  expect(readdirSync(briefs)).toEqual([NAME]);
});

test('another event of the same name and time gets its own file', async () => {
  const writer = new BriefWriter(meetings);
  for (const id of ['a', 'b']) {
    const e = ev({ id });
    expect(await writer.write(e, brief(e, index()), ZONE)).toMatchObject({ ok: true, changed: true });
  }
  expect(readdirSync(briefs).sort()).toEqual(['2026-11-24 1500 Client Cadence (2).md', NAME]);
});

test('an empty file left by a crash does not stand for a brief', async () => {
  mkdirSync(briefs);
  writeFileSync(join(briefs, NAME), '');
  const result = await new BriefWriter(meetings).write(ev(), brief(ev(), index()), ZONE);
  expect(result).toMatchObject({ ok: true, changed: true });
});

test('a missing meetings folder is reported and not made, the briefs folder is made', async () => {
  rmSync(meetings, { recursive: true });
  expect(await new BriefWriter(meetings).write(ev(), 'x', ZONE)).toMatchObject({
    ok: false,
    code: 'folder-missing',
  });
  expect(existsSync(meetings)).toBe(false);
  mkdirSync(meetings);
  expect(await new BriefWriter(meetings).write(ev(), 'x', ZONE)).toMatchObject({ ok: true });
  expect(basename(briefs)).toBe('briefs');
});

test('a file in place of the briefs folder is reported and left alone', async () => {
  writeFileSync(briefs, 'mine');
  expect(await new BriefWriter(meetings).write(ev(), 'x', ZONE)).toMatchObject({
    ok: false,
    code: 'folder-missing',
  });
  expect(readFileSync(briefs, 'utf8')).toBe('mine');
});

test.skipIf(process.platform === 'win32')(
  'a brief is not written through a link that has its name',
  async () => {
    mkdirSync(briefs);
    const outside = join(root, 'outside.md');
    writeFileSync(outside, 'mine');
    symlinkSync(outside, join(briefs, NAME));
    const result = await new BriefWriter(meetings).write(ev(), brief(ev(), index()), ZONE);
    expect(result).toMatchObject({ ok: true, path: join(briefs, '2026-11-24 1500 Client Cadence (2).md') });
    expect(readFileSync(outside, 'utf8')).toBe('mine');
  },
);

test('a linked briefs folder is refused', async () => {
  const outside = join(root, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, briefs, 'junction'); // an ordinary link on macOS
  const result = await new BriefWriter(meetings).write(ev(), 'x', ZONE);
  expect(result).toMatchObject({ ok: false, code: 'linked-folder', path: briefs });
  expect(readdirSync(outside)).toEqual([]);
  rmSync(briefs);
  symlinkSync(join(root, 'nowhere'), briefs, 'junction');
  expect(await new BriefWriter(meetings).write(ev(), 'x', ZONE)).toMatchObject({ code: 'linked-folder' });
});

test.skipIf(process.platform === 'win32')(
  'a briefs folder that cannot be read or written is reported',
  async () => {
    mkdirSync(briefs);
    for (const mode of [0o500, 0o000]) {
      chmodSync(briefs, mode);
      const result = await new BriefWriter(meetings).write(ev(), 'x', ZONE);
      chmodSync(briefs, 0o700);
      expect(result).toMatchObject({ ok: false, code: 'folder-not-writable' });
    }
    expect(readdirSync(briefs)).toEqual([]);
  },
);

test.skipIf(process.platform === 'win32')(
  'an existing brief that cannot be read stops the write',
  async () => {
    mkdirSync(briefs);
    const other = join(briefs, 'other.md');
    writeFileSync(other, brief(ev(), index()));
    chmodSync(other, 0o000);
    const result = await new BriefWriter(meetings).write(ev(), 'x', ZONE);
    chmodSync(other, 0o600);
    expect(result).toMatchObject({ ok: false, path: other });
    expect(readdirSync(briefs)).toEqual(['other.md']);
  },
);

test('links in a brief written to disk lead to the notes, and briefs are not meetings', async () => {
  const name = '2026-11-10 1500 A (b) [c] #1 100% ação.md';
  const front: MeetingFront = { ...note('a', '10', { series_id: 's1' }) };
  writeFileSync(join(meetings, name), serializeMeeting(front, { 'Action items': '- [ ] Send **it** (Ana)' }));
  const i = await buildIndex(meetings);
  const actionItems = await loadActionItems(relatedMeetings(ev(), i, NOW, WHO));
  const result = await new BriefWriter(meetings).write(
    ev(),
    buildBrief(ev(), i, NOW, { ...WHO, folder: meetings, actionItems }),
    ZONE,
  );
  if (!result.ok) throw new Error(result.warning);
  const text = readFileSync(result.path, 'utf8');
  expect(text).toContain('- Send \\*\\*it\\*\\* (Ana), from [Note a](');
  const target = /\]\(([^)]+)\)/.exec(text)?.[1] ?? '';
  expect(existsSync(normalize(join(briefs, decodeURIComponent(target))))).toBe(true);
  expect(await buildIndex(meetings)).toEqual(i);
});

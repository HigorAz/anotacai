import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  BriefWriter,
  briefPlan,
  buildBrief,
  readBriefId,
  relatedMeetings,
} from '../../../../src/core/claude/brief.ts';
import { renderDigestBlock } from '../../../../src/core/claude/digest.ts';
import { mayCallSummarizer, summarizeMeeting } from '../../../../src/core/claude/summarizer.ts';
import { MeetingFileError } from '../../../../src/core/meetingFile/errors.ts';
import {
  parseMeeting,
  renderTranscript,
  serializeMeeting,
  updateFront,
} from '../../../../src/core/meetingFile/format.ts';
import {
  ATTENDEE_BYTES,
  limitFront,
  MAX_ATTENDEES,
  sameId,
  storedId,
  writtenBytes,
} from '../../../../src/core/meetingFile/frontLimits.ts';
import { findFront, readYaml } from '../../../../src/core/meetingFile/frontmatter.ts';
import { buildIndex, readMeeting } from '../../../../src/core/meetingFile/index.ts';
import { readOwnedSection } from '../../../../src/core/meetingFile/sections.ts';
import { MeetingWriter } from '../../../../src/core/meetingFile/writer.ts';
import type { MeetingFront, Person } from '../../../../src/shared/types.ts';
import { sized } from '../../seeds.ts';
import { event } from '../calendar/make.ts';
import { randomFrom } from '../claude/nasty.ts';
import { hostile } from './frontSupport.ts';
import { EDITED, FRONT } from './samples.ts';

// Seeded tests: full size with ANOTACAI_SEEDS set, fewer (never under 1,000 invites or texts) otherwise.
const LISTS = sized(60, 20);
const FILES = sized(500, 250);

const points = (text = '') => Array.from(text).length;
const yamlOf = (text: string) => {
  const { yamlStart, yamlEnd } = findFront(text);
  return readYaml(text.slice(yamlStart, yamlEnd));
};
const frontBytes = (text: string) => Buffer.byteLength(text.slice(0, findFront(text).bodyStart));
const guests = (count: number): Person[] =>
  Array.from({ length: count }, (_, n) => ({ name: `Ana Souza ${n}`, email: `ana${n}@example.com` }));
const read = (text: string) => parseMeeting(text).front;

/** The file the owner edits, without comments in the list of attendees, which no cut list may replace. */
const OWNED = EDITED.replace(/attendees:\n[\s\S]*?# after the list\n/, 'attendees:\n- name: Ana Souza\n');

test('what fits is written as before, without a total', () => {
  const attendees = guests(MAX_ATTENDEES);
  const text = serializeMeeting({ ...FRONT, attendees }, {});
  expect(read(text)).toEqual({ ...FRONT, attendees });
  expect(text).not.toContain('attendees_total');
  expect(limitFront(FRONT)).toEqual({ front: FRONT, total: undefined });
});

test('at most 500 attendees are written, with the real number', () => {
  expect(MAX_ATTENDEES).toBe(500);
  const text = serializeMeeting({ ...FRONT, attendees: guests(501) }, {});
  expect(read(text).attendees).toEqual(guests(500));
  expect(yamlOf(text).attendees_total).toBe('501');
  expect(text).toMatch(/\nattendees_total: 501\n/); // a number to other programs
  expect(read(text)).toEqual({ ...FRONT, attendees: guests(500) }); // readers ignore it
});

test.each<[string, Person, Person]>([
  [
    'by address, in any letters',
    { name: 'Boss', email: 'mailto:BOSS@Example.com ' },
    { name: 'The boss', email: 'boss@example.com' },
  ],
  ['by name, without an address', { name: 'Boss' }, { name: 'Boss' }],
])('the organizer is among those that are kept: %s', (_name, organizer, entry) => {
  const attendees = [...guests(5000), entry, ...guests(5)];
  const kept = read(serializeMeeting({ ...FRONT, organizer, attendees }, {}));
  expect(kept.organizer).toEqual(organizer);
  expect(kept.attendees).toEqual([...guests(499), entry]);
});

test('an organizer who is not on the list is kept as the organizer', () => {
  const organizer = { name: 'Boss', email: 'boss@example.com' };
  const kept = read(serializeMeeting({ ...FRONT, organizer, attendees: guests(600) }, {}));
  expect(kept).toMatchObject({ organizer, attendees: guests(500) });
});

test('the organizer is kept, within the limit, also when the others fill it', () => {
  const huge = (n: number): Person => ({ name: `${n}${'x'.repeat(190)}`, email: `${'y'.repeat(180)}${n}` });
  const organizer = { name: 'B'.repeat(200), email: 'z'.repeat(200) }; // larger than the others
  const attendees = [...Array.from({ length: 700 }, (_, n) => huge(n)), organizer];
  const { front, total } = limitFront({ ...FRONT, organizer, attendees });
  expect(total).toBe(701);
  expect(front.attendees.at(-1)).toEqual(organizer);
  const size = (p: Person) => 24 + writtenBytes(p.name ?? '') + writtenBytes(p.email ?? '');
  const all = front.attendees.reduce((sum, p) => sum + size(p), 0);
  expect(all).toBeLessThanOrEqual(ATTENDEE_BYTES);
  expect(all).toBeGreaterThan(ATTENDEE_BYTES - size(huge(1)));
});

test('an organizer nobody can know is nobody on the list', () => {
  const attendees = [...guests(550), { email: 'nameless@example.com' }, {}, ...guests(5)];
  for (const organizer of [undefined, {}, { name: '', email: ' ' }]) {
    expect(limitFront({ ...FRONT, organizer, attendees }).front.attendees).toEqual(guests(500));
  }
});

test('texts are cut at the edge of a character', () => {
  const family = '\u{1F469}\u200d\u{1F469}\u200d\u{1F467}'; // 5 code points
  const kept = read(
    serializeMeeting(
      {
        ...FRONT,
        title: `x${family.repeat(200)}`,
        organizer: { name: `x${family.repeat(100)}`, email: 'y'.repeat(300) },
        attendees: [{ name: 'z'.repeat(201), email: 'z'.repeat(200) }],
      },
      {},
    ),
  );
  expect(kept.title).toBe(`x${family.repeat(99)}`);
  expect(kept.organizer).toEqual({ name: `x${family.repeat(39)}`, email: 'y'.repeat(200) });
  expect(kept.attendees).toEqual([{ name: 'z'.repeat(200), email: 'z'.repeat(200) }]);
  const one = read(serializeMeeting({ ...FRONT, title: `${'\u{1F469}\u200d'.repeat(5000)}` }, {})).title;
  expect(points(one)).toBeGreaterThan(470);
  expect(points(one)).toBeLessThanOrEqual(500);
});

test("a video's link that is too long is left out, and its app is cut", () => {
  const url = (n: number) => `https://example.com/${'x'.repeat(n - 20)}`;
  expect(read(serializeMeeting({ ...FRONT, link: url(1500) }, {})).link).toBe(url(1500));
  expect(read(serializeMeeting({ ...FRONT, link: url(1501) }, {})).link).toBeUndefined();
  expect(read(serializeMeeting({ ...FRONT, app: 'a'.repeat(300) }, {})).app).toBe('a'.repeat(100));
});

test('a join link that is too long is left out, not cut', () => {
  const url = (n: number) => `https://example.com/${'x'.repeat(n - 20)}`;
  expect(read(serializeMeeting({ ...FRONT, join_url: url(1500) }, {})).join_url).toBe(url(1500));
  expect(read(serializeMeeting({ ...FRONT, join_url: url(1501) }, {})).join_url).toBeUndefined();
});

test('a long id is stored as a short one that is its own', () => {
  const long = (end: string) => `${'x'.repeat(5000)}${end}`;
  expect(storedId('x'.repeat(400))).toBe('x'.repeat(400));
  expect(storedId(long('a'))).not.toBe(storedId(long('b')));
  for (const id of [long('a'), '\ud800'.repeat(401), '\u{1F469}'.repeat(401)]) {
    expect(points(storedId(id))).toBeLessThanOrEqual(400);
    expect(storedId(id).isWellFormed()).toBe(true);
    expect(storedId(storedId(id))).toBe(storedId(id));
    const front = { ...FRONT, id, calendar_event_id: id, series_id: id };
    expect(read(serializeMeeting(front, {}))).toMatchObject({
      id: storedId(id),
      calendar_event_id: storedId(id),
      series_id: storedId(id),
    });
  }
});

test('a time with endless digits keeps its instant', () => {
  const start = `2026-11-24T15:00:00.${'1'.repeat(70_000)}-03:00`;
  expect(read(serializeMeeting({ ...FRONT, start, end: start, recording_start: start }, {}))).toMatchObject({
    start: '2026-11-24T15:00:00-03:00',
    end: '2026-11-24T15:00:00-03:00',
    recording_start: '2026-11-24T15:00:00-03:00',
  });
});

test('speakers and languages have limits too', () => {
  const kept = read(
    serializeMeeting(
      {
        ...FRONT,
        speakers: Array.from({ length: 5000 }, (_, n) => `Speaker ${n} ${'\0'.repeat(300)}`),
        languages: Array.from({ length: 5000 }, (_, n) => `l${n}${'\0'.repeat(300)}`),
      },
      {},
    ),
  );
  expect(kept.speakers.length).toBeGreaterThan(3);
  expect(points(kept.speakers[0])).toBe(200);
  expect(kept.languages).toHaveLength(20);
  expect(points(kept.languages[0])).toBe(20);
  const many = Array.from({ length: 60 }, (_, n) => `Ana Souza ${n}`);
  expect(read(serializeMeeting({ ...FRONT, speakers: many }, {})).speakers).toEqual(many);
});

/** The longest front of every kind of character. */
test.each([
  'x',
  '\x01',
  '\0',
  '\x1b',
  '"',
  "'",
  '\\',
  '\u{10FFFF}',
  '\u2028',
  '\ufeff',
  '\u0301',
  '\u{1F469}\u200d',
  '\ud800',
])('the worst case stays under 64 KB with room for the owner: %j', (c) => {
  const huge = c.repeat(2000);
  const id = (end: string) => `${huge}${end}`;
  const front: MeetingFront = {
    ...FRONT,
    id: id('a'),
    title: huge,
    organizer: { name: huge, email: huge },
    attendees: Array.from({ length: 2000 }, () => ({ name: huge, email: huge })),
    join_url: c.repeat(1500),
    languages: Array.from({ length: 2000 }, () => huge),
    speakers: Array.from({ length: 2000 }, () => huge),
    calendar_event_id: id('b'),
    series_id: id('c'),
  };
  const text = serializeMeeting(front, {});
  expect(frontBytes(text)).toBeLessThan(57 * 1024);
  const kept = read(text);
  expect(kept.attendees.length).toBeGreaterThan(15);
  expect(yamlOf(text).attendees_total).toBe('2000');
  expect(kept).toEqual(read(serializeMeeting(kept, {})));
  const after = updateFront(text, { ...front, summary: 'done', end: '2026-11-24T16:00:00Z' });
  expect(read(after)).toMatchObject({
    summary: 'done',
    end: '2026-11-24T16:00:00Z',
    attendees: kept.attendees,
  });
});

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'anotacai-limits-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const phrases = [{ channel: 'me' as const, start: 1, end: 2, text: 'oi' }];

test('20,000 hostile attendees: the file is made, reads back, and takes a transcript later', async () => {
  const random = randomFrom(20_000);
  const attendees = Array.from({ length: 20_000 }, () => ({
    name: hostile(random, 12),
    email: random() < 0.5 ? hostile(random, 8) : `${hostile(random, 2)}@example.com`,
  }));
  const organizer = attendees[15_000] as Person;
  const front: MeetingFront = { ...FRONT, title: hostile(random, 40), organizer, attendees };
  const writer = new MeetingWriter(folder);
  const made = await writer.create(front, { 'My notes': 'mine' });
  if (!made.ok) throw new Error(`${made.code}: ${made.warning}`);
  const text = readFileSync(made.path, 'utf8');
  const kept = read(text);
  const given = limitFront(front).front; // empty texts are not written
  const full = (p: Person): Person => ({
    ...(p.name ? { name: p.name } : {}),
    ...(p.email ? { email: p.email } : {}),
  });
  expect(kept).toEqual({
    ...given,
    organizer: full(given.organizer ?? {}),
    attendees: given.attendees.map(full),
  });
  expect(kept.attendees.length).toBeGreaterThan(100);
  expect(kept.attendees.length).toBeLessThanOrEqual(500);
  expect(yamlOf(text).attendees_total).toBe('20000');
  expect(kept).toEqual(read(serializeMeeting(kept, {})));
  for (const again of [writer, new MeetingWriter(folder)]) {
    expect(await again.writeTranscript(front.id, phrases, FRONT.start)).toMatchObject({ ok: true });
  }
  expect(readOwnedSection(readFileSync(made.path, 'utf8'), 'Transcript')).toBe(
    renderTranscript(FRONT.start, phrases),
  );
  expect(await writer.update(front.id, { front: { summary: 'done', attendees } })).toMatchObject({
    ok: true,
  });
  expect(read(readFileSync(made.path, 'utf8'))).toEqual({
    ...kept,
    recording_start: FRONT.start,
    summary: 'done',
  });
  expect(await buildIndex(folder)).toMatchObject({ meetings: [{ id: front.id }], skipped: [] });
  expect(await readMeeting(made.path)).toMatchObject({ ok: true, meeting: { notes: 'mine' } });
  expect(readdirSync(folder)).toHaveLength(1);
}, 60_000);

test('an update keeps what the owner wrote, and keeps the total true', () => {
  const many = updateFront(OWNED, { attendees: guests(700) });
  expect(read(many).attendees).toEqual(guests(500));
  expect(yamlOf(many)).toMatchObject({ attendees_total: '700', rating: '007' });
  expect(many).toContain('# last comment\n');
  expect(updateFront(many, { attendees: guests(700) })).toBe(many);
  const more = updateFront(many, { attendees: guests(900) });
  expect(more).toBe(many.replace('attendees_total: 700', 'attendees_total: 900'));
  const few = updateFront(more, { attendees: guests(3) });
  expect(read(few).attendees).toEqual(guests(3));
  expect(yamlOf(few).attendees_total).toBe('3');
  expect(updateFront(few, { summary: 'done' })).toContain('attendees_total: 3\n');
  // The kept ones written back are not all there are.
  const same = updateFront(many, { attendees: read(many).attendees, summary: 'done' });
  expect(yamlOf(same)).toMatchObject({ attendees_total: '700', summary: 'done' });
  const quoted = many.replace('attendees_total: 700', 'attendees_total: "700" # mine');
  expect(updateFront(quoted, { attendees: guests(700) })).toBe(quoted);
  expect(updateFront(OWNED, { attendees: guests(3) })).not.toContain('attendees_total');
  const crlf = (s: string) => s.replaceAll('\n', '\r\n');
  expect(updateFront(crlf(OWNED), { attendees: guests(700) })).toContain('\r\nattendees_total: 700\r\n');
});

test.each([
  'attendees_total:',
  'attendees_total: # mine',
  'attendees_total: [1, 2]',
  'attendees_total: &a 5',
  'attendees_total: |\n  5',
])('an owner who changed the total does not stop an update: %s', (line) => {
  const text = OWNED.replace('rating: 007', line);
  const after = updateFront(text, { attendees: guests(700) });
  expect(read(after).attendees).toEqual(guests(500));
  if (line.endsWith('[1, 2]')) expect(after).toContain(line); // not a number, so it is the owner's
});

test('a new list that does not fit leaves the list in the file as it is, the update is not refused', () => {
  const mine = (size: number, text = EDITED) => text.replace('rating: 007', `mine: ${'x'.repeat(size)}`);
  expect(read(updateFront(mine(20_000, OWNED), { attendees: guests(700) })).attendees).toEqual(guests(500));
  const room = [20_000, 40_000, 55_000, 64_000, 64_500];
  for (const size of room) {
    const text = mine(size);
    const after = updateFront(text, { attendees: guests(700), summary: 'done' });
    expect(frontBytes(after)).toBeLessThanOrEqual(64 * 1024);
    expect(read(after).summary).toBe('done');
    expect(yamlOf(after).mine).toHaveLength(size);
    expect(read(after).attendees).toEqual(read(text).attendees);
    for (const c of ['# host', '# between two people', '# after the list']) expect(after).toContain(c);
    const plain = updateFront(mine(size, OWNED), { attendees: guests(700), summary: 'done' });
    expect(read(plain).attendees).toEqual(size < 30_000 ? guests(500) : [{ name: 'Ana Souza' }]);
    expect(read(plain).summary).toBe('done');
    if (size < 64_000) expect(yamlOf(after).attendees_total).toBe('700');
  }
  // A list that is not cut, but for which there is no room.
  const full = mine(64_000);
  const same = updateFront(full, { attendees: [...read(full).attendees, ...guests(40)], summary: 'done' });
  expect(same).toBe(updateFront(full, { summary: 'done' }));
});

/** A file as it was written before there were limits. */
const old = (front: Partial<MeetingFront>, attendees: Person[] = FRONT.attendees): string =>
  serializeMeeting({ ...FRONT, attendees: [{ name: 'PEOPLE' }] }, { Summary: 's', 'My notes': 'mine' })
    .replace('  - {name: PEOPLE}\n', () =>
      attendees.map((p) => `  - {name: "${p.name}", email: "${p.email ?? ''}"}\n`).join(''),
    )
    .replace(/^(id|title|calendar_event_id|series_id): .*$/gm, (line, key: keyof MeetingFront) =>
      front[key] === undefined ? line : `${key}: ${JSON.stringify(front[key])}`,
    );

test('an update never leaves fewer attendees than the file has because of the limits', () => {
  const raw = old({}, guests(600));
  expect(read(raw).attendees).toHaveLength(600);
  const after = updateFront(raw, { attendees: guests(650), summary: 'done' });
  expect(read(after)).toMatchObject({ summary: 'done', attendees: guests(600) });
  expect(yamlOf(after).attendees_total).toBe('650');
  // Many that are too large to be many.
  const made = serializeMeeting({ ...FRONT, attendees: guests(300) }, {});
  const huge = Array.from({ length: 900 }, (_, n) => ({
    name: `${n}${'\x01'.repeat(199)}`,
    email: `${n}${'\x01'.repeat(199)}`,
  }));
  expect(read(updateFront(made, { attendees: huge })).attendees).toEqual(guests(300));
  // Fewer people were invited: that is not the limits.
  expect(read(updateFront(raw, { attendees: guests(3) })).attendees).toEqual(guests(3));
});

test('the limits never drop somebody the file has, nor what the owner wrote about them', () => {
  const file = serializeMeeting({ ...FRONT, attendees: guests(3) }, {}).replace(
    /^( {2}- \{name: Ana Souza 2,.*)\}$/m,
    '$1, role: boss} # important',
  );
  expect(yamlOf(file).attendees).toContainEqual(expect.objectContaining({ role: 'boss' }));
  // Still invited, but not among the first 500.
  const late = updateFront(file, {
    attendees: [...guests(2), ...guests(700).slice(10), guests(3)[2] as Person],
  });
  expect(late).toContain('role: boss} # important');
  expect(read(late).attendees).toEqual([...guests(2), ...guests(700).slice(10, 507), guests(3)[2]]);
  expect(yamlOf(late).attendees_total).toBe('693');
  // No longer invited, with a comment of the owner, and the new list is cut.
  const gone = updateFront(file, { attendees: [...guests(2), ...guests(700).slice(10)], summary: 'done' });
  expect(gone).toContain('# important');
  expect(read(gone)).toMatchObject({ summary: 'done', attendees: guests(3) });
  // The same comment twice, of which one would go.
  const twice = serializeMeeting({ ...FRONT, attendees: guests(3) }, {}).replace(
    /^( {2}- \{name: Ana Souza [12],.*)$/gm,
    '$1 # vip',
  );
  expect(twice.match(/# vip$/gm)).toHaveLength(2);
  expect(
    updateFront(twice, { attendees: [...guests(2), ...guests(700).slice(10)] }).match(/# vip$/gm),
  ).toHaveLength(2);
  // Without a comment, what the owner added to them stays too.
  const keyed = file.replace(' # important', '');
  const kept = updateFront(keyed, {
    attendees: [...guests(2), ...guests(700).slice(10), guests(3)[2] as Person],
  });
  expect(kept).toContain('role: boss}\n');
  expect(read(kept).attendees).toHaveLength(500);
  // Somebody else of the same name is not them.
  const twin = { name: 'Ana Souza 2', email: 'other@example.com' };
  const twins = [...guests(2), twin, ...guests(700).slice(10), guests(3)[2] as Person];
  const both = updateFront(keyed, { attendees: twins });
  expect(both).toContain('email: ana2@example.com, role: boss}\n');
  expect(read(both).attendees).toContainEqual(twin);
  // Without any of that the list is written.
  const plain = serializeMeeting({ ...FRONT, attendees: guests(3) }, {});
  expect(read(updateFront(plain, { attendees: guests(700) })).attendees).toEqual(guests(500));
});

test('one person many times is one entry of the file, the others are new', () => {
  const file = serializeMeeting({ ...FRONT, attendees: guests(3) }, {});
  const one = guests(1)[0] as Person;
  for (const many of [
    Array.from({ length: 20_000 }, () => one),
    Array.from({ length: 20_000 }, () => ({ ...one })),
  ]) {
    const after = updateFront(file, { attendees: [...guests(3), ...many] });
    expect(read(after).attendees).toHaveLength(500);
    expect(read(after).attendees.slice(0, 3)).toEqual(guests(3));
    expect(read(serializeMeeting({ ...FRONT, attendees: many }, {})).attendees).toHaveLength(500);
  }
  // Two entries of one name in the file, and both people are still invited.
  const twins = [{ name: 'Ana' }, { name: 'Ana', email: 'a@example.com' }];
  const two = serializeMeeting({ ...FRONT, attendees: twins }, {});
  const more = updateFront(two, { attendees: [...guests(700), ...twins] });
  expect(read(more).attendees.slice(-2)).toEqual(twins);
});

test(`the same long list again changes nothing (${LISTS} seeded lists)`, () => {
  const random = randomFrom(200);
  for (let n = 0; n < LISTS; n++) {
    const attendees = Array.from({ length: Math.floor(random() * 900) }, () => ({
      name: hostile(random, random() < 0.1 ? 60 : 4),
      email: random() < 0.3 ? undefined : hostile(random, random() < 0.1 ? 60 : 4),
    })).map(({ name, email }) => ({ name: name || 'x', ...(email ? { email } : {}) }));
    const once = updateFront(OWNED, { attendees });
    expect(updateFront(once, { attendees }), String(n)).toBe(once);
  }
}, 60_000);

/** A file of before with odd entries, and the people in them. */
const LONG_NAME = 'n'.repeat(260);
const LONG_MAIL = `${'m'.repeat(230)}@example.com`;
const ODD: [string, Person][] = [
  [`  - {name: ${LONG_NAME}, email: long@example.com}\n`, { name: LONG_NAME, email: 'long@example.com' }],
  [`  - {name: Mail, email: ${LONG_MAIL}}  # mail\n`, { name: 'Mail', email: LONG_MAIL }],
  [
    '  # about Role\n  - name: "Role"   # boss\n    email: role@example.com\n    role: \'Sponsor\'\n',
    { name: 'Role', email: 'role@example.com' },
  ],
  ['  - {email:  only@example.com,  x: [1,  2]}\n', { email: 'only@example.com' }],
  ["  - 'Only Name'\n", { name: 'Only Name' }],
  [
    `  - email: both@example.com\n    name: ${LONG_NAME}x\n`,
    { name: `${LONG_NAME}x`, email: 'both@example.com' },
  ],
];
const odd = (list: [string, Person][]): string =>
  serializeMeeting({ ...FRONT, attendees: [{ name: 'PEOPLE' }] }, { Summary: 's' }).replace(
    '  - {name: PEOPLE}\n',
    () => list.map(([text]) => text).join(''),
  );

test('the entry of somebody who is still invited stays byte for byte, whatever its length', () => {
  const people = ODD.map(([, person]) => person);
  const file = odd(ODD);
  expect(read(file).attendees).toEqual(people);
  const eol = (s: string, crlf: boolean) => (crlf ? s.replaceAll('\n', '\r\n') : s);
  for (const crlf of [false, true]) {
    const text = eol(file, crlf);
    const added = updateFront(text, { attendees: [...people, { name: 'New', email: 'new@example.com' }] });
    const last = eol(ODD.at(-1)?.[0] ?? '', crlf);
    expect(added).toBe(
      text.replace(last, () => `${last}  - {name: New, email: new@example.com}${crlf ? '\r' : ''}\n`),
    );
    for (const [gone, [entry]] of ODD.entries()) {
      const left = updateFront(text, { attendees: people.filter((_, i) => i !== gone), summary: 'done' });
      expect(left).toBe(text.replace(eol(entry, crlf), '').replace('summary: pending', 'summary: done'));
    }
    const around = updateFront(text, {
      attendees: [...guests(2), ...people.toReversed(), ...guests(700).slice(2)],
    });
    for (const [entry] of ODD) expect(around).toContain(eol(entry, crlf));
    expect(read(around).attendees).toEqual([
      ...guests(2),
      ...people.toReversed(),
      ...guests(700).slice(2, 494),
    ]);
    expect(yamlOf(around).attendees_total).toBe('706');
  }
});

test('what really changed about somebody is written, cut where it is new', () => {
  const file = odd(ODD);
  const people = ODD.map(([, person]) => person);
  const change = (i: number, person: Person) => {
    const after = updateFront(file, { attendees: people.map((p, n) => (n === i ? person : p)) });
    for (const [n, [entry]] of ODD.entries()) if (n !== i) expect(after).toContain(entry);
    return read(after).attendees[i];
  };
  expect(change(0, { name: 'z'.repeat(300), email: 'long@example.com' })).toEqual({
    name: 'z'.repeat(200),
    email: 'long@example.com',
  });
  // Only the name is new: the long address stays whole.
  expect(change(1, { name: 'Mail 2', email: LONG_MAIL })).toEqual({ name: 'Mail 2', email: LONG_MAIL });
  // Other letters make no other address, and half of one would be another.
  const same = updateFront(file, {
    attendees: people.map((p, n) => (n === 1 ? { ...p, email: LONG_MAIL.toUpperCase() } : p)),
  });
  expect(same).toBe(file);
  expect(change(5, { name: `${LONG_NAME}x`, email: 'BOTH@example.com' })).toEqual({
    name: `${LONG_NAME}x`,
    email: 'BOTH@example.com',
  });
});

test('a long name that the file knows without an address stays whole when one comes', () => {
  const file = odd([[`  - ${LONG_NAME}\n`, { name: LONG_NAME }]]);
  const after = updateFront(file, { attendees: [{ name: LONG_NAME, email: 'new@example.com' }] });
  expect(read(after).attendees).toEqual([{ name: LONG_NAME, email: 'new@example.com' }]);
});

test('new people are looked for among the first 500 of a list, and the organizer of the file everywhere', () => {
  const huge = Array.from({ length: 500 }, (_, n) => ({
    name: `${n}${'\x01'.repeat(150)}`,
    email: `${n}${'\x01'.repeat(150)}`,
  }));
  const file = serializeMeeting(
    { ...FRONT, organizer: { name: 'Boss', email: 'boss@example.com' }, attendees: guests(2) },
    {},
  );
  const boss = { name: 'Boss', email: 'boss@example.com' };
  const after = read(updateFront(file, { attendees: [...huge, ...guests(300), boss] })).attendees;
  expect(after.slice(-3)).toEqual([...guests(2), boss]);
  expect(after.length).toBeGreaterThan(20);
  expect(after.slice(0, -3).every((p) => p.name?.includes('\x01'))).toBe(true);
});

test('people in the file are kept however many there are, new ones only as far as they fit', () => {
  const raw = old({}, guests(600));
  const more = updateFront(raw, { attendees: [...guests(600), ...guests(700).slice(650)] });
  expect(yamlOf(more).attendees_total).toBe('650');
  expect(more.replace('attendees_total: 650\n', '')).toBe(raw);
  const fewer = updateFront(raw, { attendees: guests(590) });
  expect(read(fewer).attendees).toEqual(guests(590));
  // A person who is not among the first of a cut list, but in the file.
  const file = serializeMeeting({ ...FRONT, attendees: guests(3) }, {});
  const late = [...guests(700).slice(3), ...guests(3)];
  const after = updateFront(file, { attendees: late });
  expect(read(after).attendees).toEqual([...guests(500).slice(3), ...guests(3)]);
});

test('the organizer in the file is not cut either', () => {
  const organizer = { name: LONG_NAME, email: LONG_MAIL };
  const file = serializeMeeting({ ...FRONT, organizer: { name: 'HOST' } }, {}).replace(
    'organizer: {name: HOST}',
    `organizer: {name: ${LONG_NAME}, email: ${LONG_MAIL}} # host`,
  );
  expect(read(file).organizer).toEqual(organizer);
  expect(updateFront(file, { organizer, summary: 'done' })).toBe(
    file.replace('summary: pending', 'summary: done'),
  );
  const after = updateFront(file, { organizer: { name: 'New', email: LONG_MAIL } });
  expect(read(after).organizer).toEqual({ name: 'New', email: LONG_MAIL });
});

test(`entries of people who stay are kept byte for byte (${FILES} seeded files)`, () => {
  const random = randomFrom(5000);
  let kept = 0;
  for (let n = 0; n < FILES; n++) {
    const list = ODD.filter(() => random() < 0.7).sort(() => random() - 0.5);
    if (list.length === 0) continue;
    const text = odd(list);
    const stay = list.filter(() => random() < 0.8);
    const fresh = guests(Math.floor(random() * 4));
    const people = [...stay.map(([, person]) => person), ...fresh];
    if (random() < 0.3) people.sort(() => random() - 0.5);
    if (people.length === 0) continue;
    const after = updateFront(text, { attendees: people, summary: 'done' });
    for (const [entry] of stay) expect(after, text).toContain(entry);
    expect(read(after), text).toMatchObject({ attendees: people, summary: 'done' });
    kept += stay.length;
  }
  expect(kept).toBeGreaterThan(FILES * 2);
});

test('a total that only refers to another value cannot be changed with it', () => {
  const text = OWNED.replace(/^title: .*$/m, 'title: &t Old').replace('rating: 007', 'attendees_total: *t');
  expect(yamlOf(text).attendees_total).toBe('Old');
  const refused = (() => {
    try {
      updateFront(text, { title: 'New' });
    } catch (e) {
      return (e as MeetingFileError).code;
    }
    return 'no error';
  })();
  expect(refused).toBe('update-refused');
});

test('values that are put back unchanged change nothing, however long they are', () => {
  const front = {
    id: 'a'.repeat(5000),
    title: 't'.repeat(600),
    calendar_event_id: 'c'.repeat(450),
    series_id: 's'.repeat(450),
  };
  for (const text of [old(front, guests(600)), old(front, guests(600)).replaceAll('\n', '\r\n')]) {
    const whole = read(text);
    expect(whole).toMatchObject({ ...front, attendees: guests(600) });
    expect(updateFront(text, whole)).toBe(text);
    expect(updateFront(text, { ...whole, summary: 'done' })).toBe(
      text.replace('summary: pending', 'summary: done'),
    );
    // What the calendar gives now, in the form the limits give it.
    expect(updateFront(text, { id: storedId(front.id), series_id: storedId(front.series_id) })).toBe(text);
    expect(read(updateFront(text, { title: 'u'.repeat(600) })).title).toBe('u'.repeat(500));
  }
});

test.each(['!!int', '!!str', '!x'])('a total that cannot be written as a number is left alone: %s', (tag) => {
  const text = OWNED.replace('rating: 007', `attendees_total: ${tag}`);
  const after = updateFront(text, { attendees: guests(700), summary: 'done' });
  expect(read(after)).toMatchObject({ summary: 'done', attendees: guests(500) });
  expect(after).toContain(`\nattendees_total: ${tag}\n`);
});

test('a total with a comment of the owner inside it is left alone', () => {
  const text = OWNED.replace('rating: 007', 'attendees_total: | # mine\n  5');
  const after = updateFront(text, { attendees: guests(700), summary: 'done' });
  expect(read(after)).toMatchObject({ summary: 'done', attendees: guests(500) });
  expect(after).toContain('\nattendees_total: | # mine\n  5\n');
});

test('a cut list comes with its total, or not at all', () => {
  const base = (size: number) => OWNED.replace('rating: 007', `mine: ${'x'.repeat(size)}`);
  const free = 64 * 1024 - frontBytes(base(1)) + 1;
  const list = { attendees: guests(700) };
  const needs = frontBytes(updateFront(base(1), list)) - frontBytes(base(1));
  for (const left of [needs, needs - 1, needs - 10, needs - 21, needs - 30]) {
    const after = updateFront(base(free - left), list);
    expect(read(after).attendees, String(left)).toHaveLength(left >= needs ? 500 : 1);
    expect(yamlOf(after).attendees_total, String(left)).toBe('700');
  }
  // No room for the total either: the list stays, and the rest of the update is written.
  const tight = updateFront(base(free - 5), { ...list, summary: 'done' });
  expect(tight).toBe(updateFront(base(free - 5), { summary: 'done' }));
});

test.each<[string, string]>([
  ['an ordinary id', 'uid-1:2026-11-24T18:00:00Z'],
  ['a long id', 'a'.repeat(401)],
  ['a very long id', `${'\u{1F469}'.repeat(3000)}x`],
])(
  'a file with its id written whole is found everywhere, and not rewritten for it: %s',
  async (_name, id) => {
    const path = join(folder, 'a.md');
    const series = `${'s'.repeat(500)}${id}`;
    const text = old({ id, calendar_event_id: id, series_id: series });
    writeFileSync(path, text);
    for (const given of [id, storedId(id)]) {
      const writer = new MeetingWriter(folder);
      expect(await writer.create({ ...FRONT, id: given })).toMatchObject({
        ok: false,
        code: 'already-exists',
        path,
      });
      expect(await writer.update(given, { front: { summary: 'pending' } })).toEqual({
        ok: true,
        path,
        changed: false,
      });
      expect(readFileSync(path, 'utf8')).toBe(text);
      expect(await writer.writeTranscript(given, phrases, FRONT.start)).toMatchObject({ ok: true, path });
      expect(await writer.update(given, { front: { summary: 'done' } })).toMatchObject({ ok: true, path });
      expect(read(readFileSync(path, 'utf8')).id).toBe(id);
      writeFileSync(path, text);
    }
    expect(readdirSync(folder)).toEqual(['a.md']);

    // The brief: its own event is not linked, another event of the series is.
    const index = await buildIndex(folder);
    expect(index.meetings.map((m) => storedId(m.id))).toEqual([storedId(id)]);
    const now = new Date('2026-12-01T10:00:00Z');
    const at = (over: object) =>
      relatedMeetings(
        event('A', '2026-12-01T15:00:00Z', '2026-12-01T16:00:00Z', {
          id: 'other',
          seriesId: series,
          ...over,
        }),
        index,
        now,
        { owner: new Set(['me@example.com']), zone: 'UTC' },
      ).map((r) => r.why);
    expect(at({})).toEqual(['series']);
    expect(at({ seriesId: storedId(series) })).toEqual(['series']);
    expect(at({ seriesId: `${series}x` })).toEqual([]);
    for (const own of [id, storedId(id)]) expect(at({ id: own })).toEqual([]);
    writeFileSync(path, old({ id: 'x', calendar_event_id: id, series_id: series }));
    const again = await buildIndex(folder);
    expect(
      relatedMeetings(
        event('A', '2026-12-01T15:00:00Z', '2026-12-01T16:00:00Z', { id, seriesId: series }),
        again,
        now,
        { owner: new Set(['me@example.com']), zone: 'UTC' },
      ),
    ).toEqual([]);
  },
);

test('a brief that has its event written whole is the brief of that event', () => {
  const id = `${'a'.repeat(500)}:2026-11-24T18:00:00Z`;
  const e = event('A', '2026-11-24T15:00:00Z', '2026-11-24T16:00:00Z', { id });
  for (const eventId of [id, storedId(id)]) {
    expect(briefPlan(e, [{ name: 'mine.md', eventId }], 'UTC')).toEqual({ write: false, name: 'mine.md' });
    expect(briefPlan({ ...e, id: storedId(id) }, [{ name: 'mine.md', eventId }], 'UTC').write).toBe(false);
  }
  expect(briefPlan(e, [{ name: 'mine.md', eventId: `${id}x` }], 'UTC').write).toBe(true);
});

test('one meeting in two files, its id whole in one and short in the other, is a duplicate', async () => {
  const id = 'a'.repeat(401);
  const paths = ['a.md', 'b.md'].map((name) => join(folder, name));
  writeFileSync(paths[0] ?? '', old({ id }));
  writeFileSync(paths[1] ?? '', old({ id: storedId(id) }));
  const index = await buildIndex(folder);
  expect(index.meetings).toEqual([]);
  expect(index.skipped.map((s) => s.path)).toEqual(paths);
  expect(await new MeetingWriter(folder).update(id, { front: { summary: 'done' } })).toMatchObject({
    ok: false,
    code: 'duplicate-id',
  });
});

test('a broken file with its id written whole is still named', async () => {
  const id = 'a'.repeat(401);
  const path = join(folder, 'a.md');
  writeFileSync(path, old({ id }).replace('source: calendar', 'source: [calendar'));
  for (const given of [id, storedId(id)]) {
    const result = await new MeetingWriter(folder).writeTranscript(given, phrases, FRONT.start);
    expect(result).toMatchObject({ ok: false, code: 'broken-frontmatter', path });
  }
});

test('the digest knows a meeting by both forms of its id', () => {
  const id = 'a'.repeat(401);
  const meeting = { ...FRONT, id, path: join(folder, 'a.md') };
  const at = { zone: 'America/Sao_Paulo', folder };
  const item = (meetingId: string) => ({ text: 'Send it', done: false, meetingId });
  for (const [a, b] of [
    [id, storedId(id)],
    [storedId(id), id],
  ] as const) {
    expect(renderDigestBlock('2026-11-24', [{ ...meeting, id: a }], [item(b)], at)).toContain(
      '- open: Send it',
    );
  }
});

test('a permission to summarize is for exactly one id', async () => {
  const ask = async (permit: string, front: string) => {
    const permission = mayCallSummarizer({
      setting: 'ask',
      decision: 'allow',
      clicked: true,
      meetingId: permit,
      now: 0,
    });
    if (!permission) throw new Error('no permission');
    const input = { front: { ...FRONT, id: front } } as Parameters<typeof summarizeMeeting>[0]['input'];
    const backend = { summarize: () => Promise.reject(new Error('reached')) } as never;
    return summarizeMeeting({
      input,
      backend,
      permission,
      signal: new AbortController().signal,
      now: () => 0,
    }).then(
      () => 'done',
      (e: unknown) => (e as { code?: string }).code ?? String(e),
    );
  };
  for (const [a, b] of ID_PAIRS.filter(([first]) => first !== '')) {
    expect(await ask(a, b), JSON.stringify([a, b])).toBe('not-allowed');
    expect(await ask(b, a), JSON.stringify([b, a])).toBe('not-allowed');
    for (const id of [a, b]) expect(await ask(id, id), JSON.stringify(id)).not.toBe('not-allowed');
  }
});

const LONG_ID = 'a'.repeat(401);
/** Two ids that are not the same string, and whether they are of one meeting. */
const ID_PAIRS: [string, string, boolean][] = [
  ['a:1', 'a:2', false],
  ['a\ud800:1', 'a\ud801:1', false],
  ['a\ud800:1', 'a\ufffd:1', false],
  ['a\ud801:1', 'a\ufffd:1', false],
  ['a\ud800:1', 'a:1', false],
  [`${LONG_ID}\ud800`, `${LONG_ID}\ud801`, false],
  [`${LONG_ID}\ud800`, `${LONG_ID}\ufffd`, false],
  [LONG_ID, `${LONG_ID}x`, false],
  [LONG_ID, storedId(LONG_ID), true],
  [`${LONG_ID}x`, storedId(LONG_ID), false],
  ['a\ud800:1', storedId('a\ud800:1'), false],
  [storedId('a\ud800:1'), storedId('a\ud801:1'), false],
  [storedId('a\ud800:1'), 'a\ufffd:1', false],
  ['', 'a:1', false],
];

test.each(ID_PAIRS)('ids that are and are not of one meeting: %j and %j', (a, b, same) => {
  expect(a).not.toBe(b);
  expect([sameId(a, b), sameId(b, a)]).toEqual([same, same]);
  for (const id of [a, b]) {
    expect(sameId(id, id)).toBe(true);
    expect(storedId(id).isWellFormed()).toBe(true);
    expect(storedId(storedId(id))).toBe(storedId(id));
    expect([sameId(id, undefined), sameId(undefined, id)]).toEqual([false, false]);
  }
  expect(sameId(undefined, undefined)).toBe(false);
});

test('a meeting whose id has half characters is found again, and only by its own id', async () => {
  const writer = new MeetingWriter(folder);
  const [a, b, c] = ['a\ud800:1', 'a\ud801:1', 'a\ufffd:1'] as const;
  for (const id of [a, b, c]) {
    expect(await writer.create({ ...FRONT, id, title: JSON.stringify(id), series_id: id })).toMatchObject({
      ok: true,
    });
    expect(await writer.create({ ...FRONT, id })).toMatchObject({ ok: false, code: 'already-exists' });
  }
  for (const id of [a, b, c]) {
    const result = await new MeetingWriter(folder).update(id, { sections: { Summary: JSON.stringify(id) } });
    if (!result.ok) throw new Error(result.warning);
    const text = readFileSync(result.path, 'utf8');
    expect(read(text).id).toBe(storedId(id));
    expect(readOwnedSection(text, 'Summary')).toBe(JSON.stringify(id));
    expect(updateFront(text, { id, series_id: id })).toBe(text);
    expect(updateFront(text, { series_id: 'other' })).not.toBe(text);
  }
  const index = await buildIndex(folder);
  expect(index.skipped).toEqual([]);
  expect(index.meetings).toHaveLength(3);
  const related = (id: string, seriesId: string) =>
    relatedMeetings(
      event('A', '2026-12-01T15:00:00Z', '2026-12-01T16:00:00Z', { id, seriesId }),
      index,
      new Date('2026-12-01T10:00:00Z'),
      { owner: new Set(['me@example.com']), zone: 'UTC' },
    ).map((r) => r.meeting.title);
  expect(related('other', a)).toEqual([JSON.stringify(a)]);
  expect(related(a, a)).toEqual([]);
  expect(related(b, a)).toEqual([JSON.stringify(a)]);
  const e = event('A', '2026-12-01T15:00:00Z', '2026-12-01T16:00:00Z', { id: a });
  const options = { owner: new Set(['me@example.com']), zone: 'UTC', folder, actionItems: new Map() };
  const eventId = readBriefId(buildBrief(e, index, new Date('2026-12-01T10:00:00Z'), options));
  expect(briefPlan(e, [{ name: 'mine.md', eventId }], 'UTC').write).toBe(false);
  for (const id of [b, c])
    expect(briefPlan({ ...e, id }, [{ name: 'mine.md', eventId }], 'UTC').write).toBe(true);
});

test('a file that the owner made too long is left alone, and the error says so in plain words', async () => {
  const path = join(folder, 'a.md');
  const text = EDITED.replace('rating: 007', `mine: ${'x'.repeat(70_000)}`);
  writeFileSync(path, text);
  const words = /longer than 64 KB.*nothing is written/;
  for (const change of [{ front: { summary: 'done' as const } }, { sections: { Summary: 'x' } }]) {
    const result = await new MeetingWriter(folder).update(FRONT.id, change);
    expect(result).toMatchObject({ ok: false, code: 'frontmatter-too-long', path });
    expect(result.ok || result.warning).toMatch(words);
  }
  expect(readFileSync(path, 'utf8')).toBe(text);
  const thrown = (() => {
    try {
      updateFront(text, { summary: 'done' });
    } catch (e) {
      return e;
    }
  })();
  expect(thrown).toBeInstanceOf(MeetingFileError);
  expect((thrown as MeetingFileError).message).toMatch(words);
});

test('briefs know meetings and their own files by long ids too', async () => {
  const uid = `${'x'.repeat(5000)}:2026-11-24T18:00:00Z`;
  const e = event('A', '2026-11-24T15:00:00Z', '2026-11-24T16:00:00Z', {
    id: uid,
    seriesId: 's'.repeat(5000),
  });
  const front = { ...FRONT, start: '2026-11-20T15:00:00Z', series_id: 's'.repeat(5000) };
  const writer = new MeetingWriter(folder);
  await writer.create({ ...front, id: uid });
  await writer.create({ ...front, id: 'b', calendar_event_id: uid });
  await writer.create({ ...front, id: 'c', calendar_event_id: 'other' });
  expect(await writer.update(uid, { sections: { Summary: 'x' } })).toMatchObject({ ok: true, changed: true });
  expect(await new MeetingWriter(folder).writeTranscript(uid, phrases, FRONT.start)).toMatchObject({
    ok: true,
  });
  expect(await writer.create({ ...front, id: uid })).toMatchObject({ ok: false, code: 'already-exists' });
  const index = await buildIndex(folder);
  const options = { owner: new Set(['me@example.com']), zone: 'UTC', folder, actionItems: new Map() };
  expect(
    relatedMeetings(e, index, new Date('2026-11-24T14:00:00Z'), options).map((r) => [r.meeting.id, r.why]),
  ).toEqual([['c', 'series']]);
  const huge = { ...e, id: `${'\0'.repeat(100_000)}x` };
  for (const ev of [e, huge]) {
    const text = buildBrief(ev, index, new Date('2026-11-24T14:00:00Z'), options);
    expect(text.length).toBeLessThan(5000);
    const id = readBriefId(text);
    expect(id).toBe(storedId(ev.id));
    expect(briefPlan(ev, [{ name: 'x.md', eventId: id }], 'UTC')).toEqual({ write: false, name: 'x.md' });
    const briefs = new BriefWriter(folder);
    expect(await briefs.write(ev, text, 'UTC')).toMatchObject({ ok: true, changed: true });
    expect(await briefs.write(ev, text, 'UTC')).toMatchObject({ ok: true, changed: false });
  }
});

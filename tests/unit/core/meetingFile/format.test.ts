import { expect, test } from 'vitest';
import { MeetingFileError } from '../../../../src/core/meetingFile/errors.ts';
import {
  parseMeeting,
  renderTranscript,
  serializeMeeting,
  updateFront,
} from '../../../../src/core/meetingFile/format.ts';
import { readOwnedSection, replaceOwnedSection } from '../../../../src/core/meetingFile/sections.ts';
import { markEchoedPhrases } from '../../../../src/core/transcript/merge.ts';
import type { MeetingFront, Phrase } from '../../../../src/shared/types.ts';
import { EDITED, FRONT } from './samples.ts';

const crlf = (s: string) => s.replace(/\n/g, '\r\n');
const code = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    if (e instanceof MeetingFileError) return e.code;
    throw e;
  }
  return 'no error';
};
/** `after` is `before` with exactly these line changes. */
function expectLines(before: string, after: string, changes: [string, string][]): void {
  let expected = before;
  for (const [a, b] of changes) {
    expect(expected.split(a)).toHaveLength(2);
    expected = expected.replace(a, () => b);
  }
  expect(after).toBe(expected);
}

test('writes the file the design describes', () => {
  const text = serializeMeeting(
    { ...FRONT, attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }] },
    {
      Summary: 'Short.',
      'Action items': '- [ ] Send it',
      'My notes': 'mine',
      Transcript: '[15:00:12] Me: oi',
    },
  );
  expect(text).toBe(`---
id: uid-1:2026-11-24T18:00:00Z
title: Client Cadence
start: 2026-11-24T15:00:00-03:00
end: 2026-11-24T15:31:10-03:00
source: calendar
organizer: {name: Ana Souza, email: ana@example.com}
attendees:
  - {name: Ana Souza, email: ana@example.com}
join_url: https://meet.example.com/abc?x=1#top
platform: teams
languages: [pt, en]
speakers: [Me, Ana Souza, Speaker 3]
summary: pending
calendar_event_id: AAMk=1
series_id: series-1
---

## Summary
<!-- anotacai:summary -->
Short.
<!-- /anotacai:summary -->

## Action items
<!-- anotacai:action-items -->
- [ ] Send it
<!-- /anotacai:action-items -->

## My notes

mine

## Transcript
<!-- anotacai:transcript -->
[15:00:12] Me: oi
<!-- /anotacai:transcript -->
`);
});

test('every section exists even when nothing was given, so it can be filled later', () => {
  const text = serializeMeeting(FRONT, {});
  expect(readOwnedSection(replaceOwnedSection(text, 'Summary', 'x'), 'Summary')).toBe('x');
  expect([...text.matchAll(/^## .*/gm)].map((m) => m[0])).toEqual([
    '## Summary',
    '## Action items',
    '## My notes',
    '## Transcript',
  ]);
});

test.each([
  ['LF', EDITED],
  ['CRLF', crlf(EDITED)],
  ['BOM', `\uFEFF${EDITED}`],
  ['written by Anotaçaí', serializeMeeting(FRONT, { Summary: 'a\n\nb', Transcript: '[15:00:12] Me: oi' })],
])('round-trips a file byte for byte (%s)', (_name, text) => {
  const { front, body } = parseMeeting(text);
  expect(text.endsWith(body)).toBe(true);
  expect(body.startsWith('---')).toBe(false);
  expect(updateFront(text, front)).toBe(text);
  for (const name of ['Summary', 'Action items', 'Transcript'] as const) {
    expect(replaceOwnedSection(text, name, readOwnedSection(text, name))).toBe(text);
  }
});

test.each([
  'yes',
  'true',
  '2026',
  '007',
  'null',
  '~',
  '1e3',
  '---',
  '- a',
  'a: b',
  'a #b',
  '#a',
  '"q" \'s\'',
  '[x]',
  '{x}',
  '*a',
  '&a',
  '!a',
  '%a',
  '@a',
  '`a',
  '| a',
  '> a',
  'a\nb',
  'a\r\n---\r\nid: x',
  '  spaces  ',
  '\u{1F600} Reunião',
  'back\\slash',
  '\u2028',
  '\u0007',
  '<!-- anotacai:summary -->',
  'x'.repeat(300),
  'word '.repeat(60).trim(),
  `${'long line '.repeat(8)}\n${'second line '.repeat(8)}`,
  '\u00A0nbsp first',
  '\u3000wide first',
  'ends\u00A0',
  'a, b',
  'a, {b}: [c]',
])('a title of %j survives writing and updating', (title) => {
  const name = Array.from(title).slice(0, 200).join(''); // the most a name may have
  const front: MeetingFront = { ...FRONT, title, speakers: ['Me', name], organizer: { name } };
  expect(parseMeeting(serializeMeeting(front, {})).front).toEqual(front);
  const updated = updateFront(EDITED, { title, speakers: ['Me', name], organizer: { name } });
  expect(parseMeeting(updated).front).toMatchObject({
    title,
    speakers: ['Me', name],
    organizer: { name },
  });
  expect(readOwnedSection(updated, 'Summary')).toBe('old summary');
});

test('reads what the owner typed in other shapes', () => {
  const { front } = parseMeeting(`---
id: 42
title: 2026
start: "2026-11-24T15:00:00Z"
end:
source: adhoc
organizer: Ana Souza
attendees:
  - Bruno Lima
  - email: ana@example.com
platform: ~
summary: off
---
`);
  expect(front).toEqual({
    id: '42',
    title: '2026',
    start: '2026-11-24T15:00:00Z',
    source: 'adhoc',
    organizer: { name: 'Ana Souza' },
    attendees: [{ name: 'Bruno Lima' }, { email: 'ana@example.com' }],
    languages: [],
    speakers: [],
    summary: 'off',
  });
});

const only = (key: string, value: string) =>
  EDITED.replace(new RegExp(`^${key}:.*$`, 'm'), `${key}: ${value}`);

test.each([
  ['', 'no-frontmatter'],
  ['# Just a note\n', 'no-frontmatter'],
  ['---\nid: a\n', 'broken-frontmatter'],
  ['---\n---\n', 'broken-frontmatter'],
  ['---\n- a\n---\n', 'broken-frontmatter'],
  ['---\nid: [a\n---\n', 'broken-frontmatter'],
  ['---\nid: a\nid: b\n---\n', 'broken-frontmatter'],
  ['---\nid: *nowhere\n---\n', 'broken-frontmatter'],
  ['---\ntitle: a: b\n---\n', 'broken-frontmatter'],
  [only('id', ''), 'invalid-field'],
  [only('title', '[a]'), 'invalid-field'],
  [only('start', 'yesterday'), 'invalid-field'],
  [only('start', '2026-11-24 15:00'), 'invalid-field'],
  [only('start', '2026-13-45T15:00:00Z'), 'invalid-field'],
  [only('source', 'phone'), 'invalid-field'],
  [only('summary', 'maybe'), 'invalid-field'],
  [only('languages', 'pt'), 'invalid-field'],
])('refuses %j with %s', (text, expected) => {
  expect(code(() => parseMeeting(text))).toBe(expected);
});

// declined is the owner's Not this one to a summary: a word of its own beside off, which the switch and the
// rules write.
test.each(['pending', 'done', 'off', 'declined'] as const)(
  'summary: %s is read as it is written',
  (value) => {
    expect(parseMeeting(only('summary', value)).front.summary).toBe(value);
  },
);

test.each(['---\nid: [a\n---\nbody', '---\nid: a\nid: b\n---\n', 'no front', '---\nid: a'])(
  'updateFront refuses broken frontmatter: %j',
  (text) => {
    expect(code(() => updateFront(text, { title: 'x' }))).toMatch(/frontmatter/);
  },
);

test('unknown frontmatter keys and Windows line endings survive', () => {
  const text = crlf(EDITED);
  const after = updateFront(text, {
    end: '2026-11-24T16:00:00-03:00',
    summary: 'done',
    languages: ['pt', 'en'],
  });
  expectLines(text, after, [
    ['summary: off\r\n', 'summary: done\r\n'],
    ['languages: [pt]\r\n', 'languages: [pt, en]\r\n'],
    ['# last comment\r\n---', '# last comment\r\nend: 2026-11-24T16:00:00-03:00\r\n---'],
  ]);
  expect(after.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
});

test('a changed value keeps its quotes and the comment beside it', () => {
  expectLines(EDITED, updateFront(EDITED, { title: 'New "name"' }), [
    ['title: "Client Cadence"  # renamed by me', 'title: "New \\"name\\""  # renamed by me'],
  ]);
  const single = EDITED.replace('title: "Client Cadence"', "title: 'Client Cadence'");
  expectLines(single, updateFront(single, { title: 'Plain' }), [
    ["title: 'Client Cadence'", "title: 'Plain'"],
  ]);
});

test('an undefined value in the patch changes nothing', () => {
  expect(updateFront(EDITED, { organizer: undefined, end: undefined })).toBe(EDITED);
});

test('changing the organizer keeps the keys and comments the owner put there', () => {
  expectLines(EDITED, updateFront(EDITED, { organizer: { name: 'Ana Souza', email: 'ana@example.com' } }), [
    ['  phone: 0055\n', '  phone: 0055\n  email: ana@example.com\n'],
  ]);
});

test('changing attendees keeps what the owner wrote about the people who stay', () => {
  const after = updateFront(EDITED, {
    attendees: [
      { name: 'Ana Souza', email: 'ANA@example.com' },
      { name: 'Carla Dias', email: 'carla@example.com' },
    ],
  });
  expect(parseMeeting(after).front.attendees).toEqual([
    { name: 'Ana Souza', email: 'ANA@example.com' },
    { name: 'Carla Dias', email: 'carla@example.com' },
  ]);
  for (const kept of [
    "role: 'Sponsor'",
    '# host',
    '# after the list',
    '# the host',
    'phone: 0055',
    'rating: 007',
  ]) {
    expect(after.split(kept)).toHaveLength(2);
  }
  expect(after.slice(after.indexOf('# after the list'))).toBe(
    EDITED.slice(EDITED.indexOf('# after the list')),
  );
  expect(after.slice(0, after.indexOf('attendees:'))).toBe(EDITED.slice(0, EDITED.indexOf('attendees:')));
});

test('changing attendees keeps every byte about the people who stay', () => {
  expectLines(
    EDITED,
    updateFront(EDITED, {
      attendees: [
        { name: 'Ana Souza', email: 'ANA@example.com' },
        { name: 'Carla Dias', email: 'carla@example.com' },
      ],
    }),
    [
      [
        '- name: Ana Souza   # host\n  email: ana@example.com',
        '- name: Ana Souza   # host\n  email: ANA@example.com',
      ],
      [
        '# between two people\n- {name: Bruno Lima,  email: bruno@example.com}\n',
        '- {name: Carla Dias, email: carla@example.com}\n',
      ],
    ],
  );
});

test('a person is found by address in any letter case, also when the name changes', () => {
  const after = updateFront(EDITED, {
    attendees: [
      { name: 'Ana S.', email: 'ANA@Example.com' },
      { name: 'Bruno Lima', email: 'bruno@example.com' },
    ],
  });
  expect(after).toContain("- name: Ana S.   # host\n  email: ANA@Example.com\n  role: 'Sponsor'\n# between");
});

test('a person is found by address when the file has the capital letters', () => {
  const text = '---\nid: a\nattendees:\n  - {name: Ana, email: Ana@Example.com, role: one}\n---\n';
  expect(updateFront(text, { attendees: [{ name: 'Bia', email: 'ana@example.com' }] })).toBe(
    '---\nid: a\nattendees:\n  - {name: Bia, email: ana@example.com, role: one}\n---\n',
  );
});

test('an address decides before a name when two people share the name', () => {
  const text =
    '---\nid: a\nattendees:\n  - {name: Ana, email: a1@example.com, role: one}\n  - {name: Ana, email: a2@example.com, role: two}\n---\n';
  const after = updateFront(text, {
    attendees: [
      { name: 'Ana', email: 'a2@example.com' },
      { name: 'Ana', email: 'a3@example.com' },
    ],
  });
  expect(after).toBe(
    '---\nid: a\nattendees:\n  - {name: Ana, email: a2@example.com, role: two}\n  - {name: Ana, email: a3@example.com, role: one}\n---\n',
  );
});

const A = { name: 'A' };
const B = { name: 'B' };
const C = { name: 'C' };
const wrap = (yaml: string): string => `---\nid: a\n${yaml}zeta: 1\n---\nbody`;

// Rulings Q and R: the same edit in both line endings, with the exact text expected.
test.each<[string, string, Partial<MeetingFront>, string]>([
  [
    'a person is added after comments',
    'attendees:\n  - A\n  # x1\n  # x2\n  - B\n',
    { attendees: [A, B, C] },
    'attendees:\n  - A\n  # x1\n  # x2\n  - B\n  - {name: C}\n',
  ],
  [
    'a blank line between two comments',
    'attendees:\n  - A\n  # x1\n\n  # x2\n  - B # b\n',
    { attendees: [A, B, C] },
    'attendees:\n  - A\n  # x1\n\n  # x2\n  - B # b\n  - {name: C}\n',
  ],
  [
    'a name becomes a person with an address',
    'attendees:\n  - A\n  - B # c5\n',
    { attendees: [A, { name: 'B', email: 'b@example.com' }] },
    'attendees:\n  - A\n  - {name: B, email: b@example.com} # c5\n',
  ],
  [
    'the first person moves with the comments above',
    'attendees:\n  # about A\n  - A # a\n  # about B\n  - name: B\n    role: x\n    # in B\n',
    { attendees: [B, A] },
    'attendees:\n  # about B\n  - name: B\n    role: x\n    # in B\n  # about A\n  - A # a\n',
  ],
  [
    'the last person moves with the comments below that are indented deeper',
    'attendees:\n  - A\n  - B\n    # in B\n  # end\n',
    { attendees: [B, A] },
    'attendees:\n  - B\n    # in B\n  - A\n  # end\n',
  ],
  [
    'comments below the list stay below it when the last person moves',
    'attendees:\n  - A\n  - name: B\n    # in B\n  # end 1\n\n  # end 2\n',
    { attendees: [B, A] },
    'attendees:\n  - name: B\n    # in B\n  - A\n  # end 1\n\n  # end 2\n',
  ],
  [
    'comments below the list stay below it when the last person goes',
    'attendees:\n  - A\n  - name: B\n    # in B\n  # end\n',
    { attendees: [A] },
    'attendees:\n  - A\n  # end\n',
  ],
  [
    'a comment beside the key stays there',
    'attendees: # who\n  # about A\n  - A\n  - B\n# end\n',
    { attendees: [B, A] },
    'attendees: # who\n  - B\n  # about A\n  - A\n# end\n',
  ],
  [
    'a removed person takes the comments along',
    'attendees:\n  # about A\n  - A\n  # about B\n  - B # b\n  - C\n',
    { attendees: [A, C] },
    'attendees:\n  # about A\n  - A\n  - C\n',
  ],
  [
    'everybody is removed',
    'attendees: # who\n  # about A\n  - A\n',
    { attendees: [] },
    'attendees: [] # who\n',
  ],
  [
    'a block speakers list grows',
    'speakers:\n- Me # owner\n# x1\n\n# x2\n- "Ana"\n',
    { speakers: ['Me', 'Ana', 'Speaker 3'] },
    'speakers:\n- Me # owner\n# x1\n\n# x2\n- "Ana"\n- Speaker 3\n',
  ],
  [
    'a spread out flow list grows',
    "speakers: [ Me,  # owner\n  'Ana' ] # s\n",
    { speakers: ['Me', 'Ana', 'C, D'] },
    'speakers: [ Me,  # owner\n  \'Ana\', "C, D" ] # s\n',
  ],
  [
    'a flow list loses its first and gains a last',
    "speakers: [ Me,   'Ana',  Bia ]\n",
    { speakers: ['Ana', 'Bia', 'C'] },
    "speakers: [ 'Ana',  Bia, C ]\n",
  ],
  [
    'a flow list loses one in the middle',
    "speakers: [ Me,   'Ana',  Bia ]\n",
    { speakers: ['Me', 'Bia'] },
    'speakers: [ Me,  Bia ]\n',
  ],
  [
    'a flow list is reordered',
    "speakers: [ Me,   'Ana' ]\n",
    { speakers: ['Ana', 'Me'] },
    "speakers: ['Ana', Me]\n",
  ],
  [
    'a name changes under the organizer',
    'organizer: # host\n  # above\n  name: Ana # c1\n\n  # c2\n  email: ana@example.com\n',
    { organizer: { name: 'Bia', email: 'ana@example.com' } },
    'organizer: # host\n  # above\n  name: Bia # c1\n\n  # c2\n  email: ana@example.com\n',
  ],
  [
    'an address is added under the organizer',
    'organizer:\n  name: Ana # c1\n  # x1\n\n  # x2\n  phone: 0055 # p\n',
    { organizer: { name: 'Ana', email: 'ana@example.com' } },
    'organizer:\n  name: Ana # c1\n  # x1\n\n  # x2\n  phone: 0055 # p\n  email: ana@example.com\n',
  ],
  [
    'an organizer on one line',
    'organizer: { name:  Ana, phone: 0055 } # c\n',
    { organizer: { name: 'Bia', email: 'b@example.com' } },
    'organizer: { name:  Bia, phone: 0055, email: b@example.com } # c\n',
  ],
  [
    'an organizer that was only a name',
    'organizer: Ana # c\n',
    { organizer: { name: 'Ana', email: 'ana@example.com' } },
    'organizer: {name: Ana, email: ana@example.com} # c\n',
  ],
  [
    'an organizer loses the address',
    'organizer:\n  name: Ana # c1\n  email: ana@example.com\n  phone: 0055\n',
    { organizer: { name: 'Ana' } },
    'organizer:\n  name: Ana # c1\n  phone: 0055\n',
  ],
  [
    'an organizer loses the name',
    'organizer:\n  name: Ana\n  email: ana@example.com # c2\n',
    { organizer: { email: 'ana@example.com' } },
    'organizer:\n  email: ana@example.com # c2\n',
  ],
  [
    'an organizer known by name becomes known by address',
    'organizer:\n  name: Ana # c1\n',
    { organizer: { email: 'ana@example.com' } },
    'organizer:\n  email: ana@example.com # c1\n',
  ],
])('%s', (_name, before, patch, after) => {
  expect(updateFront(wrap(before), patch)).toBe(wrap(after));
  expect(updateFront(crlf(wrap(before)), patch)).toBe(crlf(wrap(after)));
});

test.each<[string, string, Partial<MeetingFront>]>([
  [
    'beside an address that goes',
    'organizer:\n  name: Ana\n  email: a@example.com # c\n',
    { organizer: { name: 'Ana' } },
  ],
  [
    'beside a name that goes',
    'organizer:\n  name: Ana # c\n  email: a@example.com\n',
    { organizer: { email: 'a@example.com' } },
  ],
  [
    'in a flow person that loses a key',
    'organizer: {name: Ana, # c\n  email: a@example.com}\n',
    { organizer: { name: 'Ana' } },
  ],
  ['in a block text', 'title: > # c\n  Old\n', { title: 'New' }],
  ['in a flow list that is reordered', 'speakers: [Me, # c\n  Ana]\n', { speakers: ['Ana', 'Me'] }],
  ['at an empty entry of a list', 'attendees:\n  - A\n  - # to do\n', { attendees: [A, B] }],
])('an update that would lose a comment %s is refused', (_name, yaml, patch) => {
  expect(code(() => updateFront(wrap(yaml), patch))).toBe('update-refused');
  expect(code(() => updateFront(crlf(wrap(yaml)), patch))).toBe('update-refused');
});

// Ruling AO: comments of different indentation between two entries, one of them deeper than the dash.
const MIXED = 'speakers:\n  - Ana\n  # about Bruno:\n    # second line\n  - Bruno\n  - Caio\n';
test.each<[string, string, Partial<MeetingFront>]>([
  [
    'the entry above goes',
    'speakers:\n  - Ana\n  # about Bruno:\n    # second line\n  - Bruno\n',
    { speakers: ['Bruno'] },
  ],
  ['the entry below goes', MIXED, { speakers: ['Ana', 'Caio'] }],
  ['both go', MIXED, { speakers: ['Caio'] }],
  ['all go', MIXED, { speakers: [] }],
  ['the entry above gets another name', MIXED, { speakers: ['Z', 'Bruno', 'Caio'] }],
  ['the entry below gets another name', MIXED, { speakers: ['Ana', 'Z', 'Caio'] }],
  ['they change places', MIXED, { speakers: ['Bruno', 'Ana', 'Caio'] }],
  ['the entry above moves away', MIXED, { speakers: ['Bruno', 'Caio', 'Ana'] }],
  ['the entry below moves away', MIXED, { speakers: ['Ana', 'Caio', 'Bruno'] }],
  ['one is added between them', MIXED, { speakers: ['Ana', 'Z', 'Bruno', 'Caio'] }],
  [
    'the deeper line comes first',
    'speakers:\n  - Ana\n    # in Ana\n  # about Bruno\n  - Bruno\n',
    { speakers: ['Bruno'] },
  ],
  [
    'a blank line is between the comments',
    'speakers:\n  - Ana\n  # about Bruno:\n\n    # second line\n\n  - Bruno\n',
    { speakers: ['Bruno'] },
  ],
  [
    'a line is indented with a tab',
    'speakers:\n  - Ana\n  # about Bruno:\n\t# second line\n  - Bruno\n',
    { speakers: ['Bruno'] },
  ],
  [
    'one line is at the margin',
    'speakers:\n  - Ana\n# about Bruno:\n    # second line\n  - Bruno\n',
    { speakers: ['Bruno'] },
  ],
  [
    'both lines are deeper',
    'speakers:\n  - Ana\n      # about Bruno:\n    # second line\n  - Bruno\n',
    { speakers: ['Bruno'] },
  ],
  [
    'the entry above is a person over several lines',
    'attendees:\n  - name: A\n    role: x\n  # about B:\n    # second line\n  - name: B\n',
    { attendees: [B] },
  ],
  [
    'a name above becomes a person',
    'attendees:\n  - A\n  # about B:\n    # second line\n  - B\n',
    { attendees: [{ name: 'A', email: 'a@example.com' }, B] },
  ],
  [
    'a name below becomes a person',
    'attendees:\n  - A\n  # about B:\n    # second line\n  - B\n',
    { attendees: [A, { name: 'B', email: 'b@example.com' }] },
  ],
])('comments of different indentation between two entries stop the update when %s', (_name, yaml, patch) => {
  expect(code(() => updateFront(wrap(yaml), patch))).toBe('update-refused');
  expect(code(() => updateFront(crlf(wrap(yaml)), patch))).toBe('update-refused');
});

test.each<[string, string, Partial<MeetingFront>, string]>([
  ['an entry elsewhere goes', MIXED, { speakers: ['Ana', 'Bruno'] }, MIXED.replace('  - Caio\n', '')],
  ['an entry is added elsewhere', MIXED, { speakers: ['Ana', 'Bruno', 'Caio', 'Z'] }, `${MIXED}  - Z\n`],
  [
    'both move together',
    MIXED,
    { speakers: ['Caio', 'Ana', 'Bruno'] },
    'speakers:\n  - Caio\n  - Ana\n  # about Bruno:\n    # second line\n  - Bruno\n',
  ],
  [
    'the people around get an address',
    'attendees:\n  - name: A\n  # about B:\n    # second line\n  - name: B\n',
    {
      attendees: [
        { name: 'A', email: 'a@example.com' },
        { name: 'B', email: 'b@example.com' },
      ],
    },
    'attendees:\n  - name: A\n    email: a@example.com\n  # about B:\n    # second line\n  - name: B\n    email: b@example.com\n',
  ],
  [
    'none is deeper than the dash',
    'speakers:\n  - Ana\n# about Bruno:\n  # second line\n  - Bruno\n',
    { speakers: ['Bruno'] },
    'speakers:\n# about Bruno:\n  # second line\n  - Bruno\n',
  ],
  [
    'all are deeper, with the same indentation',
    'speakers:\n  - Ana\n    # in Ana\n    # and more\n  - Bruno\n',
    { speakers: ['Bruno'] },
    'speakers:\n  - Bruno\n',
  ],
  [
    'they are above the first entry',
    'speakers:\n  # the people\n    # in the room\n  - Ana\n  - Bruno\n',
    { speakers: ['Ana'] },
    'speakers:\n  # the people\n    # in the room\n  - Ana\n',
  ],
  [
    'one of them is inside a person',
    'attendees:\n  - name: A\n    # in A\n    role: x\n  # about B\n  - name: B\n',
    { attendees: [B] },
    'attendees:\n  # about B\n  - name: B\n',
  ],
])('comments between entries do not stop the update when %s', (_name, before, patch, after) => {
  expect(updateFront(wrap(before), patch)).toBe(wrap(after));
  expect(updateFront(crlf(wrap(before)), patch)).toBe(crlf(wrap(after)));
});

test('LF and CRLF give the same text over ten updates, and a round trip ends where it started', () => {
  const steps: Partial<MeetingFront>[] = Array.from({ length: 10 }, (_, i) => ({
    title: `Title ${i}: "x"`,
    end: `2026-11-24T16:0${i}:00-03:00`,
    organizer: { name: `Host ${i}`, email: `h${i}@example.com` },
    attendees: [
      ...(i % 2 ? [{ name: 'Bruno Lima', email: 'bruno@example.com' }] : []),
      { name: 'Ana Souza', email: `ana${i % 3}@example.com` },
      ...Array.from({ length: i % 4 }, (_x, n) => ({ name: `Guest ${n}` })),
    ],
    languages: i % 2 ? ['en', 'pt'] : ['pt'],
    speakers: Array.from({ length: i % 4 }, (_x, n) => `Speaker ${n}`),
    summary: i % 2 ? 'done' : 'pending',
  }));
  let lf = EDITED;
  let cr = crlf(EDITED);
  for (const step of steps) {
    lf = updateFront(lf, step);
    cr = updateFront(cr, step);
    expect(cr).toBe(crlf(lf));
    expect(updateFront(cr, step)).toBe(cr);
    for (const kept of [
      '# host',
      "role: 'Sponsor'",
      'phone: 0055',
      '# the host',
      '  # under the organizer',
      '# last comment',
    ]) {
      expect(lf.split(kept)).toHaveLength(2);
    }
  }
});

test('a long value stays on one line', () => {
  const long = 'word '.repeat(60).trim();
  const name = 'word '.repeat(40).trim(); // a name may have 200 characters
  const written = serializeMeeting({ ...FRONT, title: long, speakers: ['Me', name] }, {});
  for (const text of [written, updateFront(EDITED, { title: long, speakers: ['Me', name] })]) {
    expect(text).toMatch(new RegExp(`^title: "?${long}"?(?:  # renamed by me)?$`, 'm'));
    expect(text).toContain(`\nspeakers: [Me, ${name}]\n`);
  }
});

test.each<[string, Partial<MeetingFront>]>([
  ['an empty id', { id: '' }],
  ['a blank id', { id: ' \t' }],
  ['an impossible day', { start: '2026-02-30T15:00:00Z' }],
  ['an impossible end', { end: '2026-11-24T24:00:00Z' }],
])('%s is not written', (_name, wrong) => {
  expect(code(() => serializeMeeting({ ...FRONT, ...wrong }, {}))).toBe('invalid-field');
});

test.each([
  ['attendees:\n  - {name: A}\n'],
  ['attendees:\n- {name: A}\n'],
  ['attendees: # who\n  - {name: A}\n'],
  ['attendees: [{name: A}]\n'],
  ['attendees:\n'],
  ['attendees:   # who\n'],
  ['attendees: ~\n'],
  [''],
])('attendees written as %j can become empty, shorter or longer', (block) => {
  const text = `---\nid: a\n${block}zeta: 1\n---\nbody`;
  for (const attendees of [
    [],
    [{ name: 'A' }],
    [{ name: 'B' }],
    [{ name: 'A' }, { email: 'b@example.com' }],
  ]) {
    const after = updateFront(text, { attendees });
    const eol = after.indexOf('zeta: 1\n');
    expect(eol).toBeGreaterThan(0);
    if (block.includes('# who')) expect(after).toContain('# who');
    const full = after.replace(
      'id: a',
      'id: a\ntitle: t\nstart: 2026-11-24T15:00:00Z\nsource: adhoc\nsummary: off',
    );
    expect(parseMeeting(full).front.attendees).toEqual(attendees);
    expect(updateFront(crlf(text), { attendees })).toBe(crlf(after));
  }
});

// Ruling AE.
test.each<[string, string, Partial<MeetingFront>]>([
  [
    'beside entries that stay and go',
    'speakers: [\n  Ana, # boss\n  Speaker 2, # client\n]\n',
    { speakers: ['Ana', 'Bruno'] },
  ],
  [
    'beside a person that stays',
    'attendees: [\n  {name: A}, # about A\n  {name: B}, # about B\n  ]\n',
    { attendees: [A] },
  ],
  [
    'beside a person that goes first',
    'attendees: [\n  {name: A}, # about A\n  {name: B},\n  ]\n',
    { attendees: [B] },
  ],
  [
    'above a person that goes',
    'attendees: [\n  {name: A},\n  # about B\n  {name: B},\n  ]\n',
    { attendees: [A] },
  ],
  ['inside a person that goes', 'attendees: [{name: A}, {name: B, # in B\n  role: x}]\n', { attendees: [A] }],
  ['on the line of a removed entry', 'speakers: [Me, Ana] # who\n', { speakers: ['Me'] }],
  [
    'on the line of a replaced entry',
    'attendees: [A, B] # who\n',
    { attendees: [A, { name: 'B', email: 'b@example.com' }] },
  ],
  [
    'above the first entry, which goes',
    'speakers: [\n  # the boss, do not quote\n  Ana,\n  Bruno,\n]\n',
    { speakers: ['Bruno'] },
  ],
  [
    'below the last entry, which goes',
    'speakers: [\n  Caio,\n  Ana\n  # Ana is the boss\n]\n',
    { speakers: ['Caio'] },
  ],
  [
    'beside the entry before the one that goes',
    'speakers: [\n  Ana, # boss\n  Bruno,\n  Caio]\n',
    { speakers: ['Ana', 'Caio'] },
  ],
  [
    'above the entry after the one that goes',
    'speakers: [\n  Ana,\n  Bruno,\n  # boss\n  Caio]\n',
    { speakers: ['Ana', 'Caio'] },
  ],
  [
    'above a replaced entry',
    'attendees: [\n  A,\n  # boss\n  B]\n',
    { attendees: [A, { name: 'B', email: 'b@example.com' }] },
  ],
  [
    'below a replaced entry',
    'attendees: [\n  A,\n  B\n  # boss\n  ]\n',
    { attendees: [A, { name: 'B', email: 'b@example.com' }] },
  ],
  [
    'beside the last entry when one is added',
    'speakers: [\n  Ana,\n  Bruno # client\n]\n',
    { speakers: ['Ana', 'Bruno', 'Z'] },
  ],
  [
    'beside the last entry and its comma when one is added',
    'speakers: [\n  Ana,\n  Bruno, # client\n]\n',
    { speakers: ['Ana', 'Bruno', 'Z'] },
  ],
  ['below the last entry when one is added', 'speakers: [\n  Ana\n  # end\n]\n', { speakers: ['Ana', 'Z'] }],
  ['when everybody goes', 'attendees: [{name: A}] # who\n', { attendees: [] }],
  ['when everybody is another', 'speakers: [ # who\n  Me]\n', { speakers: ['Ana'] }],
])('a comment %s in a bracket list stops the update', (_name, yaml, patch) => {
  for (const file of [wrap(yaml), crlf(wrap(yaml))])
    expect(code(() => updateFront(file, patch))).toBe('update-refused');
});

test.each<[string, string, Partial<MeetingFront>, string]>([
  [
    'an entry is added',
    'speakers: [Me, Ana] # who\n',
    { speakers: ['Me', 'Ana', 'Bia'] },
    'speakers: [Me, Ana, Bia] # who\n',
  ],
  [
    'a person is added',
    'attendees: [{name: A}] # who\n',
    { attendees: [A, { email: 'b@example.com' }] },
    'attendees: [{name: A}, {email: b@example.com}] # who\n',
  ],
  ['nothing changes', 'attendees: [{name: A}] # who\n', { attendees: [A] }, 'attendees: [{name: A}] # who\n'],
  [
    'an entry on a line without comments goes',
    'speakers: [\n  Me, # owner\n  Ana,\n  Bia,\n  Caio ] # end\n',
    { speakers: ['Me', 'Ana', 'Caio'] },
    'speakers: [\n  Me, # owner\n  Ana,\n  Caio ] # end\n',
  ],
])('comments in a bracket list do not stop the update when %s', (_name, before, patch, after) => {
  expect(updateFront(wrap(before), patch)).toBe(wrap(after));
  expect(updateFront(crlf(wrap(before)), patch)).toBe(crlf(wrap(after)));
});

const withEmail = (name: string) => ({ name, email: `${name.toLowerCase()}@example.com` });

test.each<[string, string, Partial<MeetingFront>]>([
  ['a block entry', 'who: &a {name: A}\nattendees:\n  - *a\n  - B\n', { attendees: [withEmail('A'), B] }],
  ['a block entry that goes', 'who: &a {name: A}\nattendees:\n  - *a\n  - B\n', { attendees: [B] }],
  ['a flow entry', 'who: &a {name: A}\nattendees: [*a, B]\n', { attendees: [withEmail('A'), B] }],
  ['a flow entry that goes', 'who: &a {name: A}\nattendees: [*a, B]\n', { attendees: [B] }],
  [
    'a person whose name is one',
    'who: &a A\nattendees:\n  - name: *a\n    role: x\n',
    { attendees: [withEmail('A')] },
  ],
  [
    'a person with another key that is one',
    'who: &a A\nattendees:\n  - name: A\n    role: *a\n',
    { attendees: [withEmail('A')] },
  ],
  ['an organizer', 'who: &a {name: A}\norganizer: *a\n', { organizer: withEmail('A') }],
  ['an organizer whose name is one', 'who: &a A\norganizer: {name: *a}\n', { organizer: withEmail('A') }],
  ['a speaker that goes', 'who: &a A\nspeakers: [*a, B]\n', { speakers: ['B'] }],
  ['a whole list', 'who: &a [A, B]\nspeakers: *a\n', { speakers: ['B'] }],
])('an alias is never rewritten: %s', (_name, yaml, patch) => {
  for (const file of [wrap(yaml), crlf(wrap(yaml))])
    expect(code(() => updateFront(file, patch))).toBe('update-refused');
});

test.each<[string, string, Partial<MeetingFront>, string]>([
  [
    'block',
    'who: &a {name: A}\nattendees:\n  - *a # c\n',
    { attendees: [A, B] },
    'who: &a {name: A}\nattendees:\n  - *a # c\n  - {name: B}\n',
  ],
  [
    'flow',
    'who: &a Ana\nspeakers: [ *a ]\n',
    { speakers: ['Ana', 'Bia'] },
    'who: &a Ana\nspeakers: [ *a, Bia ]\n',
  ],
])('an alias that stays keeps its text: %s', (_name, before, patch, after) => {
  expect(updateFront(wrap(before), patch)).toBe(wrap(after));
});

// Ruling AF.
test.each<[string, string, Partial<MeetingFront>, string]>([
  [
    'block',
    'attendees:\n  - name: A\n    email:\n',
    { attendees: [withEmail('A')] },
    'attendees:\n  - name: A\n    email: a@example.com\n',
  ],
  [
    'block with a comment',
    'attendees:\n  - name: A\n    email:   # ask\n    # below\n    role: x\n',
    { attendees: [withEmail('A')] },
    'attendees:\n  - name: A\n    email: a@example.com   # ask\n    # below\n    role: x\n',
  ],
  [
    'flow',
    'attendees: [{name: A, email: , role: x}, B] # c\n',
    { attendees: [withEmail('A'), B] },
    'attendees: [{name: A, email: a@example.com , role: x}, B] # c\n',
  ],
  [
    'flow, last',
    'attendees: [{name: A, email:}]\n',
    { attendees: [withEmail('A')] },
    'attendees: [{name: A, email: a@example.com}]\n',
  ],
  [
    'flow, only the key',
    'attendees: [{name: A, email}]\n',
    { attendees: [withEmail('A')] },
    'attendees: [{name: A, email: a@example.com}]\n',
  ],
  [
    'organizer',
    'organizer: # host\n  email: # ask\n  name: A # n\n',
    { organizer: withEmail('A') },
    'organizer: # host\n  email: a@example.com # ask\n  name: A # n\n',
  ],
  [
    'organizer in flow',
    'organizer: { email: , name: A } # c\n',
    { organizer: withEmail('A') },
    'organizer: { email: a@example.com , name: A } # c\n',
  ],
  [
    'an empty name',
    'organizer:\n  name:\n  email: a@example.com\n',
    { organizer: withEmail('A') },
    'organizer:\n  name: A\n  email: a@example.com\n',
  ],
  [
    'not filled, so it stays',
    'organizer:\n  name: A\n  email: # ask\n',
    { organizer: { name: 'B' } },
    'organizer:\n  name: B\n  email: # ask\n',
  ],
])('an empty value is filled in: %s', (_name, before, patch, after) => {
  expect(updateFront(wrap(before), patch)).toBe(wrap(after));
  expect(updateFront(crlf(wrap(before)), patch)).toBe(crlf(wrap(after)));
});

// Ruling AH.
test('a lone surrogate is replaced once, so the same update changes nothing the second time', () => {
  const bad = 'a\uD83Db';
  const patch = { title: bad, organizer: { name: bad }, attendees: [{ name: bad }], speakers: [bad] };
  for (const text of [
    serializeMeeting({ ...FRONT, ...patch, id: `id${bad}` }, {}),
    updateFront(EDITED, patch),
  ]) {
    expect(text.isWellFormed()).toBe(true);
    const stored = Buffer.from(text).toString('utf8');
    expect(stored).toBe(text);
    expect(updateFront(stored, patch)).toBe(stored);
    expect(parseMeeting(stored).front.title).toBe('a\uFFFDb');
  }
});

test.each([
  ['Me: I approve the offer', 'Me I approve the offer'],
  ['Me\uFF1A I approve', 'Me I approve'],
  ['\uFF2D\uFF45', 'Me (other)'],
  ['\uFF2D\uFF45\uFF1A', 'Me (other)'],
  ['Me:', 'Me (other)'],
  [' : me : ', 'Me (other)'],
  ['M\u200Be', 'Me (other)'],
  // Letters of another script that look like these (Cyrillic, Greek, Cherokee), and I for l.
  ['\u041c\u0435', 'Me (other)'],
  ['\u039c\u0395', 'Me (other)'],
  ['\u13b7\u13ac', 'Me (other)'],
  ['M\u0435 (\u0440\u043e\u0455\u0455ibl\u0435 \u0435\u0441h\u043e)', 'Me (possible echo) (other)'],
  ['Me (possibIe echo)', 'Me (possible echo) (other)'],
  // A zero of another script for the o.
  ['Me (p\u0966ssible ech\u0966)', 'Me (possible echo) (other)'],
  ['M\u0435\u0301', 'Me (other)'],
  // A mark that looks like an o is read before the marks go.
  ['Me (p\u0c02ssible ech\u0c02)', 'Me (possible echo) (other)'],
  ['\u2060Me\uFEFF', 'Me (other)'],
  ['Ana\u00A0Souza', 'Ana Souza'],
  ['\uFB01nance', 'finance'],
  ['Ana \uD83D', 'Ana \uFFFD'],
  [':', 'Others'],
])('a speaker called %j prints as %s', (name, expected) => {
  expect(renderTranscript('2026-11-24T15:00:00Z', [p('others', 1, 'a: b', name)])).toBe(
    `[00:00:01] ${expected}: a: b`,
  );
});

test('a lone surrogate in what was said is replaced', () => {
  const line = renderTranscript('2026-11-24T15:00:00Z', [p('me', 1, 'a \uD83D b \u{1F600}')]);
  expect(line).toBe('[00:00:01] Me: a \uFFFD b \u{1F600}');
});

test('a value another key refers to is not replaced', () => {
  const text = '---\nid: a\ntitle: &t Old\nalias: *t\n---\n';
  expect(code(() => updateFront(text, { title: 'New' }))).toBe('update-refused');
});

test('updates a frontmatter with an empty value, a closing line at the end of the file, or indented keys', () => {
  expect(updateFront('---\nid: a\ntitle:\n---', { title: 'x' })).toBe('---\nid: a\ntitle: x\n---');
  expect(updateFront('---\nid: a\n---', { title: 'x' })).toBe('---\nid: a\ntitle: x\n---');
  expect(updateFront('---\n  id: a\n---\n', { title: 'x' })).toBe('---\n  id: a\n  title: x\n---\n');
});

const p = (channel: Phrase['channel'], start: number, text: string, speaker?: string): Phrase => ({
  channel,
  start,
  end: start + 1,
  text,
  ...(speaker ? { speaker } : {}),
});

// Times count from the start of the recording (the owner, 2026-11-27).
test('a line is at its time since the start of the recording, whatever the start', () => {
  for (const startedAt of [
    '2026-11-24T15:07:00-03:00',
    '2026-11-24T23:59:59.500Z',
    '2026-11-24T09:05+05:30',
  ]) {
    expect(renderTranscript(startedAt, [p('me', 0, 'zero')])).toBe('[00:00:00] Me: zero');
    expect(renderTranscript(startedAt, [p('me', 1, 'a')])).toBe('[00:00:01] Me: a');
    expect(renderTranscript(startedAt, [p('me', 3605.9, 'a')])).toBe('[01:00:05] Me: a');
  }
});

test('a phrase with no time takes the time of the line before it', () => {
  const list = [p('me', 1, 'a'), p('others', Number.NaN, 'b'), p('me', 3605, 'c'), p('others', -1, 'd')];
  expect(renderTranscript('2026-11-24T15:00:00Z', list)).toBe(
    '[00:00:01] Me: a\n[00:00:01] Others: b\n[01:00:05] Me: c\n[01:00:05] Others: d',
  );
});

test('past a day the hours go on and the line still reads as a transcript line', () => {
  const body = renderTranscript('2026-11-24T15:00:00Z', [
    p('me', 25 * 3600 + 5, 'late'),
    p('me', 100 * 3600, 'later'),
  ]);
  expect(body).toBe('[25:00:05] Me: late\n[100:00:00] Me: later');
  const file = serializeMeeting(FRONT, { Transcript: body });
  expect(readOwnedSection(file, 'Transcript')).toBe(body);
});

test('the offset of the recording start plays no part in the times', () => {
  const list = [
    p('others', 19.9, 'Olá', 'Ana Souza'),
    p('me', 12, 'oi,\n tudo\tbem?', 'ignored'),
    p('others', 3600, 'ok'),
    p('me', 40, '   '),
  ];
  for (const offset of ['-03:00', 'Z', '+05:30']) {
    expect(renderTranscript(`2026-11-24T15:07:00${offset}`, list)).toBe(
      '[00:00:12] Me: oi, tudo bem?\n[00:00:19] Ana Souza: Olá\n[01:00:00] Others: ok',
    );
  }
});

test.each(['', 'soon', '2026-11-24T15:00:00', '2026-11-24T24:00:00Z', '2026-02-30T15:00:00Z'])(
  'an invalid startedAt %j is refused, also without phrases',
  (startedAt) => {
    expect(code(() => renderTranscript(startedAt, [p('me', 1, 'a')]))).toBe('invalid-started-at');
    expect(code(() => renderTranscript(startedAt, []))).toBe('invalid-started-at');
  },
);

// Ruling S.
test('a phrase without a usable time gets the time of the line before it', () => {
  const list = [
    p('me', Number.NaN, 'first'),
    p('me', 5, 'b'),
    p('others', Number.POSITIVE_INFINITY, 'after b'),
    p('me', -3, 'after b too'),
    p('me', 1, 'a'),
  ];
  expect(renderTranscript('2026-11-24T15:00:00Z', list)).toBe(
    '[00:00:00] Me: first\n[00:00:01] Me: a\n[00:00:05] Me: b\n[00:00:05] Others: after b\n[00:00:05] Me: after b too',
  );
});

test('a blank phrase does not lend its time to the next line', () => {
  const list = [p('me', 5, 'a'), p('me', 60, ' '), p('me', Number.NaN, 'b')];
  expect(renderTranscript('2026-11-24T15:00:00Z', list)).toBe('[00:00:05] Me: a\n[00:00:05] Me: b');
});

test('control characters are removed and every phrase stays on one line', () => {
  const list = [p('others', 1, 'a\u0000b\u001B[31m c\u0085d\u2028e\r\nf\u007F', 'Ana\n\u0007Souza')];
  expect(renderTranscript('2026-11-24T15:00:00Z', list)).toBe('[00:00:01] Ana Souza: ab[31m c d e f');
  expect(renderTranscript('2026-11-24T15:00:00Z', [p('me', 1, '\u0000\u0007')])).toBe('');
});

test.each(['Me', 'me', ' ME ', 'mé', 'M\u00E9'.normalize('NFD'), 'M\u0000e'])(
  'an Others speaker called %j is not the owner',
  (name) => {
    expect(renderTranscript('2026-11-24T15:00:00Z', [p('others', 1, 'a', name)])).toBe(
      '[00:00:01] Me (other): a',
    );
  },
);

// Echo marks (the owner's decision of 2026-11-24).
const echo = (start: number, text: string): Phrase => ({ ...p('me', start, text), echo: true });

test('a marked Me phrase says so, and only a Me phrase is ever marked', () => {
  const list = [
    p('others', 10, 'a', 'Ana Souza'),
    echo(12, 'a: b'),
    p('me', 14, 'c'),
    { ...p('others', 16, 'd', 'Ana Souza'), echo: true as const },
    { ...p('others', 18, 'e'), echo: true as const },
    { ...p('me', 20, 'f', 'Ana Souza'), echo: true as const },
    { ...p('me', 22, 'g'), echo: undefined } as unknown as Phrase,
    { ...p('me', 24, 'h'), echo: false } as unknown as Phrase, // not a mark, whatever a journal line holds
  ];
  expect(renderTranscript('2026-11-24T15:00:00-03:00', list)).toBe(
    [
      '[00:00:10] Ana Souza: a',
      '[00:00:12] Me (possible echo): a: b',
      '[00:00:14] Me: c',
      '[00:00:16] Ana Souza: d',
      '[00:00:18] Others: e',
      '[00:00:20] Me (possible echo): f',
      // A key echo that is no mark is plain Me: the two are one paragraph.
      '[00:00:22] Me: g h',
    ].join('\n'),
  );
  expect(renderTranscript('2026-11-24T15:00:00Z', [echo(1, ' \n')])).toBe('');
});

test('marked phrases survive the trip through a file, which the next write does not refuse', () => {
  const text = 'vamos fechar o relatório do trimestre até sexta-feira';
  const phrases = markEchoedPhrases([
    { ...p('others', 10, text, 'Me (possible echo)'), end: 15 },
    { ...p('me', 10.2, text), end: 15.2 },
    { ...p('me', 20, 'minha: resposta'), end: 21 },
  ]);
  const body = renderTranscript('2026-11-24T15:00:00Z', phrases);
  const lines = body.split('\n').map((l) => /^\[(.{8})\] (.*?): (.*)$/.exec(l)?.slice(1));
  expect(lines).toEqual([
    ['00:00:10', 'Me (possible echo) (other)', text],
    ['00:00:10', 'Me (possible echo)', text],
    ['00:00:20', 'Me', 'minha: resposta'],
  ]);
  for (const eol of ['\n', '\r\n']) {
    const file = serializeMeeting(FRONT, { Transcript: body, 'My notes': 'mine' }).replace(/\n/g, eol);
    expect(parseMeeting(file).front).toEqual(FRONT);
    expect(readOwnedSection(file, 'Transcript')).toBe(body);
    expect(replaceOwnedSection(file, 'Transcript', body)).toBe(file);
    // From a file without marks, written earlier, and back.
    const earlier = file.replaceAll('Me (possible echo): ', 'Me: ');
    expect(earlier).not.toBe(file);
    expect(replaceOwnedSection(earlier, 'Transcript', body)).toBe(file);
    expect(readOwnedSection(earlier, 'Transcript')).toBe(body.replaceAll('Me (possible echo): ', 'Me: '));
  }
});

test.each([
  'Me (possible echo)',
  'ME (Possible ECHO)',
  '  me   (possible\techo) ',
  'M\u00E9 (p\u00F3ssible echo)',
  'M\u00E9 (possible echo)'.normalize('NFD'),
  '\uFF2D\uFF45 \uFF08possible echo\uFF09', // fullwidth letters and brackets
  'Me\u00A0(possible\u2003echo)',
  'Me (possible\u200B echo)',
  'Me \u200B (possible echo)',
  '\u200B Me (possible echo) \u2060',
  'Me (poss\u00ADible echo)\uFEFF',
  'Me (possible echo):',
  ': Me (possible echo) : ',
  'Me\n(possible\u0000 echo)',
])('an Others speaker called %j cannot imitate the mark', (name) => {
  for (const marked of [{}, { echo: true as const }]) {
    const phrase = { ...p('others', 1, 'a', name), ...marked };
    expect(renderTranscript('2026-11-24T15:00:00Z', [phrase])).toBe(
      '[00:00:01] Me (possible echo) (other): a',
    );
  }
});

test.each(['\u200B Me', 'Me \u200B', '\u2060 \u200B m\u00E9 \u00AD'])(
  'an Others speaker called %j, with invisible characters and spaces around it, is not the owner',
  (name) => {
    expect(renderTranscript('2026-11-24T15:00:00Z', [p('others', 1, 'a', name)])).toBe(
      '[00:00:01] Me (other): a',
    );
  },
);

test.each(['Me (possible echoes)', 'Possible echo', 'Ana (possible echo)', 'Mel', 'Me (other)'])(
  'an Others speaker called %s keeps the name',
  (name) => {
    expect(renderTranscript('2026-11-24T15:00:00Z', [p('others', 1, 'a', name)])).toBe(
      `[00:00:01] ${name}: a`,
    );
  },
);

test('the start of the recording is a key of its own after the end, and reads back', () => {
  const at = '2026-11-24T15:07:30-03:00';
  const text = serializeMeeting({ ...FRONT, recording_start: at }, {});
  expect(text).toContain(`end: 2026-11-24T15:31:10-03:00\nrecording_start: ${at}\nsource:`);
  expect(parseMeeting(text).front).toEqual({ ...FRONT, recording_start: at });
  expect(code(() => serializeMeeting({ ...FRONT, recording_start: 'soon' }, {}))).toBe('invalid-field');
});

test('a file without the start of its recording reads as before and is written back unchanged', () => {
  const old = serializeMeeting(FRONT, { Transcript: '[15:00:12] Me: oi' });
  expect(old).not.toContain('recording_start');
  expect(parseMeeting(old).front).toEqual(FRONT);
  expect(parseMeeting(old).front).not.toHaveProperty('recording_start');
  expect(updateFront(old, { summary: 'pending' })).toBe(old);
  expect(updateFront(EDITED, { title: parseMeeting(EDITED).front.title })).toBe(EDITED);
  // One added later is one line more at the end of the frontmatter, as for any key a file did not have.
  const at = '2026-11-24T15:00:00-03:00';
  expectLines(old, updateFront(old, { recording_start: at }), [
    ['series_id: series-1\n', `series_id: series-1\nrecording_start: ${at}\n`],
  ]);
});

test('the main language of a recording is a key of its own beside languages, and reads back', () => {
  const text = serializeMeeting({ ...FRONT, main_language: 'en' }, {});
  expect(text).toContain('languages: [pt, en]\nmain_language: en\nspeakers:');
  expect(parseMeeting(text).front).toEqual({ ...FRONT, main_language: 'en' });
  for (const language of ['pt', 'auto'] as const)
    expect(
      parseMeeting(serializeMeeting({ ...FRONT, main_language: language }, {})).front.main_language,
    ).toBe(language);
});

test('a file of an older version has no main language and reads as it did; one is added in its place', () => {
  const old = serializeMeeting(FRONT, {});
  expect(old).not.toContain('main_language');
  expect(parseMeeting(old).front).toEqual(FRONT);
  expect(parseMeeting(old).front).not.toHaveProperty('main_language');
  const changed = updateFront(old, { main_language: 'pt' });
  // One line more, at the end of the frontmatter, as for any key a file did not have.
  expectLines(old, changed, [['series_id: series-1\n', 'series_id: series-1\nmain_language: pt\n']]);
  expect(parseMeeting(changed).front).toEqual({ ...FRONT, main_language: 'pt' });
  // The owner's own file keeps everything else as it was.
  const edited = updateFront(EDITED, { main_language: 'auto' });
  expect(parseMeeting(edited).front.main_language).toBe('auto');
  expect(edited.replace(/^main_language: auto\n/m, '')).toBe(EDITED);
});

test('a main language this version does not know, typed by hand, reads as none and breaks nothing', () => {
  const text = serializeMeeting(FRONT, {}).replace('speakers:', 'main_language: fr\nspeakers:');
  expect(parseMeeting(text).front).toEqual(FRONT);
});

// Paragraphs (paragraphs.ts): the phrases of one speaker with short pauses between them are one line.
test('the Transcript section has one line per paragraph, at the time of its first phrase', () => {
  const list = [
    p('me', 1, 'the first part'),
    p('me', 2.4, 'goes on here.'),
    p('others', 3.5, 'a reply', 'S1'),
    p('others', 4.6, 'that continues.', 'S1'),
    p('others', 5.7, 'another voice', 'S2'),
    p('others', 30, 'after a long pause', 'S2'),
  ];
  const file = serializeMeeting(FRONT, { Transcript: renderTranscript('2026-11-24T15:00:00Z', list) });
  expect(readOwnedSection(file, 'Transcript').split('\n')).toEqual([
    '[00:00:01] Me: the first part goes on here.',
    '[00:00:03] S1: a reply that continues.',
    '[00:00:05] S2: another voice',
    '[00:00:30] S2: after a long pause',
  ]);
});

test('one speaker who goes on is written in paragraphs that end at a sentence, each at the time of its first word', () => {
  // A word a second: three phrases of one voice with no pause between them, 46 s in all.
  const run = (start: number, text: string): Phrase => ({
    channel: 'others',
    start,
    end: start + text.split(' ').length,
    text,
    words: text.split(' ').map((_, i) => i),
  });
  const list = [
    run(5, 'a1 a2 a3 a4 a5 a6 a7 a8 a9 a10 a11 a12 a13 a14 a15 a16 a17 a18 a19 a20.'),
    run(25, 'b1 b2 b3 b4 b5 b6 b7 b8 b9 b10 b11 b12. B13 b14 b15 b16'),
    run(41, 'c1 c2 c3 c4 c5 c6 c7 c8 c9 c10.'),
  ];
  expect(renderTranscript('2026-11-24T15:00:00Z', list).split('\n')).toEqual([
    '[00:00:05] Others: a1 a2 a3 a4 a5 a6 a7 a8 a9 a10 a11 a12 a13 a14 a15 a16 a17 a18 a19 a20. b1 b2 b3 b4 b5 b6 b7 b8 b9 b10 b11 b12.',
    '[00:00:37] Others: B13 b14 b15 b16 c1 c2 c3 c4 c5 c6 c7 c8 c9 c10.',
  ]);
  // The same phrases with no word times: the paragraph can only end with a phrase.
  const plain = list.map(({ words: _, ...phrase }) => phrase);
  expect(renderTranscript('2026-11-24T15:00:00Z', plain).split('\n')).toEqual([
    '[00:00:05] Others: a1 a2 a3 a4 a5 a6 a7 a8 a9 a10 a11 a12 a13 a14 a15 a16 a17 a18 a19 a20. b1 b2 b3 b4 b5 b6 b7 b8 b9 b10 b11 b12. B13 b14 b15 b16 c1 c2 c3 c4 c5 c6 c7 c8 c9 c10.',
  ]);
});

test('a line that begins with the rest of a cut phrase comes after what the other side said meanwhile', () => {
  const run = (start: number, text: string): Phrase => ({
    channel: 'others',
    start,
    end: start + text.split(' ').length,
    text,
    words: text.split(' ').map((_, i) => i),
  });
  const list = [
    run(0, 'a1 a2 a3 a4 a5 a6 a7 a8 a9 a10 a11 a12 a13 a14 a15 a16 a17 a18 a19 a20'),
    run(20, 'b1 b2 b3 b4 b5 b6 b7 b8 b9 b10 b11 b12 b13. B14 b15 b16'),
    p('me', 25, 'yes I agree'),
  ];
  expect(renderTranscript('2026-11-24T15:00:00Z', list).split('\n')).toEqual([
    '[00:00:00] Others: a1 a2 a3 a4 a5 a6 a7 a8 a9 a10 a11 a12 a13 a14 a15 a16 a17 a18 a19 a20 b1 b2 b3 b4 b5 b6 b7 b8 b9 b10 b11 b12 b13.',
    '[00:00:25] Me: yes I agree',
    '[00:00:33] Others: B14 b15 b16',
  ]);
});

test('a name with a letter that shows as a blank where the space of a label is still reads as that label', () => {
  // The Hangul fillers and the blank of Braille show as a space of the usual width.
  expect(
    renderTranscript('2026-11-24T15:00:00Z', [
      { channel: 'others', start: 1, end: 2, text: 'a', speaker: 'Me\u3164(possible echo)' },
      { channel: 'others', start: 5, end: 6, text: 'b', speaker: 'Me\u2800' },
      { channel: 'others', start: 9, end: 10, text: 'c', speaker: '\u115fMe' },
    ]).split('\n'),
  ).toEqual([
    '[00:00:01] Me (possible echo) (other): a',
    '[00:00:05] Me (other): b',
    '[00:00:09] Me (other): c',
  ]);
});

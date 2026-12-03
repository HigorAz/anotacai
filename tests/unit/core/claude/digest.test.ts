import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { readFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  applyDigest,
  type DigestMeeting,
  DigestWriter,
  meetingsOnDay,
  renderDigestBlock,
  upsertMarkedBlock,
} from '../../../../src/core/claude/digest.ts';
import { cutWords } from '../../../../src/core/claude/plainText.ts';
import { cleanLine, displayTitle, NO_TITLE } from '../../../../src/core/display/title.ts';
import { MeetingFileError } from '../../../../src/core/meetingFile/errors.ts';
import type { ActionItem } from '../../../../src/shared/types.ts';
import { sized as seeds, shown as show } from '../../seeds.ts';
import { growsBy, nasty, pick, processorTime, randomFrom, unescaped } from './nasty.ts';
import { FOREIGN, parsed, splitLinks } from './parsed.ts';

// Seeded tests: full size with ANOTACAI_SEEDS set, fewer (never under 1,000) otherwise.
const SEEDS_5K = seeds(5000, 1000);
const SEEDS_20K = seeds(20_000, 2000);
const SEEDS_40K = seeds(40_000, 4000);
const DAY = '2026-11-24';
const ZONE = 'America/Sao_Paulo';
const FOLDER = join('/notes', 'daily');
const AT = { zone: ZONE, folder: FOLDER };
const NOTICE = 'Anotaçaí rewrites this block, so anything you write in it is lost.';
const START = '<!-- anotacai:start -->';
const END = '<!-- anotacai:end -->';
const BLOCK = `${START}\nnew\n${END}\n`;
const crlf = (s: string) => s.replace(/\n/g, '\r\n');
const meeting = (id: string, over: Partial<DigestMeeting> = {}): DigestMeeting => ({
  id,
  title: `Meeting ${id}`,
  start: `${DAY}T15:00:00-03:00`,
  source: 'calendar',
  attendees: [],
  languages: [],
  speakers: [],
  summary: 'done',
  path: join('/notes', 'meetings', `${id} (1).md`),
  ...over,
});
const item = (meetingId: string, text: string, over: Partial<ActionItem> = {}): ActionItem => ({
  text,
  done: false,
  meetingId,
  ...over,
});
const code = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    if (e instanceof MeetingFileError) return e.code;
    throw e;
  }
  return 'no error';
};

test('the block lists the meetings of the day in order, with summaries and action items', () => {
  const meetings = [
    meeting('b', { start: `${DAY}T16:30:00-03:00` }),
    meeting('a', {
      title: 'Client Cadence',
      summaryText: '## Summary\n\n- We **agreed**.\n- Ana sends it.\n',
    }),
  ];
  const items = [
    item('b', 'Call Bruno'),
    item('a', 'Send the plan', { owner: 'Ana Souza' }),
    item('a', 'Book the room', { done: true }),
    item('another day', 'Not this one'),
  ];
  expect(renderDigestBlock(DAY, meetings, items, AT)).toBe(`${START}
${NOTICE}

## Meetings

- 15:00 Client Cadence: Summary We agreed. Ana sends it.
- 16:30 Meeting b

### Action items

- open: Send the plan (Ana Souza), [Client Cadence](../meetings/a%20%281%29.md)
- done: Book the room, [Client Cadence](../meetings/a%20%281%29.md)
- open: Call Bruno, [Meeting b](../meetings/b%20%281%29.md)

${END}
`);
  expect(renderDigestBlock(DAY, [meeting('a')], [], AT)).not.toContain('Action items');
});

test('the day is the local date in the zone that is given', () => {
  const late = meeting('late', { start: '2026-11-25T01:30:00Z' }); // 22:30 on the 24th in Sao Paulo
  const early = meeting('early', { start: '2026-11-24T02:59:00Z' }); // 23:59 on the 23rd
  const far = meeting('far', { start: '2026-11-25T08:00:00+14:00' }); // 15:00 on the 24th
  const all = [late, early, far];
  expect(meetingsOnDay(DAY, all, ZONE).map((m) => m.id)).toEqual(['far', 'late']);
  expect(meetingsOnDay('2026-11-25', all, 'Asia/Tokyo').map((m) => m.id)).toEqual(['far', 'late']);
  expect(meetingsOnDay(DAY, all, 'E. South America Standard Time').map((m) => m.id)).toEqual(['far', 'late']);
  expect(renderDigestBlock(DAY, all, [], AT)).toMatch(/- 15:00 Meeting far\n- 22:30 Meeting late\n/);
  // The clock went back at 00:00 on this day, so it has 25 hours.
  const long = ['2018-02-18T01:30:00Z', '2018-02-18T02:30:00Z', '2018-02-18T03:00:00Z'].map((start, n) =>
    meeting(String(n), { start }),
  );
  expect(meetingsOnDay('2018-02-17', long, ZONE).map((m) => m.id)).toEqual(['0', '1']);
});

test.each(['', '2026-11-31', '../2026-11-24', '2026-11-24T00:00', '24/11/2026'])(
  'not a day: %j',
  async (day) => {
    expect(() => renderDigestBlock(day, [meeting('a')], [], AT)).toThrow(RangeError);
    expect(await new DigestWriter(tmpdir()).write(day, BLOCK)).toMatchObject({ ok: false });
  },
);

test('a zone nobody knows is refused', () => {
  expect(() => renderDigestBlock(DAY, [meeting('a')], [], { ...AT, zone: 'Nowhere/Town' })).toThrow(
    RangeError,
  );
});

test('a day without meetings gives no block and changes nothing', () => {
  expect(renderDigestBlock(DAY, [], [item('a', 'x')], AT)).toBe('');
  expect(renderDigestBlock(DAY, [meeting('a', { start: '2026-11-23T10:00:00Z' })], [], AT)).toBe('');
  for (const text of ['', 'mine', 'mine\r\n', '```\n']) expect(applyDigest(text, '')).toBe(text);
});

test('a block that is already there for a day without meetings says so', () => {
  const none = `${START}\n${NOTICE}\n\nThere were no meetings.\n\n${END}\n`;
  expect(applyDigest(`\uFEFF${BLOCK}`, '')).toBe(`\uFEFF${none}`);
  expect(applyDigest(`above\n${BLOCK}below`, '')).toBe(`above\n${none}below`);
  expect(applyDigest(`above\n${BLOCK}below`, BLOCK.replace('new', 'newer'))).toContain('newer');
  expect(code(() => applyDigest(`above\n${START}\nbelow`, ''))).toBe('marker-missing');
  expect(code(() => applyDigest(`\`\`\`\n${none}x\n\`\`\`\n`, ''))).toBe('marker-hidden');
});

test('at most 200 action items are in the block, and only those are formatted', () => {
  const meetings = [meeting('b', { start: `${DAY}T16:00:00-03:00` }), meeting('a')];
  const many = (id: string, count: number, text = '') =>
    Array.from({ length: count }, (_, n) => item(id, `${id}${n} ${text}`, { owner: text }));
  const shown = (items: ActionItem[]) =>
    renderDigestBlock(DAY, meetings, items, AT).match(/^- open: .*$/gm) ?? [];
  const block = renderDigestBlock(DAY, meetings, [...many('b', 150), ...many('a', 150), ...many('c', 9)], AT);
  expect(block.match(/^- open: a\d+,/gm)).toHaveLength(150); // the earlier meeting first
  expect(block.match(/^- open: b\d+,/gm)).toHaveLength(50);
  expect(block).toMatch(/- open: b49, .*\n- And 100 more\.\n\n<!-- anotacai:end -->\n$/);
  expect(shown(many('a', 200))).toHaveLength(200);
  expect(renderDigestBlock(DAY, meetings, many('a', 200), AT)).not.toContain('more.');
  expect(renderDigestBlock(DAY, meetings, many('a', 201), AT)).toContain('- And 1 more.\n');
  const huge = many('a', 20_000, '\u0915\u094d'.repeat(5000));
  expect(processorTime(() => shown(huge))).toBeLessThan(1500);
  expect(growsBy(2.5, 5000, (n) => () => shown(huge.slice(0, n)))).toBe(true); // formatting all takes 4 times as long
});

test('many meetings and items are matched in linear time', () => {
  const meetings = Array.from({ length: 2000 }, (_, n) => meeting(`m${n}`));
  const items = Array.from({ length: 160_000 }, (_, n) => item(`m${Math.floor(n / 80)}`, 'x'));
  const sized = (n: number) => () => renderDigestBlock(DAY, meetings.slice(0, n), items.slice(0, n * 80), AT);
  expect(processorTime(sized(2000))).toBeLessThan(3000);
  expect(growsBy(8, 500, sized)).toBe(true);
});

test('the block never has a check box', () => {
  const items = [item('a', 'x'), item('a', '[ ] y', { done: true }), item('a', '[x] z')];
  const block = renderDigestBlock(DAY, [meeting('a', { title: '[ ] t', summaryText: '- [x] s' })], items, AT);
  expect(block).not.toMatch(/(?<!\\)\[[ xX]\]/);
});

test('a meeting the daily note cannot link to is named', () => {
  const block = renderDigestBlock(DAY, [meeting('a', { path: '' })], [item('a', 'x')], AT);
  expect(block).toContain('- open: x, Meeting a\n');
});

test('a summary is one line of at most 500 characters, cut on a word boundary', () => {
  const summaryText = Array.from({ length: 200 }, (_, i) => `word${i}`).join('\n');
  const block = renderDigestBlock(DAY, [meeting('a', { summaryText })], [], AT);
  const cut = /Meeting a: (.*)\n/.exec(block)?.[1] ?? '';
  expect(cut.length).toBeLessThanOrEqual(500);
  expect(cut.length).toBeGreaterThan(490);
  expect(`${summaryText.replace(/\n/g, ' ')} `.startsWith(`${cut.slice(0, -1)} `)).toBe(true);
  const fits = `${'x'.repeat(249)} ${'y'.repeat(250)}`;
  const line = (text: string) => renderDigestBlock(DAY, [meeting('a', { summaryText: text })], [], AT);
  expect(line(fits)).toContain(`: ${fits}\n`);
  expect(line(`${fits}y`)).toContain(`: ${fits.slice(0, 499)}…\n`);
  expect(line(' \n ')).toContain('Meeting a\n');
});

test('a title and an owner have at most 200 characters, an item 500', () => {
  const long = 'x'.repeat(5000);
  const cut = `${'x'.repeat(199)}…`;
  const block = renderDigestBlock(
    DAY,
    [meeting('a', { title: long })],
    [item('a', long, { owner: long })],
    AT,
  );
  expect(block).toContain(`- 15:00 ${cut}\n`);
  expect(block).toContain(`- open: ${'x'.repeat(499)}… (${cut}), [${cut}](`);
});

test('a title that ends in a colon does not make a field with the colon after it', () => {
  const block = renderDigestBlock(DAY, [meeting('a', { title: 'Status:', summaryText: 'x' })], [], AT);
  expect(block).toContain('- 15:00 Status\\:: x\n');
});

test('titles, summaries and items never break out of the block (seeded)', () => {
  const random = randomFrom(28);
  for (let n = 0; n < SEEDS_5K; n++) {
    const meetings = ['a', 'b'].map((id) =>
      meeting(id, { title: nasty(random), summaryText: nasty(random, 30) }),
    );
    const items = [item('a', nasty(random), { owner: nasty(random) }), item('b', nasty(random))];
    const block = renderDigestBlock(DAY, meetings, items, AT);
    const seen = JSON.stringify([meetings, items, block]);
    const lines = block.split('\n');
    expect(lines, seen).toHaveLength(15);
    expect([...lines.slice(0, 5), ...lines.slice(7, 10), ...lines.slice(12)], seen).toEqual([
      START,
      NOTICE,
      '',
      '## Meetings',
      '',
      '',
      '### Action items',
      '',
      '',
      END,
      '',
    ]);
    for (const line of lines.slice(5, 7)) expect(line, seen).toMatch(/^- 15:00 \S/);
    for (const line of lines.slice(10, 12)) expect(line, seen).toMatch(/^- open: \S/);
    const body = block.slice(START.length, block.lastIndexOf(END));
    expect(body, seen).not.toMatch(/<!--|-->|[\r\u2028\u2029\p{Cs}\0]/u);
    const bare = unescaped(body)
      .replace(/\[[^[\]\n]*\]\(\.\.\/[\w./%-]+\)/g, '')
      .replace(/^#+ /gm, '')
      .replace(/<https?:\/\/[!-;=?-~]+>/g, ' ');
    expect(bare, seen).not.toMatch(/[`*[\]~|<$]|%%/);
    expect(bare, seen).not.toMatch(/[a-z][a-z0-9+.-]*:[\w/]/i);
    expect(upsertMarkedBlock('', block), seen).toBe(block); // it is one block, whatever is in it
  }
});

test(`a Markdown reader sees only what the template makes of a digest (${show(SEEDS_5K)} seeded digests)`, () => {
  const random = randomFrom(628);
  for (let n = 0; n < SEEDS_5K; n++) {
    const meetings = ['a', 'b'].map((id) =>
      meeting(id, { title: nasty(random), summaryText: nasty(random, 30) }),
    );
    const items = [
      item('a', nasty(random), { owner: nasty(random) }),
      item('b', nasty(random), { done: true }),
    ];
    const note = upsertMarkedBlock('# Mine\n\ntext', renderDigestBlock(DAY, meetings, items, AT));
    const seen = JSON.stringify([meetings, items, note]);
    const all = parsed(note);
    expect(all.headings, seen).toEqual([
      { level: 1, text: 'Mine' },
      { level: 2, text: 'Meetings' },
      { level: 3, text: 'Action items' },
    ]);
    const [a = '', b = ''] = meetings.map(
      (m) =>
        cutWords(cleanLine(displayTitle(m.title).toWellFormed().replaceAll('\uFFFD', '')), 200) || NO_TITLE,
    );
    expect(splitLinks(all).own, seen).toEqual([
      { to: '../meetings/a%20%281%29.md', text: a },
      { to: '../meetings/b%20%281%29.md', text: b },
    ]);
    expect(all.items, seen).toHaveLength(4);
    for (const [i, start] of [`15:00 ${a}`, `15:00 ${b}`, 'open: ', 'done: '].entries()) {
      expect(all.items[i]?.startsWith(start), seen).toBe(true);
    }
    expect(all.html, seen).toEqual([START, END]);
    expect(all.counts, seen).toMatchObject({ list: 2 });
    for (const kind of [...FOREIGN, 'block_quote']) expect(all.counts[kind], seen).toBeUndefined();
  }
});

/** A block as Anotaçaí writes it. */
const REAL = renderDigestBlock(DAY, [meeting('a')], [item('a', 'x')], AT);

test.each([
  ['a block Anotaçaí wrote, a fence right around it', `\`\`\`\n${REAL}\`\`\`\n`],
  [
    'a block that says there were no meetings',
    `\`\`\`\n${START}\nThere were no meetings.\n\n${END}\n\`\`\`\n`,
  ],
  ['a block of which only the first line is left', `\`\`\`\n${START}\n${NOTICE}\n${END}\n\`\`\`\n`],
  ['a block of which only a heading is left', `\`\`\`\n${START}\n## Meetings\n${END}\n\`\`\`\n`],
  ['text between the fence and the block', `\`\`\`\ncode\n\n${BLOCK}\`\`\`\n`],
  ['text between the block and the end of the fence', `\`\`\`\n${BLOCK}\nmore\n\`\`\`\n`],
  ['a fence that another block of code closes', `\`\`\`\ncode\n${BLOCK}\n\`\`\`js\ncode\n\`\`\`\n`],
  ['another fence mark inside', `~~~\n${START}\n\`\`\`\n${END}\n~~~\n`],
  ['two blocks in one fence', `\`\`\`\n${BLOCK}${BLOCK}\`\`\`\n`],
  [
    'the start in one fence and the end in the next',
    `\`\`\`\n${START}\n\`\`\`\ntext\n\`\`\`\n${END}\n\`\`\`\n`,
  ],
  ['an example, and a block in a wider fence', `\`\`\`\n${BLOCK}\`\`\`\n\n~~~\nx\n${BLOCK}~~~\n`],
])('a block that a code block hides is refused, not added again: %s', (_name, text) => {
  for (const t of [text, crlf(text), `\uFEFF${text}`, `above\n\n${text}\nbelow`]) {
    expect(code(() => upsertMarkedBlock(t, BLOCK))).toBe('marker-hidden');
    expect(code(() => applyDigest(t, ''))).toBe('marker-hidden');
  }
});

/** The daily note `# Mine`, `above`, the block, `below`, as Prettier 3.6.2 wrote it. */
const prettierNote = (beforeEnd: string): string => `# Mine

above

<!-- anotacai:start -->

Anotaçaí rewrites this block, so anything you write in it is lost.

## Meetings

- 15:00 Meeting a

### Action items

- open: x, [Meeting a](../meetings/a%20%281%29.md)
${beforeEnd}<!-- anotacai:end -->

below
`;
const PRETTIER: [number, string][] = [
  [2, '\n'],
  [3, '\n'],
  [4, '\n'],
  [8, '\n'],
];

test('the block has a blank line before its end', () => {
  expect(REAL.endsWith(`.md)\n\n${END}\n`)).toBe(true);
  expect(REAL).toBe(
    prettierNote('\n')
      .replace('# Mine\n\nabove\n\n', '')
      .replace('\n\nbelow\n', '\n')
      .replace(`${START}\n\n`, `${START}\n`),
  );
});

test.each(PRETTIER)('the block is found after Prettier with tabWidth %i', (_width, beforeEnd) => {
  const note = prettierNote(beforeEnd);
  expect(upsertMarkedBlock(note, REAL)).toBe(`# Mine\n\nabove\n\n${REAL}\nbelow\n`);
  expect(upsertMarkedBlock(upsertMarkedBlock(note, REAL), REAL)).toBe(upsertMarkedBlock(note, REAL));
});

test.each([
  [2, ''],
  [3, ' '],
  [4, '  '],
  [8, '   '],
])('a block written without the blank line, after Prettier with tabWidth %i', (_width, beforeEnd) => {
  const note = prettierNote(beforeEnd);
  if (beforeEnd === '') expect(upsertMarkedBlock(note, REAL)).toBe(`# Mine\n\nabove\n\n${REAL}\nbelow\n`);
  else expect(code(() => upsertMarkedBlock(note, REAL))).toBe('marker-missing'); // the end is in the list now
});

test('a block written without the blank line is found, and rewritten with it', () => {
  const old = REAL.replace(`\n\n${END}`, `\n${END}`);
  expect(old).not.toBe(REAL);
  for (const change of [(t: string) => t, crlf]) {
    expect(upsertMarkedBlock(change(`above\n\n${old}below\n`), REAL)).toBe(change(`above\n\n${REAL}below\n`));
  }
});

test.each([
  ['a fence that opens after a lone CR', `x\r\`\`\`\n${BLOCK}\`\`\`\n\n`],
  ['a fence that closes before a lone CR', `\`\`\`\n\`\`\`\r${BLOCK}\`\`\`\n`],
  ['a fence with a lone CR and its end in one line', `\`\`\`\rcode\r\`\`\`\rx\n\n`],
  ['a fence that opens after a lone CR at the end', 'x\r```\n'],
  ['a fence that only a lone CR opens, and no marker', 'x\r```\ny\r```\n'],
  ['a list item that a lone CR ends', `- a\n  \`\`\`\n  b\rc\n${BLOCK}\n  \`\`\`\n`],
])('a lone CR that changes what is in a code block is refused: %s', (_name, text) => {
  for (const t of [text, `\uFEFF${text}`, `---\na: 1\n---\n${text}`]) {
    expect(
      code(() => upsertMarkedBlock(t, BLOCK)),
      JSON.stringify(t),
    ).toBe('marker-hidden');
  }
});

test.each([
  ['in text', `a\rb\n\n${BLOCK}`],
  ['at the end of lines', `a\r\r\n\n${BLOCK}`],
  ['inside a code block', `\`\`\`\na\rb\n\`\`\`\n\n${BLOCK}`],
  ['in the line that opens one', `\`\`\`js\ra\n\`\`\`\n\n${BLOCK}`],
])('a lone CR that changes nothing is kept: %s', (_name, text) => {
  expect(upsertMarkedBlock(text, BLOCK.replace('new', 'x'))).toBe(text.replace('new', 'x'));
});

/** What editors, pasting and hands do to a marker line. */
const LINE_DAMAGE: [string, (line: string) => string][] = [
  ['a space', (l) => ` ${l}`],
  ['many spaces', (l) => `        ${l}`],
  ['a tab', (l) => `\t${l}`],
  ['a quote', (l) => `> ${l}`],
  ['a quote without a space', (l) => `>${l}`],
  ['a quote in a quote', (l) => `  > > ${l}`],
  ['a callout', (l) => `> [!note] ${l}`],
  ['a closed callout', (l) => `> [!warning]- ${l}`],
  ['a bullet', (l) => `- ${l}`],
  ['a star', (l) => `  * ${l}`],
  ['a plus', (l) => `+ ${l}`],
  ['a number', (l) => `12. ${l}`],
  ['a number in brackets', (l) => `1) ${l}`],
  ['a task', (l) => `- [ ] ${l}`],
  ['a done task in a quote', (l) => `> - [x] ${l}`],
  ['a bullet and a hard space', (l) => `-\u00a0${l}`],
  ['a zero-width space in front', (l) => `\u200b${l}`],
  ['a byte order mark in front', (l) => `\u200b\ufeff${l}`],
  ['a zero-width space inside', (l) => l.replace('anotacai', 'ano\u200btacai')],
  ['a joiner inside', (l) => l.replace('!--', '!\u200d--')],
  ['a soft hyphen inside', (l) => l.replace('anotacai:', 'anotacai\u00ad:')],
  ['a zero-width space behind', (l) => `${l}\u200b`],
  ['a hard space in front', (l) => `\u00a0${l}`],
  ['hard spaces inside', (l) => l.replaceAll(' ', '\u00a0')],
  ['a hard space behind', (l) => `${l}\u00a0`],
  ['capitals', (l) => l.toUpperCase()],
  ['one capital', (l) => l.replace('a', 'A')],
  ['the name with its accents', (l) => l.replace('anotacai', 'Anotaçaí')],
  ['the accents as marks of their own', (l) => l.replace('anotacai', 'Anotaçaí'.normalize('NFD'))],
  ['no spaces inside', (l) => l.replaceAll(' ', '')],
  ['more spaces inside', (l) => l.replaceAll(' ', '  \t')],
  ['spaces around the colon', (l) => l.replace(':', ' : ')],
  ['text behind', (l) => `${l} text`],
  ['smart dashes', (l) => l.replaceAll('--', '\u2014')],
];
const BLOCK_DAMAGE: [string, (block: string) => string][] = [
  ['lone CR', (b) => b.replaceAll('\n', '\r')],
  ['every line quoted', (b) => b.replace(/^/gm, '> ')],
  ['every line indented', (b) => b.replace(/^/gm, '    ')],
  ['a callout around', (b) => `> [!note] Digest\n${b.replace(/^/gm, '> ')}`],
  ['in a list item', (b) => `- ${b.replace(/\n/g, '\n  ')}`],
  ['a fence around', (b) => `\`\`\`\n${b}\`\`\`\n`],
  ['a quoted fence around', (b) => `> \`\`\`\n${b.replace(/^/gm, '> ')}> \`\`\`\n`],
];
const damagedLines = (block: string, start: (l: string) => string, end: (l: string) => string): string =>
  block.replace(START, () => start(START)).replace(END, () => end(END));

test.each(LINE_DAMAGE)(
  'a block with damaged marker lines is refused, not added again: %s',
  (_name, damage) => {
    for (const text of [
      damagedLines(REAL, damage, damage),
      `above\n\n${damagedLines(REAL, damage, damage)}below\n`,
    ]) {
      for (const t of [text, crlf(text), `\`\`\`\nx\n${text}\n\`\`\`\n`, `---\na: 1\n${text}---\n`]) {
        expect(
          code(() => upsertMarkedBlock(t, BLOCK)),
          JSON.stringify(t),
        ).toMatch(/^marker-hidden$/);
        expect(code(() => applyDigest(t, ''))).toBe('marker-hidden');
      }
    }
  },
);

test.each(BLOCK_DAMAGE)(
  'a block that is damaged as a whole is refused, not added again: %s',
  (_name, damage) => {
    for (const t of [damage(REAL), `above\n\n${damage(REAL)}\nbelow\n`, crlf(`above\n\n${damage(REAL)}`)]) {
      expect(
        code(() => upsertMarkedBlock(t, BLOCK)),
        JSON.stringify(t),
      ).toBe('marker-hidden');
      expect(code(() => applyDigest(t, ''))).toBe('marker-hidden');
    }
  },
);

test(`a damaged block never gets a second one or a changed byte (${show(SEEDS_20K)} seeded files)`, () => {
  const random = randomFrom(85);
  const codes = new Map<string, number>();
  const lineDamage = () => {
    const [a, b] = [pick(random, LINE_DAMAGE)[1], pick(random, LINE_DAMAGE)[1]];
    return random() < 0.5 ? a : (l: string) => a(b(l));
  };
  const same = (l: string) => l;
  for (let n = 0; n < SEEDS_20K; n++) {
    const kind = random();
    let block = REAL;
    if (kind < 0.3) block = damagedLines(REAL, lineDamage(), lineDamage());
    else if (kind < 0.5) block = pick(random, BLOCK_DAMAGE)[1](REAL);
    else if (kind < 0.7)
      block = pick(random, BLOCK_DAMAGE)[1](damagedLines(REAL, lineDamage(), lineDamage()));
    else if (kind < 0.85) block = damagedLines(REAL, lineDamage(), same);
    else block = damagedLines(REAL, same, lineDamage());
    const text = ownerText(random, []) + (random() < 0.3 ? crlf(block) : block) + ownerText(random, []);
    const seen = JSON.stringify(text);
    let out = text;
    const why = code(() => {
      out = upsertMarkedBlock(text, BLOCK);
    });
    codes.set(why, (codes.get(why) ?? 0) + 1);
    expect(why, seen).toMatch(/^marker-(?:hidden|missing)$/);
    expect(out, seen).toBe(text);
  }
  expect(codes.get('marker-hidden') ?? 0).toBeGreaterThan(SEEDS_20K * 0.4);
  expect(codes.get('marker-missing') ?? 0).toBeGreaterThan(SEEDS_20K * 0.1);
});

test.each([
  ['a mention in a sentence', `between ${START} and ${END} is the digest\n`],
  ['only a start that looks alike', `> ${START}\ntext\n`],
  ['an end that looks alike before the start', `> ${END}\n> ${START}\n`],
  ['other comments', '> <!-- start -->\n> <!-- end -->\n'],
  ['the markers of meeting files', '<!-- anotacai:summary -->\nx\n<!-- /anotacai:summary -->\n'],
])('text that only resembles a block does not stop the digest: %s', (_name, text) => {
  expect(upsertMarkedBlock(text, BLOCK)).toBe(`${text}\n${BLOCK}`);
});

test.each([
  ['an example with other text', `\`\`\`\n${BLOCK}\`\`\`\n`],
  ['an empty example', `~~~~ html\n${START}\n${END}\n~~~~\n`],
  ['two examples', `\`\`\`\n${BLOCK}\`\`\`\n\n\`\`\`\n${BLOCK}\`\`\`\n`],
  ['only a start', `\`\`\`\nx\n${START}\n\`\`\`\n`],
  ['an end before a start', `\`\`\`\n${END}\n${START}\n\`\`\`\n`],
])('markers in a code block that are only an example do not count: %s', (_name, text) => {
  expect(upsertMarkedBlock(text, BLOCK)).toBe(`${text}\n${BLOCK}`);
  expect(applyDigest(text, '')).toBe(text);
  // A block that is seen is the one, whatever code blocks hold.
  expect(upsertMarkedBlock(`${text}\n${REAL}`, BLOCK)).toBe(`${text}\n${BLOCK}`);
  expect(upsertMarkedBlock(`\`\`\`\nx\n${REAL}\`\`\`\n\n${REAL}`, BLOCK)).toBe(
    `\`\`\`\nx\n${REAL}\`\`\`\n\n${BLOCK}`,
  );
});

test('second run replaces the block and leaves text above and below byte-identical', () => {
  const above =
    '\ufeff---\ntags: [a]\n---\n# My day  \n\n\ttabs and trailing   \n```\n<!-- anotacai:end -->\n```\n';
  const below =
    '\n## Mine\n<!--anotacai:start-->\n  <!-- anotacai:start -->\ntext $& $1 <!-- anotacai:end --> no newline';
  for (const change of [(s: string) => s, crlf]) {
    const text = change(`${above}${START}\nold\nold\n${END}\n${below}`);
    const out = upsertMarkedBlock(
      text,
      BLOCK.replace('new', () => 'new $& $1'),
    );
    expect(out).toBe(change(`${above}${START}\nnew $& $1\n${END}\n`).concat(change(below)));
    expect(
      upsertMarkedBlock(
        out,
        BLOCK.replace('new', () => 'new $& $1'),
      ),
    ).toBe(out);
  }
});

test('the marker lines themselves stay as they are', () => {
  expect(upsertMarkedBlock(`${START}  \r\nold\n${END}\t`, BLOCK)).toBe(`${START}  \r\nnew\r\n${END}\t`);
});

test.each([
  ['an empty file', '', BLOCK],
  ['only a BOM', '\ufeff', `\ufeff${BLOCK}`],
  ['a final newline', 'mine\n', `mine\n\n${BLOCK}`],
  ['no final newline', 'mine', `mine\n\n${BLOCK}`],
  ['a blank line at the end', 'mine\n\n', `mine\n\n${BLOCK}`],
  ['a blank line of spaces at the end', 'mine\n  \n', `mine\n  \n${BLOCK}`],
  ['spaces at the end', 'mine\n  ', `mine\n  \n${BLOCK}`],
  ['several blank lines', 'mine\n\n\n', `mine\n\n\n${BLOCK}`],
  ['only a newline', '\n', `\n${BLOCK}`],
  ['CRLF', 'mine\r\nmore\r\n', `mine\r\nmore\r\n\r\n${crlf(BLOCK)}`],
  ['CRLF and no final newline', 'mine\r\nmore', `mine\r\nmore\r\n\r\n${crlf(BLOCK)}`],
  ['a BOM and CRLF', '\ufeffmine\r\n', `\ufeffmine\r\n\r\n${crlf(BLOCK)}`],
  ['markers only in a code block', `\`\`\`\n${BLOCK}\`\`\`\n`, `\`\`\`\n${BLOCK}\`\`\`\n\n${BLOCK}`],
  ['a fence in the frontmatter', '---\na: |\n  ```\n---\n', `---\na: |\n  \`\`\`\n---\n\n${BLOCK}`],
  ['only frontmatter, not ended', '---\na: 1\n---', `---\na: 1\n---\n\n${BLOCK}`],
])('a new block goes at the end after one blank line: %s', (_name, text, expected) => {
  const out = upsertMarkedBlock(text, BLOCK);
  expect(out).toBe(expected);
  expect(upsertMarkedBlock(out, BLOCK)).toBe(out);
});

test('a block after a BOM is found', () => {
  expect(upsertMarkedBlock(`\ufeff${START}\nold\n${END}`, BLOCK)).toBe(`\ufeff${START}\nnew\n${END}`);
});

test.each([
  ['no end', `a\n${START}\nb\n`, 'marker-missing'],
  ['no start', `a\n${END}\nb\n`, 'marker-missing'],
  ['an end in a code block only', `${START}\n\`\`\`\n${END}\n\`\`\`\n`, 'marker-missing'],
  ['two starts', `${START}\n${START}\n${END}\n`, 'marker-duplicated'],
  ['two ends', `${START}\n${END}\n${END}\n`, 'marker-duplicated'],
  ['two blocks', `${BLOCK}${BLOCK}`, 'marker-duplicated'],
  ['the end before the start', `${END}\n${START}\n`, 'marker-out-of-order'],
  ['a code block that is not closed before the markers', `\`\`\`\n${BLOCK}`, 'open-code-block'],
  ['a code block that is not closed inside the block', `${START}\n\`\`\`\n${END}\n`, 'open-code-block'],
  ['a code block that is not closed at the end, and no block', 'a\n```\nb\n', 'open-code-block'],
])('a file that cannot be changed safely is refused: %s', (_name, text, expected) => {
  for (const t of [text, crlf(text), `\ufeff${text}`]) {
    expect(code(() => upsertMarkedBlock(t, BLOCK))).toBe(expected);
  }
});

test.each([
  ['no markers', 'new\n', 'marker-missing'],
  ['nothing', '', 'marker-missing'],
  ['text above', `x\n${BLOCK}`, 'marker-out-of-order'],
  ['text below', `${BLOCK}x\n`, 'marker-out-of-order'],
  ['two blocks', BLOCK + BLOCK, 'marker-duplicated'],
  ['a code block that is not closed', `${START}\n\`\`\`\n${END}\n`, 'open-code-block'],
])('a new block that is not exactly one block is refused: %s', (_name, block, expected) => {
  expect(code(() => upsertMarkedBlock('mine\n', block))).toBe(expected);
  expect(code(() => upsertMarkedBlock(`mine\n${BLOCK}`, block))).toBe(expected);
});

/** Text of the owner in which no code block stays open, so what comes after it is seen. */
function ownerText(random: () => number, markers: readonly string[] = [START, END]): string {
  const eol = () => pick(random, ['\n', '\r\n']);
  const fence = () => {
    const mark = pick(random, ['```', '~~~', '````']);
    const inner = [...markers, 'x', '', '# h', '<!-- anotacai:summary -->', '``'].filter(
      () => random() < 0.4,
    );
    return [`${pick(random, ['', ' '])}${mark}`, ...inner, mark].join(eol());
  };
  // Lines that look like markers may be refused when there is no block to see: there are tests for that.
  const alike = [' <!-- anotacai:start -->', '<!--anotacai:end-->', '<!-- anotacai:end --> x'];
  const lines = [
    ...(markers.length === 2 ? alike : []),
    'text',
    '',
    '  ',
    '\t',
    '# My day',
    '- item',
    '  - nested',
    '1. one',
    '> quote',
    '---',
    'a <!-- anotacai:start --> b',
    '<!-- /anotacai:summary -->',
    'ã👩‍💻\ud800',
    '$& $1 $`',
    '    indented',
    'trailing   ',
    '\u2028',
    'lone\rreturn',
    '`code`',
  ];
  let out = '';
  for (let n = Math.floor(random() * 8); n > 0; n--) {
    out += (random() < 0.2 ? `${eol()}${fence()}` : pick(random, lines)) + eol();
  }
  return out;
}

test(`every byte outside the block is kept, and a second run changes nothing (${show(SEEDS_20K)} seeded files)`, () => {
  const random = randomFrom(2028);
  let appended = 0;
  for (let n = 0; n < SEEDS_20K; n++) {
    const top = random() < 0.2 ? '\ufeff' : '';
    const eol = pick(random, ['\n', '\r\n']);
    const old = random() < 0.7 ? START + pick(random, ['', ' ', '\t']) + eol : undefined;
    // Without a block, a start and an end in code blocks may be refused: there is a test for that above.
    const above = top + ownerText(random, old ? [START, END] : [pick(random, [START, END])]);
    const below = ownerText(random);
    const tail = pick(random, ['', 'no newline', '  ', '\n']);
    const inner = ownerText(random).replace(/\r\n?/g, '\n');
    const body = `${START}\n${inner}${END}`;
    const block = body + pick(random, ['', '\n']);
    const seen = JSON.stringify([n, above, old, below, tail, block]);
    if (old !== undefined) {
      const end = END + pick(random, ['', '  ']) + pick(random, ['\n', '\r\n']);
      const text = above + old + ownerText(random) + end + below + tail;
      const out = upsertMarkedBlock(text, block);
      expect(out, seen).toBe(above + old + inner.replace(/\n/g, eol) + end + below + tail);
      expect(upsertMarkedBlock(out, block), seen).toBe(out);
    } else {
      appended++;
      const text = above + tail;
      const out = upsertMarkedBlock(text, block);
      expect(out.startsWith(text), seen).toBe(true);
      const added = out.slice(text.length);
      expect(added.replace(/\r\n/g, '\n').replace(/^\n{0,2}/, ''), seen).toBe(`${body}\n`);
      const blank = out.slice(0, out.length - added.trimStart().length).replace(/^\ufeff/, '');
      expect(/^$|(?:^|\n)[ \t\u2028]*\r?\n$/.test(blank), seen).toBe(true);
      expect(upsertMarkedBlock(out, block), seen).toBe(out);
      expect(upsertMarkedBlock(upsertMarkedBlock(out, BLOCK), block), seen).toBe(out);
    }
  }
  expect(appended).toBeGreaterThan(SEEDS_20K * 0.2);
});

test(`any text at all is kept outside the block or refused (${show(SEEDS_40K)} seeded files)`, () => {
  const random = randomFrom(82);
  const pieces = [
    START,
    `\n${START}\n`,
    `\n${END}\n`,
    `\n\`\`\`\n${START}\n`,
    `\n${END}\n\`\`\`\n`,
    END,
    '```',
    '~~~',
    '- ',
    '  ',
    '\n',
    '\n',
    '\r\n',
    '\r',
    'x',
    '---\n',
    '\ufeff',
    ' ',
    '    ',
    '> ',
  ];
  const seenCodes = new Map<string, number>();
  for (let n = 0; n < SEEDS_40K; n++) {
    let text = '';
    for (let i = Math.floor(random() * 14); i > 0; i--) text += pick(random, pieces);
    const seen = JSON.stringify(text);
    let out = '';
    const why = code(() => {
      out = upsertMarkedBlock(text, BLOCK);
    });
    seenCodes.set(why, (seenCodes.get(why) ?? 0) + 1);
    if (why !== 'no error') continue;
    expect(upsertMarkedBlock(out, BLOCK), seen).toBe(out);
    if (out.startsWith(text)) continue; // added at the end
    // Otherwise it is the old text with something else between a start line and an end line.
    const opens = [...text.matchAll(/(?<=^\uFEFF?)<!-- anotacai:start -->[ \t]*(\r?\n)/gm)];
    const closes = [...text.matchAll(/(?<=^\uFEFF?)<!-- anotacai:end -->[ \t]*\r?$/gm)];
    const kept = opens.some((o) =>
      closes.some(
        (c) =>
          out === `${text.slice(0, o.index + o[0].length)}new${o[1]}${text.slice(c.index)}` &&
          c.index > o.index,
      ),
    );
    expect(kept, seen).toBe(true);
  }
  for (const c of [
    'no error',
    'marker-missing',
    'marker-duplicated',
    'marker-out-of-order',
    'open-code-block',
    'marker-hidden',
  ]) {
    expect(seenCodes.get(c) ?? 0, c).toBeGreaterThan(SEEDS_40K * 0.005);
  }
});

let root: string;
let folder: string;
let path: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'anotacai-digest-'));
  folder = join(root, 'daily');
  path = join(folder, `${DAY}.md`);
  mkdirSync(folder);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
const get = () => readFileSync(path, 'utf8');
const onWindows = process.platform === 'win32';

test('creates the daily file when missing', async () => {
  const writer = new DigestWriter(folder);
  expect(await writer.write(DAY, BLOCK)).toEqual({ ok: true, path, changed: true });
  expect(get()).toBe(BLOCK);
  expect(await writer.write(DAY, BLOCK)).toEqual({ ok: true, path, changed: false });
  expect(readdirSync(folder)).toEqual([`${DAY}.md`]);
});

test('an existing daily file keeps what the owner wrote, its permissions included', async () => {
  writeFileSync(path, '\ufeff# Mine\r\n', { mode: 0o640 });
  const writer = new DigestWriter(folder);
  expect(await writer.write(DAY, BLOCK)).toEqual({ ok: true, path, changed: true });
  expect(get()).toBe(`\ufeff# Mine\r\n\r\n${crlf(BLOCK)}`);
  writeFileSync(path, `${get()}after\r\n`);
  await writer.write(DAY, BLOCK.replace('new', 'newer'));
  expect(get()).toBe(`\ufeff# Mine\r\n\r\n${crlf(BLOCK).replace('new', 'newer')}after\r\n`);
  if (!onWindows) expect(statSync(path).mode & 0o777).toBe(0o640);
  expect(readdirSync(folder)).toEqual([`${DAY}.md`]);
});

test('a day without meetings makes no file and leaves one without a block alone', async () => {
  const writer = new DigestWriter(folder);
  expect(await writer.write(DAY, '')).toEqual({ ok: true, path, changed: false });
  expect(existsSync(path)).toBe(false);
  writeFileSync(path, 'mine');
  expect(await writer.write(DAY, '')).toEqual({ ok: true, path, changed: false });
  writeFileSync(path, BLOCK);
  expect(await writer.write(DAY, '')).toEqual({ ok: true, path, changed: true });
  expect(get()).toBe(`${START}\n${NOTICE}\n\nThere were no meetings.\n\n${END}\n`);
});

test('a file with one marker missing is left untouched and reported', async () => {
  for (const text of [
    `mine\n${START}\nold\n`,
    `mine\n${END}\n`,
    `${BLOCK}${BLOCK}`,
    `${END}\n${START}\n`,
    '```\n',
  ]) {
    writeFileSync(path, text);
    const result = await new DigestWriter(folder).write(DAY, BLOCK);
    expect(result).toMatchObject({ ok: false, path, code: expect.stringMatching(/^marker-|^open-code/) });
    expect(get()).toBe(text);
    expect(readdirSync(folder)).toEqual([`${DAY}.md`]);
  }
});

test('an edit of the owner made while the digest is written wins', async () => {
  writeFileSync(path, `mine\n\n${BLOCK}`);
  let edits = 0;
  const writer = new DigestWriter(folder, {
    readFile: async (p) => {
      const bytes = await readFile(p);
      if (edits++ < 3) writeFileSync(path, `mine ${edits}\n\n${BLOCK}`);
      return bytes;
    },
  });
  expect(await writer.write(DAY, BLOCK.replace('new', 'newer'))).toMatchObject({ ok: true, changed: true });
  expect(get()).toBe(`mine 3\n\n${BLOCK.replace('new', 'newer')}`);
});

test('a file that never stops changing is reported and left as the owner has it', async () => {
  writeFileSync(path, 'mine');
  let edits = 0;
  const writer = new DigestWriter(folder, {
    readFile: async (p) => {
      const bytes = await readFile(p);
      writeFileSync(path, `mine ${edits++}`);
      return bytes;
    },
  });
  expect(await writer.write(DAY, BLOCK)).toMatchObject({ ok: false, code: 'changed-on-disk', path });
  expect(get()).toBe(`mine ${edits - 1}`);
  expect(readdirSync(folder)).toEqual([`${DAY}.md`]);
});

test('a file the owner makes at the same moment is kept, and gets the block', async () => {
  let first = true;
  const writer = new DigestWriter(folder, {
    rename: async (from, to) => {
      if (first) {
        first = false;
        writeFileSync(path, 'mine\n');
        throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      }
      await rename(from, to);
    },
  });
  expect(await writer.write(DAY, BLOCK)).toMatchObject({ ok: true, changed: true });
  expect(get()).toBe(`mine\n\n${BLOCK}`);
});

test('several calls at once leave one block, that of the last call', async () => {
  const writer = new DigestWriter(folder);
  writeFileSync(path, 'mine\n');
  const blocks = Array.from({ length: 6 }, (_, n) => BLOCK.replace('new', `run ${n}`));
  const results = await Promise.all(blocks.map((block) => writer.write(DAY, block)));
  expect(results.every((r) => r.ok)).toBe(true);
  expect(get()).toBe(`mine\n\n${blocks.at(-1)}`);
});

test('a missing folder is reported, and made only when asked', async () => {
  rmSync(folder, { recursive: true });
  const writer = new DigestWriter(folder);
  const result = await writer.write(DAY, BLOCK);
  expect(result).toMatchObject({ ok: false, code: 'folder-missing' });
  expect(result.ok || result.warning).toContain('daily notes folder');
  expect(existsSync(folder)).toBe(false);
  expect(await writer.write(DAY, BLOCK, { createFolder: true })).toMatchObject({ ok: true, changed: true });
});

test('bytes that are not UTF-8 are refused', async () => {
  const bytes = Buffer.from([0x61, 0xff, 0x0a]);
  writeFileSync(path, bytes);
  expect(await new DigestWriter(folder).write(DAY, BLOCK)).toMatchObject({
    ok: false,
    code: 'not-utf8',
    path,
  });
  expect(readFileSync(path).equals(bytes)).toBe(true);
});

test('a folder in place of the file is reported', async () => {
  mkdirSync(path);
  expect(await new DigestWriter(folder).write(DAY, BLOCK)).toMatchObject({
    ok: false,
    code: 'not-a-file',
    path,
  });
});

test.skipIf(onWindows)('a link in place of the file is reported and not followed', async () => {
  const outside = join(root, 'outside.md');
  writeFileSync(outside, 'mine');
  for (const target of [outside, join(root, 'nowhere.md')]) {
    symlinkSync(target, path);
    expect(await new DigestWriter(folder).write(DAY, BLOCK)).toMatchObject({
      ok: false,
      code: 'not-a-file',
      path,
    });
    expect(existsSync(target)).toBe(target === outside);
    rmSync(path);
  }
  expect(readFileSync(outside, 'utf8')).toBe('mine');
});

test.skipIf(onWindows)('a read-only file or folder is reported', async () => {
  writeFileSync(path, 'mine', { mode: 0o400 });
  expect(await new DigestWriter(folder).write(DAY, BLOCK)).toMatchObject({
    ok: false,
    code: 'file-read-only',
  });
  rmSync(path);
  chmodSync(folder, 0o500);
  const result = await new DigestWriter(folder).write(DAY, BLOCK);
  chmodSync(folder, 0o700);
  expect(result).toMatchObject({ ok: false, code: 'folder-not-writable' });
});

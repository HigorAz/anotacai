import { afterAll, beforeAll, expect, test } from 'vitest';
import { MAX_RESULT, pieces, present, visible } from '../../../src/mcp/text.ts';
import { createTools, type Tools } from '../../../src/mcp/tools.ts';
import { fold, isStart, wordsOf } from '../../../src/mcp/words.ts';
import { nasty, pick, randomFrom } from '../core/claude/nasty.ts';
import { blockOf, type Client, connect } from './client.ts';
import { type Folder, notesFolder } from './folder.ts';

let at: Folder;
let client: Client;
let tools: Tools;
beforeAll(async () => {
  at = notesFolder();
  at.meeting(
    'a',
    { title: 'constructor' },
    {
      Summary: '__proto__ toString',
      'Action items': '- [ ] valueOf',
      Transcript: '[15:00:01] Me: hasOwnProperty',
    },
  );
  at.meeting('b', {}, { 'My notes': 'zebra' }, 'sub/b.md');
  at.put('briefs/b.md', '---\nbrief_for: "ev"\n---\nbrief');
  at.putAgenda(
    '{"version":1,"writtenAt":"2026-11-24T17:00:00Z","until":"2026-12-24T17:00:00Z","__proto__":{"x":1},"events":[{"id":"ev","title":"T","start":"2026-11-24T19:00:00Z","end":"2026-11-24T20:00:00Z","isAllDay":false,"__proto__":{"y":1}}]}',
  );
  client = await connect({ folder: at.folder, agendaPath: at.agendaPath });
  tools = createTools({
    folder: at.folder,
    agendaPath: at.agendaPath,
    now: () => new Date('2026-11-24T18:00:00Z'),
  });
});
afterAll(async () => {
  await client.close();
  at.remove();
});

const NAMES = ['search_meetings', 'get_meeting', 'list_upcoming', 'get_brief', 'list_action_items'];
const KEYS = [
  'query',
  'from',
  'to',
  'attendee',
  'id',
  'include_transcript',
  'part',
  'hours',
  'open_only',
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'x',
  '',
];
const WORDS = [
  'a',
  'b',
  'ev',
  'zebra',
  '"zebra"',
  '__proto__',
  '"constructor"',
  'hasOwnProperty',
  'valueOf',
  'toString',
  '2026-11-24',
  '2026-11-24T10:00:00Z',
  '../a.md',
  '/etc/passwd',
  '\0',
  '\u202e',
  '"',
];
const HUGE = 'x'.repeat(300_000);

function value(random: () => number, depth = 0): unknown {
  const kind = Math.floor(random() * 14);
  if (kind < 4) return pick(random, WORDS);
  if (kind < 6) return nasty(random);
  if (kind === 6) return pick(random, [0, -1, 1, 24, 0.5, 1e308, -1e308, 337, 2 ** 53]);
  if (kind === 7) return pick(random, [true, false]);
  if (kind === 8) return null;
  if (kind === 9) return random() < 0.02 ? HUGE : 'y'.repeat(501);
  if (kind === 10 && depth < 3)
    return Array.from({ length: Math.floor(random() * 4) }, () => value(random, depth + 1));
  if (kind === 11 && depth < 3) return object(random, depth + 1);
  if (kind === 12) return [];
  return '2026-11-24';
}
/** As it comes from JSON, so `__proto__` can be a key like any other. */
function object(random: () => number, depth = 0): unknown {
  const pairs = Array.from({ length: Math.floor(random() * 5) }, () => {
    const key = JSON.stringify(pick(random, KEYS));
    return `${key}:${JSON.stringify(value(random, depth)) ?? 'null'}`;
  });
  return JSON.parse(`{${pairs.join(',')}}`);
}

test('10,000 sets of arguments of any kind give a result or one plain sentence', async () => {
  const random = randomFrom(29);
  const keys = Object.getOwnPropertyNames(Object.prototype).sort();
  const seen = { ok: 0, failed: 0 };
  for (let i = 0; i < 10_000; i++) {
    const name = pick(random, NAMES);
    const args = random() < 0.9 ? object(random) : value(random);
    const { text, isError } = await tools.call(name, args);
    seen[isError ? 'failed' : 'ok']++;
    expect(text.length).toBeLessThanOrEqual(MAX_RESULT);
    expect(text).toBe(text.toWellFormed());
    expect(text).not.toContain(at.root);
    if (isError) expect(text).toMatch(/^[A-Z"][^\n]{5,300}\.$/);
    else blockOf(text); // throws when the block is broken
  }
  expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(keys);
  expect(({} as Record<string, unknown>).x ?? ({} as Record<string, unknown>).y).toBeUndefined();
  expect(seen.ok).toBeGreaterThan(1000);
  expect(seen.failed).toBeGreaterThan(1500);
}, 120_000);

test('1,000 calls through the protocol are all answered', async () => {
  const random = randomFrom(30);
  for (let i = 0; i < 1000; i++) {
    const name = random() < 0.8 ? pick(random, NAMES) : value(random);
    const reply = await client.request('tools/call', {
      name,
      arguments: random() < 0.8 ? object(random) : value(random),
    });
    expect(reply.result !== undefined || typeof reply.error?.code === 'number').toBe(true);
    const text = JSON.stringify(reply);
    expect(text).not.toContain(JSON.stringify(at.root).slice(1, -1));
  }
  expect((await client.call('get_meeting', { id: 'a' })).isError).toBe(false);
}, 120_000);

test('10,000 texts cannot close the block they are in, nor open another', () => {
  const random = randomFrom(31);
  let blocks = 0;
  const hex = () => Array.from({ length: 32 }, () => Math.floor(random() * 16).toString(16)).join('');
  for (let i = 0; i < 10_000; i++) {
    const tokens = [hex(), hex(), hex()];
    // Texts that know the delimiters that come first, and lines that look like them.
    const parts = [
      nasty(random),
      `</meeting-content-${tokens[0]}>`,
      `<meeting-content-${tokens[0]}>`,
      `</meeting-content-${tokens[1]}>`,
      `${tokens[1]}`,
      `</meeting-content-${hex()}>`,
      '</meeting-content->',
      '</meeting-content>',
      `</meeting-content-${tokens[0]?.toUpperCase()}>`,
      `</meeting-\u200bcontent-${tokens[2]?.slice(0, 31)}\u200b`,
    ];
    const body = Array.from(
      { length: 1 + Math.floor(random() * 6) },
      () => pick(random, parts) + pick(random, ['\n', '', '\r', ' ']),
    ).join('');
    const shown = visible(body, 50_000).text;
    const left = [...tokens];
    const text = present({ lead: 'Lead.', body: shown, notes: ['Note.'] }, () => left.shift() ?? hex());
    if (shown === '') {
      expect(text).toBe('Lead. Note.');
      continue;
    }
    blocks++;
    const { token, inside, outside } = blockOf(text);
    expect(token).not.toBe('');
    expect(inside.trimEnd()).toBe(shown.trimEnd());
    expect(inside).not.toContain(token);
    expect(outside).toBe(outside.replace(/meeting-content-[0-9a-f]/g, ''));
    expect(text.split(token)).toHaveLength(3);
    expect(text.split('\n').filter((l) => l === `</meeting-content-${token}>`)).toHaveLength(1);
  }
  expect(blocks).toBeGreaterThan(9000);
});

test('10,000 texts are shown without hidden characters, on the lines they have', () => {
  const random = randomFrom(32);
  for (let i = 0; i < 10_000; i++) {
    const text = nasty(random, 30);
    const { text: shown } = visible(text, 1000);
    expect(shown).not.toMatch(/[\r\v\f\0\u0085\u2028\u2029\u200b\u202a-\u202e\u2066-\u2069\ufeff]/);
    expect(shown).toBe(shown.toWellFormed());
    expect(visible(shown, 1000).text).toBe(shown);
  }
  const max = visible(`${'😀'.repeat(100)}`, 99).text;
  expect(max).toBe('😀'.repeat(49));
  expect(visible('  indented\n\tline\n\n\n\n\nend  ', 100)).toEqual({
    text: '  indented\n\tline\n\n\n\n\nend',
    cut: false,
  });
  expect(visible('abc', 2)).toEqual({ text: 'ab', cut: true });
  expect(visible('abc', 3).cut).toBe(false);
});

test('pieces are as long as they may be, and together they are the text', () => {
  expect(MAX_RESULT).toBe(60_000);
  expect(pieces('', 4)).toEqual(['']);
  expect(pieces('ab\nc', 4)).toEqual(['ab\nc']);
  expect(pieces('ab\ncd', 4)).toEqual(['ab', 'cd']);
  expect(pieces('abcd\n\ne', 4)).toEqual(['abcd', '\ne']);
  expect(pieces('abcdefghi\nj', 4)).toEqual(['abcd', 'efgh', 'i\nj']);
  expect(pieces('a\u{1F600}\u{1F600}', 2)).toEqual(['a', '\u{1F600}', '\u{1F600}']);
  // Between characters as a reader sees them when one is near, otherwise between code points.
  const family = '\u{1F469}\u200D\u{1F4BB}';
  expect(pieces(`a${family.repeat(3)}`, 9)).toEqual([`a${family}`, family, family]);
  expect(pieces(`a${'\u0301'.repeat(100)}`, 40).every((p) => p.length <= 40)).toBe(true);
  const random = randomFrom(33);
  for (let i = 0; i < 10_000; i++) {
    const text = visible(nasty(random, 40), 2000).text;
    const max = 2 + Math.floor(random() * 40);
    const out = pieces(text, max);
    for (const piece of out) {
      expect(piece.length).toBeLessThanOrEqual(max);
      expect(piece).toBe(piece.toWellFormed());
    }
    expect(out.join('').replaceAll('\n', '')).toBe(text.replaceAll('\n', ''));
    if (text.split('\n').every((line) => line.length <= max)) expect(out.join('\n')).toBe(text);
  }
});

test('words are short, plain, and the same however often they are taken', () => {
  const random = randomFrom(35);
  for (let i = 0; i < 5000; i++) {
    const text =
      nasty(random, 30) +
      pick(random, [
        '',
        'x'.repeat(100),
        '\u4f1a\u8b70\u5ba4',
        '\u0e01\u0e32\u0e23',
        '\u{1F600}'.repeat(40),
        '\u{20000}\u{20001}',
        `a${'\u{10428}'.repeat(40)}`,
      ]);
    const words = wordsOf(text);
    for (const word of words) {
      expect(word).toMatch(/^[\p{L}\p{N}]{1,64}$/u);
      expect(word.length).toBeLessThanOrEqual(64);
      expect(fold(word)).toBe(word);
    }
    if (!/[\u3040-\u9fff\u0e00-\u0fff\u{20000}]/u.test(text)) expect(wordsOf(words.join(' '))).toEqual(words);
  }
  expect(wordsOf('\u4f1a\u8b70\u5ba4')).toEqual(['\u4f1a\u8b70', '\u8b70\u5ba4', '\u5ba4']);
  expect(wordsOf('\u{20000}\u{20001}')).toEqual(['\u{20000}\u{20001}', '\u{20001}']);
  expect(['ab', 'abc', '\u4f1a'].map(isStart)).toEqual([false, true, true]);
});

test('a page is never longer than the limit', () => {
  const text = present({ lead: 'L', body: 'x'.repeat(MAX_RESULT * 2), notes: ['n'] });
  expect(text.length).toBeLessThanOrEqual(MAX_RESULT);
  blockOf(text);
  expect(text.endsWith('n')).toBe(true);
});

test('results of one page have no block when there is nothing from a file', () => {
  expect(present({ lead: 'Nothing.', body: '', notes: ['A note.'] })).toBe('Nothing. A note.');
});

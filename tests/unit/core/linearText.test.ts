import { expect, test } from 'vitest';
import { quoteText } from '../../../src/core/claude/plainText.ts';
import { fenceReader } from '../../../src/core/meetingFile/fences.ts';
import { meetingFilename } from '../../../src/core/meetingFile/filename.ts';
import { readId } from '../../../src/core/meetingFile/format.ts';
import { parseActionItems } from '../../../src/core/meetingFile/index.ts';
import { readOwnedSection, safeText } from '../../../src/core/meetingFile/sections.ts';
import { trimEndOf, trimOf } from '../../../src/core/trimChars.ts';
import { shown, sized } from '../seeds.ts';
import { growsBy, pick, processorTime, randomFrom } from './claude/nasty.ts';

const N = 100_000;
// Seeded comparisons with the old expressions: 100,000 each with ANOTACAI_SEEDS set, 10,000 otherwise.
const SEEDS = sized(100_000, 10_000);
const START = '2026-11-24T15:00:00Z';
const summary = (body: string) => `<!-- anotacai:summary -->\n${body}\n<!-- /anotacai:summary -->\n`;

// Each of these took from most of a second to half a minute at its full size. They take a few milliseconds now.
test.each<[string, number, (size: number) => unknown]>([
  [
    'dots inside a title',
    N,
    (n) => meetingFilename({ title: `https://${'.'.repeat(n)}x`, start: START }, new Set()),
  ],
  [
    'spaces and dots inside a title',
    N,
    (n) => meetingFilename({ title: `a${' .'.repeat(n / 2)}x`, start: START }, new Set()),
  ],
  ['line breaks inside a line', N, (n) => fenceReader().outside(`${'\r'.repeat(n)}x`)],
  ['spaces after a comment opens, written', N, (n) => safeText(`<!--${' '.repeat(n)}x`)],
  ['spaces after an escaped comment opens, written', N, (n) => safeText(`&amp;lt;!--${' '.repeat(n)}x`)],
  [
    'spaces after a comment opens, read',
    N,
    (n) => readOwnedSection(summary(`<!--${' '.repeat(n)}x`), 'Summary'),
  ],
  ['blank lines inside a section, written', N, (n) => safeText(`a${'\n'.repeat(n)}b`)],
  [
    'blank lines inside a section, read',
    N,
    (n) => readOwnedSection(summary(`a${'\n'.repeat(n)}b`), 'Summary'),
  ],
  ['spaces inside the id of a broken file', 16_000, (n) => readId(`id: a${' '.repeat(n)}b\n`)],
  [
    'marks inside 40 web addresses',
    3900,
    (n) => {
      for (let i = 0; i < 40; i++) quoteText(`https://${';'.repeat(n)}x`, 4000);
    },
  ],
  ['a long line of action items', N, (n) => parseActionItems(`- [ ] x${' (a'.repeat(n / 3)}`)],
  ['a long line of brackets', N, (n) => parseActionItems(`${'['.repeat(n)}x`)],
])('a long text does not take long: %s', (_name, size, work) => {
  expect(processorTime(() => work(size))).toBeLessThan(500);
  expect(growsBy(8, size / 4, (n) => () => work(n))).toBe(true);
});

/** A run of characters that the patterns below care about. */
function odd(random: () => number, pieces: readonly string[], max: number): string {
  let out = '';
  const size = Math.floor(random() * max);
  while (out.length < size)
    out += pick(random, pieces).repeat(random() < 0.1 ? 1 + Math.floor(random() * 20) : 1);
  return out.slice(0, size);
}

// The expressions that were replaced, to compare with.
const OLD_ENDS: [string, RegExp][] = [
  ['. ', /[. ]+$/],
  ['\r\n', /[\r\n]+$/],
  ['.,;:!?_-', /[.,;:!?_-]+$/],
];

test.each(OLD_ENDS)(
  `taking %j off the end gives what the expression gave (${shown(SEEDS)} seeded texts)`,
  (chars, old) => {
    const random = randomFrom(15);
    const pieces = [
      ...chars,
      ...chars,
      'a',
      ' ',
      '\n',
      '\t',
      '\u00a0',
      '\u3002',
      'ã',
      '\u{1F469}',
      '\ud800',
      '…',
    ];
    for (let n = 0; n < SEEDS; n++) {
      const text = odd(random, pieces, 30);
      expect(trimEndOf(text, chars)).toBe(text.replace(old, ''));
    }
  },
);

test(`taking line breaks off both ends gives what the expression gave (${shown(SEEDS)} seeded texts)`, () => {
  const random = randomFrom(138);
  for (let n = 0; n < SEEDS; n++) {
    const text = odd(random, ['\n', '\n', '\n', 'a', ' ', '\r', '\u2028'], 12);
    expect(trimOf(text, '\n')).toBe(text.replace(/^\n+|\n+$/g, ''));
  }
});

/** As before: what meetingFilename made of a title. */
function oldTitle(title: string, room: number): string {
  const REPLACED = /[<>:"/\\|?*\p{Cc}\p{Cs}\u2028\u2029\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;
  const stripEnd = (s: string): string => s.replace(/[. ]+$/, '');
  const bytes = (s: string): number => new TextEncoder().encode(s).length;
  const text = stripEnd(title.normalize('NFC').replace(REPLACED, ' ').replace(/\s+/g, ' ').trim());
  if (bytes(text) <= room) return stripEnd(text) || 'Meeting';
  let out = '';
  let size = 0;
  for (const { segment } of new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(text)) {
    size += bytes(segment);
    if (size > room) break;
    out += segment;
  }
  return stripEnd(out) || 'Meeting';
}

const WORDS = [
  ...[
    'Client',
    ' ',
    ' ',
    ' ',
    'Cadence',
    '2026',
    '-',
    ', ',
    'Reunião',
    'ação',
    '(',
    ')',
    '1:1',
    'Q&A',
    '.',
    '...',
  ],
  ...[
    '. ',
    ' .',
    '\t',
    '\n',
    '\r\n',
    '\u00a0',
    '\u3000',
    '/',
    '\\',
    ':',
    '"',
    '*',
    '?',
    '<',
    '>',
    '|',
    '\0',
    '\u0085',
  ],
  ...['\u200b', '\u200d', '\u202e', '\ufeff', '\u2028', '\ud800', '\udc00', '\u0301', 'e\u0301', '\u{1F469}'],
  ...[
    '\u{1F469}\u200d\u{1F4BB}',
    '\u{1F1E7}\u{1F1F7}',
    '\u1100\u1161',
    '\u1100',
    '\u0915\u094d\u0937',
    '\u0600',
    '会議',
    'İ',
  ],
];

test(`file names are what they were (${shown(SEEDS)} seeded titles)`, () => {
  const random = randomFrom(40);
  for (let n = 0; n < SEEDS; n++) {
    const title = odd(random, WORDS, 301);
    const expected = `2026-11-24 1500 ${oldTitle(title, 200 - 16 - 3)}.md`;
    expect(meetingFilename({ title, start: START }, new Set()), JSON.stringify(title)).toBe(expected);
  }
});

test(`code blocks are where they were, whatever ends the lines (${shown(SEEDS)} seeded lines)`, () => {
  const random = randomFrom(22);
  const pieces = ['```', '~~~', '- ', '  ', '1. ', 'x', '\r', '\r', '\n', ' ', '\t', '> '];
  for (let n = 0; n < 10_000; n++) {
    const [given, trimmed] = [fenceReader(), fenceReader()];
    for (let i = 0; i < 10; i++) {
      const line = odd(random, pieces, 12);
      expect(given.outside(line)).toBe(trimmed.outside(line.replace(/[\r\n]+$/, '')));
    }
    expect(given.openFence()).toEqual(trimmed.openFence());
  }
});

const OLD_IN_TEXT = /(<|&(?:amp;)*lt;)(?=!--\s*\/?\s*anotacai:)/gi;
const oldEscape = (text: string): string =>
  text.replace(OLD_IN_TEXT, (m) => (m === '<' ? '&lt;' : `&amp;${m.slice(1)}`));
const oldUnescape = (text: string): string =>
  text.replace(OLD_IN_TEXT, (m) => (m === '<' ? m : /^&lt;$/i.test(m) ? '<' : `&${m.slice('&amp;'.length)}`));

test(`text that looks like a marker is escaped and read as before (${shown(SEEDS)} seeded texts)`, () => {
  const random = randomFrom(116);
  const pieces = [
    '<',
    '&lt;',
    '&LT;',
    '&amp;',
    '&amp;lt;',
    '!--',
    '!-- ',
    ' ',
    '\n',
    '\u00a0',
    '/',
    ' / ',
    'anotacai:',
    'ANOTACAI:',
    'x',
    '<!-- anotacai:',
    '<!--/anotacai:',
  ];
  for (let n = 0; n < SEEDS; n++) {
    const text = odd(random, pieces, 60).replaceAll('\n', '\u2028'); // line breaks are the next test's
    const seen = JSON.stringify(text);
    const trimmed = (s: string) => s.replace(/^\n+|\n+$/g, '');
    expect(safeText(text), seen).toBe(trimmed(oldEscape(text)));
    expect(readOwnedSection(summary(`x${text}x`), 'Summary'), seen).toBe(`${oldUnescape(`x${text}x`)}`);
  }
});

test(`the id of a broken file is what it was (${shown(SEEDS)} seeded files)`, () => {
  const random = randomFrom(57);
  const old = /^[ \t]*id[ \t]*:[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^\s#"'][^\r\n]*?))[ \t]*(?:#.*)?\r?$/m;
  const pieces = [
    'id:',
    'id: ',
    'id : ',
    '\tid',
    ' ',
    ' ',
    '\t',
    '\n',
    '\r\n',
    '\r',
    '\u2028',
    '"',
    "'",
    '#',
    ' #',
    'a',
    'b c',
    ':',
    '\u00a0',
    '\v',
    '\u2029',
    'x: ',
    '[',
    '-',
  ];
  let found = 0;
  for (let n = 0; n < SEEDS; n++) {
    const text = odd(random, pieces, 40);
    const m = old.exec(text);
    const id = m?.[1] ?? m?.[2] ?? m?.[3];
    if (id !== undefined) found++;
    expect(readId(text), JSON.stringify(text)).toEqual({ id, broken: true });
  }
  expect(found).toBeGreaterThan(SEEDS / 10);
});

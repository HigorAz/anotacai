import { posix, win32 } from 'node:path';
import { expect, test } from 'vitest';
import {
  cutWords,
  fileLink,
  inlineText,
  nameText,
  quoteText,
} from '../../../../src/core/claude/plainText.ts';
import { cleanLine } from '../../../../src/core/display/title.ts';
import { sized } from '../../seeds.ts';
import { growsBy, HUGE_CHARACTERS, nasty, processorTime, randomFrom, unescaped } from './nasty.ts';
import { FOREIGN, parsed, splitLinks } from './parsed.ts';

test.each([
  ['plain text, R&D, 50% (of 3) at 15:00!', 'plain text, R&D, 50% (of 3) at 15:00!'],
  ['snake_case and ana_souza@example.com', 'snake_case and ana_souza@example.com'],
  ['a\nb\r\nc\u2028d\te', 'a b c d e'],
  ['# heading', '\\# heading'],
  ['- [ ] task', '\\- \\[ \\] task'],
  ['+ item', '\\+ item'],
  ['=== ', '\\=\\=\\='],
  ['1. first', '1\\. first'],
  ['12) first', '12\\) first'],
  ['> quote', '&gt; quote'],
  ['**bold** _it_ ~~no~~ `code`', '\\*\\*bold\\*\\* \\_it\\_ \\~\\~no\\~\\~ \\`code\\`'],
  ['[a](https://example.com)', '\\[a\\](https\\://example.com)'],
  ['![[note]] #tag', '!\\[\\[note\\]\\] \\#tag'],
  ['<!-- anotacai:start -->', '&lt;!-- anotacai\\:start --&gt;'],
  ['&lt;b&gt; &#60; &nope', '&amp;lt;b&amp;gt; &amp;\\#60; &nope'],
  ['%%hidden%% 5%', '\\%\\%hidden\\%\\% 5%'],
  ['$$x$$ | y', '\\$\\$x\\$\\$ \\| y'],
  ['C:\\x', 'C\\:\\\\x'],
  ['1file:///x a1:b 15:00', '1file\\:///x a1\\:b 15:00'],
  ['javascript:alert(1) file:///x', 'javascript\\:alert(1) file\\:///x'],
  ['key:: value ::', 'key\\:\\: value \\:\\:'],
  ['a::b :::', 'a\\:\\:b \\:\\:\\:'],
  ['Status:', 'Status\\:'],
  ['==high== a=b', '\\=\\=high\\=\\= a=b'],
  ['text ^id', 'text \\^id'],
  ['a\u202eb\u200bc\0d', 'abcd'],
  ['\ud800x', 'x'],
])('text stays text: %j', (text, expected) => {
  expect(inlineText(text)).toBe(expected);
});

test.each([
  ['see https://example.com/a_b?x=1&y=2.', 'see <https://example.com/a_b?x=1&y=2>.'],
  ['[a](https://example.com/x)', '\\[a\\](<https://example.com/x>)'],
  ['<https://example.com/x>', '&lt;<https://example.com/x>&gt;'],
  ['http://example.com/%zz', '<http://example.com/%25zz>'],
  ['https://exämple.com/ã', '<https://xn--exmple-cua.com/%C3%A3>'],
  ['https://example.com/a::b', '<https://example.com/a%3A%3Ab>'],
  ['https:// https:///', 'https\\:// https\\:///'],
  ['file:///x ftp://example.com javascript:x', 'file\\:///x ftp\\://example.com javascript\\:x'],
  ['javascript:https://example.com', 'javascript\\:<https://example.com/>'],
])('web addresses can be links, other schemes cannot: %s', (text, expected) => {
  expect(inlineText(text, true)).toBe(expected);
});

// Seeded tests: full size with ANOTACAI_SEEDS set, fewer (never under 1,000) otherwise.
const SEEDS_5K = sized(5000, 1000);
const SEEDS_10K = sized(10_000, 1000);
const SEEDS_20K = sized(20_000, 2000);

test('no text breaks out of its line (seeded)', () => {
  const random = randomFrom(271);
  for (let i = 0; i < SEEDS_20K; i++) {
    const text = nasty(random);
    for (const links of [false, true]) {
      const out = inlineText(text, links);
      const bare = unescaped(out);
      const seen = JSON.stringify([text, out]);
      expect(out, seen).not.toMatch(/[\r\n\u2028\u2029\p{Cs}\0]|<!--|-->/u);
      expect(bare.replace(/<https?:\/\/[!-;=?-~]+>/g, links ? '' : 'BAD'), seen).not.toMatch(
        /[`*[\]~|<>$]|%%|BAD|&#?\w+;(?<!&(?:lt|gt|amp);)/,
      );
      expect(bare.replace(/<https?:[^>]*>/g, ' '), seen).not.toMatch(/[a-z][a-z0-9+.-]*:[\w/]/i);
      expect(out, seen).not.toMatch(/^(?:[-+=#>]|\d+[.)])/);
      expect(bare, seen).not.toMatch(/::|:$|\^/);
      expect(bare.replace(/<https?:[^>]*>/g, ' '), seen).not.toContain('==');
    }
  }
});

test('text is cut on a word boundary that is near, the mark included in the length', () => {
  expect(cutWords('one two three', 13)).toBe('one two three');
  expect(cutWords('one two three', 12)).toBe('one two…');
  expect(cutWords('one two three', 8)).toBe('one two…');
  expect(cutWords('one two three', 7)).toBe('one…');
  expect(cutWords('unbroken', 5)).toBe('unbr…');
});

test('text without spaces is cut inside, not dropped', () => {
  expect(cutWords(`a ${'x'.repeat(5000)}`, 4000)).toBe(`a ${'x'.repeat(3997)}…`);
  expect(cutWords(`a\n${'ã'.repeat(5000)} b`, 200)).toBe(`a\n${'ã'.repeat(197)}…`);
  expect(cutWords(`${'x'.repeat(170)} ${'y'.repeat(500)}`, 200)).toBe(`${'x'.repeat(170)}…`);
  expect(cutWords(`${'x'.repeat(150)} ${'y'.repeat(500)}`, 200)).toBe(
    `${'x'.repeat(150)} ${'y'.repeat(48)}…`,
  );
});

test('limits count code points, and a character is kept whole when its edge is near', () => {
  const points = (s: string) => Array.from(s).length;
  expect(cutWords('😀'.repeat(200), 200)).toBe('😀'.repeat(200));
  expect(cutWords('😀'.repeat(201), 200)).toBe(`${'😀'.repeat(199)}…`);
  const family = '👩‍👩‍👧‍👦'; // 7 code points
  expect(cutWords(family.repeat(29), 200)).toBe(`${family.repeat(28)}…`);
  const pile = `a${'\u0301'.repeat(5000)}`; // one character that a reader sees
  expect(points(cutWords(pile, 200))).toBe(200);
  expect(points(cutWords(`${'x'.repeat(50)}${pile}`, 200))).toBe(200); // its edge is too far back
  expect(points(cutWords('🏽\u200d'.repeat(5000), 4000))).toBeLessThanOrEqual(4000);
  expect(points(quoteText('👩‍👩‍👧‍👦'.repeat(2000), 4000).split('\n')[0] ?? '')).toBeLessThanOrEqual(4002);
});

test.each(HUGE_CHARACTERS)('a huge character and 10 huge names take under 100 ms: %s', (_name, huge) => {
  expect(processorTime(() => cutWords(huge, 200))).toBeLessThan(100);
  expect(
    processorTime(() => {
      for (let i = 0; i < 10; i++) nameText(huge);
    }),
  ).toBeLessThan(100);
  expect(processorTime(() => quoteText(huge.repeat(2), 4000))).toBeLessThan(100);
  expect(Array.from(cutWords(huge, 200)).length).toBeGreaterThan(160);
  expect(growsBy(8, 25_000, (n) => () => cutWords(huge.slice(0, n), 200))).toBe(true);
  expect(growsBy(8, 25_000, (n) => () => nameText(huge.slice(0, n)))).toBe(true);
  expect(growsBy(8, 25_000, (n) => () => quoteText(huge.slice(0, n), 4000))).toBe(true);
});

test('only the start of a text is looked at: 2,000 code units of a name, 50,000 of others', () => {
  const hidden = (n: number) => `${'\u200b'.repeat(n)}x`;
  expect([nameText(hidden(1999)), nameText(hidden(2000))]).toEqual(['x', '']);
  expect([inlineText(hidden(49_999)), inlineText(hidden(50_000))]).toEqual(['x', '']);
  expect([quoteText(hidden(49_999), 10), quoteText(hidden(50_000), 10)]).toEqual(['> x', '']);
});

test('the edge of a character counts up to 20 code points back', () => {
  const one = (points: number) => `\u{1F469}${'\u200d\u{1F469}'.repeat((points - 1) / 2)}`;
  expect(Array.from(one(31))).toHaveLength(31);
  const before = 'x'.repeat(50);
  for (const back of [1, 5, 6, 19, 20]) {
    expect(cutWords(`${before}${one(31)}tail`, 51 + back), String(back)).toBe(`${before}…`);
  }
  expect(Array.from(cutWords(`${before}${one(31)}tail`, 51 + 21))).toHaveLength(51 + 21);
  expect(cutWords(`${before}${one(31)}tail`, 50 + 32)).toBe(`${before}${one(31)}…`); // the cut is at its end
});

test('a character is kept whole also when what makes it one comes after the cut', () => {
  const flags = '\u{1F1E7}\u{1F1F7}'.repeat(150);
  expect(cutWords(flags, 200)).toBe(`${'\u{1F1E7}\u{1F1F7}'.repeat(99)}…`);
  expect(cutWords(`${'e\u0301'.repeat(150)}`, 201)).toBe(`${'e\u0301'.repeat(100)}…`);
});

test('a cut is never longer than asked, nor much shorter, and is the start of the text (seeded)', () => {
  const random = randomFrom(404);
  for (let n = 0; n < SEEDS_5K; n++) {
    const text = cleanLine(nasty(random, 60).toWellFormed());
    const max = 5 + Math.floor(random() * 100);
    const out = cutWords(text, max);
    const seen = JSON.stringify([text, max, out]);
    const size = Array.from(out).length;
    if (Array.from(text).length <= max) expect(out, seen).toBe(text);
    else {
      expect(size, seen).toBeLessThanOrEqual(max);
      expect(size, seen).toBeGreaterThan(max - 65);
      expect(out.endsWith('…') && text.startsWith(out.slice(0, -1)), seen).toBe(true);
      expect(out.isWellFormed(), seen).toBe(true);
    }
  }
});

test('an address that was cut is not a link', () => {
  const address = `https://example.com/${'x'.repeat(5000)}`;
  const out = quoteText(`Join ${address}`, 4000);
  expect(out).toMatch(/^> Join https\\:\/\/example\.com\/x+…\n/);
  expect(splitLinks(parsed(out)).web).toEqual([]);
});

test('quoted text keeps its lines, each of them inside the quote', () => {
  expect(quoteText('Hi\r\n\r\n\r\n\r\n  # Agenda\n- one\n', 100)).toBe('> Hi\n>\n> \\# Agenda\n> \\- one');
  expect(quoteText(' \n\u200b\n', 100)).toBe('');
});

test('long quoted text is cut at the limit on a word boundary and says so', () => {
  const words = Array.from({ length: 2000 }, (_, i) => `w${i}`).join(' ');
  const out = quoteText(words, 4000);
  const [first = '', ...rest] = out.split('\n');
  expect(first.length - 2).toBeLessThanOrEqual(4000);
  expect(first.length - 2).toBeGreaterThan(3990);
  expect(words.startsWith(`${first.slice(2, -1)} `)).toBe(true);
  expect(first.endsWith('…')).toBe(true);
  expect(rest.join('\n')).toBe('\nThe invite is longer than this.');
  expect(quoteText('x '.repeat(5_000_000), 4000).length).toBeLessThan(4100);
});

test('only text that is left out makes a quote say it is longer', () => {
  const longer = 'The invite is longer than this.';
  const at = (tail: string) => quoteText(`Hi${tail}`, 4000);
  for (const blank of ['\n', '\r\n', ' ', '\t', '\u00a0', '\u200b', '\0', ' \n\u200b']) {
    expect(at(blank.repeat(60_000)), JSON.stringify(blank)).toBe('> Hi');
    expect(at(`${blank.repeat(60_000)}x`), JSON.stringify(blank)).toBe(`> Hi\n\n${longer}`);
  }
  expect(at('\n'.repeat(1000))).toBe('> Hi');
  for (const gone of ['\ufffd', '\ud800', '\udc00', '\ufffd \u200b']) {
    expect(quoteText('x'.repeat(50_000) + gone.repeat(10), 60_000), JSON.stringify(gone)).toBe(
      `> ${'x'.repeat(50_000)}`,
    );
    expect(at(gone.repeat(60_000)), JSON.stringify(gone)).toBe('> Hi');
  }
  // A character at the limit that would be cut in half is left out whole, and said to be.
  const half = quoteText(`${'x'.repeat(49_999)}\u{1F469}`, 60_000);
  expect(half).toBe(`> ${'x'.repeat(49_999)}\n\n${longer}`);
});

test('a quote never ends early (seeded)', () => {
  const random = randomFrom(272);
  for (let i = 0; i < SEEDS_5K; i++) {
    const out = quoteText(nasty(random, 30), 4000);
    for (const line of out === '' ? [] : out.split('\n')) expect(line).toMatch(/^>(?: \S.*)?$/u);
    expect(out).not.toMatch(/\r|<!--|-->/);
  }
});

test.each([
  ['2026-11-17 1500 Client Cadence.md', '2026-11-17%201500%20Client%20Cadence.md'],
  ["a(b) [c] #1 100% & 'd'*!~.md", 'a%28b%29%20%5Bc%5D%20%231%20100%25%20%26%20%27d%27%2A%21%7E.md'],
  ['ação 👩‍💻.md', 'a%C3%A7%C3%A3o%20%F0%9F%91%A9%E2%80%8D%F0%9F%92%BB.md'],
  ['javascript:x.md', 'javascript%3Ax.md'],
])('a link to a note works from another folder: %s', (name, encoded) => {
  expect(decodeURIComponent(encoded)).toBe(name);
  const link = (from: string, to: string) => fileLink('A [title]', from, to, posix);
  expect(link('/m/briefs', `/m/${name}`)).toBe(`[A \\[title\\]](../${encoded})`);
  expect(link('/m/briefs', `/m/x (1)/${name}`)).toBe(`[A \\[title\\]](../x%20%281%29/${encoded})`);
  expect(link('/m', `/m/${name}`)).toBe(`[A \\[title\\]](./${encoded})`);
  expect(link('/n/daily', `/m/${name}`)).toBe(`[A \\[title\\]](../../m/${encoded})`);
});

test('a title that has nothing to show gets a name', () => {
  for (const title of ['', ' ', '\ud800', '\u200b']) {
    expect(fileLink(title, '/m/briefs', '/m/a.md', posix)).toBe('[(No title)](../a.md)');
  }
});

test('links on Windows have forward slashes, and there is none to another drive', () => {
  const link = (from: string, to: string) => fileLink('A [title]', from, to, win32);
  expect(link('C:\\n\\daily', 'C:\\n\\meetings\\x y\\a.md')).toBe('[A \\[title\\]](../meetings/x%20y/a.md)');
  expect(link('C:\\n\\daily', 'D:\\m\\a.md')).toBe('A \\[title\\]');
  expect(link('C:\\n\\daily', '\\\\server\\share\\a.md')).toBe('A \\[title\\]');
});

test('what the template does not write is text to a Markdown reader (seeded)', () => {
  const random = randomFrom(611);
  for (let i = 0; i < SEEDS_10K; i++) {
    const text = nasty(random);
    const seen = JSON.stringify(text);
    const clean = cleanLine(text.toWellFormed().replaceAll('\uFFFD', ''));
    // Alone, in a heading, in a list and in a link: exactly the text itself is shown.
    const line = inlineText(text);
    if (clean === '') continue;
    const alone = parsed(line);
    expect(alone.counts, seen).toEqual({ document: 1, paragraph: 1, text: expect.any(Number) });
    const all = parsed(`# ${line}\n\n- ${line}\n\n[${line}](./x.md)`);
    expect(all.headings, seen).toEqual([{ level: 1, text: clean }]);
    expect(all.items, seen).toEqual([clean]);
    expect(all.links, seen).toEqual([{ to: './x.md', text: clean }]);
    expect(all.html, seen).toEqual([]);
    for (const kind of FOREIGN) expect(all.counts[kind], seen).toBeUndefined();
    // With links, only web addresses that show where they go.
    const linked = parsed(`- ${inlineText(text, true)}`);
    const { web, own } = splitLinks(linked);
    expect(own, seen).toEqual([]);
    for (const l of web) expect(l.text, seen).toMatch(/^https?:\/\//);
    expect([linked.headings, linked.html, linked.items.length], seen).toEqual([[], [], 1]);
    for (const kind of FOREIGN) expect(linked.counts[kind], seen).toBeUndefined();
  }
});

test('a quote is one quote of text to a Markdown reader (seeded)', () => {
  const random = randomFrom(612);
  for (let i = 0; i < SEEDS_5K; i++) {
    const text = nasty(random, 40);
    const seen = JSON.stringify(text);
    const out = quoteText(text, 4000);
    if (out === '') continue;
    const all = parsed(out);
    expect([all.headings, all.html, all.items, splitLinks(all).own], seen).toEqual([[], [], [], []]);
    expect(all.counts.block_quote, seen).toBe(1);
    for (const kind of FOREIGN) expect(all.counts[kind], seen).toBeUndefined();
  }
});

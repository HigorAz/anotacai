/** Same numbers for the same seed, on every machine. */
export function randomFrom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const pick = <T>(random: () => number, list: readonly T[]): T =>
  list[Math.floor(random() * list.length)] as T;

/** Pieces of text that mean something in Markdown, HTML, Obsidian or Anotaçaí files. */
const PIECES = [
  '\n',
  '\r\n',
  '\r',
  '\u2028',
  '\u0085',
  '\v',
  '\t',
  ' ',
  '    ',
  '\\',
  '\\\\',
  '`',
  '```',
  '~~~',
  '#',
  '## ',
  '# ',
  '- ',
  '* ',
  '+ ',
  '1. ',
  '9) ',
  '> ',
  '---',
  '===',
  '***',
  '|',
  '| --- |',
  '[',
  ']',
  '](',
  ')',
  '(',
  '![',
  '[[',
  ']]',
  '<',
  '>',
  '</p>',
  '<script>',
  '<!--',
  '-->',
  '<!-- anotacai:start -->',
  '<!-- /anotacai:summary -->',
  '%%',
  '$$',
  '==',
  '&lt;',
  '&#60;',
  '&',
  '_',
  '__',
  '**',
  'javascript:alert(1)',
  'file:///etc/passwd',
  'obsidian://open?x=1',
  'https://example.com/a_b?x=1&y=%20',
  'http://example.com',
  'HTTPS://EXAMPLE.COM/%zz',
  'https://',
  'mailto:ana@example.com',
  'data:text/html,x',
  '[x]: https://example.com',
  '[^1]',
  '#tag',
  '^id',
  '\u202e',
  '\u200b',
  '\ud800',
  '\udc00',
  '👩‍💻',
  'ã',
  'word',
  'Ana Souza',
  'id: x',
  '- [ ] item',
  '<https://example.com>',
  '<javascript:x>',
  '\0',
  '\ufeff',
  ':',
  '//',
] as const;

export function nasty(random: () => number, max = 12): string {
  let out = '';
  for (let n = Math.floor(random() * max); n >= 0; n--) out += pick(random, PIECES);
  return out;
}

/** What is left of a line of Markdown after its backslash escapes are taken out. */
export const unescaped = (text: string): string => text.replace(/\\[!-/:-@[-`{-~]/g, ' ');

/** Milliseconds of processor time of this thread, which other programs and the garbage collector do not change. */
export function processorTime(work: () => void): number {
  const start = process.threadCpuUsage();
  work();
  const { user, system } = process.threadCpuUsage(start);
  return (user + system) / 1000;
}

/**
 * Times work of a size and of 4 times that size, whatever the speed of the computer. `times` is how many times
 * longer the larger may take: linear work takes 4 times, quadratic work 16 times. The small work is repeated until
 * it takes 50 ms, since the clock of Windows moves in steps of 16 ms, and what takes under 5 ms counts as 5 ms.
 */
export function growsBy(times: number, size: number, prepare: (size: number) => () => unknown): boolean {
  const [small, large] = [prepare(size), prepare(4 * size)];
  small(); // the first run also compiles
  const once = processorTime(() => void small());
  const runs = Math.min(100, Math.max(1, Math.ceil(50 / Math.max(once, 0.5))));
  const timed = (work: () => unknown): number =>
    processorTime(() => {
      for (let run = 0; run < runs; run++) work();
    }) / runs;
  const best = (work: () => unknown): number => Math.max(5 / runs, Math.min(timed(work), timed(work)));
  // Each attempt times both sizes again: one fast reading of the small work alone once failed linear work on a busy
  // Windows runner. Quadratic work takes 16 times, twice the usual bound, so noise does not let it through.
  for (let attempt = 0; attempt < 3; attempt++) if (best(large) < times * best(small)) return true;
  return false;
}

/** One character as a reader sees it, about 100,000 code units long. */
export const HUGE_CHARACTERS: [string, string][] = [
  ['joined emoji', '\u{1F469}\u200d'.repeat(33_333)],
  ['joined emoji with a skin tone', '\u{1F469}\u{1F3FD}\u200d'.repeat(20_000)],
  ['marks', `a${'\u0301'.repeat(99_999)}`],
  ['Hangul', '\u1100'.repeat(100_000)],
  ['Indic', '\u0915\u094d'.repeat(50_000)],
  ['prefixes', '\u0600'.repeat(100_000)],
  ['flags', '\u{1F1E7}\u{1F1F7}'.repeat(25_000)],
];

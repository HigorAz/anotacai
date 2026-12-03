// Makes src/core/meetingFile/lookAlike.ts from Unicode's list of characters that look like others
// (confusables.txt of UTS #39, https://www.unicode.org/Public/security/latest/confusables.txt).
//
// Usage: node scripts/look-alike.ts <confusables.txt> [out file]
// The list is downloaded by hand and is not kept in the repository; the table is. Only what the app needs is
// taken: the characters that look like a letter of the labels the app writes itself (Me, Others, Speaker 1,
// Me (possible echo), (other)), like a digit or like a bracket. See meetingFile/format.ts, plainLetters.
import { readFileSync, writeFileSync } from 'node:fs';
import { isMain } from './is-main.ts';

/** The plain characters a look-alike may stand for: the letters of the app's labels, digits and brackets. */
export const PLAIN = 'abcehiklmoprstABCEHIKLMOPRST0123456789()';

/** What the list says of itself: its version, for the head of the table. */
export function versionOf(list: string): string {
  return /^# Version: (\S+)$/m.exec(list)?.[1] ?? 'unknown';
}

/**
 * Plain character to the characters that look like it, in code point order. Taken from the lines of the list
 * that give one character a look of one plain character. Left out: a plain ASCII character as the look-alike
 * (I for l, 0 for O: the labels are compared with those in mind, format.ts), and a look made of several
 * characters, but for "rn", which is how the list writes the look of m.
 */
export function tableFrom(list: string): Record<string, string> {
  const found = new Map<string, number[]>();
  for (const line of list.split('\n')) {
    const [source, target] = line.split('#')[0]?.split(';') ?? [];
    if (source === undefined || target === undefined) continue;
    const from = source.trim().split(/\s+/);
    const to = String.fromCodePoint(
      ...target
        .trim()
        .split(/\s+/)
        .map((hex) => Number.parseInt(hex, 16)),
    );
    const plain = to === 'rn' ? 'm' : to;
    const point = Number.parseInt(from[0] ?? '', 16);
    if (from.length !== 1 || Number.isNaN(point) || point < 0x80) continue;
    found.set(plain, [...(found.get(plain) ?? []), point]);
  }
  // Only the plain characters are asked for: a look of anything else is left behind here.
  return Object.fromEntries(
    Array.from(PLAIN)
      .filter((plain) => found.has(plain))
      .map((plain) => [plain, String.fromCodePoint(...[...new Set(found.get(plain))].sort((a, b) => a - b))]),
  );
}

const escaped = (text: string): string =>
  Array.from(text, (c) => `\\u{${(c.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`).join('');

/** The table as the module that is kept: every look-alike by its number, so that none hides in the file. */
export function moduleOf(list: string): string {
  const table = tableFrom(list);
  const count = Object.values(table).reduce((n, chars) => n + Array.from(chars).length, 0);
  const rows = Object.entries(table).map(([plain, chars]) => `  '${plain}': '${escaped(chars)}',`);
  return [
    '// Made by scripts/look-alike.ts: do not edit by hand.',
    `// From confusables.txt of Unicode ${versionOf(list)} (UTS #39), copyright Unicode, Inc., under the Unicode License v3:`,
    '// https://www.unicode.org/license.txt',
    `// ${count} characters that look like a letter of the labels Anotaçaí writes, like a digit or like a bracket.`,
    '',
    '/** A plain character, and the characters that look like it. */',
    '// biome-ignore format: one row per plain character',
    'export const LOOK_ALIKE: Readonly<Record<string, string>> = {',
    ...rows,
    '};',
    '',
  ].join('\n');
}

function main(): number {
  const [from, to = 'src/core/meetingFile/lookAlike.ts'] = process.argv.slice(2);
  if (from === undefined) {
    console.error('usage: node scripts/look-alike.ts <confusables.txt> [out file]');
    return 2;
  }
  writeFileSync(to, moduleOf(readFileSync(from, 'utf8')));
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main();

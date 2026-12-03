import { expect, test } from 'vitest';
import { moduleOf, PLAIN, tableFrom, versionOf } from '../../../scripts/look-alike.ts';
import { LOOK_ALIKE } from '../../../src/core/meetingFile/lookAlike.ts';

/** Characters by their numbers: a look-alike written out here would hide what is tested. */
const at = (...points: number[]): string => String.fromCodePoint(...points);

// Lines of Unicode's confusables.txt, version 18.0.0, as they stand there (© Unicode, Inc., Unicode License v3):
// what the table is made from, cut to the few that show each case. The whole list is not kept here.
const SLICE = `# confusables.txt
# Date: 2026-08-06, 01:05:35 GMT
# Version: 18.0.0
#
05AD ;	0596 ;	MA	# ( ֭ → ֖ ) HEBREW ACCENT DEHI → HEBREW ACCENT TIPEHA	#
0435 ;	0065 ;	MA	# ( е → e ) CYRILLIC SMALL LETTER IE → LATIN SMALL LETTER E	#
0395 ;	0045 ;	MA	# ( Ε → E ) GREEK CAPITAL LETTER EPSILON → LATIN CAPITAL LETTER E	#
039C ;	004D ;	MA	# ( Μ → M ) GREEK CAPITAL LETTER MU → LATIN CAPITAL LETTER M	#
041C ;	004D ;	MA	# ( М → M ) CYRILLIC CAPITAL LETTER EM → LATIN CAPITAL LETTER M	#
13B7 ;	004D ;	MA	# ( Ꮇ → M ) CHEROKEE LETTER LU → LATIN CAPITAL LETTER M	#
0049 ;	006C ;	MA	# ( I → l ) LATIN CAPITAL LETTER I → LATIN SMALL LETTER L	#
0030 ;	004F ;	MA	# ( 0 → O ) DIGIT ZERO → LATIN CAPITAL LETTER O	#
006D ;	0072 006E ;	MA	# ( m → rn ) LATIN SMALL LETTER M → LATIN SMALL LETTER R, LATIN SMALL LETTER N	#
217F ;	0072 006E ;	MA	# ( ⅿ → rn ) SMALL ROMAN NUMERAL ONE THOUSAND → LATIN SMALL LETTER R, LATIN SMALL LETTER N	# →m→
0261 ;	0067 ;	MA	# ( ɡ → g ) LATIN SMALL LETTER SCRIPT G → LATIN SMALL LETTER G	#
2CA7 ;	1D1B ;	MA	# ( ⲧ → ᴛ ) COPTIC SMALL LETTER TAU → LATIN LETTER SMALL CAPITAL T	# →т→
`;

test('the table is the look-alikes of the plain letters of the labels, of digits and of brackets', () => {
  expect(tableFrom(SLICE)).toEqual({
    e: at(0x435),
    // The list writes the look of m as "rn".
    m: at(0x217f),
    E: at(0x395),
    M: at(0x39c, 0x41c, 0x13b7),
  });
  expect(versionOf(SLICE)).toBe('18.0.0');
});

test('a plain character is no look-alike, nor is one of a letter no label has, nor of several characters', () => {
  const table = tableFrom(SLICE);
  // I for l, 0 for O and m itself are plain: the labels are compared with those in mind.
  for (const chars of Object.values(table)) expect(chars).not.toMatch(/[\0-\x7f]/);
  // g is in no label; a small capital T is not plain.
  expect(Object.keys(table).every((plain) => PLAIN.includes(plain))).toBe(true);
  for (const point of [0x261, 0x2ca7, 0x5ad])
    expect(Object.values(table).join('')).not.toContain(String.fromCodePoint(point));
});

test('what the slice gives is in the table that is kept, under the same plain character', () => {
  for (const [plain, chars] of Object.entries(tableFrom(SLICE)))
    for (const c of chars)
      expect(LOOK_ALIKE[plain], `${plain} ${c.codePointAt(0)?.toString(16)}`).toContain(c);
});

test('the table that is kept holds no plain character, and no character twice', () => {
  const all = Array.from(Object.values(LOOK_ALIKE).join(''));
  expect(all.length).toBeGreaterThan(500);
  expect(new Set(all).size).toBe(all.length);
  expect(all.every((c) => (c.codePointAt(0) ?? 0) >= 0x80)).toBe(true);
  // None that is not seen, or that sits on the letter before it: read as a letter (before the marks are
  // taken off a name), such a one would turn a label into a name that still shows as the label.
  expect(all.filter((c) => /[\p{Mn}\p{Me}\p{Cf}]/u.test(c))).toEqual([]);
  expect(Object.keys(LOOK_ALIKE).every((plain) => plain.length === 1 && PLAIN.includes(plain))).toBe(true);
});

test('the module is written with every look-alike by its number, and says where it is from', () => {
  const text = moduleOf(SLICE);
  expect(text).toContain("  'M': '\\u{39C}\\u{41C}\\u{13B7}',");
  expect(text).toContain('Unicode 18.0.0');
  expect(text).toContain('6 characters');
  // Nothing but ASCII and the app's own name in what is written.
  expect(text.replace('Anotaçaí', '')).toMatch(/^[\n -~]*$/);
});

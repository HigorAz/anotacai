import { nasty, pick } from '../claude/nasty.ts';

/** Pieces that mean something in YAML, or need more bytes written than they have. */
const YAML = [
  ...[
    '- ',
    ': ',
    ' #',
    '#',
    '{',
    '}',
    '[',
    ']',
    ',',
    '&a',
    '*a',
    '!',
    '!!str ',
    '|',
    '>',
    '%',
    '@',
    '`',
    '"',
    "'",
  ],
  ...[
    '\\',
    '---',
    '...',
    '? ',
    'null',
    '~',
    'true',
    '1',
    '0x1',
    '2026-11-24',
    '<<',
    '=',
    '\n',
    '\r',
    '\t',
    '\0',
    '\x01',
    '\x07',
    '\x1f',
  ],
  ...[
    '\x1b',
    '\x7f',
    '\x85',
    '\xa0',
    '\u2028',
    '\ufeff',
    '\u200b',
    '\ud800',
    '\udc00',
    '\u{1F469}\u200d\u{1F4BB}',
  ],
  ...[
    '\u{10FFFF}',
    'ã',
    'e\u0301',
    '\u{1F1E7}\u{1F1F7}',
    ' ',
    '  ',
    'Ana',
    'x@example.com',
    'id: x',
    '\n---\n',
  ],
];
export const hostile = (random: () => number, max: number): string => {
  let out = '';
  for (let n = Math.floor(random() * max); n > 0; n--) {
    out += random() < 0.2 ? nasty(random, 3) : pick(random, YAML).repeat(random() < 0.05 ? 300 : 1);
  }
  return out;
};

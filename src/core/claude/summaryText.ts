import { Parser } from 'commonmark';

// Makes the text Claude wrote safe to keep in a meeting file. The file is opened in Obsidian and similar apps, where
// an image is fetched, HTML is run, formulas can load things and some code is executed. The answer was paid for, so
// it is made safe rather than refused: characters are put in (a backslash or an entity) or replaced one for one,
// and no piece is ever taken out, because that could join its neighbors into something new. At the end a Markdown
// reader looks at the result, and only then can it be refused.

/** Control characters, and characters that hide or reorder text. Joiners and variation selectors are not here. */
const UNSEEN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it looks for
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;

/** Plain line ends, only characters that can be seen, and no spaces around it. */
export const cleaned = (text: string): string =>
  text.toWellFormed().replace(/\r\n/g, '\n').replace(UNSEEN, ' ').trim();

// What is refused

/** A marker of this app in any spelling, also written as text. */
const MARKER =
  /(?:<|&(?:amp;){0,9}(?:lt|#0{0,9}60|#x0{0,9}3c);)\s{0,20}!\s{0,20}-\s{0,20}-[\s-]{0,20}\/?\s{0,20}anotacai/i;

/** What a line may start with before its text: indents, quotes, list marks and checkboxes. */
const LINE_START = /[ \t>]+|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t])|\[[ xX]\](?=[ \t])/y;

/** Every place in a line where its text could start, one after the other. */
function* starts(line: string): Generator<number> {
  let at = 0;
  for (;;) {
    yield at;
    LINE_START.lastIndex = at;
    const found = LINE_START.exec(line);
    if (!found) return;
    at += found[0].length;
  }
}

const BIG_HEADING = /#{1,2}(?:[ \t]|$)/y;
function hasBigHeading(text: string): boolean {
  for (const line of text.split('\n')) {
    for (const at of starts(line)) {
      BIG_HEADING.lastIndex = at;
      if (BIG_HEADING.test(line)) return true;
    }
  }
  return false;
}

/** True for what is never in an ordinary answer. Both the text as it came and the cleaned one are looked at. */
export const isRefused = (text: string): boolean =>
  [text.replace(/\r\n/g, '\n'), cleaned(text)].some((t) => MARKER.test(t) || hasBigHeading(t));

// Lines

const isBlank = (c: string | undefined): boolean => c === ' ' || c === '\t';

/** Where the end of the line starts that has only one kind of rule mark and spaces. */
function ruleFrom(line: string): number {
  let mark: string | undefined;
  let at = line.length;
  for (; at > 0; at--) {
    const c = line[at - 1] as string;
    if (isBlank(c) || c === mark) continue;
    if (mark !== undefined || !'-=_*+'.includes(c)) break;
    mark = c;
  }
  return at;
}

/** Nobody quotes or nests deeper than this, and reading what does costs a lot. */
const MAX_DEPTH = 50;
/** Puts a backslash before the mark that would open one level too many. */
function escapeDepth(line: string): string {
  let depth = 0;
  for (const at of starts(line)) {
    let next = at;
    for (; ' \t>'.includes(line[next] ?? 'x'); next++) {
      if (line[next] === '>' && ++depth > MAX_DEPTH) return `${line.slice(0, next)}\\${line.slice(next)}`;
    }
    if (next > at || line[at] === '[') continue;
    const mark = /[-*+]|\d{1,9}/y;
    mark.lastIndex = at;
    const found = mark.exec(line)?.[0];
    if (found === undefined || ++depth <= MAX_DEPTH) continue;
    const before = /\d/.test(found) ? at + found.length : at;
    return `${line.slice(0, before)}\\${line.slice(before)}`;
  }
  return line;
}

/** A line that is a rule, an underline of a heading or frontmatter is text after this. */
function escapeLine(line: string): string {
  const rule = ruleFrom(line);
  for (const at of starts(line)) {
    const isRule = at >= rule && at < line.length && !isBlank(line[at]);
    if (isRule) return `${line.slice(0, at)}\\${line.slice(at)}`;
  }
  return line;
}

// Inside lines

const AT = /[@\uff20\ufe6b]/;
/** The same in disguise. */
const MAYBE_AT = /[@\uff20\ufe6b%&]/;
/** What ends the server part of an address. */
const AUTHORITY_END = /[/?#\s]/;

/**
 * Whether an address has something before its server that looks like a user name, asked for ever later places of a
 * text. What was already looked at is not looked at again.
 */
function userFinder(text: string, sign: RegExp): (from: number) => boolean {
  let seenTo = 0;
  let found = -1;
  return (from) => {
    if (from > seenTo || (from === 0 && seenTo === 0)) {
      found = -1;
      seenTo = from;
      for (; seenTo < text.length; seenTo++) {
        const c = text[seenTo] as string;
        if (AUTHORITY_END.test(c)) break;
        if (sign.test(c)) {
          found = seenTo;
          break;
        }
      }
    }
    return found >= 0;
  };
}

function isPlainAddress(address: string): boolean {
  const url = URL.parse(address);
  return url !== null && url.protocol === 'https:' && url.username === '' && url.password === '';
}

/**
 * The only kind of link that stays one, from its opening parenthesis: a plain https address, no spaces, brackets or
 * backslashes in it, and no parentheses but simple pairs. Bounded, so that a long text of half links costs little.
 */
const PLAIN_LINK =
  /\(https:\/\/[\p{L}\p{N}][\p{L}\p{N}.-]{0,252}(?::\d{1,5})?(?:[/?#](?:[^\s()<>[\]\\`"]|\([^\s()<>[\]\\`"]{0,200}\)){0,2000})?\)/uy;
function isPlainLink(text: string, at: number): boolean {
  PLAIN_LINK.lastIndex = at;
  const found = PLAIN_LINK.exec(text);
  return found !== null && isPlainAddress(found[0].slice(1, -1)); // the port, the numbers and the name make sense
}

const SCHEME_CHAR = /[a-z0-9+.-]/i;
function schemeBefore(text: string, at: number): string {
  let from = at;
  while (from > 0 && at - from < 30 && SCHEME_CHAR.test(text[from - 1] as string)) from--;
  return text.slice(from, at).toLowerCase();
}

/** Escapes what would do something. There is no code in a summary: every backtick is escaped. */
function escapeInline(text: string): string {
  const hasUser = userFinder(text, MAYBE_AT);
  let out = '';
  let slashes = 0; // directly before this character
  let tildesEnd = 0; // of a row of three or more
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    const before = text[i - 1];
    const after = text[i + 1];
    const isEscaped = slashes % 2 === 1;
    slashes = c === '\\' ? slashes + 1 : 0;
    let unsafe = false;
    switch (c) {
      case '<':
        out += '&lt;';
        continue;
      case '$':
        unsafe = true;
        break;
      case '[':
        unsafe = before === '!' || before === '[' || after === '[';
        break;
      case ']':
        unsafe = after === ':' || (after === '(' && !isPlainLink(text, i + 1));
        break;
      case '%':
        unsafe = before === '%' || after === '%';
        break;
      case '`':
        unsafe = true;
        break;
      case '~':
        if (i >= tildesEnd && text.startsWith('~~~', i)) {
          tildesEnd = i;
          while (text[tildesEnd] === '~') tildesEnd++;
        }
        unsafe = i < tildesEnd;
        break;
      case '.':
        unsafe = /^www$/i.test(text.slice(Math.max(0, i - 3), i)) && hasUser(i + 1);
        break;
      case ':':
        if (after === '/' && text[i + 2] === '/') {
          const scheme = schemeBefore(text, i);
          unsafe = scheme === 'https' || scheme === 'http' ? hasUser(i + 3) : scheme !== '';
        }
        break;
    }
    out += unsafe && !isEscaped ? `\\${c}` : c;
  }
  return out;
}

// Indented code

const parser = new Parser();
type Found = {
  type: string;
  level: number;
  destination: string | null;
  lines: [number, number];
};

/** What a Markdown reader makes of a text. */
function read(text: string): Found[] {
  const found: Found[] = [];
  const walker = parser.parse(text).walker();
  for (let e = walker.next(); e; e = walker.next()) {
    if (!e.entering) continue;
    const { type, level, destination } = e.node;
    const { sourcepos } = e.node as { sourcepos?: [[number, number], [number, number]] };
    found.push({
      type,
      level,
      destination,
      lines: [sourcepos?.[0][0] ?? 0, sourcepos?.[1][0] ?? 0],
    });
  }
  return found;
}

/** Spaces at the start of a line that do not make code: all but the first of a run are no-break spaces. */
const flatten = (line: string): string =>
  line.replace(/^(?:[ \t>]|[-*+](?=[ \t])|\d{1,9}[.)](?=[ \t]))+/, (start) =>
    start.replace(/\t/g, '\u00a0').replace(/(?<=[ \u00a0]) /g, '\u00a0'),
  );

const hasCode = (found: Found[]): boolean => found.some((f) => f.type === 'code_block');

/** A text without indented code, and what a reader makes of it. */
function escapeIndentedCode(text: string, fix: (line: string) => string): { text: string; found: Found[] } {
  const found = read(text);
  if (!hasCode(found)) return { text, found };
  const lines = text.split('\n');
  const inCode = new Set<number>();
  for (const {
    type,
    lines: [from, to],
  } of found) {
    if (type === 'code_block') for (let n = from; n <= to; n++) inCode.add(n - 1);
  }
  const some = lines.map((line, n) => (inCode.has(n) ? fix(line) : line)).join('\n');
  const after = read(some);
  if (!hasCode(after)) return { text: some, found: after };
  const all = lines.map(fix).join('\n');
  return { text: all, found: read(all) };
}

// The check of the result

/** A formula or code: a sign that is not escaped. */
const LIVE_SIGN = /(?:^|[^\\])(?:\\\\){0,200}[$`]/;
function hasUserAddress(text: string): boolean {
  const hasUser = userFinder(text, AT);
  for (const start of text.matchAll(/https?:\/\/|www\./gi))
    if (hasUser(start.index + start[0].length)) return true;
  return false;
}

/** Looks at the result only, by rule and as a Markdown reader sees it. */
export function isSafe(text: string, found = read(text)): boolean {
  if (/<|!\[|\[\[|%%|~~~/.test(text) || MARKER.test(text) || LIVE_SIGN.test(text) || hasUserAddress(text))
    return false;
  return found.every((f) => {
    if (f.type === 'heading') return f.level > 2;
    if (f.type === 'link') return isPlainAddress(f.destination ?? '');
    return !['html_inline', 'html_block', 'image', 'code', 'code_block'].includes(f.type);
  });
}

/** A cleaned text as it can be kept in a file, or undefined when it is not safe after all. */
export function madeSafe(text: string, fix = flatten): string | undefined {
  const lines = text.split('\n').map((line) => escapeLine(escapeDepth(line)));
  const safe = escapeIndentedCode(escapeInline(lines.join('\n')), fix);
  return isSafe(safe.text, safe.found) ? safe.text : undefined;
}

// Action items

const MARK = /^([ \t]*)(?:[-*+]|\d{1,2}[.)])[ \t]+(?:\[([ xX])\](?:[ \t]+|$))?/;
const MAX_INDENT = 8;

/** Without letter case, accents and punctuation. */
const folded = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const FOUND_EN =
  'identified|agreed|assigned|defined|recorded|mentioned|discussed|noted|found|set|captured|raised';
const FOUND_PT =
  'identificad[oa]s?|definid[oa]s?|registrad[oa]s?|mencionad[oa]s?|combinad[oa]s?|encontrad[oa]s?|atribuid[oa]s?|discutid[oa]s?';
const THING_PT = 'itens|item|acoes|acao|tarefas?|pendencias?|proximos? passos?|encaminhamentos?';
/** Answers that say that there is nothing to do, and nothing else. */
const NOTHING = [
  new RegExp(
    `^(?:there (?:are|were|is|was) )?(?:none|nothing|nil|n a|na|not applicable|no)(?: (?:clear|specific|explicit|concrete|new|further|open|formal))?(?: (?:action|follow up|next))?(?: (?:items?|actions?|tasks?|steps?|points?|follow ups?|to ?dos?))?(?: (?:was|were|are|is|have been|has been))?(?: (?:${FOUND_EN}))?(?: (?:so far|yet|at this time|(?:in|for|from|during) (?:this|the) meeting))?(?: to do)?$`,
  ),
  new RegExp(
    `^(?:nao (?:ha|houve|existem?|foram|foi|tem|temos|se aplica|aplicavel)|nenhum|nenhuma|nada|sem|nao)(?: (?:${FOUND_PT}))?(?: (?:nenhuma?))?(?: (?:${THING_PT}))?(?: de acao| de acoes)?(?: (?:foi|foram))?(?: (?:${FOUND_PT}))?(?: (?:nesta|na|dessa|desta) reuniao| ate agora| por enquanto| no momento| a fazer)?$`,
  ),
];
const saysNothing = (text: string): boolean => {
  const said = folded(text);
  return NOTHING.some((nothing) => nothing.test(said));
};

/** A line with a list mark is a task. Any other line stays as it is. */
function asTask(line: string): string {
  const mark = MARK.exec(line);
  if (!mark) return line;
  const indent = ' '.repeat(Math.min(MAX_INDENT, (mark[1] ?? '').replace(/\t/g, '    ').length));
  return `${indent}- [${mark[2] ?? ' '}] ${line.slice(mark[0].length)}`.trimEnd();
}

/** A task never becomes code: it is moved to the start of the line. */
const flattenTask = (line: string): string =>
  /^ *- \[[ xX]\]/.test(line) ? line.trimStart() : flatten(line);

/** The action items as they can be kept in a file, or undefined when they are not safe after all. */
export function safeTasks(answer: string): string | undefined {
  if (saysNothing(answer)) return '';
  return madeSafe(answer.split('\n').map(asTask).join('\n'), flattenTask);
}

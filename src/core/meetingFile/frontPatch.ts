import type { YAMLMap } from 'yaml';
import {
  type Alias,
  Document,
  isAlias,
  isMap,
  isScalar,
  isSeq,
  type Node,
  Parser,
  Scalar,
  stringify,
  visit,
  YAMLSeq,
} from 'yaml';
import type { MeetingFront, Person } from '../../shared/types.ts';
import { MeetingFileError } from './errors.ts';
import { limitFront } from './frontLimits.ts';
import { FRONT_KEYS, normal, parseYaml, READ, readYaml } from './frontmatter.ts';

// Changes are made to the text, at positions the YAML parser gives. Nothing that stays is written out again.

/** Text to put between two positions, in place of what is there. */
type Edit = { from: number; to: number; text: string };
type Range = [from: number, to: number];
/** `removed` are the parts that go because their entry goes: a comment may disappear only in there. */
type Change = { edits: Edit[]; removed: Range[] };

const refuse = (why: string): MeetingFileError => new MeetingFileError('update-refused', why);

function apply(yaml: string, edits: Edit[], [start, end]: Range = [0, yaml.length]): string {
  let out = '';
  let at = start;
  for (const edit of [...edits].sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (edit.from < at || edit.to > end)
      throw refuse('The frontmatter is laid out in a way Anotaçaí cannot edit.');
    out += yaml.slice(at, edit.from) + edit.text;
    at = edit.to;
  }
  return out + yaml.slice(at, end);
}

function rangeOf(node: unknown): Range {
  const range = (node as Node | null | undefined)?.range;
  if (!range) throw refuse('A value in the frontmatter cannot be located.');
  return [range[0], range[1]];
}

const aliasRefusal = (): MeetingFileError =>
  refuse('An entry that refers to another place in the frontmatter cannot be changed.');

const lineStart = (yaml: string, at: number): number => yaml.lastIndexOf('\n', at - 1) + 1;
/** Where the line after `at` starts. */
const nextLine = (yaml: string, at: number): number => {
  const end = yaml.indexOf('\n', at);
  return end === -1 ? yaml.length : end + 1;
};
const columnOf = (yaml: string, at: number): number => at - lineStart(yaml, at);

function replaceRange(yaml: string, [from, to]: Range, text: string, eol: string): Edit {
  return { from, to, text: text + (yaml.slice(from, to).endsWith('\n') ? eol : '') };
}

// --- writing values -------------------------------------------------------------------------------------------

/** One text value on one line, quoted like the value it replaces, and quoted where YAML readers need it. */
function text(value: string, inFlow: boolean, old?: unknown): string {
  const node = new Scalar(value);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters need escapes
  if (/[\u0000-\u001F\u007F-\u009F\u2028\u2029\uFEFF]/.test(value)) node.type = 'QUOTE_DOUBLE';
  else if (isScalar(old) && (old.type === 'QUOTE_SINGLE' || old.type === 'QUOTE_DOUBLE')) {
    node.type = old.type;
  } else if (stringify(value, { blockQuote: false, lineWidth: 0 }).startsWith('"')) {
    // What other YAML readers would take for a number, a boolean or nothing.
    node.type = 'QUOTE_DOUBLE';
  }
  const list = new YAMLSeq();
  list.flow = inFlow;
  list.items = [node];
  const doc = new Document(null, READ);
  doc.contents = list as typeof doc.contents;
  const out = doc.toString({
    lineWidth: 0,
    doubleQuotedMinMultiLineLength: Number.MAX_SAFE_INTEGER,
    flowCollectionPadding: false,
  });
  return inFlow ? out.slice(1, -2) : out.slice(2, -1); // without [ ] or "- ", and the line break
}

const person = (p: Person): string =>
  `{${(['name', 'email'] as const)
    .flatMap((key) => (p[key] ? [`${key}: ${text(p[key], true)}`] : []))
    .join(', ')}}`;

/** A value on the line of its key. */
function inline(key: keyof MeetingFront, value: unknown, old?: unknown): string {
  if (key === 'organizer') return person(value as Person);
  if (key === 'attendees') return `[${(value as Person[]).map(person).join(', ')}]`;
  if (key === 'languages' || key === 'speakers') {
    return `[${(value as string[]).map((v) => text(v, true)).join(', ')}]`;
  }
  return text(String(value), false, old);
}

function keyLine(key: keyof MeetingFront, value: unknown, indent: string, eol: string): string {
  const people = key === 'attendees' ? (value as Person[]) : [];
  if (people.length === 0) return `${indent}${key}: ${inline(key, value)}${eol}`;
  return `${indent}${key}:${eol}${people.map((p) => `${indent}  - ${person(p)}${eol}`).join('')}`;
}

/** Half characters cannot be stored. They are replaced here, once, so the file and the next change agree. */
function wellFormed<T>(value: T): T {
  if (typeof value === 'string') return value.toWellFormed() as T;
  if (Array.isArray(value)) return value.map(wellFormed) as T;
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, wellFormed(v)])) as T;
}

/** How many attendees there are, for a list that could not hold all of them. Nothing reads it. */
const TOTAL = 'attendees_total';

/** Values are cut to their limits: see limitFront. Throws MeetingFileError invalid-field for one that would not read back. */
export function writeFront(given: MeetingFront): string {
  const { front: limited, total } = limitFront(given);
  const front = wellFormed(limited);
  for (const key of FRONT_KEYS) normal(key, front[key]);
  return FRONT_KEYS.filter((key) => front[key] !== undefined)
    .map((key) => {
      const line = keyLine(key, front[key], '', '\n');
      return key === 'attendees' && total !== undefined ? `${line}${TOTAL}: ${total}\n` : line;
    })
    .join('');
}

// --- changing values ------------------------------------------------------------------------------------------

const isEmpty = (value: unknown): boolean => {
  const range = (value as Node | null)?.range;
  return value === null || (isScalar(value) && !!range && range[0] === range[1]);
};

/** A value right after its colon, before anything else on the line. Flow keys may not even have a colon. */
function fillIn(yaml: string, keyEnd: number, value: string): Edit {
  const colon = /^[ \t]*:/.exec(yaml.slice(keyEnd))?.[0].length;
  const at = keyEnd + (colon ?? 0);
  return { from: at, to: at, text: colon === undefined ? `: ${value}` : ` ${value}` };
}

/** True when the value is or holds an alias. Such an entry says something about another place in the file. */
function usesAlias(node: unknown): boolean {
  let found = isAlias(node);
  if (!found && (isMap(node) || isSeq(node))) {
    visit(node, {
      Alias() {
        found = true;
        return visit.BREAK;
      },
    });
  }
  return found;
}

/** Name and email of one person. Other keys, comments and spacing stay. */
function editPerson(yaml: string, map: YAMLMap, wanted: Person, eol: string): Edit[] {
  const pairs = map.items.map((pair) => {
    const [from, keyEnd] = rangeOf(pair.key);
    const value = (pair.value as Node | null)?.range;
    return {
      pair,
      key: isScalar(pair.key) ? pair.key.value : undefined,
      from,
      keyEnd,
      to: value ? value[1] : keyEnd,
    };
  });
  const edits: Edit[] = [];
  const gone: typeof pairs = [];
  const added: string[] = [];
  for (const key of ['name', 'email'] as const) {
    const value = wanted[key];
    const found = pairs.find((p) => p.key === key);
    if (!value) {
      // An empty value says nothing, so the key the owner left there stays.
      if (found && !isEmpty(found.pair.value)) gone.push(found);
    } else if (!found) {
      added.push(`${key}: ${text(value, !!map.flow)}`);
    } else if (isEmpty(found.pair.value)) {
      edits.push(fillIn(yaml, found.keyEnd, text(value, !!map.flow)));
    } else if (!isScalar(found.pair.value) || found.pair.value.value !== value) {
      const range = rangeOf(found.pair.value);
      const next = text(value, !!map.flow, found.pair.value);
      edits.push(replaceRange(yaml, range, next, eol));
    }
  }

  if (edits.length + gone.length + added.length > 0 && usesAlias(map)) throw aliasRefusal();
  const whole = rangeOf(map);
  const last = pairs.at(-1);
  if (gone[0] && added[0] !== undefined) {
    // Known by name before, by address now, or the other way round: one takes the place of the other.
    edits.push(replaceRange(yaml, [gone[0].from, gone[0].to], added[0], eol));
  } else if (added[0] !== undefined) {
    const line = added.join(map.flow ? ', ' : `${eol}${' '.repeat(columnOf(yaml, pairs[0]?.from ?? 0))}`);
    if (map.flow) {
      const at = last ? last.to : whole[0] + 1;
      edits.push({ from: at, to: at, text: last ? `, ${line}` : line });
    } else {
      const at = whole[1]; // the start of the line after the last key
      edits.push({
        from: at,
        to: at,
        text: `${' '.repeat(columnOf(yaml, pairs[0]?.from ?? 0))}${line}${eol}`,
      });
    }
  } else if (gone.length > 0) {
    const stay = pairs.filter((p) => !gone.includes(p));
    if (stay.length === 0) return [replaceRange(yaml, whole, '{}', eol)];
    if (map.flow) {
      // Written again from the pieces that stay. A comment between them makes the final check refuse.
      return [
        {
          from: whole[0],
          to: whole[1],
          text: `{${stay
            .map((p) =>
              apply(
                yaml,
                edits.filter((e) => e.from >= p.from && e.to <= p.to),
                [p.from, p.to],
              ),
            )
            .join(', ')}}`,
        },
      ];
    }
    for (const p of gone) {
      const next = pairs[pairs.indexOf(p) + 1];
      // The first key of a list entry shares its line with the dash, so the next key moves up to it.
      if (p === pairs[0] && next) edits.push({ from: p.from, to: next.from, text: '' });
      else edits.push({ from: lineStart(yaml, p.from), to: nextLine(yaml, p.to - 1), text: '' });
    }
  }
  return edits;
}

/** For each wanted value the entry it belongs to, or undefined. Stronger tests are tried for all values first. */
function pairUp<T>(
  values: T[],
  items: unknown[],
  tests: ((value: T, item: unknown) => boolean)[],
): (number | undefined)[] {
  const result: (number | undefined)[] = values.map(() => undefined);
  const free = new Set(items.keys());
  for (const test of tests) {
    for (const [i, value] of values.entries()) {
      if (result[i] !== undefined) continue;
      for (const at of free) {
        if (!test(value, items[at])) continue;
        result[i] = at;
        free.delete(at);
        break;
      }
    }
  }
  return result;
}

const field = (item: unknown, key: string): string => (isMap(item) ? String(item.get(key) ?? '') : '');
const isText = (value: string | undefined, item: unknown): boolean =>
  value !== undefined && isScalar(item) && item.value === value;
const emailOf = (item: unknown): string => field(item, 'email').toLowerCase();
const samePerson: ((p: Person, item: unknown) => boolean)[] = [
  (p, item) => !!p.email && emailOf(item) === p.email.toLowerCase() && field(item, 'name') === (p.name ?? ''),
  (p, item) => !!p.email && emailOf(item) === p.email.toLowerCase(),
  (p, item) => !!p.name && (field(item, 'name') === p.name || isText(p.name, item)),
];

/** An entry of a list as it should be. `matched` is what is there now. */
type Entry = { matched: number | undefined; edits: Edit[]; fresh: string; replaced?: boolean };

function entriesOf(
  yaml: string,
  key: keyof MeetingFront,
  value: unknown,
  seq: YAMLSeq,
  doc: Document,
  eol: string,
): Entry[] {
  // What an alias stands for, to tell whether the entry is still there.
  const items = seq.items.map((item) => (isAlias(item) ? (item as Alias).resolve(doc) : item));
  const entries = matchEntries(yaml, key, value, seq, items, eol);
  const kept = new Set(entries.map((e) => e.matched));
  for (const [i, item] of seq.items.entries()) {
    if (!usesAlias(item)) continue;
    const edited = entries.some((e) => e.matched === i && e.edits.length > 0);
    if (edited || !kept.has(i)) throw aliasRefusal();
  }
  return entries;
}

function matchEntries(
  yaml: string,
  key: keyof MeetingFront,
  value: unknown,
  seq: YAMLSeq,
  items: unknown[],
  eol: string,
): Entry[] {
  if (key !== 'attendees') {
    const values = value as string[];
    const flow = !!seq.flow;
    return pairUp(values, items, [isText]).map((matched, i) => ({
      matched,
      edits: [],
      fresh: text(values[i] ?? '', flow),
    }));
  }
  const people = value as Person[];
  return pairUp(people, items, samePerson).map((matched, i) => {
    const wanted = people[i] ?? {};
    const item = matched === undefined ? undefined : items[matched];
    let edits: Edit[] = [];
    if (isMap(item)) edits = editPerson(yaml, item, wanted, eol);
    else if (item && wanted.email) edits = [replaceRange(yaml, rangeOf(item), person(wanted), eol)];
    return { matched, edits, fresh: person(wanted), replaced: !isMap(item) && edits.length > 0 };
  });
}

const blankEntry = (item: unknown): boolean => item === null || (isScalar(item) && (item.value ?? '') === '');

type SourceItem = { start: { type: string; offset: number }[] };

/** A list with one entry per line: whole entries are kept, moved or removed, with the comments above them. */
function editBlockList(
  yaml: string,
  seq: YAMLSeq,
  entries: Entry[],
  lineAfterKey: number,
  colon: number,
  eol: string,
): Change {
  const source = (seq.srcToken as { items?: SourceItem[] } | undefined)?.items ?? [];
  const dashes = source.flatMap((i) => i.start.filter((t) => t.type === 'seq-item-ind').map((t) => t.offset));
  if (dashes.length !== seq.items.length) throw refuse('A list in the frontmatter cannot be located.');
  const column = columnOf(yaml, dashes[0] ?? 0);

  const commentIndent = (from: number, to: number): number | undefined => {
    const indent = /^([ \t]*)#/.exec(yaml.slice(from, to))?.[1];
    return indent?.includes('\t') ? Number.POSITIVE_INFINITY : indent?.length; // a tab is as deep as it gets
  };
  const isBlank = (from: number, to: number): boolean => yaml.slice(from, to).trim() === '';

  // Each entry owns the blank lines and comments above it, and comments indented deeper than its dash below it.
  const starts = dashes.map((dash, i) => {
    if (i === 0) return lineAfterKey;
    let from = lineStart(yaml, dash);
    const floor = nextLine(yaml, dashes[i - 1] ?? 0);
    while (from > floor) {
      const above = lineStart(yaml, from - 1);
      const indent = commentIndent(above, from);
      if (!isBlank(above, from) && (indent === undefined || indent > column)) break;
      from = above;
    }
    return from;
  });
  let end = rangeOf(seq)[1];
  if (end > 0 && yaml[end - 1] !== '\n') end = nextLine(yaml, end);
  // What the parser counts as the end can include comments of the list itself. They stay below the list.
  const floor = nextLine(yaml, dashes.at(-1) ?? 0);
  while (end > floor) {
    const above = lineStart(yaml, end - 1);
    const indent = commentIndent(above, end);
    if (!isBlank(above, end) && (indent === undefined || indent > column)) break;
    end = above;
  }
  const chunk = (i: number): Range => [starts[i] ?? end, starts[i + 1] ?? end];

  // Comment lines of different indentation can be one note, and then there is no telling whose the deeper lines
  // are. They stay between their two entries, or the update is refused.
  const next = new Map(entries.map((e, i) => [e.matched, entries[i + 1]?.matched]));
  const replaced = new Set(entries.filter((e) => e.replaced).map((e) => e.matched));
  for (const [i, dash] of dashes.entries()) {
    if (i === 0 || (next.get(i - 1) === i && !replaced.has(i - 1) && !replaced.has(i))) continue;
    const indents = new Set<number>();
    for (let from = lineStart(yaml, dash); from > 0; from = lineStart(yaml, from - 1)) {
      const above = lineStart(yaml, from - 1);
      const indent = commentIndent(above, from);
      if (indent !== undefined) indents.add(indent);
      else if (!isBlank(above, from)) break;
    }
    if (indents.size > 1 && Math.max(...indents) > column) {
      throw refuse('Comments of different indentation are next to the change.');
    }
  }

  const kept = new Set(entries.map((e) => e.matched));
  const removed = seq.items.flatMap((item, i) => (kept.has(i) || blankEntry(item) ? [] : [chunk(i)]));
  if (entries.length === 0) {
    return {
      edits: [
        { from: colon, to: colon, text: ' []' },
        { from: lineAfterKey, to: end, text: '' },
      ],
      removed,
    };
  }
  const out = entries.map((entry) =>
    entry.matched === undefined
      ? `${' '.repeat(column)}- ${entry.fresh}${eol}`
      : apply(yaml, entry.edits, chunk(entry.matched)),
  );
  return { edits: [{ from: lineAfterKey, to: end, text: out.join('') }], removed };
}

/**
 * A list in brackets. Entries that stay in order keep their text and what is between them. There is no telling
 * whose a comment in here is. So `removed` is empty, which lets no comment be lost, and a comment next to a change
 * is a refusal: on the line of an entry that goes or is replaced, between it and the entry or bracket on either
 * side, or between the last entry and the bracket when one is added there.
 */
function editFlowList(yaml: string, seq: YAMLSeq, entries: Entry[]): Change {
  const whole = rangeOf(seq);
  const ranges = seq.items.map(rangeOf);
  const kept = new Set(entries.map((e) => e.matched));
  const replaced = new Set(entries.filter((e) => e.replaced).map((e) => e.matched));
  const comments = commentsIn(yaml);
  const refuseComments = (from: number, to: number): void => {
    if (comments.some((c) => c.at >= from && c.at < to)) throw refuse('A comment is next to the change.');
  };
  for (const [i, [from, to]] of ranges.entries()) {
    if (kept.has(i) && !replaced.has(i)) continue;
    refuseComments(lineStart(yaml, from), nextLine(yaml, to));
    refuseComments(ranges[i - 1]?.[1] ?? whole[0], ranges[i + 1]?.[0] ?? whole[1]);
  }
  if (entries.some((e) => e.matched === undefined)) refuseComments(ranges.at(-1)?.[1] ?? whole[0], whole[1]);
  if (entries.every((e) => e.matched === undefined)) {
    return {
      edits: [{ from: whole[0], to: whole[1], text: `[${entries.map((e) => e.fresh).join(', ')}]` }],
      removed: [],
    };
  }

  const order = entries.map((e) => e.matched ?? Number.POSITIVE_INFINITY);
  const inOrder = order.every(
    (at, i) => i === 0 || at > (order[i - 1] ?? -1) || at === Number.POSITIVE_INFINITY,
  );
  if (!inOrder) {
    const parts = entries.map((e) =>
      e.matched === undefined ? e.fresh : apply(yaml, e.edits, ranges[e.matched] ?? whole),
    );
    return { edits: [{ from: whole[0], to: whole[1], text: `[${parts.join(', ')}]` }], removed: [] };
  }

  const edits = entries.flatMap((e) => (e.matched === undefined ? [] : e.edits));
  const firstKept = Math.min(...order);
  let end = whole[0];
  for (const [i, range] of ranges.entries()) {
    if (kept.has(i)) {
      end = range[1];
      continue;
    }
    const next = ranges[i + 1];
    const cut: Range = i < firstKept && next ? [range[0], next[0]] : [end, range[1]];
    edits.push({ from: cut[0], to: cut[1], text: '' });
    if (i >= firstKept) end = range[1];
  }
  const fresh = entries.flatMap((e) => (e.matched === undefined ? [`, ${e.fresh}`] : []));
  const lastKept = ranges[Math.max(...order.filter(Number.isFinite))];
  if (fresh.length > 0 && lastKept) edits.push({ from: lastKept[1], to: lastKept[1], text: fresh.join('') });
  return { edits, removed: [] };
}

function changeKey(yaml: string, key: keyof MeetingFront, value: unknown, eol: string): Change {
  const { doc, map } = parseYaml(yaml);
  if (map.flow) throw refuse('The frontmatter is written on one line as {...}.');
  const pair = map.items.find((p) => isScalar(p.key) && p.key.value === key);
  if (!pair) {
    const indent = ' '.repeat(columnOf(yaml, rangeOf(map)[0]));
    const at = yaml.length;
    return { edits: [{ from: at, to: at, text: keyLine(key, value, indent, eol) }], removed: [] };
  }
  const old = pair.value as Node | null;
  const range = rangeOf(old);
  const colon = yaml.indexOf(':', rangeOf(pair.key)[1]) + 1;

  if (isMap(old) && key === 'organizer')
    return { edits: editPerson(yaml, old, value as Person, eol), removed: [] };
  if (isSeq(old) && old.items.length > 0 && ['attendees', 'languages', 'speakers'].includes(key)) {
    const entries = entriesOf(yaml, key, value, old, doc, eol);
    return old.flow
      ? editFlowList(yaml, old, entries)
      : editBlockList(yaml, old, entries, nextLine(yaml, colon), colon, eol);
  }
  const isEntry = ['organizer', 'attendees', 'languages', 'speakers'].includes(key);
  if (isEntry && usesAlias(old)) throw aliasRefusal();
  const next = inline(key, value, old);
  if (range[0] === range[1]) return { edits: [{ from: colon, to: colon, text: ` ${next}` }], removed: [] };
  if ((isMap(old) || isSeq(old)) && !old.flow)
    throw refuse(`The value of "${key}" has a shape Anotaçaí cannot change.`);
  return { edits: [replaceRange(yaml, range, next, eol)], removed: [] };
}

/** Undefined when the key holds a list, a map or an anchor: then it is the owner's. */
function changeTotal(yaml: string, total: number, eol: string): Edit | undefined {
  const { map } = parseYaml(yaml);
  const pair = map.items.find((p) => isScalar(p.key) && p.key.value === TOTAL);
  if (!pair) {
    const indent = ' '.repeat(columnOf(yaml, rangeOf(map)[0]));
    return { from: yaml.length, to: yaml.length, text: `${indent}${TOTAL}: ${total}${eol}` };
  }
  const old = pair.value as Node | null;
  if (old !== null && (!isScalar(old) || old.anchor)) return undefined;
  if (isEmpty(old)) return fillIn(yaml, rangeOf(pair.key)[1], String(total));
  return replaceRange(yaml, rangeOf(old), String(total), eol);
}

/** The text with the total, or as it is when that would say anything else: what the owner made of it stays. */
function withTotal(yaml: string, total: number, eol: string): string {
  try {
    const edit = changeTotal(yaml, total, eol);
    if (!edit) return yaml;
    const next = apply(yaml, [edit]);
    const written = readYaml(next)[TOTAL]; // patchYaml checks that nothing else differs
    const comments = sortedTexts(commentsIn(yaml)) === sortedTexts(commentsIn(next));
    return written === String(total) && comments ? next : yaml;
  } catch (error) {
    // A cut list has to come with its total, so one for which there is no room does not fit.
    if (error instanceof MeetingFileError && error.code === 'frontmatter-too-long') throw error;
    return yaml;
  }
}

/** Every comment with its position, `#` included. */
export function commentsIn(yaml: string): { at: number; text: string }[] {
  const found: { at: number; text: string }[] = [];
  const walk = (token: unknown): void => {
    if (Array.isArray(token)) token.forEach(walk);
    else if (typeof token === 'object' && token !== null) {
      const { type, offset, source } = token as { type?: string; offset?: number; source?: string };
      if (type === 'comment') found.push({ at: offset ?? 0, text: (source ?? '').trimEnd() });
      else Object.values(token).forEach(walk);
    }
  };
  walk([...new Parser().parse(yaml)]);
  return found;
}

const sortedTexts = (comments: { text: string }[]): string =>
  JSON.stringify(comments.map((c) => c.text).sort());

/** Errors that say more than that the change is not safe. */
const KEPT_CODES = new Set<string>(['update-refused', 'frontmatter-too-long']);

/**
 * Sets the keys named in `wanted` in the YAML text. Every byte outside what really changes stays as it is, so
 * comments, quotes, key order, spacing and line endings survive. New keys go at the end. `undefined` changes
 * nothing. Comments of a list entry move and go with it; any other comment that would be lost is a refusal.
 *
 * `cut` is how many attendees there are when `wanted` does not have them all. A total that is in the file already
 * stays true when the attendees change.
 */
export function patchYaml(yaml: string, wanted: Partial<MeetingFront>, eol: string, cut?: number): string {
  const before = readYaml(yaml);
  const patch = wellFormed(wanted);
  const changes = FRONT_KEYS.filter((key) => patch[key] !== undefined).filter((key) => {
    const next = normal(key, patch[key]);
    try {
      return normal(key, before[key]) !== next;
    } catch {
      return true; // the value in the file cannot be read, so it is replaced
    }
  });
  const known = changes.includes('attendees') && TOTAL in before ? patch.attendees?.length : undefined;
  const wantedTotal = cut ?? known;
  const total = wantedTotal === undefined || before[TOTAL] === String(wantedTotal) ? undefined : wantedTotal;
  if (changes.length === 0 && total === undefined) return yaml;

  let totalChanged = false;
  let after = yaml;
  let values: Record<string, unknown>;
  let comments = commentsIn(yaml);
  try {
    for (const key of changes) {
      const { edits, removed } = changeKey(after, key, patch[key], eol);
      after = apply(after, edits);
      const left = comments.filter((c) => !removed.some(([from, to]) => c.at >= from && c.at < to));
      comments = commentsIn(after);
      if (sortedTexts(left) !== sortedTexts(comments)) throw refuse(`A comment near "${key}" would be lost.`);
    }
    const counted = total === undefined ? after : withTotal(after, total, eol);
    totalChanged = counted !== after;
    after = counted;
    values = readYaml(after);
  } catch (error) {
    if (error instanceof MeetingFileError && KEPT_CODES.has(error.code)) throw error;
    throw refuse('The frontmatter cannot be changed safely.');
  }

  // The last line of defence: the new text must say exactly what was asked and nothing else may differ.
  const added = [...changes, ...(totalChanged ? [TOTAL] : [])].filter((key) => !(key in before));
  const expectedKeys = [...Object.keys(before), ...added];
  const said = totalChanged ? { ...before, [TOTAL]: String(total) } : before;
  const sameKeys = JSON.stringify(Object.keys(values)) === JSON.stringify(expectedKeys);
  const sameValues = expectedKeys.every((name) => {
    const key = changes.find((k) => k === name);
    return key
      ? normal(key, values[key]) === normal(key, patch[key])
      : JSON.stringify(values[name]) === JSON.stringify(said[name]);
  });
  if (!sameKeys || !sameValues) throw refuse('Changing the frontmatter would alter something else in it.');
  return after;
}

import { domainToASCII, domainToUnicode } from 'node:url';

// Addresses in attendee values. Calendars write `ana@example.com`, `Ana <ana@example.com>`,
// `SMTP:ana@example.com`, lists, notes and quotes in any mix, and the sender chooses the text, so nothing here
// reads email syntax. Rules that protect search the value for their address (mentions, mentionsDomain) and may
// match too much. Rules that permit need the whole value to have one of a few shapes (only) and may match too
// little. Every step is linear in the length of the value.

export type Person = {
  copies: string[]; // the normalized texts a search looks through, none when the value could not be read
  stopped: string[]; // those of them with an ideographic full stop
  only?: string; // the address, when the value is that and nothing that could be another one
  letters: [number, number]; // the ASCII characters in all copies
  unknown: boolean; // not finding an address here does not prove that it is absent
};

// An address or a domain of a rule, in ASCII and in Unicode, each with dots and with the ideographic full stops
// that some keyboards write. letters are the ASCII characters both have.
export type Wanted = {
  ascii: string;
  spellings: { plain: string; stopped: string; letters: [number, number] }[];
};

const MAX_VALUE = 1000;
const UNREADABLE: Person = { copies: [], stopped: [], letters: [0, 0], unknown: true };

// Characters that show nothing: zero width, soft hyphen, direction marks, variation selectors and the like.
export const INVISIBLE = /\p{Default_Ignorable_Code_Point}/gu;

// In an address, control characters show nothing either. Those that are white space also part words.
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cc}]/gu;
const HIDDEN_IN_WORDS = /\p{Default_Ignorable_Code_Point}|(?!\s)\p{Cc}/gu;

// A percent escape, and the escapes of one character in UTF-8.
const ESCAPE = /%[\da-f]{2}/gi;
const NEXT = '%[89ab][\\da-f]';
const ESCAPED = new RegExp(
  `%[0-7][\\da-f]|%(?:c[2-9a-f]|d[\\da-f])${NEXT}` +
    `|%(?:e0%[ab][\\da-f]|ed%[89][\\da-f]|e[1-9a-cef]${NEXT})${NEXT}` +
    `|%(?:f0%[9ab][\\da-f]|f4%8[\\da-f]|f[1-3]${NEXT})${NEXT}${NEXT}`,
  'gi',
);

const isLocal = oneOf(/[\p{L}\p{M}\p{Nd}._%+'-]/u);
const isDomain = oneOf(/[\p{L}\p{M}\p{Nd}._-]/u);
const isLabel = oneOf(/[a-z0-9_-]/);
const isInAsciiRun = oneOf(/[a-z0-9.-]/);
const isBeforeAddress = oneOf(/[\p{L}\p{Nd}.+-]/u, 2);
const isBeforeDomain = oneOf(/[@.\u3002]/);
const isLetterOrDigit = oneOf(/[\p{L}\p{Nd}]/u, 2);
const AT_NEXT_TO_MARK = /[\p{Ps}\p{Pe}\p{Pi}\p{Pf}"'`<>]@|@[\p{Ps}\p{Pe}\p{Pi}\p{Pf}"'`<>]/u;

const ASCII = /^[\0-\x7f]*$/;
const PRINTABLE = /^[ -~]*$/;
const DOMAIN_RUN = /[\p{L}\p{M}\p{Nd}.\u3002-]+/uy;

export function readPerson(raw: string | undefined): Person {
  if (typeof raw !== 'string' || raw.length > MAX_VALUE) return UNREADABLE;
  const whole = clean(raw);
  const value = whole.trim();
  if (value.length > MAX_VALUE) return UNREADABLE;
  const spelled = new Map<string, string>();
  const sources = new Map([[raw, whole]]); // what a search looks at, and that cleaned
  const texts = [withAsciiDomains(value, spelled)];
  const escaped = escapes(value) > 0;
  let hidden = false; // more escapes than are read
  if (escaped) {
    const once = decode(escapes(raw) === escapes(value) ? raw : value); // value when a % or digit is hidden in raw
    const twice = decode(once);
    for (const t of [once, twice]) {
      const cleaned = clean(t);
      sources.set(t, cleaned);
      texts.push(withAsciiDomains(cleaned, spelled));
    }
    const tight = clean(twice).replace(/\s/g, '');
    hidden = decode(twice) !== twice || decode(tight) !== tight;
  }
  const found = texts.map(tokens);
  const first = found[0]?.addresses[0]; // the shapes leave room for no other address
  const copies = searchable(sources, spelled);
  return {
    copies,
    stopped: copies.filter((t) => t.includes('\u3002')),
    only: first !== undefined && !escaped && hasPlainShape(texts[0] ?? '', first) ? first : undefined,
    unknown:
      first === undefined ||
      found.some((f) => f.doubtful) ||
      texts.some((t) => AT_NEXT_TO_MARK.test(t)) ||
      hidden,
    letters: lettersIn(copies),
  };
}

// The value as it may be meant: with hidden characters as nothing or as spaces, before and after NFKC (which
// turns signs such as an ellipsis or a trademark into dots and letters), with and without quotes and
// backslashes, and with domains in both spellings. Usually these are one text.
function searchable(sources: Map<string, string>, spelled: Map<string, string>): string[] {
  const written = new Set<string>();
  for (const [source, cleaned] of sources) {
    written.add(cleaned);
    if (PRINTABLE.test(source)) continue; // nothing hidden, and every form is the same
    const gone = source.replace(HIDDEN, '');
    written.add(gone.normalize('NFC').toLowerCase());
    if (gone === source) continue;
    written.add(gone.normalize('NFKC').toLowerCase());
    const spaced = source.replace(HIDDEN, ' ');
    for (const form of ['NFKC', 'NFC']) written.add(spaced.normalize(form).toLowerCase());
  }
  for (const t of [...written]) written.add(t.replace(/["\\]/g, ''));
  return [...new Set([...written].flatMap((t) => [t, withAsciiDomains(t, spelled)]))];
}

// Which ASCII characters there are, as bits for the codes 32 to 63 and 64 to 127 (two codes a bit in the second).
// An address with a character that no copy has is not there, which is a lot quicker to see than to search.
function lettersIn(texts: string[]): [number, number] {
  let low = 0;
  let high = 0;
  for (const text of texts)
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code > 127) continue;
      if (code > 63) high |= 1 << (code & 31);
      else low |= 1 << (code & 31);
    }
  return [low, high];
}

function escapes(text: string): number {
  return text.match(ESCAPE)?.length ?? 0;
}

function decode(text: string): string {
  return text.replace(ESCAPED, decodeURIComponent);
}

// Whether the address is anywhere in the value, not as a part of a longer one. Known limits: after a `.`, `+` or
// `-` it is not found, since those belong to longer real addresses. Nor when one text would have to undo two
// things at once: hidden characters both inside the address and between it and a letter, or a sign such as a
// trademark next to an address that itself needs NFKC.
export function mentions(person: Person, address: Wanted): boolean {
  return anywhere(person, address, (text, wanted) => occurs(text, wanted, 0, startsAddress));
}

// Whether the domain, or a domain under it, is anywhere in the value after an @.
export function mentionsDomain(person: Person, domain: Wanted): boolean {
  return anywhere(person, domain, (text, wanted) => {
    const at = text.indexOf('@');
    return at >= 0 && occurs(text, wanted, at, startsDomain);
  });
}

function anywhere(person: Person, wanted: Wanted, isIn: (text: string, wanted: string) => boolean): boolean {
  const [low, high] = person.letters;
  return wanted.spellings.some(({ plain, stopped, letters }) => {
    if ((letters[0] & ~low) !== 0 || (letters[1] & ~high) !== 0) return false;
    return person.copies.some((t) => isIn(t, plain)) || person.stopped.some((t) => isIn(t, stopped));
  });
}

export function isOnlyAt({ only }: Person, { ascii }: Wanted): boolean {
  return only !== undefined && (only.endsWith(`@${ascii}`) || only.endsWith(`.${ascii}`));
}

// The address of a rule or a setting, which must hold exactly one. A name and `<>` around it, and `smtp:` or
// `mailto:` before it, are accepted.
export function ruleAddress(raw: string | undefined): Wanted | undefined {
  const value = normal(raw);
  if (value === undefined) return undefined;
  const text = withAsciiDomains(value);
  const inner = /<([^<>]*)>$/.exec(text)?.[1] ?? text;
  const address = inner.replace(/^(?:smtp|mailto):/, '').trim();
  const { addresses } = tokens(text);
  const one = addresses.length === text.split('@').length - 1 && addresses.every((a) => a === address);
  return one && addresses.length > 0 ? spellings(address) : undefined;
}

// Lower case, ASCII spelling, without a leading @ or a trailing dot.
export function ruleDomain(raw: string): Wanted | undefined {
  const domain = normal(raw)?.replace(/^@/, '').replace(/\.$/, '');
  const ascii = domain === undefined ? '' : withAsciiDomains(`@${domain}`).slice(1);
  return /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/.test(ascii) ? spellings(ascii) : undefined;
}

function spellings(ascii: string): Wanted {
  const at = ascii.lastIndexOf('@') + 1;
  const [before, domain] = [ascii.slice(0, at), ascii.slice(at)];
  const all = [...new Set([domain, domainToUnicode(domain) || domain])].map((d) => {
    const stopped = before + d.replaceAll('.', '\u3002');
    return { plain: before + d, stopped, letters: lettersIn([stopped]) };
  });
  return { ascii, spellings: all };
}

// The address alone, or after a name that cannot hold another one.
function hasPlainShape(text: string, address: string): boolean {
  if ([address, `smtp:${address}`, `mailto:${address}`, `'${address}'`].includes(text)) return true;
  const named = text.replace(/\([\p{L}\p{M}]{1,20}\)$/u, '').trimEnd(); // such as (Guest)
  if (!named.endsWith(`<${address}>`)) return false;
  const written = named.slice(0, -address.length - 2).trim();
  const quoted = written.length > 1 && written.startsWith('"') && written.endsWith('"');
  const name = quoted ? written.slice(1, -1).trim() : written;
  return name === address || (name !== '' && !/[@"\\]/.test(name));
}

function normal(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string' || raw.length > MAX_VALUE) return undefined;
  const text = clean(raw).trim();
  return text.length > MAX_VALUE ? undefined : text;
}

function clean(text: string): string {
  if (PRINTABLE.test(text)) return text.toLowerCase();
  return text.replace(HIDDEN_IN_WORDS, '').normalize('NFKC').toLowerCase();
}

// With every domain in its ASCII spelling. spelled keeps what is already known, whole texts and domains.
function withAsciiDomains(text: string, spelled = new Map<string, string>()): string {
  if (ASCII.test(text)) return text;
  const known = spelled.get(`@${text}`);
  if (known !== undefined) return known;
  let result = '';
  let done = 0;
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    let to = at + 1;
    while (isInAsciiRun(text, to)) to++;
    if (!(text.charCodeAt(to) > 127)) continue;
    DOMAIN_RUN.lastIndex = to;
    if (!DOMAIN_RUN.test(text)) continue;
    const domain = text.slice(at + 1, DOMAIN_RUN.lastIndex);
    const ascii = spelled.get(domain) ?? asciiDomain(domain);
    spelled.set(domain, ascii);
    result += text.slice(done, at + 1) + ascii;
    done = at + 1 + domain.length;
  }
  result += text.slice(done);
  spelled.set(`@${text}`, result);
  return result;
}

// A domain that is too long to be one, or cannot be spelled in ASCII, stays and makes the person unknown.
function asciiDomain(domain: string): string {
  if (domain.length > 253) return domain;
  if (domain.split(/[.\u3002]/).some((label) => label.length > 63)) return domain; // slow to spell
  return domainToASCII(domain) || domain;
}

// The plain addresses in the value, one entry for each @ that has one. doubtful: an @ with text on both sides
// has none.
function tokens(text: string): { addresses: string[]; doubtful: boolean } {
  const addresses: string[] = [];
  let doubtful = false;
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    let from = at;
    while (isLocal(text, from - 1)) from--;
    while (text.charAt(from) === "'") from++;
    const to = plainDomainEnd(text, at + 1);
    if (from < at && to > 0) addresses.push(text.slice(from, to));
    else doubtful ||= isLocal(text, at - 1) && isLocal(text, at + 1);
  }
  return { addresses, doubtful };
}

// Where the plain domain that starts here ends, 0 when there is none: labels with single dots between them. A dot
// after it may follow, and anything after two.
function plainDomainEnd(text: string, start: number): number {
  let end = start;
  let dots = 0;
  while (isLabel(text, end)) {
    while (isLabel(text, end)) end++;
    if (text.charAt(end) !== '.' || !isLabel(text, end + 1)) break;
    dots++;
    end++;
  }
  if (dots === 0) return 0;
  const after = text.charAt(end) === '.' ? end + 1 : end;
  return text.charAt(after) !== '.' && isDomain(text, after) ? 0 : end;
}

// Whether the wanted text is there with a good start and no letter, digit or further label after it.
function occurs(
  text: string,
  wanted: string,
  first: number,
  startsWell: (text: string, from: number) => boolean,
): boolean {
  for (let from = text.indexOf(wanted, first); from >= 0; from = text.indexOf(wanted, from + 1))
    if (startsWell(text, from) && endsWell(text, from + wanted.length)) return true;
  return false;
}

function startsAddress(text: string, from: number): boolean {
  if (text.charCodeAt(from - 1) < 128) return !isBeforeAddress(text, from - 1);
  const pair = (text.codePointAt(from - 2) ?? 0) > 0xffff; // one character in two parts
  return !isBeforeAddress(text, pair ? from - 2 : from - 1);
}

function startsDomain(text: string, from: number): boolean {
  return isBeforeDomain(text, from - 1);
}

function endsWell(text: string, end: number): boolean {
  const next = text.charAt(end);
  return !isLetterOrDigit(text, next === '-' || next === '.' ? end + 1 : end);
}

// Whether the character at a place is one of some. A table answers for ASCII, which is most of the text. width is
// 2 when a character in two parts counts as well.
function oneOf(characters: RegExp, width: 1 | 2 = 1): (text: string, at: number) => boolean {
  const table = Array.from({ length: 128 }, (_, code) => characters.test(String.fromCharCode(code)));
  return (text, at) => {
    const code = text.charCodeAt(at); // not a number outside the text
    if (code < 128) return table[code] === true;
    const point = width === 2 ? text.codePointAt(at) : code;
    return point !== undefined && code >= 128 && characters.test(String.fromCodePoint(point));
  };
}

import type { CalendarEvent, Platform } from '../../shared/types.ts';
import { decodeEntities, withoutComments } from './html.ts';

export type JoinLink = { url: string; platform: Platform };

const under = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

const MEETINGS: { platform: Platform; domain: string; path: RegExp }[] = [
  { platform: 'teams', domain: 'teams.microsoft.com', path: /^\/(?:l\/meetup-join|meet)\/[^/]/i },
  { platform: 'teams', domain: 'teams.cloud.microsoft', path: /^\/(?:l\/meetup-join|meet)\/[^/]/i },
  { platform: 'teams', domain: 'gov.teams.microsoft.us', path: /^\/(?:l\/meetup-join|meet)\/[^/]/i },
  { platform: 'teams', domain: 'dod.teams.microsoft.us', path: /^\/(?:l\/meetup-join|meet)\/[^/]/i },
  { platform: 'teams', domain: 'teams.live.com', path: /^\/meet\/[^/]/i },
  { platform: 'zoom', domain: 'zoom.us', path: /^\/(?:j|my|w|s|wc)\/[^/]/i },
  {
    platform: 'meet',
    domain: 'meet.google.com',
    path: /^\/(?:[a-z]{3}-[a-z]{4}-[a-z]{3}|lookup\/[^/]+)\/?$/i,
  },
  {
    platform: 'webex',
    domain: 'webex.com',
    path: /^\/(?:(?:[^/]+\/)?j\.php\?.*MTID=|(?:[^/]+\/)?(?:meet|join)\/[^/]|m\/[^/]|wbxmjs\/joinservice\/|webappng\/sites\/[^/]+\/meeting\/)/i,
  },
];

const SAFE_LINKS = ['safelinks.protection.outlook.com', 'safelinks.protection.office365.us'];
const MAX_NESTING = 5;

// Where an address ends in running text: white space, control, zero-width and bidi characters, quotes
// of any kind, angle brackets, ellipsis, brackets of other scripts, a backslash or bar.
const STOP = String.raw`\s\p{C}\p{Z}\p{Quotation_Mark}\p{Pi}\p{Pf}<>\x60\xB4\u2026\|\\[[\p{Ps}\p{Pe}]--[\(\)\[\]\{\}]]`;
// Dashes and full stops of other scripts end it too, see `endAtMark`.
const MARKS = String.raw`\u3001\u3002\uFF01\uFF0C\uFF0E\uFF1A\uFF1B\uFF1F\uFF61[\p{Pd}--[\-]]`;
const MARK = new RegExp(`[${MARKS}]`, 'v');
// It also ends at the middle of a Markdown link and where a list continues with another address.
// Bounded, so that no body makes the pattern run out of stack. A cut address is refused in `endAtMark`.
const MAX_ADDRESS = 8192;
const REST = String.raw`(?:(?!\]\(|[;,${MARKS}]https?:\/\/)[^${STOP}]){1,${MAX_ADDRESS}}`;
const ADDRESS = new RegExp(String.raw`https:\/\/${REST}`, 'giv');
const DOMAINS = MEETINGS.map((m) => m.domain.replaceAll('.', String.raw`\.`)).join('|');
const BARE = new RegExp(
  String.raw`(?<=^|[\s;,\(\[<>\p{Quotation_Mark}])(?:[a-z0-9\-]{1,63}\.){0,4}(?:${DOMAINS})\/${REST}`,
  'giv',
);

/** Where `&name=` last begins in a query, else 0. What a person writes behind an address has none. */
function lastName(query: string): number {
  return [...query.matchAll(/&[\w.~%-]+=/g)].at(-1)?.index ?? 0;
}

/** Ends an address at a dash or such, unless it is in the query and `&name=` still follows. '' when too long. */
function endAtMark(address: string): string {
  const ended = beforeMark(address);
  return ended.length < MAX_ADDRESS ? ended : '';
}

function beforeMark(address: string): string {
  const query = address.indexOf('?');
  const inPath = (query < 0 ? address : address.slice(0, query)).search(MARK);
  if (inPath >= 0) return address.slice(0, inPath);
  if (query < 0) return address;
  const from = query + lastName(address.slice(query));
  const mark = address.slice(from).search(MARK);
  return mark < 0 ? address : address.slice(0, from + mark);
}

const TRAILING = ').,;:!?]}*';

const HOST = /^(?!xn--)(?!.*\.xn--)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::443)?$/i;

/** An https address with a public, plain host name. No IP address, user info, other port or disguised letters. */
export function parseAddress(text: string): URL | undefined {
  const host = /^https:\/\/([^/?#]*)/i.exec(text)?.[1];
  if (host === undefined || !HOST.test(host)) return undefined;
  const url = URL.parse(text);
  return url && !/^[\d.]+$|^[^.]+$|\.(?:local|localhost)$/.test(url.hostname) ? url : undefined;
}

const CONTEXT = /[?&]context=(?=\{|%7b)/gi;
const CONTEXT_CHARS = new RegExp(`["\\{\\}${MARKS}]`, 'gv');
const MAX_CONTEXT = 2000;
const MAX_UNCLOSED = 100; // a body full of contexts that never close is hostile

/** The end of the JSON object at a position, raw or percent-encoded, or undefined when it never closes. */
function contextEnd(text: string, from: number): number | undefined {
  let depth = 0;
  const limit = Math.min(text.length, from + MAX_CONTEXT);
  for (let at = from; at < limit; at++) {
    const c = text[at] ?? '';
    if (c === '<' || c === '>' || /\s/.test(c)) return undefined;
    const code = c === '%' ? text.slice(at, at + 3).toLowerCase() : c;
    if (code === '{' || code === '%7b') depth++;
    if (code === '}' || code === '%7d') depth--;
    if (depth === 0) return at + code.length;
  }
  return undefined;
}

/** Teams puts a JSON object in its links. Written raw, its quotes would end the address, so encode them. */
function withEncodedContext(text: string): string {
  const out: string[] = [];
  let kept = 0;
  let unclosed = 0;
  for (const m of text.matchAll(CONTEXT)) {
    const from = m.index + m[0].length;
    if (from < kept) continue;
    const end = contextEnd(text, from);
    if (end === undefined) {
      if (++unclosed === MAX_UNCLOSED) break;
      continue;
    }
    out.push(text.slice(kept, from), text.slice(from, end).replace(CONTEXT_CHARS, encodeURIComponent));
    kept = end;
  }
  out.push(text.slice(kept));
  return out.join('');
}

/** The address behind any Safe Links wrappers, or undefined when there is none we accept. */
function unwrap(text: string): URL | undefined {
  let url = parseAddress(text);
  for (let depth = 0; url; depth++) {
    const { hostname } = url;
    if (!SAFE_LINKS.some((d) => under(hostname, d))) return url;
    if (depth === MAX_NESTING) return undefined;
    let inner = decodeEntities(url.searchParams.get('url') ?? '');
    if (/^https%3a/i.test(inner)) inner = new URLSearchParams(`u=${inner}`).get('u') ?? '';
    inner = withEncodedContext(inner);
    const [address] = inner.match(ADDRESS) ?? [];
    url = address !== undefined && inner.startsWith(address) ? parseAddress(endAtMark(address)) : undefined;
  }
  return undefined;
}

/** The query up to where people write a room behind it: a separator with no `&name=` after it. */
function zoomQuery(query: string): string {
  const last = lastName(query);
  const end = query.slice(last).search(/[;,()]/);
  return end < 0 ? query : query.slice(0, last + end);
}

/** A Zoom id is digits only, and people write passcodes and rooms right behind the address. */
function zoomAddress(href: string): string | undefined {
  const m = /^https:\/\/[^/]+\/(?:j|w|s)\//i.test(href)
    ? /^(https:\/\/[^/]+\/(?:j|w|s)\/\d+)(?![\w%-])\/?(\?.*)?/i.exec(href)
    : /^(https:\/\/[^/]+\/[^?;,()]*)(\?.*)?/i.exec(href);
  return m?.[1] && m[1] + zoomQuery(m[2] ?? '');
}

/** Whether a host belongs to a platform. */
export function isHostOf(platform: Platform, host: string): boolean {
  return MEETINGS.some((m) => m.platform === platform && under(host, m.domain));
}

/** The meeting at an address, when it is one of a known platform. */
export function meetingAt(url: URL): JoinLink | undefined {
  const found = MEETINGS.find(
    (m) =>
      under(url.hostname, m.domain) &&
      m.path.test(m.platform === 'webex' ? url.pathname + url.search : url.pathname),
  );
  if (!found) return undefined;
  const address = found.platform === 'zoom' ? zoomAddress(url.href) : url.href;
  return address === undefined ? undefined : { url: address, platform: found.platform };
}

function firstMeeting(addresses: Iterable<string>): JoinLink | undefined {
  for (const address of addresses) {
    let end = address.length;
    while (TRAILING.includes(address[end - 1] ?? ' ')) end--;
    const url = unwrap(address.slice(0, end));
    const found = url && meetingAt(url);
    if (found) return found;
  }
  return undefined;
}

function* addressesIn(text: string): Iterable<string> {
  for (const [address] of text.matchAll(ADDRESS)) yield endAtMark(address);
}

function* bareAddressesIn(text: string): Iterable<string> {
  // Not inside another address, whatever its scheme.
  for (const [address] of text.replace(/:\/\/\S*/g, ' ').matchAll(BARE))
    yield `https://${endAtMark(address)}`;
}

/** An https address we do not know, kept as given: a Safe Links wrapper stays on. */
function unknownMeeting(field: string): JoinLink | undefined {
  const [given = ''] = field.trim().split(/\s/, 1);
  const url = endAtMark(given.match(ADDRESS)?.[0] ?? '') === given ? parseAddress(given) : undefined;
  return url && unwrap(given) && { url: url.href, platform: 'other' };
}

/**
 * The link that joins the meeting: a known platform in the online meeting field, then in the location,
 * then in the body. Only if there is none, an https address of an unknown host in the field, as `other`.
 * The location may leave out `https://`. What is returned is always https and is what gets opened.
 */
export function detectJoinLink(
  e: Pick<CalendarEvent, 'joinUrl' | 'location' | 'bodyText'>,
): JoinLink | undefined {
  const given = decodeEntities(e.joinUrl ?? '');
  const field = withEncodedContext(given);
  const location = withEncodedContext(decodeEntities(e.location ?? ''));
  const body = withEncodedContext(decodeEntities(withoutComments(e.bodyText ?? '')));
  return (
    firstMeeting(addressesIn(field)) ??
    firstMeeting(addressesIn(location)) ??
    firstMeeting(bareAddressesIn(location)) ??
    firstMeeting(addressesIn(body)) ??
    unknownMeeting(given)
  );
}

// The checks a shared copy of the repository must pass (scripts/public-export.ts). Each takes text and returns
// where a rule was broken, never what matched: a hit list that repeats a leak would be the leak again.
//
// The rules: a home folder with a real user name in it, the names of tools that manage a company's computers, a
// mail address that is not a made-up one, the repository owner's GitHub handle outside the repository's own
// address, and a Markdown link to a file the copy leaves out.
// gitleaks and the fixture guard (scripts/pii-guard.ts) run on the written tree beside these; their findings are
// turned into the same kind of hit here.

export type Rule = 'home-path' | 'management-tool' | 'mail' | 'handle' | 'link-left-out';
export type Hit = { file: string; line: number; rule: string };

/**
 * Left out of every shared copy: the plans and specs of the work, the log of its decisions and measurements,
 * and the sheet of checks a person does by hand. All three were written for the private repository alone, and
 * the log tells of the owner's own recordings. Each is the start of a path, read without case and without its
 * ending, so that a log that is split, dated, copied or moved into a folder of its name is left out too
 * (docs/decisions-2027.md, docs/decisions/, docs/Decisions.md.bak): leaving out one file too many costs
 * nothing, sharing the log by a new name would.
 */
export const LEFT_OUT_PREFIXES = ['docs/superpowers/', 'docs/decisions', 'docs/manual-checks'];

/**
 * What goes into the copy: every tracked path except the left-out folders and what .gitignore ignores (a file
 * that was added with force is still ignored by intent).
 */
export function selectPaths(
  tracked: readonly string[],
  ignored: ReadonlySet<string>,
): { kept: string[]; leftOut: string[]; ignored: string[] } {
  const kept: string[] = [];
  const leftOut: string[] = [];
  const ignoredHere: string[] = [];
  for (const path of tracked) {
    if (LEFT_OUT_PREFIXES.some((prefix) => path.toLowerCase().startsWith(prefix))) leftOut.push(path);
    else if (ignored.has(path)) ignoredHere.push(path);
    else kept.push(path);
  }
  return { kept, leftOut, ignored: ignoredHere };
}

// Names in home folders that stand for nobody: the made-up people of the tests (Ana and her variants, João),
// words that say "a user", and placeholders a shell or a doc fills in.
const PLACEHOLDER_USERS = new Set([
  'ana',
  'anabela',
  'anasou~1',
  'joão',
  'joao',
  'someone',
  'x',
  'u',
  'you',
  'me',
  'user',
  'username',
  'name',
  'runner',
  'example',
  'public',
  'shared',
  '...',
  '*',
]);
// Any case, and also with the slashes escaped as JSON writes them (\/Users\/name).
const HOME = /(?:\\?\/(?:Users|home)\\?\/|\b[A-Za-z]:\\{1,2}Users\\{1,2})([^/\\\s'"`)<>\]]+)/gi;

function isPlaceholderUser(name: string): boolean {
  if (/^(?:<.*>|\$.*|%.*%|\{.*\})$/.test(name)) return true;
  // An address in a path (an Exchange name such as /o=.../users/<address>) is the mail rule's to judge.
  if (name.includes('@')) return true;
  return PLACEHOLDER_USERS.has(name.toLowerCase());
}

// One letter of each word is in brackets, so that this file, which is in the copy too, does not match itself.
// Two-word names match spaced, hyphenated, with an underscore or run together.
const MANAGEMENT_TOOL =
  /\b(?:M[D]M|I[n]tune|J[a]mf|K[a]ndji|M[o]syle|A[d]digy|H[e]xnode|A[i]rWatch|W[o]rkspace[\s_-]?ONE|C[o]mpany[\s_-]?Portal|d[e]vice[\s_-]?management|m[a]naged[\s_-]?(?:Macs?|computers?|devices?|laptops?|PCs?|machines?))\b/gi;

// A mail address. Its local part must have a letter or digit: '@odata.nextLink' is a JSON key. Every part has
// the length limit of RFC 5321, which also keeps a long line without an @ from taking quadratic time.
const MAIL = /[\p{L}\p{N}._%+'-]{1,64}@((?:[\p{L}\p{N}-]{1,63}\.){1,8}[\p{L}\p{N}-]{2,63})/gu;
// The reserved names of RFC 2606 and RFC 6761, as scripts/pii-guard.ts allows them.
const ALLOWED_MAIL_DOMAIN =
  /^(?:.+\.)?(?:example\.(?:com|org|net)|[^.]+\.(?:test|example|invalid|localhost))$/i;
/**
 * The made-up companies of the tests, each domain exactly as a test writes it. Only files under tests/ may use
 * them: the tests try hostile and lookalike addresses on purpose. A new one is added here by hand.
 */
export const TEST_DOMAINS = new Set([
  'acme.com',
  'acme.com-',
  'acme.com-x.net',
  'acme.com.br',
  'acme.community',
  'ação.com.br',
  'b.co',
  'b.com',
  'bigcustomer.com',
  'c.com',
  'company.com',
  'eu.acme.com',
  'eu.mail.acme.com',
  'evil.com',
  'example.com-',
  'example.com-x.net',
  'example.com.br',
  'example.com.evil.io',
  'example.com1',
  'example.company',
  'gong.example.co',
  'mail.eu.acme.com',
  'mail.example.co',
  'mail.realcompany.com',
  'not-acme.com',
  'notacme.com',
  'notexample.com',
  'notrealcompany.com',
  'realcompany.com',
  'realcompany.com.json',
  'vendor.io',
  'xn--exmple-xta.com',
]);
/**
 * Made-up people at real services, which the tests need as they are: the shared mail services the app refuses
 * as anyone's own domain, Google's own event and room ids, a meeting recorder's assistant; and the made-up
 * companies the tests wrote after 27 Nov, which are real domains too. Only the address listed passes, never its
 * domain, so a real person's address at the same service is still a hit. Kept as
 * [name, domain] so this file holds no address. A new one is added here by hand.
 */
const TEST_ADDRESSES = new Set(
  [
    ['abc123', 'google.com'],
    ['b', 'google.com'],
    ['f', 'google.com'],
    ['w', 'google.com'],
    ['room-3', 'resource.calendar.google.com'],
    ['room-4', 'resource.calendar.google.com'],
    ['assistant', 'gong.io'],
    ['ana', 'gmail.com'],
    ['bruno', 'gmail.com'],
    ['ana', 'uol.com.br'],
    ['bruno', 'uol.com.br'],
    ['carla', 'yahoo.co.uk'],
    ['ana', 'other.com.br'],
    ['bruno', 'example.co.uk'],
    ['ana', 'other.co.uk'],
    ['davi', 'example.com.evil.org'],
    ['davi', 'evil-example.com'],
  ].map(([name, domain]) => `${name}@${domain}`),
);
/** Files whose addresses are not ours: npm writes the maintainers of public packages into the lock. */
const MAIL_EXEMPT_FILES = new Set(['package-lock.json']);

function isAddress(line: string, start: number, end: number, local: string): boolean {
  if (!/[\p{L}\p{N}]/u.test(local)) return false;
  // The user part of a URL (https://ana@host, https://u:pw@host) is no address. A mailto: link is one, and so is
  // an address right after a folder name in a path.
  if (/[a-z][a-z0-9+.-]*:\/\/[^\s/@]*$/i.test(line.slice(0, start))) return false;
  if (line[end] === '/') return false;
  return true;
}

// What may stand in a mail address's name, wider than the pattern reads (RFC 5322's atom, and accents written as
// marks). One of these right before a match means the pattern read only the end of the name.
const NAME_CHAR = /[\p{L}\p{N}\p{M}!#$%&'*+\-/=?^_`{|}~.]/u;

function mailAllowed(file: string, before: string, local: string, domain: string): boolean {
  if (ALLOWED_MAIL_DOMAIN.test(domain)) return true;
  if (!file.startsWith('tests/')) return false;
  if (TEST_DOMAINS.has(domain.toLowerCase())) return true;
  if (NAME_CHAR.test(before)) return false;
  // The pattern lets a name start with a quote or a dot, so the one that opens a string is taken off here.
  return TEST_ADDRESSES.has(`${local.replace(/^['.]+/, '')}@${domain}`.toLowerCase());
}

/**
 * Where the owner's handle may stand, for the owner to decide what it becomes: the package's repository,
 * homepage, bugs and author fields, and a licence or notice file. A hit there is a notice, not a failure.
 */
export function handlePlaceIsKept(file: string, line: string): boolean {
  if (/^(?:LICEN[CS]E|NOTICE|COPYING|COPYRIGHT)(?:\.[a-z]+)?$/i.test(file)) return true;
  return file === 'package.json' && /^\s*"(?:repository|homepage|bugs|author|url)"\s*:/.test(line);
}

// A target ends at the next `]` too: read on past it, every `](` of a long line was a reading to the end of the
// line, and 200,000 characters of them took 12 to 25 s. A target with a `]` in it is not one this repository
// writes.
const MD_LINK = /\]\(([^)\s\]]+)\)/g;
const CODE_SPAN = /(?<!`)(`+)(?!`)(?:.*?[^`])?\1(?!`)/g;

export type ScanContext = {
  /** The repository owner's GitHub handle, read from the origin remote; undefined when there is none. */
  handle?: string;
  /**
   * The name the shared repository has at GitHub. With it, the handle may stand in that repository's own
   * address (github.com/<handle>/<repo>); without it, the handle may stand in no address at all.
   */
  repo?: string;
  /** Every path the copy has, to tell a Markdown link that goes nowhere. */
  paths: ReadonlySet<string>;
};

function normalize(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

function linkTarget(file: string, link: string): string | undefined {
  if (/^[a-z][a-z0-9+.-]*:/i.test(link) || link.startsWith('#')) return undefined;
  const bare = decodeURIComponent(link.split('#')[0] ?? '');
  if (bare === '') return undefined;
  const dir = file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
  return normalize(bare.startsWith('/') ? bare : `${dir}/${bare}`);
}

function linkResolves(target: string, paths: ReadonlySet<string>): boolean {
  if (paths.has(target)) return true;
  const folder = `${target.replace(/\/$/, '')}/`;
  for (const path of paths) if (path.startsWith(folder)) return true;
  return false;
}

const literally = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The hits of the word rules in one text file, and the handle's places that are the owner's to decide. */
export function scanText(file: string, text: string, ctx: ScanContext): { hits: Hit[]; notices: Hit[] } {
  const hits: Hit[] = [];
  const notices: Hit[] = [];
  const handle =
    ctx.handle !== undefined && ctx.handle !== ''
      ? // A hyphen joins a name to it (`<handle>-mbp` still names the owner), so only letters and digits bound it.
        new RegExp(`(?<![\\p{L}\\p{N}_])${literally(ctx.handle)}(?![\\p{L}\\p{N}_])`, 'giu')
      : undefined;
  // What may follow the handle in the repository's own address: the repository's name, then the end of the
  // address or a path, a fragment or `.git`. Another repository of the same owner is not this one, and its name
  // (or a file in it) would be news.
  const ownRepo =
    ctx.repo !== undefined && ctx.repo !== ''
      ? new RegExp(`^/${literally(ctx.repo)}(?:\\.git)?(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, 'iu')
      : undefined;
  const markdown = /\.md$/i.test(file);
  for (const [i, raw] of text.split(/\r\n|\n|\r/).entries()) {
    // The dots IDNA reads as a full stop, also as escapes in source code, so an address written with them is
    // still seen as one.
    const line = raw.replace(/[\u3002\uff0e\uff61]|\\u(?:3002|ff0e|ff61)/gi, '.');
    const at = (rule: Rule) => ({ file, line: i + 1, rule });
    for (const m of line.matchAll(HOME)) if (!isPlaceholderUser(m[1] ?? '')) hits.push(at('home-path'));
    for (const _ of line.matchAll(MANAGEMENT_TOOL)) hits.push(at('management-tool'));
    if (!MAIL_EXEMPT_FILES.has(file)) {
      for (const m of line.matchAll(MAIL)) {
        const start = m.index ?? 0;
        const local = m[0].slice(0, m[0].indexOf('@'));
        if (!isAddress(line, start, start + m[0].length, local)) continue;
        // The whole character before the match: a mark beyond U+FFFF is two code units.
        const before = [...line.slice(Math.max(0, start - 2), start)].pop() ?? '';
        if (!mailAllowed(file, before, local, m[1] ?? '')) hits.push(at('mail'));
      }
    }
    if (handle !== undefined) {
      for (const m of line.matchAll(handle)) {
        // The repository's own public address (github.com/<handle>/<repo>) names the handle by necessity: a clone
        // command and a link to the issues cannot be written without it. Anywhere else the handle is still a hit,
        // and so it is after an `@`: an address with a user name or a password before the host is no plain one.
        const start = m.index ?? 0;
        if (
          ownRepo?.test(line.slice(start + m[0].length)) &&
          /(?:^|[^\p{L}\p{N}._@-])github\.com\/$/iu.test(line.slice(0, start))
        )
          continue;
        (handlePlaceIsKept(file, line) ? notices : hits).push(at('handle'));
      }
    }
    if (markdown && line.includes('](')) {
      // A link written inside code (`...`) is shown as text, never followed. A span opens and closes with the
      // same number of backticks; one that does not close is no span.
      for (const m of line.replace(CODE_SPAN, ' ').matchAll(MD_LINK)) {
        const target = linkTarget(file, m[1] ?? '');
        if (target !== undefined && !linkResolves(target, ctx.paths)) hits.push(at('link-left-out'));
      }
    }
  }
  return { hits, notices };
}

/** A file with a NUL byte near its start is binary (the icons), and is left to gitleaks. */
export function isBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8000).includes(0);
}

/** The repository part of a remote, in the same forms as handleFromRemote, without a `.git` at its end. */
export function repoFromRemote(url: string): string | undefined {
  const text = url.trim();
  const m =
    /^(?:https?|ssh|git|git\+ssh):\/\/(?:[^@/]+@)?[^/:]+(?::\d+)?\/[^/]+\/([^/]+)$/i.exec(text) ??
    /^(?:[^@/:]+@)?[^/:]{2,}:(?!\/)[^/]+\/([^/]+)$/.exec(text);
  const repo = m?.[1]?.replace(/\.git$/i, '');
  return repo && /^[A-Za-z0-9._-]+$/.test(repo) && !/^\.+$/.test(repo) ? repo : undefined;
}

/**
 * The owner part of a remote: the first folder of its path, in the URL forms (https, http, ssh, git, with a user
 * and a port or not) and the scp form (`user@host:owner/repo`, also with an ssh host alias), on any host.
 * Undefined for a local path or anything else, so that the caller says the handle is not known.
 */
export function handleFromRemote(url: string): string | undefined {
  const text = url.trim();
  const m =
    /^(?:https?|ssh|git|git\+ssh):\/\/(?:[^@/]+@)?[^/:]+(?::\d+)?\/([^/]+)\/[^/]+$/i.exec(text) ??
    /^(?:[^@/:]+@)?[^/:]{2,}:(?!\/)([^/]+)\/[^/]+$/.exec(text);
  const owner = m?.[1];
  return owner && /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(owner) ? owner : undefined;
}

/**
 * Whether a tracked path can be written under the target as it is: relative, with no `..`, no empty part and no
 * `.git` part in any case (a tree from elsewhere could carry one).
 */
export function safePath(path: string): boolean {
  if (path === '' || path.startsWith('/') || /^[A-Za-z]:/.test(path) || path.includes('\\')) return false;
  return path
    .split('/')
    .every((part) => part !== '' && part !== '.' && part !== '..' && part.toLowerCase() !== '.git');
}

/**
 * The blobs of a `git cat-file --batch` output, in order: `<sha> blob <size>`, the bytes, a newline. Any other
 * header (`<sha> missing`, a tree) is an error: reading on would give every blob after it the wrong bytes.
 */
export function parseCatFileBatch(out: Buffer): Map<string, Buffer> {
  const found = new Map<string, Buffer>();
  let at = 0;
  while (at < out.length) {
    const nl = out.indexOf(10, at);
    if (nl < 0) throw new Error('git cat-file: a header without its end');
    const header = out.subarray(at, nl).toString();
    const m = /^([0-9a-f]{40,64}) blob (\d+)$/.exec(header);
    if (!m) throw new Error(`git cat-file: not a blob (${header.split(' ').slice(1).join(' ')})`);
    const start = nl + 1;
    const end = start + Number(m[2]);
    if (end > out.length || out[end] !== 10) throw new Error('git cat-file: a blob cut short');
    found.set(m[1] as string, out.subarray(start, end));
    at = end + 1;
  }
  return found;
}

/**
 * The word rules over the names of the files, which can leak as much as their text. A hit gives the file's place
 * in the sorted list, not its name, which would repeat the leak (as scripts/pii-guard.ts does).
 */
export function scanNames(paths: readonly string[], ctx: ScanContext): Hit[] {
  const sorted = [...paths].sort();
  return sorted.flatMap((path, i) =>
    scanText(path, path, { ...ctx, paths: new Set(sorted) })
      .hits.filter((h) => h.rule !== 'link-left-out')
      .map((h) => ({
        file: `name of file ${i + 1} of ${sorted.length} (hidden)`,
        line: 0,
        rule: `${h.rule}:name`,
      })),
  );
}

type GitleaksFinding = { RuleID?: unknown; File?: unknown; StartLine?: unknown };

/**
 * The findings of `gitleaks dir --report-format json` as hits, with the file relative to the scanned folder.
 * Only the rule, the file and the line are read: the report's Secret and Match fields are never looked at.
 */
export function gitleaksHits(report: string, root: string): Hit[] {
  const parsed: unknown = JSON.parse(report === '' ? '[]' : report);
  if (!Array.isArray(parsed)) throw new Error('gitleaks: the report is not a list');
  const prefix = `${root.replace(/[\\/]+$/, '')}/`;
  return (parsed as GitleaksFinding[]).map((f) => {
    let file = String(f.File ?? '').replaceAll('\\', '/');
    if (file.startsWith(prefix.replaceAll('\\', '/'))) file = file.slice(prefix.length);
    return { file, line: Number(f.StartLine ?? 0), rule: `gitleaks:${String(f.RuleID ?? 'unknown')}` };
  });
}

/** The fixture guard's hits, with their file under tests/fixtures as the copy has it. */
export function piiHits(hits: readonly { file: string; line: number; kind: string }[]): Hit[] {
  return hits.map((h) => ({ file: `tests/fixtures/${h.file}`, line: h.line, rule: `pii:${h.kind}` }));
}

/** True when `inner` is `outer` or inside it; both are absolute, resolved paths. */
export function isInside(inner: string, outer: string): boolean {
  const a = inner.replaceAll('\\', '/').replace(/\/+$/, '');
  const b = outer.replaceAll('\\', '/').replace(/\/+$/, '');
  return a === b || a.startsWith(`${b}/`);
}

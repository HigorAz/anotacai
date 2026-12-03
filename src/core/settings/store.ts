import { createHash, randomUUID } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { closedReason } from './closed.ts';
import { hasDuplicateKeys, losesNumber } from './json.ts';
import {
  CalendarsSchema,
  CLOSED,
  CLOSED_CALENDARS,
  closedSettings,
  defaultSettings,
  FiltersSchema,
  isUnreadableRule,
  type Settings,
  SettingsSchema,
  UNREADABLE_RULE,
} from './schema.ts';

const FILE = 'settings.json';
const BACKUP = 'settings.backup-';
/** Damage: what a save would lose. Loosening: what it would allow. Each has its own names and its own limit. */
type Kind = 'damage' | 'loosening';
const KEPT = 10;

/**
 * `problems` names the keys that were unusable and fell back, `file` when the file cannot be trusted, or
 * `missing` when it is gone and that is no first start.
 */
export type ReadSettings = { settings: Settings; problems: string[] };

type Raw = Record<string, unknown>;

/** What this run has seen of the settings: nothing, their folder, or a file (or that one must have been there). */
export type Seen = 'nothing' | 'folder' | 'file';

export type Snapshot = ReadSettings & {
  /** Of the file the settings came from. */
  revision: string;
  state: 'ok' | 'corrupt' | 'unreadable' | 'missing' | 'first start';
  seen: Seen;
  /** The file itself, when there is one. */
  bytes?: Buffer;
  /** What a save starts from. */
  raw: Raw;
  /** The file to write: the target when the settings file is a link. */
  path: string;
  cause?: unknown;
};

/**
 * Why nothing was saved: the file is there but cannot be read, it is gone, it is not the one the save was made
 * for, its backup failed, or the write failed.
 */
export class SettingsError extends Error {
  override name = 'SettingsError';
  readonly reason: 'unreadable' | 'missing' | 'changed' | 'backup' | 'write';
  constructor(reason: SettingsError['reason'], cause?: unknown) {
    const code = cause === undefined ? '' : ` (${codeOf(cause)})`;
    super(`${reason}${code}`, { cause });
    this.reason = reason;
  }
}

export type Disk = {
  platform: string;
  writeFile(path: string, data: string | Uint8Array, options: { mode: number; flush: boolean }): void;
  rename(from: string, to: string): void;
  sleep(ms: number): void;
};

const REAL_DISK: Disk = {
  platform: process.platform,
  writeFile: writeFileSync,
  rename: renameSync,
  sleep: (ms) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  },
};

const hashOf = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? '';

// On Windows a virus scanner or the search index holds a file open for a moment. 500 ms in total.
const BUSY = ['EBUSY', 'EPERM', 'EACCES'];
const WAITS = [20, 40, 80, 160, 200];

/** `check` runs before every attempt and throws a SettingsError when the target is no longer to be replaced. */
function renameRetrying(from: string, to: string, disk: Disk, check: () => void): void {
  for (let i = 0; ; i++) {
    try {
      check();
      disk.rename(from, to);
      return;
    } catch (e) {
      const wait = WAITS[i];
      if (disk.platform !== 'win32' || !BUSY.includes(codeOf(e)) || wait === undefined) throw e;
      disk.sleep(wait);
    }
  }
}

/** The file is either the old one or all of the new one. */
function writeWhole(path: string, data: string | Uint8Array, disk: Disk, check = () => {}): void {
  const temp = join(dirname(path), `.settings-${randomUUID()}.tmp`);
  try {
    disk.writeFile(temp, data, { mode: 0o600, flush: true });
    renameRetrying(temp, path, disk, check);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

/** A backup that could give the owner rules back. It may be in any encoding and need not be valid JSON. */
function holdsRules(bytes: Buffer): boolean {
  const raw = parseObject(bytes);
  if (raw)
    return Object.entries(raw).some(
      ([key, value]) =>
        key.toLowerCase() === 'rules' && Array.isArray(value) && !value.every(isUnreadableRule),
    );
  const marker = new RegExp(`\\{\\s*"id"\\s*:\\s*"${UNREADABLE_RULE.id}"\\s*\\}\\s*,?`, 'g');
  const text = bytes.toString('latin1').replaceAll('\0', '').replace(marker, '');
  return /"rules"\s*:\s*\[\s*[^\]\s]/i.test(text);
}

/** Keeps the ones just needed, the newest of this kind, and the newest damage that holds rules. */
function pruneBackups(dir: string, kind: Kind, needed: string[]): void {
  const name = new RegExp(`^settings\\.backup-${kind}-[0-9a-f]+\\.json$`);
  const all = readdirSync(dir)
    .filter((n) => name.test(n))
    .map((n) => ({ path: join(dir, n), bytes: bytesOf(join(dir, n)) }))
    // What cannot be read is not removed unread.
    .flatMap(({ path, bytes }) => (bytes ? [{ path, bytes, at: statSync(path).mtimeMs }] : []))
    .sort((a, b) => Number(needed.includes(b.path)) - Number(needed.includes(a.path)) || b.at - a.at);
  const rules = kind === 'damage' ? all.find(({ bytes }) => holdsRules(bytes)) : undefined;
  for (const old of all.slice(KEPT)) if (old !== rules) rmSync(old.path, { force: true });
}

const backupPath = (dir: string, kind: Kind, id: string) => join(dir, `${BACKUP}${kind}-${id}.json`);

const touch = (path: string, at: Date) => utimesSync(path, at, at);

/** Throws when one of these is not safe in a backup. */
function backUp(dir: string, kind: Kind, copies: (Buffer | undefined)[], opts: SaveOptions): string[] {
  try {
    mkdirSync(dir, { recursive: true });
    return copies.flatMap((bytes) => {
      if (!bytes) return [];
      // Named after the content, so the same bytes are kept once, with the time they were last needed.
      const path = backupPath(dir, kind, hashOf(bytes).slice(0, 16));
      if (!bytesOf(path)?.equals(bytes)) writeWhole(path, bytes, opts.disk ?? REAL_DISK);
      else if (opts.now) touch(path, opts.now());
      return [path];
    });
  } catch (e) {
    throw new SettingsError('backup', e);
  }
}

function bytesOf(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

function isObject(value: unknown): value is Raw {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Strict UTF-8, with or without a byte order mark: a guessed letter in a rule would change what it matches. A key
 * written twice is refused, because JSON.parse would drop the first one without a word.
 */
function parseObject(bytes: Buffer): Raw | undefined {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const raw: unknown = JSON.parse(text);
    return isObject(raw) && !hasDuplicateKeys(text) ? raw : undefined;
  } catch {
    return undefined;
  }
}

type Shape = Record<string, { safeParse(v: unknown): { success: boolean; data?: unknown } }>;
const SHAPE: Shape = SettingsSchema.shape;
const FILTERS: Shape = FiltersSchema.shape;
const CALENDARS: Shape = CalendarsSchema.shape;
/** The keys whose parts are read and changed one by one. */
const PARTS: Record<string, Shape> = { filters: FILTERS, calendars: CALENDARS };
const KEYS = Object.keys(SHAPE);
/** The known key that this one is, apart from letter case. */
const meantKey = (key: string) => KEYS.find((k) => k !== key && k.toLowerCase() === key.toLowerCase());
const known = <T>(shape: Record<string, T>, key: string) =>
  Object.hasOwn(shape, key) ? shape[key] : undefined;

/** Every key is judged alone: one bad value must not cost the owner's rules. */
function readKeys(raw: Raw): ReadSettings {
  const settings: Raw = defaultSettings();
  const problems: string[] = [];
  const bad: [key: string, value: unknown][] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (key === '__proto__') continue;
    const meant = meantKey(key);
    if (meant !== undefined) {
      bad.push([meant, value]);
      continue;
    }
    if (key === 'filters' && isObject(value)) {
      settings.filters = readFilters(value, problems);
      continue;
    }
    if (key === 'calendars' && isObject(value)) {
      settings.calendars = readCalendars(value, problems);
      continue;
    }
    const parsed = known(SHAPE, key)?.safeParse(value);
    if (!parsed) settings[key] = value;
    else if (parsed.success) settings[key] = parsed.data;
    else if (key === 'rules') {
      problems.push(key);
      // Never an empty list: something was forbidden here, and the matcher fails closed on what it cannot read.
      // A whole rule that is not in a list would be obeyed as written, so one nobody can read goes with it.
      settings.rules = isObject(value) && value.effect ? [value, UNREADABLE_RULE] : [value];
    } else bad.push([key, value]);
  }
  // After the keys that are right, whatever the order in the file.
  for (const [key, value] of bad) {
    problems.push(key);
    if (Object.hasOwn(CLOSED, key)) settings[key] = CLOSED[key as keyof typeof CLOSED];
    if (key === 'rules') settings.rules = [...(settings.rules as unknown[]), ...[value].flat()];
  }
  if (bad.some(([key]) => key === 'rules'))
    settings.rules = [...(settings.rules as unknown[]), UNREADABLE_RULE];
  return { settings: settings as Settings, problems: [...new Set(problems)] };
}

function readFilters(raw: Raw, problems: string[]): Raw {
  const filters: Raw = { ...defaultSettings().filters };
  for (const [key, value] of Object.entries(raw)) {
    if (key === '__proto__') continue;
    const parsed = known(FILTERS, key)?.safeParse(value);
    if (!parsed) filters[key] = value;
    else if (parsed.success) filters[key] = parsed.data;
    else problems.push(`filters.${key}`);
  }
  return filters;
}

/** Known keys only: what a window sees must not hold an address that was written here by hand. */
function readCalendars(raw: Raw, problems: string[]): Raw {
  const calendars: Raw = { ...defaultSettings().calendars };
  for (const [key, shape] of Object.entries(CALENDARS)) {
    if (!Object.hasOwn(raw, key)) continue;
    const parsed = shape.safeParse(raw[key]);
    if (parsed.success) {
      if (parsed.data !== undefined) calendars[key] = parsed.data;
      continue;
    }
    problems.push(`calendars.${key}`);
    calendars[key] = CLOSED_CALENDARS[key as keyof typeof CLOSED_CALENDARS];
  }
  // What is hidden cannot be told, so nothing is shown.
  return problems.includes('calendars.hiddenIds') ? { ...CLOSED_CALENDARS } : calendars;
}

/** The bytes and where they are, or why there are none. A link that leads nowhere is not a missing file. */
function readBytes(link: string): { bytes: Buffer; path: string } | { absent: boolean; cause: unknown } {
  let isLink: boolean;
  try {
    isLink = lstatSync(link).isSymbolicLink();
  } catch (cause) {
    return { absent: codeOf(cause) === 'ENOENT', cause };
  }
  try {
    const path = isLink ? realpathSync(link) : link;
    return { bytes: readFileSync(path), path };
  } catch (cause) {
    return { absent: false, cause };
  }
}

/** `file` when a missing file is no first start: it was seen, its folder is gone, or there are or may be backups. */
function seenWithoutFile(dir: string, seen: Seen): Seen {
  if (seen === 'file') return 'file';
  try {
    return readdirSync(dir).some((name) => name.startsWith(BACKUP)) ? 'file' : 'folder';
  } catch (e) {
    return seen === 'nothing' && codeOf(e) === 'ENOENT' ? 'nothing' : 'file';
  }
}

/** `before` is what this run has seen so far. What was seen once is not a first start any more until a restart. */
export function readSnapshot(dir: string, before: Seen = 'nothing'): Snapshot {
  const path = join(dir, FILE);
  const seen: Seen = 'file';
  const closed = (problem: string) => ({
    settings: closedSettings(),
    problems: [problem],
    path,
    raw: {},
    seen,
  });
  const found = readBytes(path);
  if (!('bytes' in found)) {
    if (!found.absent)
      return { ...closed('file'), revision: 'unreadable', state: 'unreadable', cause: found.cause };
    const now = seenWithoutFile(dir, before);
    if (now === 'file') return { ...closed('missing'), revision: 'missing', state: 'missing' };
    const settings = defaultSettings();
    return { settings, problems: [], path, raw: {}, revision: 'missing', state: 'first start', seen: now };
  }
  const revision = hashOf(found.bytes);
  const raw = parseObject(found.bytes);
  // Saved with the change, so that the next start does not find an empty list of rules.
  if (!raw) {
    const start = { ...CLOSED, rules: closedSettings().rules };
    return { ...closed('file'), ...found, raw: start, revision, state: 'corrupt' };
  }
  return { ...readKeys(raw), ...found, raw, revision, state: 'ok', seen };
}

export function readSettings(dir: string): ReadSettings {
  const { settings, problems } = readSnapshot(dir);
  return { settings, problems };
}

export function loadSettings(dir: string): Settings {
  return readSettings(dir).settings;
}

function patchProblems(patch: Raw): string[] {
  const bad = (shape: Shape, key: string, value: unknown) =>
    value === undefined || known(shape, key)?.safeParse(value).success !== true;
  return Object.entries(patch).flatMap(([key, value]) => {
    const parts = known(PARTS, key);
    if (!parts || !isObject(value)) return bad(SHAPE, key, value) ? [key] : [];
    return Object.entries(value).flatMap(([k, v]) => (bad(parts, k, v) ? [`${key}.${k}`] : []));
  });
}

/** The settings with a window's changes. Unchanged, with the bad keys named, when any of them is unusable. */
export function patchSettings(current: Settings, patch: unknown): ReadSettings {
  const problems = isObject(patch) ? patchProblems(patch) : ['patch'];
  if (problems.length > 0) return { settings: current, problems };
  return { settings: merge(current, patch as Change) as Settings, problems };
}

/** The keys to change, and inside `filters` and `calendars` the keys of those to change. */
export type Change = Partial<Omit<Settings, 'filters' | 'calendars'>> & {
  filters?: Partial<Settings['filters']>;
  calendars?: Partial<Settings['calendars']>;
};

function merge(base: Raw, change: Change): Raw {
  // An undefined value must not remove a key: that could be the owner's rules.
  const given = (o: object) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  const next = { ...base, ...given(change) };
  for (const key of ['filters', 'calendars'] as const) {
    const [part, old] = [change[key], base[key]];
    if (part !== undefined) next[key] = { ...(isObject(old) ? old : {}), ...given(part) };
  }
  return next;
}

function changesKey(change: Change, problem: string): boolean {
  const [key = '', part] = problem.split('.');
  if ((key !== 'filters' && key !== 'calendars') || part === undefined) return Object.hasOwn(change, problem);
  const parts = change[key];
  return parts !== undefined && Object.hasOwn(parts, part);
}

/** A changed key replaces its copies in other letter case too, which would stay a problem for ever. */
function withoutMisspelt(raw: Raw, change: Change): Raw {
  const replaced = (key: string) => {
    const meant = meantKey(key);
    return meant !== undefined && change[meant as keyof Change] !== undefined;
  };
  return Object.fromEntries(Object.entries(raw).filter(([key]) => !replaced(key)));
}

const replacesList = (change: Change) =>
  change.rules !== undefined ||
  change.filters?.calendarIds !== undefined ||
  change.calendars?.feeds !== undefined ||
  change.calendars?.hiddenIds !== undefined;

/** Everything but a rule that only allows. One nobody can read may have been meant to protect. */
function protects(rule: unknown): boolean {
  if (isUnreadableRule(rule)) return false;
  const effect = isObject(rule) ? rule.effect : undefined;
  return effect !== 'auto-record' && effect !== 'allow-summary' && effect !== 'full-screen-alert';
}

const SUMMARIES = ['off', 'ask'];
const DAYS = { forever: Number.POSITIVE_INFINITY, 'delete-after-transcript': 0 };
const daysOf = (kept: Settings['audioRetention']) => (typeof kept === 'number' ? kept : DAYS[kept]);

/** Whether a protecting rule is gone, or changed, or a privacy value is further from what CLOSED says. */
function loosens(before: Settings, after: Settings): boolean {
  const left = [...after.rules];
  for (const rule of before.rules.filter(protects)) {
    const at = left.findIndex((other) => isDeepStrictEqual(other, rule));
    if (at < 0) return true;
    left.splice(at, 1);
  }
  return (
    SUMMARIES.indexOf(after.summaries) > SUMMARIES.indexOf(before.summaries) ||
    daysOf(after.audioRetention) < daysOf(before.audioRetention) ||
    (after.voiceMemory && !before.voiceMemory) ||
    (after.callWindowNames && !before.callWindowNames) ||
    (after.callWindowOpensPeople && !before.callWindowOpensPeople)
  );
}

/** Throws when the file is not the one this save is based on. One that cannot be read now may be read later. */
function checkUnchanged(link: string, before: Snapshot): void {
  const now = readBytes(link);
  const same =
    'bytes' in now
      ? before.bytes?.equals(now.bytes) === true && now.path === before.path
      : now.absent && before.bytes === undefined;
  if (same) return;
  if ('bytes' in now || now.absent) throw new SettingsError('changed');
  throw now.cause;
}

export type SaveOptions = {
  disk?: Disk;
  seen?: Seen;
  /** For the time of a backup that is there already. */
  now?: () => Date;
  /** The revision a list was made from. */
  revision?: string;
  /** The last file this run could use, backed up beside one that cannot be parsed. */
  lastGood?: Buffer;
};

function write(dir: string, before: Snapshot, raw: Raw, opts: SaveOptions, check = () => {}): Snapshot {
  const text = `${JSON.stringify(raw, null, 2)}\n`;
  const link = join(dir, FILE);
  try {
    mkdirSync(dir, { recursive: true });
    writeWhole(before.path, text, opts.disk ?? REAL_DISK, () => {
      check();
      checkUnchanged(link, before);
    });
  } catch (e) {
    throw e instanceof SettingsError ? e : new SettingsError('write', e);
  }
  const { path } = before;
  return {
    ...readKeys(raw),
    raw,
    path,
    revision: hashOf(text),
    state: 'ok',
    seen: 'file',
    bytes: Buffer.from(text),
  };
}

/**
 * Applies a checked change onto what is on disk now, so an edit by hand survives, and returns what is then
 * stored. Throws SettingsError and leaves the file alone when it cannot do that without losing anything.
 * With a `revision`, a list is only replaced in the very file it was made from.
 */
export function changeSettings(dir: string, change: Change, opts: SaveOptions = {}): Snapshot {
  const before = readSnapshot(dir, opts.seen);
  if (before.state === 'unreadable' || before.state === 'missing')
    throw new SettingsError(before.state, before.cause);
  if (opts.revision !== undefined && opts.revision !== before.revision && replacesList(change))
    throw new SettingsError('changed');
  const raw = merge(withoutMisspelt(before.raw, change), change);
  const corrupt = before.state === 'corrupt';
  const damaged =
    corrupt ||
    before.problems.some((p) => changesKey(change, p)) ||
    (before.bytes !== undefined && losesNumber(before.bytes.toString('utf8')));
  const kind = damaged
    ? 'damage'
    : loosens(before.settings, readKeys(raw).settings)
      ? 'loosening'
      : undefined;
  const needed = kind ? backUp(dir, kind, [corrupt ? opts.lastGood : undefined, before.bytes], opts) : [];
  const after = write(dir, before, raw, opts);
  try {
    if (kind) pruneBackups(dir, kind, needed);
  } catch {
    // Too many backups harm nobody.
  }
  return after;
}

/**
 * Writes the defaults in place of settings that are closed. Nothing is lost by it: what can be read is backed up, what
 * cannot is put aside as it is, and no backup is removed.
 */
export function startFresh(dir: string, opts: SaveOptions = {}): Snapshot {
  const before = readSnapshot(dir, opts.seen);
  // It can be used again by now.
  if (closedReason(before) === undefined) throw new SettingsError('changed');
  backUp(dir, 'damage', [opts.lastGood, before.bytes], opts);
  const link = join(dir, FILE);
  return write(dir, before, defaultSettings(), opts, () => {
    const now = readBytes(link);
    if (before.bytes || 'bytes' in now || now.absent) return;
    try {
      (opts.disk ?? REAL_DISK).rename(link, backupPath(dir, 'damage', randomUUID().replaceAll('-', '')));
    } catch (e) {
      throw new SettingsError('unreadable', e);
    }
  });
}

export function saveSettings(dir: string, settings: Change): void {
  changeSettings(dir, settings);
}

import { basename, join, parse } from 'node:path';

// The parts of node:fs the settings store uses, for one folder in memory. Fast, the same on every system, and its
// clock moves with every write.

type Entry = { bytes: Buffer; mode: number; at: number };
type Folder = { mode: number; files: Map<string, Entry> };

export const DIR = join(parse(process.cwd()).root, 'memory');
let folder: Folder | undefined;
let clock = 0;

export function reset(): void {
  folder = { mode: 0o700, files: new Map() };
}

export const now = () => new Date(++clock);

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}

function enter(needs: number): Folder {
  if (!folder) fail('ENOENT');
  if ((folder.mode & needs) !== needs) fail('EACCES');
  return folder;
}

function find(path: string, needs = 0): Entry {
  const entry = enter(0o100).files.get(basename(path)) ?? fail('ENOENT');
  if ((entry.mode & needs) !== needs) fail('EACCES');
  return entry;
}

const stats = (path: string) => ({
  isSymbolicLink: () => false,
  isFile: () => true,
  mtimeMs: find(path).at,
});
export const lstatSync = stats;
export const statSync = stats;
export const readFileSync = (path: string) => Buffer.from(find(path, 0o400).bytes);
export const readdirSync = (_: string) => [...enter(0o400).files.keys()];
export const realpathSync = (path: string) => path;

export function existsSync(path: string): boolean {
  if (path === DIR) return folder !== undefined;
  try {
    return find(path) !== undefined;
  } catch {
    return false;
  }
}

export function mkdirSync(_: string, __?: unknown): void {
  folder ??= { mode: 0o700, files: new Map() };
}

export function writeFileSync(path: string, data: string | Uint8Array, _?: unknown): void {
  const { files } = enter(0o100);
  const old = files.get(basename(path));
  if (old) find(path, 0o200);
  else enter(0o300);
  files.set(basename(path), { bytes: Buffer.from(data), mode: old?.mode ?? 0o600, at: ++clock });
}

export function renameSync(from: string, to: string): void {
  const { files } = enter(0o300);
  const entry = find(from);
  files.delete(basename(from));
  files.set(basename(to), entry);
}

export function rmSync(path: string, options: { force?: boolean; recursive?: boolean } = {}): void {
  if (path === DIR) {
    folder = undefined;
    return;
  }
  if (!folder && options.force) return;
  if (!enter(0o300).files.delete(basename(path)) && !options.force) fail('ENOENT');
}

export function utimesSync(path: string, _: Date, at: Date): void {
  find(path).at = at.getTime();
}

export function chmodSync(path: string, mode: number): void {
  if (path !== DIR) find(path).mode = mode;
  else (folder ?? fail('ENOENT')).mode = mode;
}

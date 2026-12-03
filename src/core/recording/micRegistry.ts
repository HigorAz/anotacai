import { win32 } from 'node:path';

// Which apps use the microphone on Windows, from the record the system keeps for its privacy settings: under the
// ConsentStore key there is one key per packaged (MSIX) app, named by its package, and under NonPackaged one per
// executable, named by its path with # for each backslash. An app that has the microphone open now has a
// LastUsedTimeStart and a LastUsedTimeStop of 0. Only the current user is read. Two shapes are read:
// - `reg export <key> <file> /y`, which the app uses: a .reg file in UTF-16 LE, so a path in any letters comes back
//   exactly, whatever the code page of the console; `[key]` lines, values as `"Name"=hex(b):` and 8 bytes, lowest
//   first.
// - `reg query <key> /s`: a key line, then its values indented, as name, type and data. Its text is in the
//   console's code page, so it is kept for reading by hand only.
// Windows only; the paths are Windows paths on every system, so it is tested anywhere.

export const MIC_REGISTRY_KEY =
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone';

const NON_PACKAGED = 'NonPackaged';
const VALUE = /^\s+(\S+)\s+(REG_[A-Z_]+)\s+(\S+)\s*$/;
const QWORD = /^0x[0-9a-f]{1,16}$/i;
const EXPORTED = /^"([^"]+)"=(.*)$/;
const HEX_QWORD = /^hex\(b\):((?:[0-9a-f]{2},){7}[0-9a-f]{2})$/i;
const DRIVE_PATH = /^[A-Za-z]:\\/;

export const micQueryArgs = (): string[] => ['query', MIC_REGISTRY_KEY, '/s'];
export const micExportArgs = (file: string): string[] => ['export', MIC_REGISTRY_KEY, file, '/y'];

/**
 * reg.exe in the Windows folder, never one found on the PATH: only when windir and SystemRoot name the same folder
 * on a drive. Otherwise undefined, and detection is off.
 */
export function regPath(env: Record<string, string | undefined>): string | undefined {
  const { SystemRoot: root, windir } = env;
  if (root === undefined || windir === undefined || !DRIVE_PATH.test(root)) return undefined;
  // A folder that climbs is no Windows folder.
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(root) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(windir)) return undefined;
  const folder = (path: string) => win32.normalize(path).replace(/[\\/]+$/, '');
  if (!/^[A-Za-z]:\\[^\\/]/.test(folder(root))) return undefined; // a drive alone is no folder
  if (folder(root).toLowerCase() !== folder(windir).toLowerCase()) return undefined;
  return win32.join(folder(root), 'System32', 'reg.exe');
}

/** The text of an exported .reg file: UTF-16 LE after its byte order mark, else UTF-8. */
export function decodeRegExport(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  return new TextDecoder('utf-8').decode(bytes);
}

/** A key line of either shape, as the key's name. */
function keyOf(line: string): string | undefined {
  const text = line.trimEnd();
  if (/^HKEY_/i.test(text)) return text;
  const bracketed = /^\[(HKEY_[^\r\n]*)\]$/i.exec(text);
  return bracketed?.[1];
}

/** Whether the output is that of the key, and not an error or something else. */
export function isMicRegistry(output: string): boolean {
  return output.split(/\r?\n/).some((line) => keyOf(line)?.toLowerCase() === MIC_REGISTRY_KEY.toLowerCase());
}

/** The app a key below the microphone key is about, with the key's own last part, or undefined for any other key. */
function appOf(key: string): { app: string; raw: string } | undefined {
  const prefix = `${MIC_REGISTRY_KEY}\\`.toLowerCase();
  if (!key.toLowerCase().startsWith(prefix)) return undefined;
  const parts = key.slice(prefix.length).split('\\');
  if (parts.length === 1 && parts[0] && parts[0].toLowerCase() !== NON_PACKAGED.toLowerCase())
    return { app: parts[0], raw: parts[0] };
  if (parts.length === 2 && parts[0]?.toLowerCase() === NON_PACKAGED.toLowerCase() && parts[1])
    return { app: parts[1].replaceAll('#', '\\'), raw: parts[1] };
  return undefined;
}

/** A value line of either shape as name and number, when it is a QWORD. */
function qwordOf(line: string): { name: string; value: bigint } | undefined {
  const queried = VALUE.exec(line);
  if (queried) {
    const [, name = '', type, data = ''] = queried;
    return type === 'REG_QWORD' && QWORD.test(data) ? { name, value: BigInt(data) } : undefined;
  }
  const exported = EXPORTED.exec(line.trimEnd());
  const bytes = exported && HEX_QWORD.exec(exported[2] ?? '')?.[1]?.split(',');
  if (!exported || !bytes) return undefined;
  const value = bytes.reduceRight((n, b) => (n << 8n) | BigInt(`0x${b}`), 0n);
  return { name: exported[1] ?? '', value };
}

/**
 * The apps that have the microphone open now, packaged ones by their package name and the others by their path.
 * `own`: the paths of Anotaçaí's executable (its long and its short name), which are left out. They are compared
 * as the system names the key, each backslash a #, without case.
 */
export function parseMicRegistry(output: string, own?: string | readonly string[]): { inUseBy: string[] } {
  const mine = new Set(
    (typeof own === 'string' ? [own] : (own ?? [])).map((p) => p.replaceAll('\\', '#').toLowerCase()),
  );
  const inUseBy: string[] = [];
  let key: { app: string; raw: string } | undefined;
  let start: bigint | undefined;
  let stop: bigint | undefined;
  const close = () => {
    if (key && !mine.has(key.raw.toLowerCase()) && start !== undefined && start > 0n && stop === 0n)
      inUseBy.push(key.app);
    key = start = stop = undefined;
  };
  for (const line of output.split(/\r?\n/)) {
    const name = keyOf(line);
    if (name !== undefined) {
      close();
      key = appOf(name);
      continue;
    }
    if (!key) continue;
    const value = qwordOf(line);
    if (value?.name === 'LastUsedTimeStart') start = value.value;
    if (value?.name === 'LastUsedTimeStop') stop = value.value;
  }
  close();
  return { inUseBy };
}

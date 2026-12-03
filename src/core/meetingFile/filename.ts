import type { MeetingFront } from '../../shared/types.ts';
import { trimEndOf } from '../trimChars.ts';
import { MeetingFileError } from './errors.ts';

/** Bytes in UTF-8 for the whole name, under the 255 both systems allow, with room for sync services. */
const MAX_BYTES = 200;
const EXTENSION = '.md';

// Reserved on Windows, control characters, line separators, invisible and text direction characters, and
// halves of a surrogate pair. The joiner inside emoji (U+200D) stays.
const REPLACED = /[<>:"/\\|?*\p{Cc}\p{Cs}\u2028\u2029\u200B\u200E\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/gu;

const bytes = (s: string): number => new TextEncoder().encode(s).length;
// No date, number or language rules are used, only where one visible character ends.
const characters = new Intl.Segmenter('en', { granularity: 'grapheme' });
const stripEnd = (s: string): string => trimEndOf(s, '. ');

function cut(text: string, max: number): string {
  if (bytes(text) <= max) return text;
  let out = '';
  let size = 0;
  for (const { segment } of characters.segment(text)) {
    size += bytes(segment);
    if (size > max) break;
    out += segment;
  }
  return out;
}

/** Equal for names that APFS or NTFS would treat as one file. */
const folded = (s: string): string => s.normalize('NFC').toLowerCase().toUpperCase().normalize('NFC');

/**
 * `2026-11-24 1500 Client Cadence.md`, valid on macOS and Windows and different from every name in `taken`.
 * The date in front means the name can never be a Windows device (CON, NUL, COM1), whatever the title.
 */
export function meetingFilename(front: Pick<MeetingFront, 'title' | 'start'>, taken: Set<string>): string {
  const start = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(front.start);
  if (!start) throw new MeetingFileError('invalid-field', 'The meeting start is not a date and time.');
  const stamp = `${start[1]} ${start[2]}${start[3]} `;
  const title = stripEnd(front.title.normalize('NFC').replace(REPLACED, ' ').replace(/\s+/g, ' ').trim());

  const used = new Set([...taken].map(folded));
  for (let n = 1; ; n++) {
    const suffix = (n === 1 ? '' : ` (${n})`) + EXTENSION;
    const room = MAX_BYTES - bytes(stamp) - bytes(suffix);
    const name = stamp + (stripEnd(cut(title, room)) || 'Meeting') + suffix;
    if (!used.has(folded(name))) return name;
  }
}

/** `a/b/../c` style paths of either system as lowercase parts. */
function parts(path: string): string[] {
  const out: string[] = [];
  for (const part of path
    .normalize('NFC')
    .toLowerCase()
    .split(/[\\/]+/)) {
    if (part === '..') out.pop();
    else if (part !== '' && part !== '.') out.push(part);
  }
  return out;
}

// The folder a service makes in the home folder, or in ~/Library/CloudStorage, or at the top of a drive.
const SYNC_FOLDERS: [RegExp, string][] = [
  [/^icloud ?drive$/, 'iCloud Drive'],
  [/^onedrive(?:$| ?- ?)/, 'OneDrive'],
  [/^dropbox(?:$| ?- ?| \()/, 'Dropbox'],
  [
    /^(?:google ?drive(?:$| ?- ?)|my drive$|meu drive$|shared drives$|drives compartilhados$)/,
    'Google Drive',
  ],
];

/**
 * The sync service a folder belongs to, judged by its path alone: links, and Desktop or Documents folders that
 * a service took over, are not seen.
 */
export function isInsideSyncFolder(path: string, home: string): string | undefined {
  const all = parts(path);
  const base = parts(home);
  const under = (prefix: string[]): string[] | undefined =>
    prefix.length < all.length && prefix.every((p, i) => p === all[i]) ? all.slice(prefix.length) : undefined;
  if (under([...base, 'library', 'mobile documents'])) return 'iCloud Drive';
  const drive = /^[a-z]:$/.test(all[0] ?? '') ? all.slice(1) : under(['volumes']);
  for (const rest of [under(base), under([...base, 'library', 'cloudstorage']), drive]) {
    const found = SYNC_FOLDERS.find(([pattern]) => pattern.test(rest?.[0] ?? ''));
    if (found) return found[1];
  }
  return undefined;
}

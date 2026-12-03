import { mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DIGEST_NOTICE } from '../claude/digest.ts';
import { isGone, SafeFolder, type WriterIo } from '../meetingFile/safeFolder.ts';
import { EARLIER_DIGEST_LINE, EARLIER_NOTICE, EARLIER_SECTION_LINE } from './earlier.ts';

// The notes the app wrote under its earlier name mark its sections with `<!-- resenha:... -->`. This build reads
// only its own markers, so those lines are rewritten once, after the data folder was moved (dataFolder.ts).
// Only whole lines the earlier writer made are changed: the same lines its reader took for markers.

/**
 * The text with every marker line of the earlier name as this build writes it. Nothing else changes. Lines are
 * the earlier reader's: ended by LF or CRLF, with a byte order mark in front of the first one set aside.
 */
export function renameEarlierMarkers(text: string): string {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  return (
    bom +
    text.slice(bom.length).replace(/[^\n]+/g, (whole) => {
      const cr = whole.endsWith('\r') ? '\r' : '';
      const line = cr ? whole.slice(0, -1) : whole;
      if (EARLIER_SECTION_LINE.test(line) || EARLIER_DIGEST_LINE.test(line))
        return line.replace('resenha:', 'anotacai:') + cr;
      return (line === EARLIER_NOTICE ? DIGEST_NOTICE : line) + cr;
    })
  );
}

export type NotesResult = {
  /** Files that now carry the new markers. */
  changed: string[];
  /** Files that still carry the earlier ones: they could not be read, copied or replaced. */
  failed: string[];
  /** Folders that are not there now, for example on a disk that is not connected. */
  missing: string[];
};

const ATTEMPTS = 3;

/** How many copies of one name are kept before a file is told as failed. */
const COPIES = 9;

/**
 * Keeps `bytes` under `name`, private to the owner. A copy that is there already stays: when it holds other
 * bytes (an edit between two tries, or an earlier start that stopped), these go beside it as `name.2`, `name.3`.
 */
async function keepCopy(dir: string, name: string, bytes: Buffer): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (let n = 1; n <= COPIES; n++) {
    const path = join(dir, n === 1 ? name : `${name}.${n}`);
    try {
      await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if ((await readFile(path)).equals(bytes)) return;
    }
  }
  throw new Error('too many copies');
}

/**
 * Rewrites the earlier markers in the Markdown files directly in each folder. Each file is copied to
 * `<backupDir>/<label>/` first, and replaced only if it still holds what was read (SafeFolder.replace), so an
 * edit made meanwhile is never lost. A file that fails stays as it was.
 */
export async function migrateNotes(
  folders: { path: string; label: string }[],
  backupDir: string,
  io: Partial<WriterIo> = {},
  /** Looked at before each file: once it says stop, what is left is told as failed and tried at the next start. */
  stop: () => boolean = () => false,
): Promise<NotesResult> {
  const result: NotesResult = { changed: [], failed: [], missing: [] };
  for (const { path: folder, label } of folders) {
    if (stop()) {
      result.failed.push(folder);
      continue;
    }
    let names: string[];
    try {
      const entries = await readdir(folder, { withFileTypes: true });
      names = entries
        .filter((e) => e.isFile() && e.name.endsWith('.md') && !e.name.startsWith('.'))
        .map((e) => e.name);
    } catch (error) {
      (isGone(error) ? result.missing : result.failed).push(folder);
      continue;
    }
    const files = new SafeFolder(folder, label, io);
    for (const name of names.sort()) {
      const path = join(folder, name);
      if (stop()) {
        result.failed.push(path);
        continue;
      }
      try {
        for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
          const bytes = await files.readIfThere(path);
          if (!bytes) break;
          const text = bytes.toString('utf8');
          // Bytes that are not UTF-8 would not come back as they were, so such a file is never rewritten. With
          // an earlier marker in it, it is told: this build cannot read it either.
          if (!Buffer.from(text, 'utf8').equals(bytes)) {
            if (bytes.includes('<!-- resenha:') || bytes.includes('<!-- /resenha:')) result.failed.push(path);
            break;
          }
          const next = renameEarlierMarkers(text);
          if (next === text) break;
          await keepCopy(join(backupDir, label), name, bytes);
          // A note keeps the time it was last changed by its owner: lists sorted by it stay as they were.
          const times = await stat(path).catch(() => undefined);
          if (await files.replace(path, bytes, Buffer.from(next, 'utf8'))) {
            if (times) await utimes(path, times.atime, times.mtime).catch(() => {});
            result.changed.push(path);
            break;
          }
          if (attempt === ATTEMPTS) result.failed.push(path);
        }
      } catch {
        result.failed.push(path);
      }
    }
  }
  return result;
}

/** Whether nothing is left to do: every folder was there and every file took its new markers. */
export const notesDone = (result: NotesResult): boolean =>
  result.failed.length === 0 && result.missing.length === 0;

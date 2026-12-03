import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { WriterIo } from '../meetingFile/safeFolder.ts';
import { EARLIER_FOLDER, type MigrationState, parseState, STATE_FILE } from './dataFolder.ts';
import { migrateNotes, type NotesResult, notesDone } from './notes.ts';

/** Where the originals of the rewritten notes are kept, inside the data folder. */
export const BACKUP_FOLDER = 'migration-backup';

/**
 * Runs the notes pass when the data folder says it is pending, and marks it done once nothing is left. Answers
 * undefined when there is nothing pending. Never throws: the app starts whatever happens here.
 */
export async function bringNotesOver(
  dir: string,
  /** Asked only when the pass is pending: reading the settings is the caller's, and it is not free. */
  foldersOf: () => { meetings: string; daily: string },
  io: Partial<WriterIo> = {},
  stop: () => boolean = () => false,
): Promise<NotesResult | undefined> {
  const file = join(dir, STATE_FILE);
  try {
    const state = parseState(await readFile(file, 'utf8').catch(() => undefined));
    if (state?.notes !== 'pending') return undefined;
    const folders = foldersOf();
    const result = await migrateNotes(
      [
        { path: folders.meetings, label: 'meetings' },
        { path: folders.daily, label: 'daily' },
      ],
      join(dir, BACKUP_FOLDER),
      io,
      stop,
    );
    if (notesDone(result)) {
      const done: MigrationState = { from: EARLIER_FOLDER, notes: 'done' };
      await writeFile(file, `${JSON.stringify(done)}\n`);
    }
    return result;
  } catch {
    return { changed: [], failed: [dir], missing: [] };
  }
}

/** What the owner is told when some notes kept the earlier markers; undefined when there is nothing to tell. */
export function notesNotice(result: NotesResult | undefined): string | undefined {
  const n = result?.failed.length ?? 0;
  if (n === 0) return undefined;
  const what = n === 1 ? 'One note still carries' : `${n} notes still carry`;
  return `${what} the markers of Resenha, the earlier name of this app, so Anotaçaí cannot update ${n === 1 ? 'it' : 'them'} yet. It tries again at its next start.`;
}

import { lstat, readdir, realpath } from 'node:fs/promises';
import { extname, join, relative } from 'node:path';
import type { MeetingFront, OwnedSection, Phrase } from '../../shared/types.ts';
import { meetingFilename } from './filename.ts';
import { parseMeeting, readId, renderTranscript, serializeMeeting, updateFront } from './format.ts';
import { sameId, storedId } from './frontLimits.ts';
import { tooLong } from './frontmatter.ts';
import { manualTitle } from './retitle.ts';
import {
  codeOf,
  decode,
  MAX_ATTEMPTS,
  SafeFolder,
  WriteError,
  type WriteResult,
  type WriterIo,
} from './safeFolder.ts';
import { replaceOwnedSection } from './sections.ts';

export type { WriteFailure, WriteResult, WriterIo } from './safeFolder.ts';

export type MeetingChange = {
  front?: Partial<Omit<MeetingFront, 'id'>>;
  sections?: Partial<Record<OwnedSection, string>>;
  /**
   * Asked right before each attempt to write, with the file as it was just read (undefined when there is none yet):
   * false leaves the file as it is.
   */
  when?: (text?: string) => boolean;
};

/** Looks through the folder again when a file was renamed while it was looked through (#find). */
const FIND_AGAIN = 3;

/** `stamp` changes when the file does. */
type Seen = { stamp: string } & ReturnType<typeof readId>;

export type WriterOptions = {
  /**
   * A file of the folder was made, given a new title or name, or moved out of it by this writer. The app's index of
   * the folder (indexKeeper.ts) hears it here, so that what it lists follows the app's own files at once. Not for
   * a write inside a file that stays where it is (update, edit, writeTranscript): no list is built from those.
   */
  changed?: () => void;
};

/**
 * Writes meeting files in one folder. A file is found by its frontmatter id, anywhere under the folder except
 * in folders whose name starts with a dot. Calls are applied one at a time. See SafeFolder for how it is replaced.
 */
export class MeetingWriter {
  readonly folder: string;
  readonly #files: SafeFolder;
  readonly #seen = new Map<string, Seen>(); // path to what was in the file the last time it was read
  readonly #paths = new Map<string, string>(); // id to where it was last found, for warnings
  readonly #changed: (() => void) | undefined;

  constructor(folder: string, io: Partial<WriterIo> = {}, options: WriterOptions = {}) {
    this.folder = folder;
    this.#files = new SafeFolder(folder, 'meetings folder', io);
    this.#changed = options.changed;
  }

  /** Writes a new file. The folder is made only with `createFolder`; `reserving` hears the name it takes first. */
  create(
    front: MeetingFront,
    sections: Parameters<typeof serializeMeeting>[1] = {},
    options: { createFolder?: boolean; reserving?: (name: string) => void } = {},
  ): Promise<WriteResult> {
    return this.#run(front.id, async () => {
      const content = Buffer.from(serializeMeeting(front, sections)); // refuses what would not read back
      if (options.createFolder) await this.#files.makeFolder();
      await this.#files.checkFolder();
      const existing = await this.#find(storedId(front.id), false);
      if (existing) {
        throw new WriteError('already-exists', 'This meeting already has a file.', existing.path);
      }
      const path = await this.#files.createFile(
        (taken) => meetingFilename(front, taken),
        content,
        undefined,
        options.reserving,
      );
      this.#paths.set(front.id, path);
      this.#tell();
      return { ok: true, path, changed: true };
    });
  }

  /** Changes frontmatter keys and owned sections in one write. */
  update(id: string, change: MeetingChange): Promise<WriteResult> {
    return this.#change(id, (text) => {
      if (change.when?.(text) === false) return text;
      let next = change.front ? updateFront(text, change.front) : text;
      for (const name of ['Summary', 'Action items', 'Transcript'] as const) {
        const body = change.sections?.[name];
        if (body !== undefined) next = replaceOwnedSection(next, name, body);
      }
      return next;
    });
  }

  /**
   * Changes the file with `change`, given its text as just read before each attempt. For what Anotaçaí writes
   * outside its owned sections (My notes from the live window, notes.ts), whose rules `change` keeps, and for the
   * speaker names (core/transcript/speakerFlow.ts). Never makes a file. A MeetingFileError thrown by `change` is
   * the failure.
   */
  edit(id: string, change: (text: string) => string): Promise<WriteResult> {
    return this.#change(id, change);
  }

  /**
   * Renders the Transcript section from the phrases so far. `startedAt` is when the recording started
   * (SessionMeta.startedAt), which the times of the lines count from, so it is written as recording_start too. The
   * caller decides when to call this (every 5 s while live).
   */
  writeTranscript(id: string, phrases: Phrase[], startedAt: string): Promise<WriteResult> {
    return this.#change(id, (text) => {
      const body = replaceOwnedSection(text, 'Transcript', renderTranscript(startedAt, phrases));
      return updateFront(body, { recording_start: startedAt });
    });
  }

  /**
   * Names a manual recording (source adhoc): the title in its frontmatter, then its file in its own folder under
   * the name that title gives (filename.ts), with the date and time of the recording in front. The id stays, so
   * every writer finds it as before. Refused for a meeting or an import, and for a name with nothing visible.
   */
  retitle(id: string, typed: string): Promise<WriteResult> {
    return this.#run(id, async () => {
      const title = manualTitle(typed);
      if (title === undefined)
        throw new WriteError('invalid-field', 'A recording needs a name to be given one.');
      let path: string | undefined;
      // Told once the new title is in the file, whatever the move of its name does after: a move that throws or
      // gives up still leaves the title changed on disk.
      let changed = false;
      try {
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
          await this.#files.checkFolder();
          const found = await this.#find(storedId(id), true);
          if (!found) throw new WriteError('not-found', `No file in ${this.folder} belongs to this meeting.`);
          path = found.path;
          this.#paths.set(id, path);
          const text = decode(found.bytes, path);
          const { front } = parseMeeting(text);
          if (front.source !== 'adhoc') {
            throw new WriteError('not-manual', 'Only a recording made by hand can be given a name.', path);
          }
          const next = front.title === title ? text : updateFront(text, { title });
          const bytes = next === text ? found.bytes : Buffer.from(next);
          if (next !== text) {
            if (!(await this.#files.replace(path, found.bytes, bytes))) continue;
            changed = true;
          }
          const moved = await this.#files.move(
            path,
            (taken) => meetingFilename({ title, start: front.start }, taken),
            bytes,
          );
          if (moved === false) continue;
          this.#paths.set(id, moved);
          if (moved !== path) changed = true;
          return { ok: true, path: moved, changed: next !== text || moved !== path };
        }
        throw new WriteError('changed-on-disk', 'The file kept changing while it was being renamed.', path);
      } finally {
        if (changed) this.#tell();
      }
    });
  }

  /**
   * The file of this meeting goes, by `move` (the system's Trash), never erased here. Found by its id as every
   * write finds it, then looked at again right before the move: a regular file, not a link, whose real path is
   * inside the real folder, still holding what was read. not-found when no file has the id.
   */
  trash(id: string, move: (path: string) => Promise<void>): Promise<WriteResult> {
    return this.#run(id, async () => {
      await this.#files.checkFolder();
      const found = await this.#find(storedId(id), true);
      if (!found) throw new WriteError('not-found', `No file in ${this.folder} belongs to this meeting.`);
      const { path } = found;
      this.#paths.set(id, path);
      const info = await lstat(path).catch(() => undefined);
      if (!info?.isFile())
        throw new WriteError('not-a-file', 'A link or a folder has the name of the file.', path);
      const [root, real] = await Promise.all([realpath(this.folder), realpath(path)]);
      if (real !== join(root, relative(this.folder, path)))
        throw new WriteError('not-a-file', 'The file is not where its name says.', path);
      const now = await this.#files.readIfThere(path);
      if (!now?.equals(found.bytes))
        throw new WriteError('changed-on-disk', 'The file changed while it was being moved.', path);
      try {
        await move(path);
      } catch {
        throw new WriteError('io', 'The file could not be moved to the Trash.', path);
      }
      this.#seen.delete(path);
      this.#paths.delete(id);
      this.#tell();
      return { ok: true, path, changed: true };
    });
  }

  /** What listens must not stop a write that is done. */
  #tell(): void {
    try {
      this.#changed?.();
    } catch {
      // the index is built again at its own time
    }
  }

  #run(id: string, work: () => Promise<WriteResult>): Promise<WriteResult> {
    return this.#files.run(work, () => this.#paths.get(id));
  }

  #change(id: string, change: (text: string) => string): Promise<WriteResult> {
    return this.#run(id, async () => {
      let path: string | undefined;
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        await this.#files.checkFolder();
        const found = await this.#find(storedId(id), true);
        if (!found) throw new WriteError('not-found', `No file in ${this.folder} belongs to this meeting.`);
        path = found.path;
        this.#paths.set(id, path);
        const text = decode(found.bytes, path);
        const next = change(text);
        if (next === text) return { ok: true, path, changed: false };
        if (await this.#files.replace(path, found.bytes, Buffer.from(next)))
          return { ok: true, path, changed: true };
      }
      throw new WriteError('changed-on-disk', 'The file kept changing while it was being written.', path);
    });
  }

  /**
   * Looks through the whole folder every time, so a second file with the same id, a rename or a link in place of
   * the file is noticed. Only files that changed since the last look are read.
   *
   * A file that cannot be read matters only if no other file is the one. With `insist` it is then waited for and
   * reported; without, it is passed over. A file that was listed and gone when read, or that seems to be there
   * twice, was renamed or moved while the folder was looked through (by `retitle` of another writer, or by the
   * owner): the folder is then looked through again, a few times, before nothing or two files are reported.
   */
  async #find(id: string, insist: boolean, again = 0): Promise<{ path: string; bytes: Buffer } | undefined> {
    let vanished = false;
    const read = new Map<string, Buffer>();
    const unread: string[] = [];
    const stamps = await this.#stamps();
    for (const path of this.#seen.keys()) if (!stamps.has(path)) this.#seen.delete(path);
    const look = (path: string, stamp: string, bytes: Buffer): void => {
      read.set(path, bytes);
      this.#seen.set(path, { stamp, ...readId(bytes.toString('utf8')) });
    };
    for (const [path, stamp] of stamps) {
      if (this.#seen.get(path)?.stamp === stamp) continue;
      this.#seen.delete(path);
      const bytes = await this.#files.io.readFile(path).catch((error: unknown) => {
        if (codeOf(error) === 'ENOENT') vanished = true;
        return undefined;
      });
      if (bytes) look(path, stamp, bytes);
      else unread.push(path);
    }
    const having = (broken: boolean): string[] =>
      [...this.#seen]
        .filter(([, seen]) => sameId(seen.id, id) && seen.broken === broken)
        .map(([path]) => path);

    for (const path of having(false).length === 0 && insist ? unread : []) {
      const bytes = await this.#files.readIfThere(path);
      if (bytes) look(path, '', bytes);
    }
    const matches = having(false);
    const [path] = matches;
    if (matches.length > 1) {
      // One look can read a file under its old name and then under its new one, when it is renamed between the
      // two reads; a second file of the same id stays there when the folder is looked through again.
      if (again < FIND_AGAIN) return this.#find(id, insist, again + 1);
      throw new WriteError('duplicate-id', `${matches.length} files have the id of this meeting.`, path);
    }
    if (path === undefined) {
      const [broken] = having(true);
      if (broken === undefined)
        return vanished && again < FIND_AGAIN ? this.#find(id, insist, again + 1) : undefined;
      if (this.#seen.get(broken)?.tooLong) {
        throw new WriteError('frontmatter-too-long', tooLong().message, broken);
      }
      throw new WriteError('broken-frontmatter', 'The frontmatter of the file cannot be read.', broken);
    }
    const bytes = read.get(path) ?? (await this.#files.readIfThere(path));
    if (bytes && sameId(readId(bytes.toString('utf8')).id, id)) return { path, bytes };
    this.#seen.delete(path); // it changed between the look and the read
    return this.#find(id, insist, again);
  }

  /** Every Markdown file with what tells one state of it from another. Links and folders are not files. */
  async #stamps(): Promise<Map<string, string>> {
    const stamps = new Map<string, string>();
    for (const path of await this.#markdownFiles()) {
      const info = await lstat(path, { bigint: true }).catch(() => undefined);
      if (info) stamps.set(path, `${info.ino} ${info.size} ${info.mtimeNs} ${info.ctimeNs}`);
    }
    return stamps;
  }

  async #markdownFiles(): Promise<string[]> {
    const found: string[] = [];
    const folders = [this.folder];
    for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
      const top = folder === this.folder;
      const entries = await readdir(folder, { withFileTypes: true }).catch((error: unknown) => {
        if (top) throw ['EACCES', 'EPERM'].includes(codeOf(error)) ? this.#files.notWritable() : error;
        return []; // a subfolder that cannot be listed does not stop the search
      });
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const path = join(folder, entry.name);
        if (entry.isDirectory()) folders.push(path);
        else if (entry.isFile() && extname(entry.name).toLowerCase() === '.md') found.push(path);
      }
    }
    return found;
  }
}

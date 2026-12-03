import { closeSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { realDisk, writeAll } from '../../core/recording/disk.ts';
import { importFacts, importLimit, importRefusal } from '../../core/recording/importAudio.ts';
import { CHANNEL_FILES } from '../../core/recording/manifest.ts';
import { createSessionDir, markSession } from '../../core/recording/sessionDir.ts';
import type { RuleDecision, SessionMeta } from '../../shared/types.ts';

// An audio or video file the owner drops on the popover or picks from the tray becomes a session like a recording,
// with `source: import`, and goes the same way to a meeting file: the catch-up of finished sessions transcribes it and
// writes the file. Decoding to 16 kHz mono is the hidden decode window's (decode.ts), given here as `decode`; on macOS
// a video is converted by afconvert first (videoImport.ts). Only the sound of a video is kept.
//
// An import is one channel: everyone in it is heard as Others, since Anotaçaí cannot tell the owner's voice there.
// Its samples go to a file as they are decoded, and one over MAX_IMPORT_SECONDS is refused. It is saved in a
// staging folder first and moved into the sessions only when it is whole and finished, so a crash
// while it is saved never leaves a session that recovery would take for a recording; the staging folder is emptied
// at launch. Nothing here imports Electron. Logs hold codes, never a file name or a title.

const MB = 1024 ** 2;

/** The sentence for a file over its size limit (importLimit), in GB or MB as the limit is round. */
export function tooLargeMessage(limit: number): string {
  const size = limit % 1024 ** 3 === 0 ? `${limit / 1024 ** 3} GB` : `${Math.round(limit / MB)} MB`;
  return `This file is larger than ${size}, too large to import. Nothing was imported.`;
}

export const IMPORT_MESSAGES = {
  format:
    'Anotaçaí imports audio (wav, mp3, m4a, aac, ogg, opus, flac, webm) and video (mp4, mov, m4v) files. ' +
    'This file is none of those.',
  unreadable: 'This file could not be read as audio. Nothing was imported.',
  empty: 'This file holds no audio. Nothing was imported.',
  /** For audio; a video's limit depends on the system (tooLargeMessage). */
  tooLarge: tooLargeMessage(2 * 1024 ** 3),
  tooLong: 'This file is longer than 6 hours, too long to import. Nothing was imported.',
  never: 'A never-record rule covers meetings outside the calendar now, so nothing was imported.',
  notSaved: 'The audio could not be saved in Anotaçaí. Nothing was imported.',
} as const;
export type ImportResult = { ok: true; sessionId: string } | { ok: false; message: string };

export const MAX_IMPORT_SECONDS = 6 * 3600;
const RATE = 16_000;

class TooLong extends Error {}

export type ImportDeps = {
  root: string; // the sessions folder in app data
  staging: string; // a folder beside it, for imports being saved
  /**
   * The file's audio, 16 kHz mono, handed to `piece` in order as it is decoded, so it is never held whole here.
   * `length` hears how many samples come, before they do. Rejects when it cannot be decoded, or with what `piece`
   * or `length` threw.
   */
  decode(path: string, piece: (pcm: Int16Array) => void, length?: (samples: number) => void): Promise<void>;
  /** The longest import taken; MAX_IMPORT_SECONDS unless a test gives less. */
  maxSeconds?: number;
  /** The rules for a meeting outside the calendar, as for an ad hoc recording. */
  decide(): RuleDecision;
  /** The catch-up of finished sessions (recordingService.ts), which transcribes and writes the meeting file. */
  catchUp(root: string): string[];
  newSessionId(): string;
  timeZone?: string;
  /** Which size limits apply (importLimit); this system's unless a test gives another. */
  platform?: string;
  log(line: string): void;
};

export function createImports(deps: ImportDeps) {
  const refuse = (message: string, code: string): ImportResult => {
    deps.log(`import: refused ${code}`);
    return { ok: false, message };
  };

  async function importFile(path: string): Promise<ImportResult> {
    if (importRefusal(basename(path))) return refuse(IMPORT_MESSAGES.format, 'format');
    const seen = statSync(path, { throwIfNoEntry: false });
    if (!seen?.isFile()) return refuse(IMPORT_MESSAGES.unreadable, 'not-a-file');
    const limit = importLimit(basename(path), deps.platform ?? process.platform);
    if (seen.size > limit) return refuse(tooLargeMessage(limit), 'too-large');
    let rules: RuleDecision;
    try {
      rules = deps.decide();
    } catch {
      return refuse(IMPORT_MESSAGES.never, 'rules');
    }
    if (rules.record === 'never') return refuse(IMPORT_MESSAGES.never, 'never');
    const id = deps.newSessionId();
    const raw = join(deps.staging, `${id}.pcm`);
    const max = (deps.maxSeconds ?? MAX_IMPORT_SECONDS) * RATE;
    let samples = 0;
    let fd: number | undefined;
    const dropRaw = () => {
      if (fd !== undefined) closeSync(fd);
      fd = undefined;
      rmSync(raw, { force: true });
    };
    try {
      mkdirSync(deps.staging, { recursive: true, mode: 0o700 });
      fd = openSync(raw, 'wx', 0o600);
    } catch {
      dropRaw();
      return refuse(IMPORT_MESSAGES.notSaved, 'save');
    }
    let saveFailed = false;
    try {
      const tooLong = (n: number) => {
        if (n > max) throw new TooLong();
      };
      await deps.decode(
        path,
        (pcm) => {
          if (samples + pcm.length > max) throw new TooLong();
          try {
            writeAll(
              realDisk,
              fd as number,
              new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength),
              samples * 2,
            );
          } catch (e) {
            saveFailed = true;
            throw e;
          }
          samples += pcm.length;
        },
        tooLong,
      );
    } catch (e) {
      dropRaw();
      if (e instanceof TooLong) return refuse(IMPORT_MESSAGES.tooLong, 'too-long');
      if (saveFailed) return refuse(IMPORT_MESSAGES.notSaved, 'save');
      return refuse(IMPORT_MESSAGES.unreadable, 'decode');
    }
    closeSync(fd);
    fd = undefined;
    if (samples === 0) {
      dropRaw();
      return refuse(IMPORT_MESSAGES.empty, 'empty');
    }
    const facts = importFacts(basename(path), seen.mtimeMs, samples, deps.timeZone);
    const meta: SessionMeta = {
      sessionId: id,
      dir: '',
      ...facts,
      source: 'import',
      finished: false,
      transcribed: false,
    };
    let staged: string | undefined;
    try {
      staged = createSessionDir(deps.staging, meta);
      renameSync(raw, join(staged, CHANNEL_FILES.others));
      markSession(staged, { finished: true });
      mkdirSync(deps.root, { recursive: true, mode: 0o700 });
      renameSync(staged, join(deps.root, meta.sessionId));
    } catch {
      if (staged !== undefined) rmSync(staged, { recursive: true, force: true });
      dropRaw();
      return refuse(IMPORT_MESSAGES.notSaved, 'save');
    }
    deps.log('import: saved');
    deps.catchUp(deps.root);
    return { ok: true, sessionId: meta.sessionId };
  }

  return {
    importFile,
    /** At launch: what a crash left while an import was being saved. Only Anotaçaí's own copies are there. */
    clearStaging(): void {
      try {
        for (const name of readdirSync(deps.staging))
          rmSync(join(deps.staging, name), { recursive: true, force: true });
      } catch {
        // none, or tried again at the next launch
      }
    },
  };
}

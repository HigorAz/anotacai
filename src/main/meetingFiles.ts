import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Notification } from 'electron';
import {
  createMeetingFiles,
  deliverKept,
  type FinishedMeeting,
  FRONT_FILE,
  KEPT_FILE,
  type MeetingFiles,
  type MeetingWarning,
  meetingsFolderOf,
  notDeliveredText,
} from '../core/meetingFile/live.ts';
import { dropNotesIn, keptNotesIn } from '../core/meetingFile/notes.ts';
import { realDisk, replaceFile } from '../core/recording/disk.ts';
import { readGaps } from '../core/recording/gaps.ts';
import { readManifest } from '../core/recording/manifest.ts';
import { isDeleted, isHeld, isSafeName, markSession } from '../core/recording/sessionDir.ts';
import type { Settings } from '../core/settings/schema.ts';
import { readJournal } from '../core/stt/journal.ts';
import type { CalendarEvent, Phrase } from '../shared/types.ts';

// The meeting files of the recordings (core/meetingFile/live.ts) with the settings, the calendar, the session
// folders in app data and a notice for the owner. Logs and notices hold codes only, never a title or a path.

/** Beside the journal: when a kept meeting last failed to go out. FRONT_FILE (live.ts) holds the frontmatter. */
const NOTE_FILE = 'meeting-delivery.json';

const NOTICES: Record<Exclude<MeetingWarning['code'], 'not-delivered'>, string> = {
  'folder-missing':
    'The meetings folder is missing, so this meeting has no file there yet. Its transcript is kept in Anotaçaí.',
  'not-written': 'The meeting file could not be written. Its transcript is kept in Anotaçaí.',
  'kept-in-app-data':
    'The meeting file could not be written in the meetings folder, so the meeting is kept in Anotaçaí.',
  'file-deleted': 'A meeting file was deleted while it was being written. Anotaçaí does not make it again.',
};

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}
const readJson = <T>(path: string): T | undefined => {
  const text = readText(path);
  return text === undefined ? undefined : (JSON.parse(text) as T);
};

export function startMeetingFiles(parts: {
  settings(): Settings;
  events(): CalendarEvent[];
  /** The home folder whose default meetings folder is used. The test build gives its own folder. */
  home: string;
  test: boolean;
  /** The zone of this computer, which a calendar event's start and end are written in (MeetingFilesDeps.timeZone). */
  timeZone: string;
  /** A meeting file is finished in the folder (MeetingFilesDeps.finished). */
  finished?: (meeting: FinishedMeeting) => void;
  /** A meeting file was made, named or moved to the Trash (MeetingFilesDeps.filesChanged). */
  filesChanged?: () => void;
  /** The live window's notes, written before the end of a meeting (MeetingFilesDeps.notesFirst). */
  notesFirst?: (sessionId: string) => Promise<void>;
  /** The folder of the sessions in app data, to find one of an earlier run by its id (a rename from the popover). */
  sessions?: string;
  /** The phrases of a session's journal with its voices on them (services/speakers.ts label). */
  label?: (dir: string, phrases: Phrase[]) => Phrase[];
}): MeetingFiles & { deliverKept(root: string): void } {
  const log = (what: string) => console.info(`meeting files: ${what}`);
  const files = createMeetingFiles({
    folder: () => meetingsFolderOf(parts.settings(), process.platform, parts.home),
    // With the voices of the session on the phrases, where there are any. A failure there costs the voices, not
    // the transcript.
    journal(dir) {
      const phrases = readJournal(dir);
      try {
        return parts.label?.(dir, phrases) ?? phrases;
      } catch {
        return phrases;
      }
    },
    // With where its clock left real time out (gaps.jsonl), which the times of the Transcript count in.
    session(dir) {
      const manifest = readManifest(dir, realDisk);
      return manifest && { ...manifest, dir, clock: readGaps(dir) };
    },
    event: (id) => parts.events().find((e) => e.id === id),
    vocabulary: () => parts.settings().vocabulary,
    summaries: () => parts.settings().summaries,
    timeZone: () => parts.timeZone,
    isHeld,
    isDeleted,
    keep: (dir, text) => replaceFile(realDisk, join(dir, KEPT_FILE), text),
    kept: (dir) => readText(join(dir, KEPT_FILE)),
    dropKept: (dir) => rmSync(join(dir, KEPT_FILE)),
    saveFront: (dir, front) => replaceFile(realDisk, join(dir, FRONT_FILE), JSON.stringify(front)),
    savedFront: (dir) => readJson(join(dir, FRONT_FILE)),
    deliveryNote: (dir) => readJson(join(dir, NOTE_FILE)),
    noteDelivery: (dir, note) => replaceFile(realDisk, join(dir, NOTE_FILE), JSON.stringify(note)),
    now: () => Date.now(),
    warn(w) {
      log(`warning ${w.code}${w.failure ? ` ${w.failure}` : ''}`);
      if (parts.test || !Notification.isSupported()) return;
      const body = w.code === 'not-delivered' ? notDeliveredText(w.failure) : NOTICES[w.code];
      new Notification({ title: 'Anotaçaí', body, silent: true }).show();
    },
    ...(parts.finished && { finished: parts.finished }),
    ...(parts.filesChanged && { filesChanged: parts.filesChanged }),
    ...(parts.notesFirst && { notesFirst: parts.notesFirst }),
    keptNotes: keptNotesIn,
    dropNotes: dropNotesIn,
    // An id comes from a window: only a session name, never a path.
    dirOf: (id) => (parts.sessions !== undefined && isSafeName(id) ? join(parts.sessions, id) : undefined),
    retitled: (dir, title) => markSession(dir, { title }),
    after(ms, then) {
      const timer = setTimeout(then, ms);
      return () => clearTimeout(timer);
    },
    leftOut: (count) => log(`fillers left out ${count}`),
  });
  return {
    ...files,
    /** Meetings kept in app data since the folder was missing go into it, if it is there now. */
    deliverKept(root) {
      void deliverKept(root, files).then(({ waiting }) => {
        if (waiting.length > 0) log(`kept meetings waiting ${waiting.length}`);
      });
    },
  };
}

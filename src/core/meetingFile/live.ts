import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CalendarEvent, MeetingFront, Phrase, SessionMeta, VocabEntry } from '../../shared/types.ts';
import { onlyOther } from '../calendar/onlyOther.ts';
import { isoInZone } from '../calendar/zone.ts';
import { readGaps } from '../recording/gaps.ts';
import { isLanguage, type Language, languageAt } from '../recording/language.ts';
import { isSafeName, scanSessions } from '../recording/sessionDir.ts';
import { defaultFolders } from '../settings/schema.ts';
import { type ClockMark, inRealTime } from '../stt/timeMap.ts';
import { cutVoices } from '../transcript/cut.ts';
import { type LanguageTimeline, withoutFillers } from '../transcript/fillers.ts';
import { dominantLanguages } from '../transcript/lang.ts';
import { markEchoedPhrases, mergeChannels } from '../transcript/merge.ts';
import { applyVocabularyTimed } from '../transcript/vocabulary.ts';
import { MeetingFileError } from './errors.ts';
import { isInsideSyncFolder } from './filename.ts';
import { otherName, parseMeeting, renderTranscript, serializeMeeting, updateFront } from './format.ts';
import { isIsoTime } from './frontmatter.ts';
import { type KeptNotes, mergeKeptNotes, NOTES_FILE } from './notes.ts';
import { manualTitle } from './retitle.ts';
import { readOwnedSection } from './sections.ts';
import {
  type MeetingChange,
  MeetingWriter,
  type WriteFailure,
  type WriteResult,
  type WriterIo,
} from './writer.ts';

// The meeting file of each recording, from its start to its end. The journal in app data is the truth: while a
// session records, its Transcript section is rendered from the journal every RENDER_MS, and at the end once more
// from all its phrases (finish). finish is the one way a transcript ends in a file, for a recording of this run
// and for a catch-up of an earlier one alike, so a crash in the middle gives the same file.
//
// A file is found by its frontmatter id, which is the session id: one file per recording. Only the Transcript
// section, the key main_language when the owner changes it in the live window, and at the end the keys languages
// and speakers are written after the file is made; MeetingWriter keeps everything else as the owner left it.
//
// Held (a never-record rule came during or after the recording): the Transcript section is emptied and nothing
// more is written, until the hold is lifted and finish is called again. A folder that cannot be written keeps
// the meeting in app data (keep) and the owner is told, once for each kind of trouble. Warnings hold codes only.

export const RENDER_MS = 5000;
/** Changes of the main language that come together are written once, this long after the last. */
export const LANGUAGE_WRITE_MS = 300;
/** The meeting in a session's folder in app data, when the meetings folder could not take it. */
export const KEPT_FILE = 'meeting.md';
/** A kept meeting whose delivery failed twice for the same reason is tried again daily after this long. */
const DELIVERY_RETRY_MS = 24 * 3600_000;
/** A delivery that failed: when, whether the owner was told, why, and how many times in a row for that reason. */
export type DeliveryNote = { at: number; told: boolean; failure?: string; times?: number };

export type LiveSession = Pick<
  SessionMeta,
  | 'sessionId'
  | 'dir'
  | 'startedAt'
  | 'title'
  | 'source'
  | 'eventId'
  | 'link'
  | 'app'
  | 'language'
  | 'languageChanges'
>;
export type MeetingWarning = {
  /**
   * folder-missing: no file can be made now. not-written: a write failed. kept-in-app-data: the end of it.
   * file-deleted: the owner deleted the file this run made, so it is not made again. not-delivered: a meeting kept
   * in app data cannot go into the folder for `failure`.
   */
  code: 'folder-missing' | 'not-written' | 'kept-in-app-data' | 'file-deleted' | 'not-delivered';
  sessionId: string;
  failure?: WriteFailure;
};
export type MeetingFilesDeps = {
  /** The meetings folder; one that is not the default is never made. */
  folder(): { path: string; isDefault: boolean };
  writerIo?: Partial<WriterIo>;
  /** The phrases in the session's journal so far. May throw. */
  journal(dir: string): Phrase[];
  /**
   * What the manifest says of a session: of an earlier run for a catch-up, and of this run for the main language
   * and its changes at each render. May throw.
   */
  session(dir: string): LiveSession | undefined;
  event(id: string): CalendarEvent | undefined;
  vocabulary(): VocabEntry[];
  summaries(): 'ask' | 'off';
  /**
   * The zone of this computer (an IANA name). The start and end of a calendar event are written in it: an invite
   * comes in the zone of whoever made it, and the hour in the file and in its name is the owner's.
   */
  timeZone(): string;
  /** Anything but a clear no counts as yes. */
  isHeld(dir: string): boolean;
  /** Puts the whole meeting in the session's folder in app data. May throw. */
  keep(dir: string, text: string): void;
  /** What keep put there, if anything is there. */
  kept(dir: string): string | undefined;
  /** Removes it. May throw. */
  dropKept(dir: string): void;
  /**
   * The frontmatter as it was made at the start, in app data, for a catch-up after the event is gone, and whether
   * a file of it was ever in the folder (then one that is gone was deleted by the owner). May throw.
   */
  saveFront(dir: string, saved: SavedFront): void;
  savedFront(dir: string): SavedFront | undefined;
  /** When delivering a kept meeting last failed, and whether the owner was told. */
  deliveryNote(dir: string): DeliveryNote | undefined;
  noteDelivery(dir: string, note: DeliveryNote): void;
  now(): number;
  warn(warning: MeetingWarning): void;
  /**
   * A meeting file is finished in the folder: its end, or a kept one delivered. Not for a held session, a file
   * the owner deleted, or one kept in app data. `start` is when the meeting started, `id` the id of its file and
   * `dir` its session folder in app data. May throw.
   */
  finished?(meeting: FinishedMeeting): void;
  /**
   * A meeting file was made, given a name, or moved to the Trash by these files (WriterOptions.changed): the app's
   * index of the folder is built again when next asked, so the recent recordings have it at once. May throw.
   */
  filesChanged?(): void;
  after(ms: number, then: () => void): () => void;
  /** How many phrases the end of a meeting left out (transcript/fillers.ts): a number for the log, never text. */
  leftOut?(count: number): void;
  /** Notes of the live window kept in app data (notes.ts keptNotesIn), and their removal. Both may throw. */
  keptNotes?(dir: string): KeptNotes | undefined;
  dropNotes?(dir: string): void;
  /** The live window's notes into the file, waited for before the end of a meeting is written. */
  notesFirst?(sessionId: string): Promise<void>;
  /** The session folder in app data of a session id, for one of an earlier run. */
  dirOf?(sessionId: string): string | undefined;
  /** A manual recording got a name: its session.json follows (sessionDir markSession). May throw. */
  retitled?(dir: string, title: string): void;
  /**
   * The owner deleted the recording of this session folder (sessionDir.ts isDeleted): nothing is written of it
   * again, in the folder or in app data. Anything but a clear no counts as yes.
   */
  isDeleted?(dir: string): boolean;
};
/**
 * reserved: the name a new file was about to take, so a crash before it was filled can be cleaned (leftovers.ts).
 * facts: what the rules need of the event that the frontmatter has no key for.
 * other: the one person the event lists beside the owner, when it is a meeting of two (calendar/onlyOther.ts);
 * the voices of the other side are shown as that person (transcript/speakerFlow.ts). Taken at the start only.
 * group: a guest of the event is a group address, so the people invited are more than the front lists and
 * their number is no measure for the voices (speakerFlow.ts, tooManyVoices). Taken at the start only.
 */
export type SavedFront = {
  front: MeetingFront;
  made: boolean;
  reserved?: string;
  facts?: RuleFacts;
  other?: string;
  group?: true;
};
/**
 * What the rules know of a meeting beside its frontmatter, kept in app data: the calendar of its event. A
 * meeting without an event (ad hoc, import) has none, which is known.
 */
export type RuleFacts = { calendarId?: string; starred?: true };
/** Where saveFront keeps it, in the session's folder. */
export const FRONT_FILE = 'front.json';
export type FinishedMeeting = { start: string; id: string; dir: string };
export type MeetingFiles = {
  /** A recording started: its file is made, then rendered every RENDER_MS. */
  started(session: LiveSession, event?: CalendarEvent): void;
  /**
   * The owner changed the main language of a recording that runs (recording/language.ts): into its file, and into
   * the copy of its front kept with the session, so that a catch-up writes it too.
   */
  language(sessionId: string, language: Language): void;
  /** The recording service says it is over. A session that is not held gets one more render if it had no end. */
  ended(sessionId: string, held: boolean): void;
  /** All phrases of the session: the file as it ends. True once that is on disk, in the folder or kept. */
  finish(sessionId: string, dir: string, phrases: Phrase[]): Promise<boolean>;
  /** A meeting kept in app data goes into the folder. True when nothing is left kept. */
  deliver(dir: string, options?: { daily?: boolean }): Promise<boolean>;
  /** Waits for the writes asked for so far. */
  settled(): Promise<void>;
  /** The session's file changed by `change` (MeetingWriter.edit), in turn with the other writes. Never made. */
  edit(sessionId: string, change: (text: string) => string): Promise<WriteResult>;
  /**
   * Names a manual recording (retitle.ts): its file in the folder, the copies kept with the session (front.json,
   * a meeting kept in app data, session.json) and what this run renders later. Meetings and imports are refused.
   */
  rename(sessionId: string, typed: string): Promise<WriteResult>;
  /**
   * The owner deletes the recording: its file goes by `move` (the system's Trash), in turn with the other writes,
   * found by its id. From then on nothing of this session is written or made again in this run, also when the move
   * finds no file; a move that fails leaves it as it was. not-found: no file has its id.
   */
  trash(sessionId: string, move: (path: string) => Promise<void>): Promise<WriteResult>;
  /** Whether a file has this id, looked at in turn with the writes and writing nothing: ok, or not-found. */
  has(sessionId: string): Promise<WriteResult>;
};

/**
 * What the transcript of a session is read with: its main language and the changes of it (SessionMeta), and where
 * its clock did not follow real time, the marks of gaps.jsonl (stt/timeMap.ts ClockMark). Whoever reads a
 * session's manifest for a render gives the marks with it.
 */
export type SessionTimeline = LanguageTimeline & { clock?: unknown };

/** The marks of a timeline that say where the session's clock left real time out; none when it has none it can use. */
function clockOf(timeline: SessionTimeline | undefined): ClockMark[] {
  const given = timeline?.clock;
  if (!Array.isArray(given)) return [];
  // Whole and not negative, as a mark of gaps.jsonl is (recording/gaps.ts): no other number is a time of a clock.
  const counted = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  return given.flatMap((mark: unknown) => {
    if (typeof mark !== 'object' || mark === null) return [];
    const { channel, offset, realMs, written } = mark as Record<string, unknown>;
    if (channel !== 'both' || !counted(offset) || !counted(realMs)) return [];
    return [{ channel, offset, realMs, ...(counted(written) && { written }) }];
  });
}

/**
 * What a file shows: the vocabulary applied, the lines the main language in force leaves out gone
 * (transcript/fillers.ts; none without `language`), both channels by time, echoes marked, and one phrase for each
 * voice where voices share one (transcript/cut.ts cutVoices). `left` is how many went.
 * Before the paragraphs are made (renderTranscript), so a filler that went between two phrases of one speaker
 * leaves the pause measured from the one before it to the one after.
 *
 * Last of all the times are made real time since the start: the audio files, and so the phrases and the turns of
 * the voices, leave out the time of a pause, a sleep or a stall, and what the owner reads does not (the owner,
 * 2026-11-28: after a pause of five minutes the next line is five minutes later, as the stamps of the notes are).
 */
export function meetingView(
  phrases: Phrase[],
  vocab: VocabEntry[],
  timeline?: SessionTimeline,
): { shown: Phrase[]; left: number } {
  // The start of each word follows the text through a replacement, so a line can still be cut at a word.
  const fixed =
    vocab.length === 0
      ? phrases
      : phrases.map(({ words: heard, ...p }) => ({ ...p, ...applyVocabularyTimed(p.text, heard, vocab) }));
  const { kept, left } = withoutFillers(fixed, timeline);
  // A phrase that voices share becomes one for each of them last of all, so the vocabulary finds a mishearing
  // that runs across the change and an echo is still matched against what was heard whole. A part begins at its
  // first word, so the phrases are put by time once more.
  const marked = markEchoedPhrases(mergeChannels(kept));
  const cut = marked.some((p) => p.voices) ? mergeChannels(cutVoices(marked)) : marked;
  const clock = clockOf(timeline);
  return { shown: clock.length > 0 ? inRealTime(cut, clock) : cut, left };
}

export const meetingPhrases = (
  phrases: Phrase[],
  vocab: VocabEntry[],
  timeline?: SessionTimeline,
): Phrase[] => meetingView(phrases, vocab, timeline).shown;

/** The names in front of the lines, in the order they first speak. */
export function speakersOf(phrases: Phrase[]): string[] {
  const names = phrases
    .filter((p) => p.text.trim() !== '')
    // As the lines write a name (format.ts otherName): one line, no colon, never one that reads as the owner.
    .map((p) => (p.channel === 'me' ? 'Me' : otherName(p.speaker)));
  return [...new Set(names)];
}

const timeOf = (text: string | undefined): string | undefined =>
  text !== undefined && isIsoTime(text) ? text : undefined;

/**
 * A time of a calendar event as this computer writes it: the same instant, with the offset its zone has then. An
 * event arrives in the zone it was made in (a meeting at 13:00 here, invited from eight hours west, says 08:00),
 * and the name of the file takes its hour from this text (filename.ts). A zone that cannot be read, or a time
 * that is no time once written in it (a year past 9999), leaves the time as the event has it.
 *
 * An event of a whole day is a date, not an instant: every source writes it as midnight UTC of its day
 * (calendar/event.ts), and it keeps that text. Written in a zone west of UTC it would be the evening before.
 */
function eventTime(
  text: string | undefined,
  event: CalendarEvent | undefined,
  zone: string,
): string | undefined {
  const time = timeOf(text);
  if (time === undefined || event?.isAllDay === true) return time;
  try {
    const here = isoInZone(Date.parse(time), zone);
    return isIsoTime(here) ? here : time;
  } catch {
    return time;
  }
}

/** The main language a session has now: the last change, or the one it started with. */
const lastLanguageOf = (session: LiveSession): Language | undefined =>
  languageAt(session, Number.POSITIVE_INFINITY);

/**
 * The start of the recording, which the times of its Transcript count from, for the frontmatter. Never guessed: a
 * start that is not a valid time leaves the key out.
 */
const recordingStart = (session: LiveSession): Pick<MeetingFront, 'recording_start'> => {
  const at = timeOf(session.startedAt);
  return at === undefined ? {} : { recording_start: at };
};

function frontFor(
  session: LiveSession,
  event: CalendarEvent | undefined,
  summary: MeetingFront['summary'],
  zone: string,
) {
  const end = eventTime(event?.end, event, zone);
  const front: MeetingFront = {
    id: session.sessionId,
    title: event?.title || session.title || 'Meeting',
    // An all-day event keeps the date it is written with.
    start: eventTime(event?.start, event, zone) ?? session.startedAt,
    ...(end !== undefined && { end }),
    ...recordingStart(session),
    source: session.source,
    ...(event?.organizer && { organizer: event.organizer }),
    attendees: event?.attendees ?? [],
    ...(event?.joinUrl && { join_url: event.joinUrl }),
    ...(event?.platform && { platform: event.platform }),
    ...(session.link && { link: session.link }),
    ...(session.app && { app: session.app }),
    languages: [],
    // The one it started with; a change since is in the session's languageChanges and comes through language().
    ...(isLanguage(session.language) && { main_language: lastLanguageOf(session) }),
    speakers: [],
    summary,
    ...(event && { calendar_event_id: event.id }),
    ...(event?.seriesId && { series_id: event.seriesId }),
  };
  return front;
}

const factsOf = (event: CalendarEvent | undefined): RuleFacts => ({
  ...(event &&
    typeof event.calendarId === 'string' &&
    event.calendarId.trim() !== '' && { calendarId: event.calendarId }),
  ...((event as { starred?: unknown } | undefined)?.starred === true && { starred: true as const }),
});

/** The facts of a saved front, if they can be read. */
function readFacts(raw: unknown): RuleFacts | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const { calendarId, starred } = raw as Record<string, unknown>;
  return {
    ...(typeof calendarId === 'string' && calendarId.trim() !== '' && { calendarId }),
    ...(starred === true && { starred: true as const }),
  };
}

/**
 * The rule facts of the meeting whose file has this id, from its session folder under `root`: undefined when
 * there is no such session or its front cannot be read (a file of an older version, or of another computer).
 */
export function savedRuleFacts(root: string, id: string): RuleFacts | undefined {
  if (!isSafeName(id)) return undefined;
  let saved: unknown;
  try {
    saved = JSON.parse(readFileSync(join(root, id, FRONT_FILE), 'utf8'));
  } catch {
    return undefined;
  }
  if (typeof saved !== 'object' || saved === null) return undefined;
  const { front, facts } = saved as { front?: { id?: unknown }; facts?: unknown };
  if (front?.id !== id) return undefined;
  return readFacts(facts);
}

/** The other of a saved front, if it is a name. */
const readOther = (raw: unknown): string | undefined =>
  typeof raw === 'string' && raw.trim() !== '' ? raw : undefined;

type State = {
  session: LiveSession;
  front: MeetingFront;
  facts: RuleFacts;
  other?: string; // SavedFront.other
  group?: true; // SavedFront.group
  created: boolean; // a file of it was in the folder: one that is gone was deleted by the owner
  madeSaved: boolean; // that is in front.json
  over: boolean; // no more renders while it records
  held: boolean;
  cancel: () => void;
  warned: Set<string>;
  languageCancel?: () => void; // a change of the main language waits to be written
};

/** The source in a kept file's frontmatter, or undefined when it cannot be read. */
function sourceOf(text: string): MeetingFront['source'] | undefined {
  try {
    return parseMeeting(text).front.source;
  } catch {
    return undefined;
  }
}

export function createMeetingFiles(deps: MeetingFilesDeps): MeetingFiles {
  const sessions = new Map<string, State>();
  const writers = new Map<string, MeetingWriter>();
  let queue: Promise<void> = Promise.resolve();
  const trashed = new Set<string>(); // ids the owner deleted in this run: never written again

  /** The owner deleted it: in this run (trashed), or by the marker in its session folder, in any run. */
  const gone = (sessionId: string, dir?: string): boolean => {
    if (trashed.has(sessionId)) return true;
    const at = dir ?? deps.dirOf?.(sessionId);
    if (at === undefined || !deps.isDeleted) return false;
    // Only a marker that is really there: a passing error never stops the writer of a recording that is not deleted.
    try {
      return deps.isDeleted(at) === true;
    } catch {
      return false;
    }
  };
  const nothingWritten: WriteResult = {
    ok: false,
    code: 'not-found',
    warning: 'The owner deleted this recording.',
  };

  // One write at a time, in the order they were asked for. A failure is reported and stops nothing.
  function enqueue(work: () => Promise<unknown>): Promise<void>;
  function enqueue<T>(work: () => Promise<T>, failed: T): Promise<T>;
  function enqueue<T>(work: () => Promise<T>, failed?: T): Promise<T | undefined> {
    const done = queue.then(work).catch(() => failed);
    queue = done.then(() => {});
    return done;
  }

  const writerFor = (path: string): MeetingWriter => {
    let writer = writers.get(path);
    if (!writer) {
      writer = new MeetingWriter(path, deps.writerIo, { changed: () => deps.filesChanged?.() });
      writers.set(path, writer);
    }
    return writer;
  };

  const warn = (s: State, code: MeetingWarning['code'], failure?: WriteFailure): void => {
    const key = `${code} ${failure ?? ''}`;
    if (s.warned.has(key)) return;
    s.warned.add(key);
    deps.warn({ code, sessionId: s.session.sessionId, ...(failure !== undefined && { failure }) });
  };

  const heldNow = (s: State): boolean => {
    try {
      return deps.isHeld(s.session.dir) !== false;
    } catch {
      return true;
    }
  };

  const withOther = (other: string | undefined) => (other === undefined ? {} : { other });
  const withGroup = (group: unknown) => (group === true ? { group: true as const } : {});
  /** What front.json keeps of a session now. */
  const savedFor = (s: State, made: boolean, reserved?: string): SavedFront => ({
    front: s.front,
    made,
    ...(reserved !== undefined && { reserved }),
    facts: s.facts,
    ...withOther(s.other),
    ...withGroup(s.group),
  });

  const stateOf = (session: LiveSession, event?: CalendarEvent): State => ({
    session,
    front: frontFor(session, event, deps.summaries() === 'off' ? 'off' : 'pending', deps.timeZone()),
    facts: factsOf(event),
    ...withOther(onlyOther(event)),
    ...withGroup(event?.groupGuest),
    created: false,
    madeSaved: false,
    over: false,
    held: false,
    cancel: () => {},
    warned: new Set(),
  });

  /** The file found by its id, or a new one when there is none and this run did not make it. */
  async function put(s: State, change: MeetingChange): Promise<WriteResult> {
    if (gone(s.session.sessionId, s.session.dir)) return nothingWritten;
    const folder = deps.folder();
    const writer = writerFor(folder.path);
    const id = s.session.sessionId;
    const result = await writer.update(id, change);
    if (result.ok) noteMade(s);
    const absent =
      !result.ok && (result.code === 'not-found' || (result.code === 'folder-missing' && folder.isDefault));
    if (!absent || s.created) return result;
    if (change.when?.() === false) return { ok: true, path: '', changed: false };
    // Not there: a new recording, or one of an earlier run whose file was never made. One the owner deleted
    // during this run is not made again. The default folder is made with the first file.
    const front = { ...s.front, ...change.front };
    const made = await writer.create(front, change.sections ?? {}, {
      createFolder: folder.isDefault,
      // Kept before the empty file is made, so that the next launch can take away what a crash leaves of it.
      reserving: (name) => {
        try {
          deps.saveFront(s.session.dir, savedFor(s, false, name));
        } catch {
          // then a crash just here may leave an empty file
        }
      },
    });
    if (made.ok) noteMade(s);
    return made;
  }

  // Once a file of the session is in the folder, it never comes back after the owner deletes it, in any later run.
  function noteMade(s: State): void {
    s.created = true;
    if (s.madeSaved) return;
    try {
      deps.saveFront(s.session.dir, savedFor(s, true));
      s.madeSaved = true;
    } catch {
      // tried again with the next write
    }
  }

  /** A saved front of this session, if it can be read. */
  function savedOf(dir: string, id: string): SavedFront | undefined {
    try {
      const saved = deps.savedFront(dir);
      return saved?.front.id === id ? saved : undefined;
    } catch {
      return undefined;
    }
  }

  function tellFinished(s: State): void {
    try {
      deps.finished?.({ start: s.front.start, id: s.session.sessionId, dir: s.session.dir });
    } catch {
      // what listens must not stop the files
    }
  }

  function deleted(s: State): void {
    if (s.warned.has('file-deleted')) return;
    s.warned.add('file-deleted');
    deps.warn({ code: 'file-deleted', sessionId: s.session.sessionId });
  }

  /**
   * The main language of the session and its changes as they are now. The recording service writes each change
   * of the live window into session.json, so that is read first; else what the recording started with.
   */
  function languageOf(s: State): SessionTimeline {
    try {
      const now = deps.session(s.session.dir);
      if (now?.sessionId === s.session.sessionId) return now;
    } catch {
      // as it started
    }
    // Its pauses are read all the same (readGaps never throws): the times of a file must not depend on whether
    // session.json could be read at that moment.
    return { ...s.session, clock: readGaps(s.session.dir) };
  }

  /** True when what it ends with is on disk: in the folder, or for the end, kept in app data. */
  async function render(s: State, phrases: Phrase[], final: boolean): Promise<boolean> {
    // Deleted: nothing of it is written, kept or told again. True: there is nothing left to write.
    if (gone(s.session.sessionId, s.session.dir)) {
      stop(s);
      return true;
    }
    if (s.held || heldNow(s)) {
      await clear(s);
      return true; // nothing of it is to be written
    }
    const { shown, left } = meetingView(phrases, deps.vocabulary(), languageOf(s));
    const body = renderTranscript(s.session.startedAt, shown);
    if (final) {
      try {
        deps.leftOut?.(left);
      } catch {
        // a count for the log must not stop the file
      }
    }
    const change: MeetingChange = {
      sections: { Transcript: body },
      // Every write of the Transcript says where its times count from: a file of an older version gets it here.
      front: {
        ...recordingStart(s.session),
        ...(final && { languages: dominantLanguages(shown), speakers: speakersOf(shown) }),
      },
      // Asked again at the moment of the write: a hold that came meanwhile writes nothing of the transcript.
      when: () => !heldNow(s),
    };
    const result = await put(s, change);
    // One that came during the write takes it out again at once.
    if (heldNow(s)) {
      await clear(s);
      return true;
    }
    if (!result.ok && result.code === 'not-found' && s.created) {
      // The owner deleted the file: it is not made again, now or later. The journal stays.
      deleted(s);
      return true;
    }
    if (result.ok) {
      if (final) {
        dropCopy(s.session.dir); // an older end that waited in app data
        tellFinished(s);
      }
      return true;
    }
    if (!final) {
      warn(s, result.code === 'folder-missing' ? 'folder-missing' : 'not-written', result.code);
      return false;
    }
    try {
      deps.keep(s.session.dir, serializeMeeting({ ...s.front, ...change.front }, change.sections ?? {}));
      warn(s, 'kept-in-app-data', result.code);
      return true;
    } catch {
      warn(s, 'not-written', result.code);
      return false;
    }
  }

  // Only after the file is in the folder. One that cannot be removed is delivered again, into the same file.
  function dropCopy(dir: string): void {
    try {
      if (deps.kept(dir) !== undefined) deps.dropKept(dir);
    } catch {
      // delivered again at the next launch
    }
  }

  /**
   * The meeting kept in app data, into the file with its id, or a new one. daily: not again within a day of a
   * failure. The owner is told of the first failure that is not the folder still missing, with its reason.
   */
  async function deliver(dir: string, daily: boolean): Promise<boolean> {
    const text = deps.kept(dir);
    if (text === undefined) return true;
    if (gone('', dir)) return true; // a deleted recording's copy is not delivered; the delete takes it
    try {
      if (deps.isHeld(dir) !== false) return false;
    } catch {
      return false;
    }
    const note = deps.deliveryNote(dir);
    const now = deps.now();
    // Only the same reason twice in a row waits a day: a folder that comes back is found at the next try.
    const twice = note !== undefined && (note.times ?? 1) >= 2;
    if (daily && twice && now - note.at < DELIVERY_RETRY_MS) return false;
    const failed = (sessionId: string, failure: WriteFailure): false => {
      let told = note?.told ?? false;
      if (!told && failure !== 'folder-missing') {
        deps.warn({ code: 'not-delivered', sessionId, failure });
        told = true;
      }
      const times = note?.failure === failure ? (note.times ?? 1) + 1 : 1;
      deps.noteDelivery(dir, { at: now, told, failure, times });
      return false;
    };
    let front: MeetingFront;
    try {
      front = parseMeeting(text).front;
    } catch (error) {
      return failed('', error instanceof MeetingFileError ? error.code : 'io');
    }
    // A copy kept in app data has the start of its recording in its frontmatter, unless an older version kept it,
    // and then its lines have the clock time: the key is not made up.
    const session: LiveSession = {
      sessionId: front.id,
      dir,
      startedAt: front.recording_start ?? front.start,
      title: front.title,
      source: front.source,
    };
    const saved = savedOf(dir, front.id);
    const s: State = {
      ...stateOf(session),
      front,
      facts: readFacts(saved?.facts) ?? {},
      ...withOther(readOther(saved?.other)),
      ...withGroup(saved?.group),
      created: saved?.made === true,
      madeSaved: saved?.made === true,
    };
    const held = (): boolean => {
      try {
        return deps.isHeld(dir) !== false;
      } catch {
        return true;
      }
    };
    const change: MeetingChange = {
      front: {
        ...(front.recording_start !== undefined && { recording_start: front.recording_start }),
        languages: front.languages,
        speakers: front.speakers,
      },
      sections: { Transcript: readOwnedSection(text, 'Transcript') },
      when: () => !held(), // at the moment of the write, as for a render
    };
    const result = await put(s, change);
    if (held()) {
      await clear(s); // the copy stays for when the owner lifts the hold
      return false;
    }
    if (!result.ok && result.code === 'not-found' && s.created) {
      deleted(s);
      dropCopy(dir);
      return true;
    }
    if (!result.ok) return failed(front.id, result.code);
    dropCopy(dir);
    tellFinished(s);
    return true;
  }

  /**
   * Notes kept in app data go into My notes of the file with their id, also for a held session: they are the
   * owner's. True when none is left kept.
   */
  async function deliverNotes(dir: string): Promise<boolean> {
    let kept: KeptNotes | undefined;
    try {
      kept = deps.keptNotes?.(dir);
    } catch {
      return false;
    }
    if (!kept) return true;
    if (gone(kept.sessionId, dir)) return true;
    const notes = kept;
    const result = await writerFor(deps.folder().path).edit(notes.sessionId, (text) =>
      mergeKeptNotes(text, notes),
    );
    if (!result.ok) return false;
    try {
      deps.dropNotes?.(dir);
    } catch {
      // the next delivery sees that My notes has them
    }
    return true;
  }

  /** The main language as s.front has it, into the copy of the front and the file, if a change waits. */
  function writeLanguage(s: State): void {
    if (!s.languageCancel) return;
    s.languageCancel();
    s.languageCancel = undefined;
    try {
      deps.saveFront(s.session.dir, savedFor(s, s.madeSaved));
    } catch {
      // the file has it; a catch-up takes it from the session's manifest
    }
    void enqueue(async () => {
      // Nothing of a held one is written: its file is emptied and left. One not made yet gets it from s.front
      // when the next render makes it.
      const language = s.front.main_language;
      if (s.held || heldNow(s) || !s.created || language === undefined || gone(s.session.sessionId)) return;
      const result = await put(s, { front: { main_language: language }, when: () => !heldNow(s) });
      if (!result.ok && !(result.code === 'not-found' && s.created))
        warn(s, result.code === 'folder-missing' ? 'folder-missing' : 'not-written', result.code);
    });
  }

  // What was rendered goes, and nothing else is touched: a file that holds no transcript is not written.
  async function clear(s: State): Promise<void> {
    s.held = true;
    stop(s);
    if (gone(s.session.sessionId, s.session.dir)) return;
    await writerFor(deps.folder().path).update(s.session.sessionId, { sections: { Transcript: '' } });
  }

  function stop(s: State): void {
    s.over = true;
    s.cancel();
  }

  function tick(s: State): void {
    s.cancel = deps.after(RENDER_MS, () => {
      if (s.over) return;
      void enqueue(async () => {
        if (s.over) return;
        try {
          await render(s, deps.journal(s.session.dir), false);
        } finally {
          if (!s.over) tick(s);
        }
      });
    });
  }

  return {
    started(session, event) {
      const s = stateOf(session, event);
      sessions.set(session.sessionId, s);
      try {
        deps.saveFront(session.dir, savedFor(s, false));
      } catch {
        // a catch-up makes it again from the manifest and the calendar
      }
      void enqueue(async () => {
        // An empty Transcript: a hold that comes before the first render leaves nothing of it.
        const result = await put(s, { sections: { Transcript: '' } });
        if (!result.ok)
          warn(s, result.code === 'folder-missing' ? 'folder-missing' : 'not-written', result.code);
      });
      tick(s);
    },

    language(sessionId, language) {
      const s = sessions.get(sessionId);
      if (!s || s.front.main_language === language) return;
      s.front = { ...s.front, main_language: language };
      // Changes that come together are written once (LANGUAGE_WRITE_MS), and what is left at the end first.
      s.languageCancel?.();
      s.languageCancel = deps.after(LANGUAGE_WRITE_MS, () => writeLanguage(s));
    },

    ended(sessionId, held) {
      const s = sessions.get(sessionId);
      if (!s) return;
      writeLanguage(s);
      sessions.delete(sessionId);
      const wasOver = s.over;
      stop(s);
      if (held) {
        s.held = true;
        void enqueue(() => clear(s));
      } else if (!wasOver) {
        // Over without a transcript, as when there was no model: the last of the journal, until a catch-up.
        void enqueue(() => render(s, deps.journal(s.session.dir), false));
      }
    },

    finish(sessionId, dir, phrases) {
      // Deleted: there is nothing to finish, and it is no failure to tell.
      if (gone(sessionId, dir)) {
        sessions.delete(sessionId);
        return Promise.resolve(true);
      }
      let s = sessions.get(sessionId);
      if (s) writeLanguage(s);
      if (!s) {
        const session = deps.session(dir);
        if (!session || session.sessionId !== sessionId) {
          deps.warn({ code: 'not-written', sessionId });
          return Promise.resolve(false);
        }
        s = stateOf(session, session.eventId === undefined ? undefined : deps.event(session.eventId));
        // What the calendar said at the start, also when the event is gone by now, and whether a file was made.
        const saved = savedOf(dir, sessionId);
        if (saved) {
          s.front = saved.front;
          s.facts = readFacts(saved.facts) ?? s.facts;
          // Only what was kept at the start: an event that is three people by now was two when it was recorded,
          // and one kept by a version that knew none has none.
          s.other = readOther(saved.other);
          if (saved.group === true) s.group = true;
          else delete s.group;
          s.created = saved.made;
          s.madeSaved = saved.made;
        }
      }
      sessions.delete(sessionId);
      stop(s);
      const state = s;
      // A hold that was lifted: the owner kept it, so it is written now.
      if (!heldNow(state)) state.held = false;
      // The live window's last notes first, so whatever hears of the end reads them.
      const first = deps.notesFirst?.(sessionId).catch(() => {}) ?? Promise.resolve();
      return first.then(() => enqueue(() => render(state, phrases, true), false));
    },

    deliver: (dir, options = {}) =>
      enqueue(async () => {
        const meeting = await deliver(dir, options.daily === true);
        return (await deliverNotes(dir)) && meeting;
      }, false),

    settled: () => queue,

    edit: (sessionId, change) =>
      enqueue(
        async () =>
          gone(sessionId) ? nothingWritten : writerFor(deps.folder().path).edit(sessionId, change),
        {
          ok: false,
          code: 'io',
          warning: 'The meeting file could not be written.',
        },
      ),

    rename: (sessionId, typed) =>
      enqueue(
        async (): Promise<WriteResult> => {
          const title = manualTitle(typed);
          if (title === undefined) {
            return { ok: false, code: 'invalid-field', warning: 'A recording needs a name to be given one.' };
          }
          const s = sessions.get(sessionId);
          const dir = s?.session.dir ?? deps.dirOf?.(sessionId);
          if (gone(sessionId, dir)) return nothingWritten;
          const saved = dir === undefined ? undefined : deps.savedFront(dir);
          const keptNow = dir === undefined ? undefined : deps.kept(dir);
          const keptSource = keptNow === undefined ? undefined : sourceOf(keptNow);
          const source = s?.front.source ?? saved?.front.source ?? keptSource;
          if (source !== undefined && source !== 'adhoc') {
            return {
              ok: false,
              code: 'not-manual',
              warning: 'Only a recording made by hand can be given a name.',
            };
          }
          const result = await writerFor(deps.folder().path).retitle(sessionId, title);
          const kept = keptNow;
          // Not in the folder is fine while it waits in app data: it goes there later under the new name.
          const waiting =
            !result.ok &&
            kept !== undefined &&
            (result.code === 'not-found' || result.code === 'folder-missing');
          if (!result.ok && !waiting) return result;
          if (s) s.front = { ...s.front, title };
          // The copies with the session follow as they can: a session folder that is gone (its audio was deleted)
          // does not undo a file already renamed.
          const follow = (copy: () => void) => {
            try {
              copy();
            } catch {
              // that copy keeps the name it had
            }
          };
          if (dir !== undefined) {
            if (saved) follow(() => deps.saveFront(dir, { ...saved, front: { ...saved.front, title } }));
            if (kept !== undefined) follow(() => deps.keep(dir, updateFront(kept, { title })));
            follow(() => deps.retitled?.(dir, title));
          }
          return result.ok ? result : { ok: true, path: '', changed: true };
        },
        { ok: false, code: 'io', warning: 'The recording could not be renamed.' },
      ),

    has: (sessionId) =>
      enqueue(() => writerFor(deps.folder().path).update(sessionId, { when: () => false }), {
        ok: false,
        code: 'io',
        warning: 'The meeting file could not be looked at.',
      }),

    trash: (sessionId, move) =>
      enqueue(
        async (): Promise<WriteResult> => {
          // Before the move, so that no write queued after it makes the file again; taken back if the move fails.
          trashed.add(sessionId);
          const s = sessions.get(sessionId);
          if (s) {
            stop(s);
            s.languageCancel?.();
            sessions.delete(sessionId);
          }
          const result = await writerFor(deps.folder().path).trash(sessionId, move);
          if (!result.ok && result.code !== 'not-found') trashed.delete(sessionId);
          return result;
        },
        { ok: false, code: 'io', warning: 'The meeting file could not be moved to the Trash.' },
      ),
  };
}

/** Where meeting files go, and the sync service that folder is in, for the warning in the settings. */
export function meetingsFolderOf(
  settings: { meetingsFolder?: string | undefined },
  platform: string,
  home: string,
): { path: string; isDefault: boolean; sync?: string } {
  const path = settings.meetingsFolder ?? defaultFolders(platform, home).meetings;
  const sync = isInsideSyncFolder(path, home);
  return { path, isDefault: settings.meetingsFolder === undefined, ...(sync !== undefined && { sync }) };
}

/** The sessions under `root` whose meeting (KEPT_FILE) or notes (NOTES_FILE) are kept in app data, to deliver. */
export function keptSessions(root: string): string[] {
  return scanSessions(root)
    .sessions.map((s) => s.dir)
    .filter((dir) => existsSync(join(dir, KEPT_FILE)) || existsSync(join(dir, NOTES_FILE)));
}

const NOT_DELIVERED: Partial<Record<WriteFailure, string>> = {
  'duplicate-id': 'two files there have its id.',
  'marker-missing': 'its file there was changed so that its Transcript cannot be found.',
  'marker-duplicated': 'its file there was changed so that its Transcript cannot be found.',
  'marker-nested': 'its file there was changed so that its Transcript cannot be found.',
  'marker-out-of-order': 'its file there was changed so that its Transcript cannot be found.',
  'transcript-edited': 'its Transcript there holds lines Anotaçaí did not write.',
  'broken-frontmatter': 'the frontmatter of its file there cannot be read.',
  'frontmatter-too-long': 'the frontmatter of its file there is too long.',
  'folder-not-writable': 'the folder cannot be written.',
  'file-read-only': 'its file there is read-only.',
  locked: 'another program keeps its file open.',
  'not-utf8': 'its file there is not UTF-8 text.',
};

/** The notice of a kept meeting that could not be delivered. Never a title or a path. */
export function notDeliveredText(failure: WriteFailure | undefined): string {
  const lead = 'A meeting kept in Anotaçaí could not go into the meetings folder';
  const why = failure === undefined ? undefined : NOT_DELIVERED[failure];
  return why === undefined ? `${lead}. It stays in Anotaçaí and is tried again tomorrow.` : `${lead}: ${why}`;
}

/**
 * Each meeting kept in app data under `root` goes into the folder. daily (at launch and on the timer): one that
 * failed twice for the same reason waits a day.
 */
export async function deliverKept(
  root: string,
  files: Pick<MeetingFiles, 'deliver'>,
  daily = true,
): Promise<{ waiting: string[] }> {
  const waiting: string[] = [];
  for (const dir of keptSessions(root)) {
    if (!(await files.deliver(dir, { daily }))) waiting.push(dir);
  }
  return { waiting };
}

/**
 * When kept meetings are delivered besides the launch: on the housekeeping timer (daily), and when the meetings
 * folder setting names another folder (at once, whatever failed before).
 */
export function createKeptDelivery(deps: {
  root: string;
  files: Pick<MeetingFiles, 'deliver'>;
  folder: () => string;
}) {
  let folder = deps.folder();
  return {
    timer: () => deliverKept(deps.root, deps.files, true),
    async settingsChanged(): Promise<{ waiting: string[] }> {
      const now = deps.folder();
      if (now === folder) return { waiting: [] };
      folder = now;
      return deliverKept(deps.root, deps.files, false);
    },
  };
}

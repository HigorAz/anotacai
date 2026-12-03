import type { Phrase, VocabEntry } from '../shared/types.ts';
import { type LinesPush, type LiveLine, type LiveView, pushesBetween, pushesFrom } from './liveLines.ts';
import { renderTranscript } from './meetingFile/format.ts';
import type { SessionTimeline } from './meetingFile/live.ts';
import { meetingPhrases } from './meetingFile/live.ts';
import { createNotesKeeper, type KeptNotes, type NotesKeeper, type NotesView } from './meetingFile/notes.ts';
import type { WriteResult } from './meetingFile/writer.ts';
import type { DeletionView } from './recording/deleteRecording.ts';
import { isLanguage, type Language } from './recording/language.ts';
import { mayHold } from './transcript/vocabulary.ts';

export {
  applyLines,
  type LinesPush,
  type LiveLine,
  type LiveView,
  MAX_LINES_PER_PUSH,
  pushesBetween,
} from './liveLines.ts';

// The transcript pane of the live window. Its lines come from the session's journal, never from the event of a
// phrase: the transcription writes a phrase to the journal before it tells of it, so what the window shows is what
// is kept. They are rendered as the meeting file renders them (meetingPhrases, renderTranscript), so Me, Others,
// names and echo marks are those of the file. A held session shows nothing and hears no more.
//
// The desk holds the window's recording: the one that runs, or the last one, read only once it ended. Its notes
// are a NotesKeeper (meetingFile/notes.ts), saved into My notes while it runs.

/** Phrases that come together are read once, this long after the first. */
export const LINES_MS = 200;

const LINE = /^\[(\d{2,}:\d{2}:\d{2})\] (.*?): (.*)$/;
const ME = new Set(['Me', 'Me (possible echo)']);

/** The lines of the transcript as the file has them: also without what the main language leaves out. */
export function linesOf(
  startedAt: string,
  phrases: Phrase[],
  vocab: VocabEntry[],
  language?: SessionTimeline,
): LiveLine[] {
  const text = renderTranscript(startedAt, meetingPhrases(phrases, vocab, language));
  if (text === '') return [];
  return text.split('\n').flatMap((line) => {
    const [, time = '', who = '', said = ''] = LINE.exec(line) ?? [];
    return time === ''
      ? []
      : [{ time, who, me: ME.has(who), echo: who === 'Me (possible echo)', text: said }];
  });
}

export type LiveFeedDeps = {
  /** SessionMeta.startedAt. */
  startedAt: string;
  /** The phrases in the journal. May throw. */
  journal(): Phrase[];
  vocabulary(): VocabEntry[];
  /** The main language of the session and its changes, as the meeting file reads them. */
  language?(): SessionTimeline | undefined;
  after(ms: number, then: () => void): () => void;
  push(push: LinesPush): void;
};

export type LiveFeed = {
  /** The transcription kept a phrase. */
  phrase(): void;
  /** Reads the journal now, without telling the window: all() follows. */
  reload(): void;
  /** The hold was lifted: the lines are read again. */
  release(): void;
  /** Reads the journal now and tells the window what changed: the vocabulary did. */
  again(): void;
  /** Everything, for a window that just opened. */
  all(): void;
  /** Held: nothing is shown, now or later. */
  clear(): void;
  lines(): LiveLine[];
};

export function createLiveFeed(deps: LiveFeedDeps): LiveFeed {
  let lines: LiveLine[] = [];
  let held = false;
  let waiting = false;

  function refresh(tell = true): void {
    waiting = false;
    if (held) return;
    let next: LiveLine[];
    try {
      next = linesOf(deps.startedAt, deps.journal(), deps.vocabulary(), deps.language?.());
    } catch {
      return; // read again with the next phrase
    }
    const pushes = pushesBetween(lines, next);
    lines = next;
    if (tell) for (const push of pushes) deps.push(push);
  }

  return {
    phrase() {
      if (held || waiting) return;
      waiting = true;
      deps.after(LINES_MS, () => refresh());
    },
    reload: () => refresh(false),
    again: () => refresh(),
    release() {
      held = false;
      refresh(false);
    },
    all() {
      for (const push of pushesFrom(lines, 0)) deps.push(push);
    },
    clear() {
      held = true;
      lines = [];
      deps.push({ from: 0, total: 0, lines: [] });
    },
    lines: () => lines,
  };
}

export type LiveDeskDeps = {
  /** Whether a session's folder is held on disk (sessionDir.isHeld): anything but a clear no is yes. */
  isHeld?(dir: string): boolean;
  /** The phrases in a session's journal. May throw. */
  journal(dir: string): Phrase[];
  vocabulary(): VocabEntry[];
  /**
   * The main language of a session and its changes as session.json has them now (the recording service writes
   * each change there), so the window leaves out what the file leaves out. May throw; without it, the language
   * the recording started with.
   */
  timeline?(dir: string): SessionTimeline | undefined;
  after(ms: number, then: () => void): () => void;
  /** The file of a session changed by `change` (MeetingFiles.edit). */
  edit(sessionId: string, change: (text: string) => string): Promise<WriteResult>;
  /** The setting that opens the window when a recording starts (off by default). */
  openOnStart(): boolean;
  /** The setting that puts the time in front of each new note line (on by default). Without it, off. */
  stampNotes?(): boolean;
  open(): void;
  tellView(view: LiveView): void;
  tellLines(push: LinesPush): void;
  /** The notes of a session into its folder in app data, and out again (notes.ts keepNotesIn). May throw. */
  keepNotes?(dir: string, kept: KeptNotes): void;
  dropNotes?(dir: string): void;
  /** What became of a delete of a recording the owner asked for (recording/deleteRecording.ts), if one was. */
  deletion?(sessionId: string): DeletionView | undefined;
  /** Whether the bar may offer a delete of it now (RecordingDelete.mayOffer). Without it, as when there is one. */
  mayDelete?(sessionId: string): boolean;
};

export type LiveDesk = {
  /** `language`: the main language it starts with, until the recording service says another. */
  started(session: { sessionId: string; dir: string; startedAt: string; language?: Language }): void;
  /** The transcription kept a phrase of this session. Read only while the window is open. */
  phrase(sessionId: string): void;
  /** A never-record rule holds it: the lines go now; the notes go on until the end. */
  held(sessionId: string): void;
  /**
   * The sessions that wait for the owner (Status.held). One that was listed and is gone, with its folder no
   * longer held, was kept by the owner: its lines come back and it shows as over.
   */
  holds(sessionIds: readonly string[]): void;
  /** The owner stopped it: the notes are saved now, before the file is finished. */
  stopping(sessionId: string): void;
  /**
   * The main language of the recording as the recording service says it now (Status.language), undefined once
   * it no longer runs. The window is told when it changed.
   */
  language(sessionId: string | undefined, language: Language | undefined): void;
  /** The end of the meeting is about to be written: the notes go in first (MeetingFilesDeps.notesFirst). */
  flush(sessionId: string): Promise<void>;
  ended(sessionId: string, held: boolean): Promise<void>;
  /** A live window was made (it shows before its page asks what to show). */
  made(): void;
  /**
   * The window asks what to show: it is told the lines after the answer, and the file is looked at. Asked by the
   * page of a window that was closed already (its ask was on its way as the owner closed it), it changes nothing.
   */
  opened(): LiveView;
  closed(): Promise<void>;
  type(revision: number, text: string): LiveView;
  view(): LiveView;
  /**
   * The settings changed: the window is told when what it shows of them did (the note stamps), and its lines are
   * rendered again at once when the vocabulary changed.
   */
  settingsChanged(): void;
  /**
   * The transcript of the window's recording can still be written again from its phrases, so that a correction of
   * the vocabulary reaches its file: while it records or is paused, not held and not stopping (meetingFile/live.ts
   * renders it every RENDER_MS until the end, and not after).
   */
  correctable(): boolean;
  /**
   * Whether the vocabulary `next` would change a line of the window's recording; undefined when it cannot be read.
   * Only the phrases that may hold `heard` (vocabulary.ts mayHold) are rendered, each way: none, and it is no.
   */
  reaches(next: VocabEntry[], heard: string): boolean | undefined;
  /** A recording runs: the tray and the popover offer the window. */
  running(): boolean;
  /**
   * The recording the window shows, for images pasted into its notes (liveImages.ts): `typing` while the notes can
   * be typed (it runs, is paused, or a never-record rule holds it), not once it is over; `shown` while a window
   * shows it.
   */
  imageSession(): { id: string; startedAt: string; typing: boolean; shown: boolean } | undefined;
  pending(): boolean;
  save(): Promise<void>;
  /** What became of a delete changed: the window is told, and a recording that was deleted shows no line. */
  deletionChanged(): void;
};

/** The live window of the recording that runs, or of the last one. One recording at a time. */
export function createLiveDesk(deps: LiveDeskDeps): LiveDesk {
  type Current = {
    sessionId: string;
    dir: string;
    startedAt: string;
    keeper: NotesKeeper;
    feed: LiveFeed;
    held: boolean;
    listed: boolean; // seen in Status.held
    stopping: boolean; // the owner stopped it: its end is being written
    timeline: () => SessionTimeline | undefined;
    language?: Language;
  };
  let current: Current | undefined;
  let open = false;
  // The last window was closed and no other made since: an ask that comes now is from the page of the closed one.
  // Taken for an open window, it left `open` on with no window, and the next recording did not open one.
  let gone = false;

  const deletionState = (sessionId: string): DeletionView['state'] | undefined => {
    try {
      return deps.deletion?.(sessionId)?.state;
    } catch {
      return undefined;
    }
  };
  /**
   * The delete of this recording runs or is done: from then on nothing of its notes is written, in the file or in
   * app data. While it only waits, the notes are saved as usual: the delete may not happen in the end (a quit, a
   * rule, another folder), and the recording that is kept must hold everything typed.
   */
  const deleting = (sessionId: string): boolean => {
    const state = deletionState(sessionId);
    return state === 'deleting' || state === 'deleted';
  };
  /** A delete of it was confirmed (it waits, runs or is done): the notes box takes no more text. */
  const closed = (sessionId: string): boolean =>
    deleting(sessionId) || deletionState(sessionId) === 'waiting';
  const deletionOf = (s: Current): DeletionView | undefined => {
    try {
      return deps.deletion?.(s.sessionId);
    } catch {
      return undefined;
    }
  };
  const withHeld = (s: Current, notes: NotesView): LiveView => {
    // The meeting whose images the lines of the notes may point at (meetingFile/images.ts).
    const v = { ...notes, meetingId: s.sessionId };
    const deletion = deletionOf(s);
    // Deleted: the notes went to the Trash with the file, so the window is given none.
    if (deletion?.state === 'deleted') return { ...v, phase: 'over', text: '', deletion };
    const plain: LiveView = s.held ? { ...v, held: true } : v.phase === 'held' ? { ...v, phase: 'over' } : v;
    // Offered once it is over or stopping, never while it records, and not for a held one (its own Keep or Delete).
    const over = plain.phase === 'over' || (plain.phase === 'live' && s.stopping);
    const offer =
      deps.deletion !== undefined &&
      over &&
      !s.held &&
      notes.phase !== 'held' &&
      (deps.mayDelete?.(s.sessionId) ?? true);
    const asked = deletion !== undefined && deletion.state !== 'failed';
    const shown: LiveView = {
      ...plain,
      ...(offer && !asked && { deletable: true as const }),
      ...(deletion && { deletion }),
    };
    if (shown.phase !== 'live') return shown;
    // Also while a never-record rule holds it: the notes go on, and so does the count from its start.
    return {
      ...shown,
      ...(!s.held && !s.stopping && { correct: true as const }),
      ...(s.language !== undefined && { language: s.language }),
      ...(deps.stampNotes?.() === true && { stampFrom: s.startedAt }),
    };
  };
  let stamping = deps.stampNotes?.() === true;
  const vocabKey = (): string => JSON.stringify(deps.vocabulary());
  let vocab = vocabKey();
  const stillHeld = (dir: string): boolean => {
    try {
      return deps.isHeld?.(dir) !== false;
    } catch {
      return true;
    }
  };
  const view = (): LiveView => (current ? withHeld(current, current.keeper.view()) : { phase: 'none' });
  const mine = (sessionId: string): Current | undefined =>
    current?.sessionId === sessionId ? current : undefined;

  return {
    started(session) {
      // One count of revisions over all recordings: a window still on the last one is known by it.
      const firstRevision = current ? current.keeper.view().revision + 1 : 0;
      const keeper = createNotesKeeper({
        firstRevision,
        // Once a delete of it is confirmed its notes go with the file: nothing more is written, in the file or
        // in app data, so no note can be left in the session's folder after the erase.
        edit: (change) =>
          deleting(session.sessionId)
            ? Promise.resolve({ ok: true as const, path: '', changed: false })
            : deps.edit(session.sessionId, change),
        after: deps.after,
        changed: (v) => {
          if (current?.keeper === keeper) deps.tellView(withHeld(current, v));
        },
        keep: (copy) => {
          if (!deleting(session.sessionId))
            deps.keepNotes?.(session.dir, { sessionId: session.sessionId, ...copy });
        },
        dropKept: () => deps.dropNotes?.(session.dir),
      });
      const timeline = (): SessionTimeline => {
        try {
          return deps.timeline?.(session.dir) ?? { language: session.language };
        } catch {
          return { language: session.language };
        }
      };
      const feed = createLiveFeed({
        startedAt: session.startedAt,
        journal: () => deps.journal(session.dir),
        vocabulary: deps.vocabulary,
        language: timeline,
        after: deps.after,
        push: (p) => {
          if (current?.feed === feed) deps.tellLines(p);
        },
      });
      current = {
        sessionId: session.sessionId,
        dir: session.dir,
        startedAt: session.startedAt,
        keeper,
        feed,
        held: false,
        listed: false,
        stopping: false,
        timeline,
        ...(isLanguage(session.language) && { language: session.language }),
      };
      keeper.watch(open);
      deps.tellView(view());
      deps.tellLines({ from: 0, total: 0, lines: [] });
      if (open) void keeper.save();
      else if (deps.openOnStart()) deps.open();
    },
    phrase(sessionId) {
      if (open) mine(sessionId)?.feed.phrase();
    },
    held(sessionId) {
      const s = mine(sessionId);
      if (!s || s.held) return;
      s.held = true;
      s.feed.clear();
      deps.tellView(view());
    },
    holds(sessionIds) {
      const s = current;
      if (!s) return;
      if (sessionIds.includes(s.sessionId)) {
        s.listed = true;
        if (!s.held) {
          s.held = true;
          s.feed.clear();
          deps.tellView(view());
        }
        return;
      }
      if (!s.held || !s.listed || stillHeld(s.dir)) return;
      s.held = false;
      s.listed = false;
      s.feed.release();
      s.feed.all();
      deps.tellView(view());
    },
    stopping(sessionId) {
      const s = mine(sessionId);
      if (!s) return;
      if (!s.stopping) {
        s.stopping = true;
        deps.tellView(view());
      }
      void s.keeper.save();
    },
    language(sessionId, language) {
      const s = sessionId === undefined ? undefined : mine(sessionId);
      if (!s || s.language === language) return;
      if (language === undefined) delete s.language;
      else s.language = language;
      deps.tellView(view());
    },
    flush: (sessionId) => mine(sessionId)?.keeper.save() ?? Promise.resolve(),
    async ended(sessionId, held) {
      const s = mine(sessionId);
      if (!s) return;
      if (held) {
        s.held = true;
        s.feed.clear();
      }
      await s.keeper.end(held);
    },
    made() {
      gone = false;
    },
    opened() {
      if (gone) return view();
      open = true;
      if (current) {
        current.keeper.watch(true);
        void current.keeper.save();
        const { feed } = current;
        deps.after(0, () => {
          if (current?.feed !== feed) return;
          feed.reload();
          feed.all();
        });
      }
      return view();
    },
    async closed() {
      open = false;
      gone = true;
      current?.keeper.watch(false);
      await current?.keeper.save();
    },
    type(revision, text) {
      if (current && closed(current.sessionId)) return view();
      current?.keeper.type(revision, text);
      return view();
    },
    view,
    settingsChanged() {
      const words = vocabKey();
      if (words !== vocab) {
        vocab = words;
        if (open && current && !current.held) current.feed.again();
      }
      const now = deps.stampNotes?.() === true;
      if (now === stamping) return;
      stamping = now;
      if (current) deps.tellView(view());
    },
    correctable() {
      const v = view();
      return v.phase === 'live' && v.correct === true;
    },
    reaches(next, heard) {
      const s = current;
      if (!s) return undefined;
      let phrases: Phrase[];
      try {
        phrases = deps.journal(s.dir).filter((p) => mayHold(p.text, heard));
      } catch {
        return undefined;
      }
      if (phrases.length === 0) return false;
      const language = s.timeline();
      const texts = (vocab: VocabEntry[]) => meetingPhrases(phrases, vocab, language).map((p) => p.text);
      const before = texts(deps.vocabulary());
      const after = texts(next);
      return after.length !== before.length || after.some((t, i) => t !== before[i]);
    },
    running: () => current?.keeper.view().phase === 'live',
    imageSession: () =>
      current && {
        id: current.sessionId,
        startedAt: current.startedAt,
        typing: current.keeper.view().phase === 'live',
        shown: open,
      },
    pending: () => current?.keeper.pending() ?? false,
    save: () => current?.keeper.save() ?? Promise.resolve(),
    deletionChanged() {
      const s = current;
      if (!s) return;
      if (deletionOf(s)?.state === 'deleted') s.feed.clear();
      deps.tellView(view());
    },
  };
}

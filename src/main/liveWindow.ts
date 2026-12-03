import { app, shell } from 'electron';
import type { Rect } from '../core/display/placement.ts';
import { type ClipboardImage, createLiveImages } from '../core/liveImages.ts';
import { createLiveDesk } from '../core/liveWindow.ts';
import { dropNotesIn, keepNotesIn } from '../core/meetingFile/notes.ts';
import type { WriteResult } from '../core/meetingFile/writer.ts';
import type { DeleteAnswer, DeletionView } from '../core/recording/deleteRecording.ts';
import { realDisk } from '../core/recording/disk.ts';
import { readGaps } from '../core/recording/gaps.ts';
import { readManifest } from '../core/recording/manifest.ts';
import type { RecordingService } from '../core/recording/service.ts';
import { isHeld } from '../core/recording/sessionDir.ts';
import type { ListChange } from '../core/settings/lists.ts';
import type { Settings } from '../core/settings/schema.ts';
import type { SettingsView } from '../core/settings/service.ts';
import { readJournal } from '../core/stt/journal.ts';
import { correctTranscript } from '../core/transcript/correction.ts';
import type { Phrase, SessionMeta } from '../shared/types.ts';
import { decodedFromBytes, previewOf } from './clipboardImage.ts';
import { pushToWindows } from './ipc.ts';
import type { Windows } from './windows.ts';

// The live window (core/liveWindow.ts) in the app: the recording tells it of sessions and phrases, the window
// asks and types through the IPC handlers, and a quit with unsaved notes saves them first. Logs hold no title, no
// name, no note and no transcript text.

/** How long the live window must have rested after a move or a resize before its place is kept. */
export const LIVE_KEEP_AFTER_MS = 500;

type Traced = {
  getBounds(): Rect;
  isDestroyed(): boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
};
const isRect = (r: unknown): r is Rect =>
  typeof r === 'object' &&
  r !== null &&
  (['x', 'y', 'width', 'height'] as const).every((k) => Number.isFinite((r as Record<string, unknown>)[k]));

/**
 * Tells every step of a drag of the window, once each: a step that says the same as the one before it (the
 * system repeats itself many times a second) is left out.
 */
export function traceDrags(window: Traced, traced: (step: string, bounds: Rect) => void): void {
  let last = '';
  const tell = (step: string, bounds: Rect) => {
    const line = `${step} ${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}`;
    if (line === last) return;
    last = line;
    traced(step, bounds);
  };
  // What the system is about to do: the bounds it names, and for a resize the edge the owner holds.
  window.on('will-resize', (_event, bounds, details) => {
    const edge = (details as { edge?: unknown } | undefined)?.edge;
    if (isRect(bounds)) tell(typeof edge === 'string' ? `will-resize ${edge}` : 'will-resize', bounds);
  });
  window.on('will-move', (_event, bounds) => {
    if (isRect(bounds)) tell('will-move', bounds);
  });
  // What it then did.
  for (const step of ['resize', 'move', 'resized', 'moved'])
    window.on(step, () => {
      if (!window.isDestroyed()) tell(step, window.getBounds());
    });
}

export function startLiveWindow(deps: {
  rendererDir: string;
  windows: Windows;
  settings(): Settings;
  edit(sessionId: string, change: (text: string) => string): Promise<WriteResult>;
  /** The phrases of a session's journal with its voices on them (services/speakers.ts label). */
  label?: (dir: string, phrases: Phrase[]) => Phrase[];
  /**
   * Where a live window that is made now opens (core/display/liveBounds.ts), and what to remember once the
   * owner has moved or resized it. Without it the window opens as the system puts it, at its fixed size.
   */
  bounds?: {
    place(): Rect;
    moved(bounds: Rect): void;
    /**
     * Every step of a drag as the system tells it, for the log (core/diagnostics/keptLog.ts): what is about to
     * be (`will-resize` with the edge that is dragged, `will-move`) and what is (`resize`, `move`). The owner
     * saw the window jump while an edge was dragged; two steps that differ in place during a resize say so.
     */
    traced?(step: string, bounds: Rect): void;
  };
  /** Images pasted into the notes: the meetings folder in use, and the clipboard (the test build's own in tests). */
  images: { folder(): string; clipboard(): ClipboardImage };
  /** A word corrected in the window: the settings as on disk, and one change of a list as settings:list makes it. */
  vocabulary: { read(): SettingsView; change(change: ListChange): SettingsView };
  /** Delete this recording (core/recording/deleteRecording.ts): a request from the bar, and what became of one. */
  deletion?: {
    request(id: string): Promise<DeleteAnswer>;
    view(id: string): DeletionView | undefined;
    mayOffer(id: string): boolean;
  };
}) {
  function open(): void {
    deps.windows.get('popover')?.hide();
    const made = deps.windows.get('live') === undefined;
    const window = deps.windows.open('live');
    if (made) desk.made();
    if (made && deps.bounds) {
      const { place, moved, traced } = deps.bounds;
      window.setBounds(place());
      if (traced) traceDrags(window, traced);
      // Where the system really put it: the place to tell a move by the owner from.
      let last = window.getNormalBounds();
      // Its size before a zoom or a full screen is what is kept: zoomed, it opens again as it was before. A
      // window the owner never moved is not remembered: it opens on the screen the pointer is on, each time.
      const changed = (): boolean => {
        if (window.isDestroyed()) return false;
        const now = window.getNormalBounds();
        if (now.x === last.x && now.y === last.y && now.width === last.width && now.height === last.height)
          return false;
        last = now;
        return true;
      };
      // Told once the window has rested: on macOS "moved" comes for every step of a drag, and each telling is
      // a file written. A close tells at once what is still waiting.
      let waiting: ReturnType<typeof setTimeout> | undefined;
      const tell = () => {
        waiting = undefined;
        moved(last);
      };
      const keep = () => {
        if (!changed()) return;
        clearTimeout(waiting);
        waiting = setTimeout(tell, LIVE_KEEP_AFTER_MS);
      };
      window.on('resized', keep);
      window.on('moved', keep);
      window.on('close', () => {
        const now = changed();
        const was = waiting !== undefined;
        clearTimeout(waiting);
        if (now || was) tell();
      });
    }
    app.focus({ steal: true });
    window.show();
    window.focus();
  }

  const desk = createLiveDesk({
    // The lines show the voices the file shows. A failure there costs the voices, not the lines.
    journal(dir) {
      const phrases = readJournal(dir);
      try {
        return deps.label?.(dir, phrases) ?? phrases;
      } catch {
        return phrases;
      }
    },
    vocabulary: () => deps.settings().vocabulary,
    // The language of the session, and where its clock left real time out, which the times of the lines count in.
    timeline(dir) {
      const manifest = readManifest(dir, realDisk);
      return manifest && { ...manifest, clock: readGaps(dir) };
    },
    after(ms, then) {
      const timer = setTimeout(then, ms);
      return () => clearTimeout(timer);
    },
    edit: deps.edit,
    isHeld,
    openOnStart: () => deps.settings().liveOnStart,
    stampNotes: () => deps.settings().noteStamps,
    open,
    tellView: (view) => pushToWindows(deps.rendererDir, 'live:changed', view),
    tellLines: (push) => pushToWindows(deps.rendererDir, 'live:lines', push),
    keepNotes: keepNotesIn,
    dropNotes: dropNotesIn,
    ...(deps.deletion && { deletion: deps.deletion.view, mayDelete: deps.deletion.mayOffer }),
  });

  const images = createLiveImages({
    folder: deps.images.folder,
    session: () => desk.imageSession(),
    clipboard: deps.images.clipboard,
    decode: decodedFromBytes,
    preview: previewOf,
    async open(path) {
      // The reason it failed may hold the path: only that it did.
      if ((await shell.openPath(path)) !== '') console.info('live: an image did not open');
    },
    now: () => Date.now(),
    log: (line) => console.info(line),
  });

  // Notes typed since the last save go into the file before the app quits, once: a save that fails does not
  // keep the app from quitting.
  let saved = false;
  app.on('before-quit', (event) => {
    if (saved || !desk.pending()) return;
    event.preventDefault();
    saved = true;
    void desk.save().finally(() => {
      console.info(`live: notes saved before the quit${desk.pending() ? ', not all' : ''}`);
      app.quit();
    });
  });

  return {
    /** For RecordingParts.live. */
    recording: {
      started: (meta: SessionMeta) => desk.started(meta),
      phrase: (sessionId: string) => desk.phrase(sessionId),
      flush: (sessionId: string) => desk.flush(sessionId),
    },
    /** The service of the recording: a stop saves the notes, the end makes the window read only. */
    listen(service: Pick<RecordingService, 'on'>): void {
      let stopping: string | undefined;
      service.on((e) => {
        const { sessionId } = e.type === 'change' ? e.status : {};
        if (e.type === 'change' && e.status.state === 'stopping' && sessionId !== stopping) {
          stopping = sessionId;
          if (sessionId !== undefined) desk.stopping(sessionId);
        }
        if (e.type === 'change') {
          desk.holds(e.status.held);
          desk.language(e.status.sessionId, e.status.language);
        }
        if (e.type === 'ended') void desk.ended(e.meta.sessionId, e.held === true);
      });
    },
    open,
    /** The owner closed the window. */
    closed: () => void desk.closed(),
    running: desk.running,
    /** The settings changed (SettingsService onChange). */
    settingsChanged: desk.settingsChanged,
    /** What the window shows now. */
    view: desk.view,
    /** What became of a delete changed. */
    deletionChanged: desk.deletionChanged,
    /** The line of the tray menu while a recording runs. */
    menu: (): { label: string; click: () => void }[] =>
      desk.running() ? [{ label: 'Live transcript and notes', click: open }] : [],
    handlers: {
      'live:get': () => desk.opened(),
      'live:notes': (revision: number, text: string) => desk.type(revision, text),
      'live:paste-image': () => images.paste(),
      'live:images': (names: string[]) => images.previews(names),
      'live:open-image': (name: string) => images.open(name),
      'live:correct'(heard: string, term: string) {
        const result = correctTranscript(
          {
            read: deps.vocabulary.read,
            change: deps.vocabulary.change,
            correctable: desk.correctable,
            reaches: desk.reaches,
          },
          heard,
          term,
        );
        // A code only: never the heard text or the term.
        console.info(
          result.ok ? 'live: a word was corrected' : `live: a correction was refused ${result.code}`,
        );
        return result;
      },
      'live:terms': () =>
        desk.correctable() ? [...new Set(deps.settings().vocabulary.map((e) => e.term))] : [],
      // The main process asks the owner and decides; the window's id must be the one it shows (offered).
      'live:delete': (id: string): Promise<DeleteAnswer> =>
        deps.deletion?.request(id) ?? Promise.resolve({ outcome: 'refused' }),
      'popover:live'() {
        if (!desk.running()) return false;
        open();
        return true;
      },
    },
  };
}

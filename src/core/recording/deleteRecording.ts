import { basename, join } from 'node:path';
import { anyRunning, deleteAllowedOn, type RecordingState, runningNow } from './deleteRules.ts';
import {
  type DeleteIntent,
  deletedOrUnsure,
  isDeleted,
  pendingDeletes,
  readIntent,
  removeIntent,
  writeIntent,
} from './sessionDir.ts';

// "Delete this recording": the owner's way to take a recording that is over out of everything, from three places
// (the live window's bar once it is over, the name question of a manual recording, beside each recent recording in
// the popover). Nothing is removed unless the owner presses the delete button of the confirmation, which the main
// process asks, never a page. First what can be undone: the meeting file, then the folder of its pictures, go to
// the system's Trash. Then what cannot: the audio, the journals, the voices and everything else in the session's
// folder in app data (sessionDir.ts eraseSession, by the rule of the held delete), which keeps only its marker. A
// move to the Trash that fails stops it there, with nothing irreversible done. A recording that runs or is paused
// is never deleted; one whose transcript is still being written is deleted when that ends.
//
// Every path comes from the app's own record of the recording: its session id, which is the id its meeting file
// was written with. The confirmation, the Trash and the notices are the caller's (main/recording.ts, app.ts). Logs hold
// codes and counts only.

/** The id of a recording as the app makes it (recording.ts sessionId): the date, the time and 6 hex digits. */
export const RECORDING_ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/;
export const isRecordingId = (id: unknown): id is string => typeof id === 'string' && RECORDING_ID.test(id);

/** The three places that offer it. */
export type DeletePlace = 'live' | 'name' | 'recent';
/**
 * deleted: done. waiting: confirmed, and deleted once its transcript is written. cancelled: the owner pressed
 * Cancel. refused: not one that may be deleted now (nothing was asked). failed: a move to the Trash failed.
 */
export type DeleteOutcome = 'deleted' | 'waiting' | 'cancelled' | 'refused' | 'failed';
export type DeleteAnswer = { outcome: DeleteOutcome; text?: string };
/** What a window shows of a delete of its recording. */
export type DeletionView = { state: 'waiting' | 'deleting' | 'deleted' | 'failed'; text: string };
/** What the confirmation names: the recording by its title and start, as the app recorded them, and its id. */
export type DeleteFacts = { id: string; title: string; startedAt: string };
/** found: there was a file to move; false when there was none, which is no failure. */
export type TrashResult = { ok: true; found: boolean } | { ok: false; why: TrashFailure };
export type TrashFailure =
  | 'folder-missing'
  | 'folder-not-writable'
  | 'duplicate-id'
  | 'unreadable'
  | 'changed'
  | 'trash-refused';
/**
 * What became of the pictures folder: moved to the Trash, none there, a link in its place (not followed, not
 * moved), or, on a retry, stayed where it is since it still could not be moved.
 */
export type PicturesResult = 'moved' | 'none' | 'linked' | 'not-a-folder' | 'stayed';

export type RecordingDeleteDeps = {
  /** The sessions folder in app data. */
  root: string;
  /** process.platform: a delete is offered only where deleteAllowedOn says so. */
  platform: string;
  /** The facts of the session in its folder (its manifest), when it is one of this app's with this id. */
  known(dir: string, id: string): Omit<DeleteFacts, 'id'> | undefined;
  isHeld(dir: string): boolean;
  /** The recording service's status now. */
  status(): RecordingState;
  /** Its transcript, a second transcription or its voices are still being written (finishingNow). */
  finishing(id: string): boolean;
  /** The place offers this recording now (offeredBy). */
  offered(place: DeletePlace, id: string): boolean;
  /** The meetings folder in use now. */
  folder(): string;
  /** The owner's answer to the confirmation, asked on the window of `place`: true only for its delete button. */
  confirm(facts: DeleteFacts, place: DeletePlace): Promise<boolean>;
  /** The meeting file with this id, from the meetings folder to the Trash, through the folder checks. */
  trashFile(id: string): Promise<TrashResult>;
  /** Whether a meeting file has this id, looked at without writing (at launch). */
  fileThere(id: string): Promise<'there' | 'absent' | 'unknown'>;
  /** The folder of its pictures (images/<id>), as one item, to the Trash. Throws when it could not be looked at or moved. */
  trashImages(id: string): Promise<'moved' | 'none' | 'linked' | 'not-a-folder'>;
  /** The part that cannot be undone (sessionDir.ts eraseSession). Throws when it could not be done. */
  erase(dir: string): void;
  /** What the app holds of it in memory goes: summary asks, voices of this run, the index and the lists. */
  forget(id: string): void;
  /** Told to the owner, never with a title. */
  notify(text: string): void;
  /** What the windows show of it changed. */
  changed(): void;
  log(line: string): void;
  /** The intent file and the marker (sessionDir.ts); tests give their own to make them fail. */
  intent?: {
    read(dir: string): DeleteIntent | undefined;
    write(dir: string, intent: DeleteIntent): void;
    remove(dir: string): void;
  };
  unsure?(dir: string): boolean;
  deleted?(dir: string): boolean;
};

const WHY: Record<TrashFailure, string> = {
  'folder-missing': 'the meetings folder is not there',
  'folder-not-writable': 'the meetings folder cannot be written',
  'duplicate-id': 'two files in the meetings folder have its id',
  unreadable: 'its file in the meetings folder cannot be read',
  changed: 'its file kept changing',
  'trash-refused': 'the system did not take it into the Trash',
};

export const DELETE_REFUSED = 'This recording cannot be deleted now.';
export const DELETE_RUNNING = 'Nothing can be deleted while a recording runs or is paused.';
export const DELETE_BUSY = 'Another delete is being asked about. Answer it first.';
export const DELETE_WAITING =
  'It is deleted as soon as its transcript is written. If Anotaçaí quits before then, the recording is kept.';
/** Told once when the name question closes on a delete that waits, as the window that said so is gone. */
export const DELETE_WAITING_NOTICE =
  'This recording will be deleted as soon as its transcript is written. If Anotaçaí quits before then, it is kept.';
const GONE_FOR_GOOD =
  "its audio, and Anotaçaí's own records of what was said and of the voices, are removed for good";
const AGAIN = 'Delete it again, or Anotaçaí finishes the delete at its next start.';

/** What became of the meeting file, said as it is: in the Trash, or not there to go. */
const fileLine = (file: 'trashed' | 'absent' | 'pending' | 'unknown'): string =>
  file === 'trashed'
    ? 'Its meeting file, with your notes and the transcript, is in the Trash, where you can put it back.'
    : 'Its meeting file was not found in the meetings folder, so it is not in the Trash.';

const picturesLine = (pictures: PicturesResult, id: string): string => {
  if (pictures === 'moved') return ' The folder of its pictures is in the Trash too.';
  if (pictures === 'linked')
    return ` Its pictures were not moved: images/${id} in the meetings folder is a link, which Anotaçaí does not follow.`;
  if (pictures === 'not-a-folder')
    return ` Its pictures were not moved: images/${id} in the meetings folder is a file, not a folder.`;
  if (pictures === 'stayed')
    return ` Its pictures could not go to the Trash and stay in images/${id} in the meetings folder.`;
  return '';
};

/** The line of a delete that was done. */
export function deletedText(file: 'trashed' | 'absent', pictures: PicturesResult, id: string): string {
  return `The recording was deleted: ${GONE_FOR_GOOD}. ${fileLine(file)}${picturesLine(pictures, id)}`;
}

/** The line of a first move to the Trash that failed, in one sentence with why. */
export function failedText(what: 'file' | 'pictures', why: TrashFailure): string {
  return what === 'file'
    ? `The recording was not deleted: its meeting file could not go to the Trash, as ${WHY[why]}. Nothing was moved or removed.`
    : `The recording was not deleted: the folder of its pictures could not go to the Trash, as ${WHY[why]}. Its meeting file is in the Trash; the audio and the rest are kept. ${AGAIN}`;
}

/** The buttons of the confirmation, Cancel first: it is the default, and what Escape or a close answers. */
export const DELETE_BUTTONS = ['Cancel', 'Delete'] as const;
/** The options of the confirmation that make Cancel the default and the cancel answer. */
export const DELETE_DIALOG = { buttons: DELETE_BUTTONS, defaultId: 0, cancelId: 0 } as const;

/** What the confirmation says: which recording, and what goes, for good or to the Trash. */
export function deleteQuestion(facts: DeleteFacts): { message: string; detail: string } {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(facts.startedAt);
  const start = m ? `${m[1]} ${m[2]}` : facts.startedAt.slice(0, 40);
  const title = Array.from(facts.title.trim() || 'Meeting')
    .slice(0, 200)
    .join('');
  return {
    message: 'Delete this recording?',
    detail:
      `${title}, started ${start}.\n\n` +
      "The audio, and Anotaçaí's own records of what was said and of the voices, are removed for good. " +
      `The meeting file, with your notes and the transcript, and the folder images/${facts.id} with everything ` +
      'in it go to the Trash, where you can put them back.',
  };
}

export function createRecordingDelete(deps: RecordingDeleteDeps) {
  const views = new Map<string, DeletionView>();
  const waiting = new Map<string, string>(); // id to the meetings folder at its confirmation
  let asking = false; // one confirmation at a time, for the whole app
  const intent = deps.intent ?? {
    read: readIntent,
    write: (d: string, i: DeleteIntent) => writeIntent(d, i),
    remove: removeIntent,
  };
  const unsure = deps.unsure ?? deletedOrUnsure;
  const marked = deps.deleted ?? isDeleted;

  const dirOf = (id: string): string => join(deps.root, id);
  const safely = <T>(work: () => T, otherwise: T): T => {
    try {
      return work();
    } catch {
      return otherwise;
    }
  };
  const busyView = (id: string): boolean => {
    const state = views.get(id)?.state;
    return waiting.has(id) || state === 'waiting' || state === 'deleting' || state === 'deleted';
  };

  /**
   * The facts of a recording that may be deleted now, or undefined. With a place: it must offer it, and no
   * recording may run or be paused. Without (a delete that waited): the same checks but those two, and the
   * recording itself must not run. Anything but a clear answer refuses: a delete is never done on a guess.
   */
  function decide(id: string, place?: DeletePlace): DeleteFacts | undefined {
    if (!deleteAllowedOn(deps.platform) || !isRecordingId(id)) return undefined;
    const dir = dirOf(id);
    if (safely(() => unsure(dir), true) || safely(() => deps.isHeld(dir), true)) return undefined;
    const status = safely(() => deps.status(), { state: 'recording' } as RecordingState);
    if (place !== undefined) {
      if (busyView(id) || anyRunning(status) || !safely(() => deps.offered(place, id), false))
        return undefined;
    } else if (runningNow(status, id)) return undefined;
    const facts = safely(() => deps.known(dir, id), undefined);
    return facts && { id, ...facts };
  }

  function show(id: string, view: DeletionView): void {
    views.set(id, view);
    deps.changed();
  }
  function tell(id: string, state: 'deleted' | 'failed', text: string, outcome: DeleteOutcome): DeleteAnswer {
    show(id, { state, text });
    deps.notify(text);
    return { outcome, text };
  }

  /** The delete itself, the owner having confirmed it (now, or before a crash or a quit: the intent). */
  async function run(id: string, folder: string): Promise<DeleteAnswer> {
    const dir = dirOf(id);
    const prior = safely(() => intent.read(dir), undefined);
    show(id, { state: 'deleting', text: 'Deleting this recording...' });
    if (!prior) {
      try {
        intent.write(dir, { meetings: folder, file: 'pending' });
      } catch {
        deps.log('delete: intent not written');
        return tell(
          id,
          'failed',
          'The recording was not deleted: Anotaçaí could not note the delete in its data. Nothing was moved or removed.',
          'failed',
        );
      }
    }
    let file: 'pending' | 'trashed' | 'absent' =
      prior?.file === 'trashed' || prior?.file === 'absent' ? prior.file : 'pending';
    let moved: TrashResult;
    try {
      moved = await deps.trashFile(id);
    } catch {
      moved = { ok: false, why: 'trash-refused' };
    }
    if (!moved.ok) {
      deps.log(`delete: stopped file ${moved.why}`);
      if (!prior) {
        // Nothing moved: as it was. A leftover could not erase anything (only a trashed one is finished at launch).
        try {
          intent.remove(dir);
        } catch {
          deps.log('delete: intent left pending');
        }
        return tell(id, 'failed', failedText('file', moved.why), 'failed');
      }
      const was = file === 'trashed' ? ' Its meeting file went to the Trash at the first try.' : '';
      return tell(
        id,
        'failed',
        `The delete was not finished, as ${WHY[moved.why]}.${was} The audio and the rest are kept. ${AGAIN}`,
        'failed',
      );
    }
    if (moved.found) file = 'trashed';
    else if (file === 'pending') file = 'absent';
    safely(() => intent.write(dir, { meetings: folder, file }), undefined);
    let pictures: PicturesResult;
    try {
      pictures = await deps.trashImages(id);
    } catch {
      if (!prior) {
        deps.log('delete: stopped pictures');
        return tell(id, 'failed', failedText('pictures', 'trash-refused'), 'failed');
      }
      pictures = 'stayed'; // a retry: what is left is erased, and the owner is told where the pictures are
    }
    if (pictures === 'linked' || pictures === 'not-a-folder') deps.log(`delete: pictures ${pictures}`);
    try {
      deps.erase(dir);
    } catch {
      const done = safely(() => marked(dir), false);
      deps.log(`delete: erase failed ${done ? 'marked' : 'unmarked'}`);
      if (done) safely(() => deps.forget(id), undefined);
      const text = done
        ? `The recording was deleted, but some of its audio could not be removed yet; Anotaçaí removes it at its next start. ${fileLine(file)}`
        : `The delete was not finished: the audio and the rest could not be removed now. ${fileLine(file)} ${AGAIN}`;
      return tell(id, done ? 'deleted' : 'failed', text, done ? 'deleted' : 'failed');
    }
    safely(() => deps.forget(id), undefined);
    deps.log(`delete: done file ${file === 'trashed' ? 1 : 0} pictures ${pictures}`);
    return tell(
      id,
      'deleted',
      deletedText(file === 'trashed' ? 'trashed' : 'absent', pictures, id),
      'deleted',
    );
  }

  /**
   * A recording that has an intent (a delete that stopped half way) and that the owner now does not delete (Cancel,
   * or a refusal): the intent goes, so no later start erases anything, and everything left is kept.
   */
  function keepCutOff(id: string): void {
    const dir = dirOf(id);
    const was = safely(() => intent.read(dir), undefined);
    if (!was) return;
    try {
      intent.remove(dir);
    } catch {
      deps.log('delete: intent left after a cancel');
    }
    views.delete(id);
    deps.log('delete: kept after a cancel');
    deps.notify(
      was.file === 'trashed'
        ? 'The recording is kept with its audio and the rest. Its meeting file is in the Trash, where you can put it back.'
        : 'The recording is kept with its audio and the rest; nothing more was moved or removed.',
    );
    deps.changed();
  }

  return {
    /**
     * A window asks to delete `id`, which the place `place` shows: the confirmation is asked on that window, and
     * only its delete button deletes. Everything is looked at again after the answer.
     */
    async request(place: DeletePlace, id: string): Promise<DeleteAnswer> {
      if (asking) return { outcome: 'refused', text: DELETE_BUSY };
      const running = () => anyRunning(safely(() => deps.status(), { state: 'recording' } as RecordingState));
      if (running()) {
        deps.log(`delete: refused running ${place}`);
        if (isRecordingId(id) && !busyView(id)) keepCutOff(id);
        return { outcome: 'refused', text: DELETE_RUNNING };
      }
      const facts = decide(id, place);
      if (!facts) {
        deps.log(`delete: refused ${place}`);
        if (isRecordingId(id) && !busyView(id)) keepCutOff(id);
        return { outcome: 'refused', text: DELETE_REFUSED };
      }
      asking = true;
      let yes = false;
      try {
        yes = await deps.confirm(facts, place);
      } catch {
        yes = false;
      } finally {
        asking = false;
      }
      if (!yes) {
        if (!busyView(id)) keepCutOff(id);
        return { outcome: 'cancelled' };
      }
      if (running() || !decide(id, place)) {
        deps.log(`delete: refused after asking ${place}`);
        if (!busyView(id)) keepCutOff(id);
        return { outcome: 'refused', text: running() ? DELETE_RUNNING : DELETE_REFUSED };
      }
      const folder = deps.folder();
      if (safely(() => deps.finishing(id), true)) {
        waiting.set(id, folder);
        deps.log('delete: waiting');
        show(id, { state: 'waiting', text: DELETE_WAITING });
        if (place === 'name') deps.notify(DELETE_WAITING_NOTICE);
        return { outcome: 'waiting', text: DELETE_WAITING };
      }
      return run(id, folder);
    },
    /** A transcript may have been written: a delete that waited for it is done now, if it may still be. */
    async look(): Promise<void> {
      for (const [id, folder] of [...waiting]) {
        if (safely(() => deps.finishing(id), true)) continue;
        waiting.delete(id);
        if (deps.folder() !== folder) {
          deps.log('delete: refused folder changed');
          tell(
            id,
            'failed',
            'The recording was not deleted: the meetings folder setting changed while it waited. Nothing was moved or removed.',
            'failed',
          );
          continue;
        }
        if (!decide(id)) {
          deps.log('delete: refused after waiting');
          tell(
            id,
            'failed',
            'The recording was not deleted: it changed while it waited (a rule holds it, or it is gone). Nothing was moved or removed.',
            'failed',
          );
          continue;
        }
        await run(id, folder);
      }
    },
    /**
     * At launch, before recovery and the catch-up: the deletes a crash, a quit or a failed move cut off. A meeting
     * file that is still there (the move never happened, or the owner put it back) keeps the recording as it is;
     * one that is not there lets the rest go. A meetings folder that cannot be looked at leaves it for later.
     */
    async finishPending(): Promise<void> {
      // The one path that erases without a dialog in this run: only when it is certain. Otherwise everything is kept,
      // the intent goes (so the session is a session again, for retention and every list), and the owner is told.
      let unsureCount = 0;
      const keep = (dir: string, why: string, text?: string) => {
        try {
          intent.remove(dir);
        } catch {
          deps.log('delete: intent left at launch');
        }
        deps.log(`delete: cut off, kept ${why}`);
        if (text !== undefined) deps.notify(text);
      };
      // Every one is marked as being deleted before the first await, so a request for it meanwhile is refused
      // without touching its intent; the mark goes once it is kept, and run() replaces it with what became of it.
      const pending = pendingDeletes(deps.root).filter((dir) => isRecordingId(basename(dir)));
      for (const dir of pending)
        views.set(basename(dir), { state: 'deleting', text: 'Deleting this recording...' });
      for (const dir of pending) {
        const id = basename(dir);
        const kept = (why: string, text?: string) => {
          keep(dir, why, text);
          views.delete(id);
        };
        const was = safely(() => intent.read(dir), undefined) ?? { meetings: '', file: 'unknown' as const };
        const folder = deps.folder();
        if (was.file === 'unknown' || was.meetings !== folder) {
          kept(
            was.file === 'unknown' ? 'unreadable' : 'folder changed',
            was.file === 'trashed'
              ? 'A delete that was cut off was not finished, as the meetings folder setting changed: the recording is kept, and its meeting file is in the Trash.'
              : 'A delete that was cut off was not finished: the recording is kept with its audio and the rest. Its meeting file may be in the Trash.',
          );
          continue;
        }
        let there: 'there' | 'absent' | 'unknown';
        try {
          there = await deps.fileThere(id);
        } catch {
          there = 'unknown';
        }
        if (there === 'unknown') {
          unsureCount++;
          kept('unsure');
          continue;
        }
        if (there === 'there') {
          kept(
            'file there',
            was.file === 'trashed'
              ? 'A delete was not finished, as its meeting file is back in the meetings folder: the recording is kept as it is.'
              : 'A delete was cut off before its meeting file went to the Trash: the recording is kept, and nothing was removed.',
          );
          continue;
        }
        if (was.file !== 'trashed') {
          kept(
            `file ${was.file}`,
            'A delete was cut off: the recording was not deleted. Its meeting file was not found in the meetings folder and may be in the Trash; its audio and the rest are kept.',
          );
          continue;
        }
        await run(id, folder);
      }
      if (unsureCount > 0)
        deps.notify(
          'A delete could not be finished at this start, as Anotaçaí could not tell whether its meeting file is still in the meetings folder. Nothing more was removed, and the recording is kept.',
        );
    },
    /** What a window shows of a delete of this recording, if one was asked in this run. */
    view: (id: string): DeletionView | undefined => views.get(id),
    /** It waits to be deleted, is being deleted, or was deleted in this run: it is offered nowhere. */
    asked: busyView,
    /**
     * Whether a place may show the button for it now: on this system, no recording runs or is paused, it is not
     * held or deleted, and no delete of it waits or runs. The main process decides again on the request.
     */
    mayOffer(id: string): boolean {
      if (!deleteAllowedOn(deps.platform) || !isRecordingId(id) || busyView(id)) return false;
      const dir = dirOf(id);
      if (safely(() => unsure(dir), true) || safely(() => deps.isHeld(dir), true)) return false;
      return !anyRunning(safely(() => deps.status(), { state: 'recording' } as RecordingState));
    },
  };
}

export type RecordingDelete = ReturnType<typeof createRecordingDelete>;

/** What a confirmation needs of the window it is a sheet of. */
export type ParentWindow = {
  once(event: 'hide' | 'closed', listener: () => void): unknown;
  removeListener(event: 'hide' | 'closed', listener: () => void): unknown;
};

/**
 * The confirmation as a sheet of `parent`: `show` gets a signal that closes it as a Cancel when the parent hides or
 * closes (the menu bar window hides on a click elsewhere; a destroyed parent may never answer). Answered as Cancel
 * then, whether or not the sheet answers, so the one-question mark is always cleared. True only for Delete.
 */
export async function askOnWindow(
  parent: ParentWindow,
  show: (signal: AbortSignal) => Promise<number>,
): Promise<boolean> {
  const stop = new AbortController();
  let gone = () => {};
  const closed = new Promise<false>((done) => {
    gone = () => {
      stop.abort();
      done(false);
    };
  });
  parent.once('hide', gone);
  parent.once('closed', gone);
  try {
    const answer = await Promise.race([
      show(stop.signal).then((r) => !stop.signal.aborted && DELETE_DIALOG.buttons[r] === 'Delete'),
      closed,
    ]);
    return answer === true;
  } catch {
    return false;
  } finally {
    parent.removeListener('hide', gone);
    parent.removeListener('closed', gone);
  }
}

/**
 * The launch: deletes that were cut off are finished first (finishPending), then the other steps (recovery, the
 * catch-up, the sweep), once, whatever the finish did. With none, the steps run at once, as before.
 */
export async function launchAfterDeletes(
  pending: number,
  finish: () => Promise<void>,
  steps: () => void,
  log: (line: string) => void,
): Promise<void> {
  if (pending > 0) {
    try {
      await finish();
    } catch {
      log('delete: cut off ones not finished');
    }
  }
  steps();
}

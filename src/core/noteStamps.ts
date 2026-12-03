import { lineTime } from './meetingFile/lineTime.ts';

// The time in front of each line of the owner's notes in the live window. When a line is started (its first
// character goes onto an empty line) the time since the recording started goes in front of it, as `[00:12:07] `:
// the form and the count of the transcript lines (meetingFile/format.ts renderTranscript), real time from the start
// with the pauses in it (stt/timeMap.ts inRealTime). It is plain text: nothing remembers it apart from the text, so
// the owner may change or delete it, a later edit of the line keeps it, and mergeNotes sees text like any other.

/** An edit of the notes: `inserted` took the place of the selection, the characters in [from, to). */
export type NoteEdit = {
  from: number;
  to: number;
  inserted: string;
  /** Part of a composition (a dead key, an input method) that is not over: its stamp comes once it is. */
  composing?: boolean;
};

/** The text and the caret after an edit; `stamp` when one was put in, where and what it is. */
export type StampedEdit = { text: string; caret: number; stamp?: { at: number; text: string } };

/**
 * The kinds of input (InputEvent.inputType) a stamp can come with: typing and a paste (the app's own dictation
 * pastes too). Not a drop: when it is about to happen the selection is still the old caret, not the place of the
 * drop, so a stamp would go in at the wrong place. Not a text replacement (autocorrect, a spelling choice) or a
 * yank (Ctrl+Y): they change words in a line that already has text, so a stamp would have nowhere to go.
 */
export const STAMP_INPUTS: ReadonlySet<string> = new Set(['insertText', 'insertFromPaste']);

/** Every line break as the text box keeps it: a paste from Windows may bring \r\n or a lone \r. */
export const plainBreaks = (text: string): string => text.replace(/\r\n?/g, '\n');

/** The stamp of a line started this many seconds after the recording started. */
export const noteStamp = (seconds: number): string => `[${lineTime(seconds)}] `;

/** Whole seconds since `startedAt` at `nowMs`; undefined without a start that can be read. */
export function elapsedSeconds(startedAt: string | undefined, nowMs: number): number | undefined {
  const start = startedAt === undefined ? Number.NaN : Date.parse(startedAt);
  if (!Number.isFinite(start)) return undefined;
  return Math.max(0, Math.floor((nowMs - start) / 1000));
}

/**
 * `seconds`: since the recording started, undefined when there is none to count from (no recording, it is over,
 * or the switch is off): then nothing is added. A stamp goes in front when the edit puts something that does not
 * start with a line break onto a line that is empty once the selection is taken out. So Enter alone adds none (the
 * stamp comes with the first character), a paste of several lines gets one, and a deletion never adds one.
 */
export function stampEdit(before: string, edit: NoteEdit, seconds: number | undefined): StampedEdit {
  const { from, to } = edit;
  const inserted = plainBreaks(edit.inserted);
  const head = before.slice(0, from);
  const tail = before.slice(to);
  const plain = { text: head + inserted + tail, caret: from + inserted.length };
  if (seconds === undefined || edit.composing === true) return plain;
  if (inserted === '' || inserted.startsWith('\n')) return plain;
  const emptyBefore = from === 0 || before[from - 1] === '\n';
  const emptyAfter = tail === '' || tail.startsWith('\n');
  if (!emptyBefore || !emptyAfter) return plain;
  const stamp = noteStamp(seconds);
  return {
    text: head + stamp + inserted + tail,
    caret: plain.caret + stamp.length,
    stamp: { at: from, text: stamp },
  };
}

import type { NotesView } from './meetingFile/notes.ts';
import type { DeletionView } from './recording/deleteRecording.ts';
import type { Language } from './recording/language.ts';

// What the live window is told, with no import a page could not load: the window applies the lines it is sent.

/** One line of the transcript as the meeting file has it: `[time] who: text`. */
export type LiveLine = { time: string; who: string; me: boolean; echo: boolean; text: string };
/** The lines at and after index push.from are push.lines; once every push of a change is applied there are total. */
export type LinesPush = { from: number; total: number; lines: LiveLine[] };
/**
 * none: no recording since the app started. Otherwise the notes of the last one (NotesView); held: a
 * never-record rule holds it, so the transcript pane is empty while the notes go on. language: the main language
 * of the recording while it runs (recording/language.ts), which the window shows and lets the owner change.
 * stampFrom: while the notes can be typed and the switch in Settings is on, the start of the recording
 * (SessionMeta.startedAt), which the time in front of each new note line counts from (noteStamps.ts).
 * meetingId: the id of the meeting, whose images the lines of the notes may point at (meetingFile/images.ts).
 * correct: the transcript of the recording can still be written again from its phrases (it records or is paused,
 * not held, not stopping), so a word of it may be corrected (transcript/correction.ts).
 * deletable: the recording is over or stopping, not held, and no delete of it was asked: the bar offers "Delete
 * this recording" (recording/deleteRecording.ts). deletion: what became of a delete of it that was asked.
 */
export type LiveView =
  | { phase: 'none' }
  | (NotesView & {
      held?: true;
      language?: Language;
      stampFrom?: string;
      meetingId?: string;
      correct?: true;
      deletable?: true;
      deletion?: DeletionView;
    });

/** The most characters of notes the window sends and setMyNotes writes. */
export const MAX_NOTES = 200_000;

/** The most lines in one message to the window. */
export const MAX_LINES_PER_PUSH = 200;

/** The lines with one push applied. */
export const applyLines = (lines: LiveLine[], push: LinesPush): LiveLine[] => [
  ...lines.slice(0, push.from),
  ...push.lines,
];

const same = (a: LiveLine, b: LiveLine): boolean =>
  a.time === b.time && a.who === b.who && a.me === b.me && a.echo === b.echo && a.text === b.text;

/** From the first line that changed, in pushes of at most MAX_LINES_PER_PUSH lines. None when nothing did. */
export function pushesBetween(before: LiveLine[], after: LiveLine[]): LinesPush[] {
  let from = 0;
  while (
    from < before.length &&
    from < after.length &&
    same(before[from] as LiveLine, after[from] as LiveLine)
  )
    from++;
  if (from === before.length && from === after.length) return [];
  return pushesFrom(after, from);
}

/** All of the lines, starting at the given index. */
export function pushesFrom(lines: LiveLine[], from: number): LinesPush[] {
  const total = lines.length;
  const pushes: LinesPush[] = [];
  for (let at = from; at < total || pushes.length === 0; at += MAX_LINES_PER_PUSH) {
    pushes.push({ from: at, total, lines: lines.slice(at, at + MAX_LINES_PER_PUSH) });
  }
  return pushes;
}

import { nameStamp, renameProblem } from '../core/display/namePrompt.ts';
import type { WriteResult } from '../core/meetingFile/writer.ts';
import type { NameView } from '../shared/ipc.ts';
import { ADHOC_TITLE } from './services/recordingControl.ts';

// The window that names a manual recording: asked when one stops (app.ts), or from Rename in the popover. Save
// gives it the name typed (MeetingFiles.rename); Keep, Escape or closing the window leaves the one it has. Delete
// (core/recording/deleteRecording.ts) takes the place of a name: the recording goes, nothing is named.

/** What it needs of its BrowserWindow. */
export type NameWindow = { show(): void; focus(): void };
export type NameAsk = { sessionId: string; title: string; start: string };

export function createNamePrompt<W extends NameWindow>(deps: {
  windows: { open(kind: 'name'): W; get(kind: 'name'): W | undefined; close(kind: 'name'): void };
  /**
   * Puts it in its place, shown and focused. `quiet`: shown without the focus, for a recording the owner did not
   * stop (it stopped when its call ended): what is being typed elsewhere must not land in the name.
   */
  place(window: W, quiet: boolean): void;
  push(view: NameView): void;
  rename(sessionId: string, typed: string): Promise<WriteResult>;
  /** It has its name: the index, the digest and the popover follow. */
  renamed(asked: NameAsk): void;
  /** Whether Delete in place of a name is offered for this recording now. Without it, never. */
  mayDelete?(sessionId: string): boolean;
}) {
  let asked: NameAsk | undefined;
  let problem: string | undefined;
  let saving = false;

  const view = (): NameView =>
    asked
      ? {
          id: asked.sessionId,
          ...(deps.mayDelete?.(asked.sessionId) === true && { deletable: true as const }),
          stamp: nameStamp(asked.start),
          // The name it got at the start is not one the owner gave: the field starts empty.
          title: asked.title === ADHOC_TITLE ? '' : asked.title,
          placeholder: ADHOC_TITLE,
          ...(problem !== undefined && { problem }),
        }
      : { stamp: '', title: '', placeholder: ADHOC_TITLE };

  return {
    view,
    ask(next: NameAsk, quiet = false): void {
      asked = next;
      problem = undefined;
      deps.place(deps.windows.open('name'), quiet);
      deps.push(view());
    },
    async save(typed: string): Promise<{ ok: boolean }> {
      const now = asked;
      if (!now || saving) return { ok: false };
      saving = true;
      try {
        const result = await deps.rename(now.sessionId, typed);
        problem = renameProblem(result);
        if (asked !== now) return { ok: result.ok }; // another one was asked meanwhile
        if (result.ok) {
          asked = undefined;
          deps.windows.close('name');
          deps.renamed(now);
        } else deps.push(view());
        return { ok: result.ok };
      } finally {
        saving = false;
      }
    },
    keep(): void {
      asked = undefined;
      problem = undefined;
      deps.windows.close('name');
    },
    /** The recording it asks about now, if any. */
    asking: (): string | undefined => asked?.sessionId,
    /**
     * A delete of `sessionId` was confirmed (done, or waiting for its transcript): the question goes, and nothing is
     * named. Not confirmed (`problem`): the window says why and stays.
     */
    deleted(sessionId: string, problemText?: string): void {
      if (asked?.sessionId !== sessionId) return;
      if (problemText !== undefined) {
        problem = problemText;
        deps.push(view());
        return;
      }
      asked = undefined;
      problem = undefined;
      deps.windows.close('name');
    },
  };
}

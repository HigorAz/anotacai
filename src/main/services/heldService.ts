import { join } from 'node:path';
import type { HeldChoice, RecordingService } from '../../core/recording/service.ts';
import {
  discardHeldSession,
  findHeldSessions,
  isSafeName,
  markOwnerKept,
  releaseSession,
} from '../../core/recording/sessionDir.ts';

// Held sessions (a never-record rule came while they recorded or before they were transcribed) and the owner's
// way out of them: Keep or Delete, from the tray or the Recording page, never by itself. Keep lifts the hold and
// the session is caught up like any finished one, so its transcript and meeting file come through the one finish
// path; it is marked kept (sessionDir.ts OWNER_KEPT), so its meeting is in the digest and briefs and its summary is
// an offer that needs a click, even while the never-record rule that held it still matches (ruling). Delete removes what was said (sessionDir.ts
// discardHeldSession); the meeting file keeps the owner's My notes and its Transcript stays empty. No electron
// here; notices never name the meeting.

export const HELD_DELETED =
  'A held recording was deleted. Its meeting file keeps your notes, with no transcript.';

export type HeldItem = { sessionId: string; startedAt: string; title: string };

export type HeldDeps = {
  root: string; // the sessions folder in app data
  service: Pick<RecordingService, 'heldDecided' | 'openSessions' | 'on'>;
  /** The catch-up of finished sessions without a transcript (recordingService.ts catchUp). */
  catchUp(): void;
  /** The session's meeting file with an empty Transcript (MeetingFiles.edit). */
  emptyTranscript(sessionId: string): Promise<unknown>;
  notify(text: string): void;
  /** The tray and the Recording page are out of date. */
  changed(): void;
  log(line: string): void;
  timeZone?: string;
};

export function createHeld(deps: HeldDeps) {
  const waiting = new Map<string, HeldChoice>(); // decided while still being written

  function act(dir: string, sessionId: string, choice: HeldChoice): Promise<void> {
    if (choice === 'keep') {
      markOwnerKept(dir); // before the hold goes: a crash between leaves it held
      releaseSession(dir);
      seen = list();
      deps.catchUp();
      deps.changed();
      return Promise.resolve();
    }
    discardHeldSession(dir);
    seen = list();
    return deps
      .emptyTranscript(sessionId)
      .catch(() => deps.log('held: the transcript of a deleted session was not emptied'))
      .then(() => {
        deps.notify(HELD_DELETED);
        deps.changed();
      });
  }

  deps.service.on((e) => {
    if (e.type !== 'ended') return;
    if (e.held) {
      seen = list();
      deps.changed();
    }
    const choice = waiting.get(e.meta.sessionId);
    if (choice === undefined) return;
    waiting.delete(e.meta.sessionId);
    void act(join(deps.root, e.meta.sessionId), e.meta.sessionId, choice).catch(() =>
      deps.log('held: not decided'),
    );
  });

  function list(): HeldItem[] {
    try {
      return findHeldSessions(deps.root, deps.timeZone)
        .filter((s) => !waiting.has(s.sessionId))
        .map(({ sessionId, startedAt, title }) => ({ sessionId, startedAt, title }))
        .toSorted((a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : 0));
    } catch {
      return [];
    }
  }

  // What the tray shows, which looks often: read again when a session ends held and after each choice.
  let seen = list();
  const after = (ok: boolean) => {
    seen = list();
    return ok;
  };

  return {
    /** Read from disk now. */
    list,
    /** As last read, for the tray. */
    shown: () => seen,
    /** The owner's choice. False when there is no such held session. */
    async decide(sessionId: string, choice: HeldChoice): Promise<boolean> {
      if (!isSafeName(sessionId)) return false;
      const found = list().find((s) => s.sessionId === sessionId);
      if (!found) return false;
      deps.service.heldDecided(sessionId, choice);
      if (deps.service.openSessions().includes(sessionId)) {
        waiting.set(sessionId, choice); // it ends soon, and is decided then
        after(true);
        deps.changed();
        return true;
      }
      try {
        await act(join(deps.root, sessionId), sessionId, choice);
        return after(true);
      } catch {
        deps.log(`held: ${choice} failed`);
        return after(false);
      }
    },
  };
}

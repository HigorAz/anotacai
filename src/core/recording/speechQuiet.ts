import type { Channel } from '../../shared/types.ts';

// For how long nobody has spoken in a recording that runs, as the transcription heard it. Not how loud it is:
// a room is never silent for a microphone, and a level that tells talk from its noise was never found. The
// speech detector of the transcription is what tells them apart already.
//
// The transcription says two things of each side (core/stt/service.ts): each phrase, with where it ends, and how
// far the side was heard, with whether a phrase is open there. A side is quiet from the end of its last phrase
// to where it was heard, and not at all while a phrase is open: someone is speaking, and the phrase has not come
// out yet. The recording is quiet for as long as its least quiet side: one voice on one side is not silence.
// Times are seconds of the recording, which do not run while it is paused.

type Side = { placeSec: number; lastEndSec: number; speaking: boolean };

/**
 * What the recording service is told: for how long nobody has spoken, up to where the recording was heard, and
 * when someone last spoke (the end of the last phrase, or the place heard while a phrase is open; 0 when nobody
 * has yet). All in seconds of the recording.
 */
export type SpeechQuiet = { quietSec: number; placeSec: number; spokeAtSec: number };

export class SpeechQuietTracker {
  readonly #sessions = new Map<string, Partial<Record<Channel, Side>>>();

  /** A phrase of a side came out: someone spoke up to its end. */
  phrase(sessionId: string, channel: Channel, endSec: number): void {
    if (!Number.isFinite(endSec) || endSec < 0) return;
    const side = this.#side(sessionId, channel);
    side.lastEndSec = Math.max(side.lastEndSec, endSec);
  }

  /** A side was heard up to a place; `speaking`: a phrase is open there. */
  heard(sessionId: string, channel: Channel, placeSec: number, speaking: boolean): void {
    if (!Number.isFinite(placeSec) || placeSec < 0) return;
    const side = this.#side(sessionId, channel);
    // What was heard again (a transcription that started over) does not take a place back.
    if (placeSec < side.placeSec) return;
    side.placeSec = placeSec;
    side.speaking = speaking;
  }

  /**
   * For how long nobody has spoken, and up to where that is known: the place of the side that was heard least
   * far. Nothing before any side was heard at all.
   */
  quiet(sessionId: string): SpeechQuiet | undefined {
    const sides = Object.values(this.#sessions.get(sessionId) ?? {}).filter((s) => s.placeSec > 0);
    if (sides.length === 0) return undefined;
    const quietSec = Math.min(...sides.map((s) => (s.speaking ? 0 : Math.max(0, s.placeSec - s.lastEndSec))));
    const spokeAtSec = Math.max(...sides.map((s) => (s.speaking ? s.placeSec : s.lastEndSec)));
    return { quietSec, placeSec: Math.min(...sides.map((s) => s.placeSec)), spokeAtSec };
  }

  /** The recording is over: nothing of it is kept. */
  forget(sessionId: string): void {
    this.#sessions.delete(sessionId);
  }

  #side(sessionId: string, channel: Channel): Side {
    let session = this.#sessions.get(sessionId);
    if (!session) {
      session = {};
      this.#sessions.set(sessionId, session);
    }
    session[channel] ??= { placeSec: 0, lastEndSec: 0, speaking: false };
    return session[channel];
  }
}

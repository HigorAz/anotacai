import type { LiveView } from '../liveLines.ts';
import type { WriteResult } from '../meetingFile/writer.ts';
import type { DeletePlace, DeletionView, TrashResult } from './deleteRecording.ts';

// The small decisions of "Delete this recording" (deleteRecording.ts) that the wiring would otherwise make: on which
// systems it is offered, what counts as a recording that runs or whose transcript is still being written, which
// recording each place offers, and what the answers of the folder checks mean. Pure, so each is tested as a table.

/**
 * The systems where a delete is offered and accepted. macOS only for now: on Windows the Recycle Bin may erase an
 * item for good where a folder has none (a network share, some removable drives) instead of refusing, which this
 * app has not measured. Turned on there once that has been tried on Windows.
 */
export const DELETE_PLATFORMS: readonly string[] = ['darwin'];
export const deleteAllowedOn = (platform: string): boolean => DELETE_PLATFORMS.includes(platform);

/** The recording service's status, as far as a delete looks at it. */
export type RecordingState = { state: string; sessionId?: string | undefined };

/** A recording runs or is paused: while one does, no place offers a delete and none is started. */
export const anyRunning = (status: RecordingState): boolean =>
  status.state === 'recording' || status.state === 'paused';

/** This recording runs or is paused. */
export const runningNow = (status: RecordingState, id: string): boolean =>
  status.sessionId === id && anyRunning(status);

/** What is still being written of recordings: open sessions (stopping, transcribed), Transcribe again, the voices. */
export type Busy = { open: readonly string[]; redo: readonly string[]; voices: readonly string[] };

/** Its transcript, a second transcription of it, or its voices are still being written. */
export const finishingNow = (busy: Busy, id: string): boolean =>
  busy.open.includes(id) || busy.redo.includes(id) || busy.voices.includes(id);

/** What each place shows now: the live window's view, the recording the name question asks about, the list. */
export type Shown = { live?: LiveView; asking?: string | undefined; recent: readonly string[] };

/** The place offers this recording now: only what it shows, never an id a window made up. */
export function offeredBy(place: DeletePlace, id: string, shown: Shown): boolean {
  if (place === 'live')
    return (
      shown.live !== undefined &&
      shown.live.phase !== 'none' &&
      shown.live.meetingId === id &&
      shown.live.deletable === true
    );
  if (place === 'name') return shown.asking === id;
  return shown.recent.includes(id);
}

/**
 * The answer of the meeting file's move (MeetingFiles.trash). Only not-found means "there is no file, go on": a
 * meetings folder that is away is a failure, as the file may be on the disk that is away.
 */
export function fileTrashResult(result: WriteResult): TrashResult {
  if (result.ok) return { ok: true, found: true };
  switch (result.code) {
    case 'not-found':
      return { ok: true, found: false };
    case 'folder-missing':
    case 'folder-not-writable':
    case 'duplicate-id':
      return { ok: false, why: result.code };
    case 'broken-frontmatter':
    case 'frontmatter-too-long':
    case 'not-utf8':
    case 'locked':
      return { ok: false, why: 'unreadable' };
    case 'changed-on-disk':
    case 'not-a-file':
      return { ok: false, why: 'changed' };
    default:
      return { ok: false, why: 'trash-refused' };
  }
}

/** Whether a meeting file has the id, from a look that writes nothing (MeetingFiles.has). */
export function fileThere(result: WriteResult): 'there' | 'absent' | 'unknown' {
  if (result.ok) return 'there';
  return result.code === 'not-found' ? 'absent' : 'unknown';
}

/**
 * The rows of the menu bar window's recent recordings: one deleted in this run is gone at once, one whose delete
 * waits or runs says so in place of its buttons, and Delete is on a row only when mayOffer says so (the same rule
 * the main process decides by). A delete that failed is offered again.
 */
export function recentRows<T extends { id: string }>(
  recent: readonly T[],
  viewOf: (id: string) => DeletionView | undefined,
  mayOffer: (id: string) => boolean,
): (T & { deleting?: string; deletable?: true })[] {
  return recent.flatMap((r) => {
    const asked = viewOf(r.id);
    if (asked?.state === 'deleted') return [];
    if (asked?.state === 'waiting' || asked?.state === 'deleting') return [{ ...r, deleting: asked.text }];
    return [mayOffer(r.id) ? { ...r, deletable: true as const } : r];
  });
}

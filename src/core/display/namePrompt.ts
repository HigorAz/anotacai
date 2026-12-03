import type { MeetingIndex } from '../../shared/types.ts';
import type { WriteResult } from '../meetingFile/writer.ts';
import type { Rect } from './placement.ts';

// The name of a manual recording (meetingFile/retitle.ts), asked for when it stops and offered again in the
// popover for the recent ones. Nothing here shows a path, and a notification never carries a name.

export type RecentRecording = { id: string; title: string; stamp: string; start: string };

export const NAME_SIZE = { width: 400, height: 190 } as const;

/** In the middle of the screen with the pointer, a third of the way down: the window wants the keyboard. */
export function nameBounds(work: Rect): Rect {
  const width = Math.min(NAME_SIZE.width, work.width);
  const height = Math.min(NAME_SIZE.height, work.height);
  return {
    x: Math.round(work.x + (work.width - width) / 2),
    y: Math.round(work.y + (work.height - height) / 3),
    width,
    height,
  };
}

/** Manual recordings the popover offers to rename: of the last RECENT_DAYS, the newest RECENT_MAX. */
export const RECENT_DAYS = 7;
export const RECENT_MAX = 5;

/** `2026-11-26 1556`: the date and time in front of the file name, which a name never changes (filename.ts). */
export function nameStamp(start: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(start);
  return m ? `${m[1]} ${m[2]}${m[3]}` : '';
}

export function recentManual(index: MeetingIndex, now: Date): RecentRecording[] {
  const to = now.getTime();
  const from = to - RECENT_DAYS * 24 * 60 * 60_000;
  return index.meetings
    .filter((m) => m.source === 'adhoc')
    .map((m) => ({ m, at: Date.parse(m.start) }))
    .filter(({ at }) => at >= from && at <= to)
    .sort((a, b) => b.at - a.at)
    .slice(0, RECENT_MAX)
    .map(({ m }) => ({ id: m.id, title: m.title, stamp: nameStamp(m.start), start: m.start }));
}

/** Why a name was not given, for the window. Never a path or a title. */
export function renameProblem(result: WriteResult): string | undefined {
  if (result.ok) return undefined;
  switch (result.code) {
    case 'invalid-field':
      return 'Type a name, or press Escape to keep the one it has.';
    case 'not-manual':
      return 'Only a recording made by hand can be given a name.';
    case 'locked':
      return 'Another program keeps the file open. Try again in a moment.';
    case 'not-found':
      return 'Its file is not in the meetings folder any more.';
    default:
      return 'The recording could not be renamed. Its file keeps its name.';
  }
}

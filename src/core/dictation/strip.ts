// The strip of a dictation: a small window that shows the words while they are spoken (settings:
// `dictationLive`). What is typed into the app at the end is the same as without it; this only shows.

/**
 * listening: the microphone is open. typing: the key was let go, and the last phrase is being made and typed.
 * done: the phrases that are finished. open: what the phrase that is being spoken says so far; it may still
 * change, so it is shown as not yet sure.
 */
export type DictationStrip = { state: 'listening' | 'typing'; done: string; open: string };

/** The strip shows the end of what was said: no more characters than this of the finished phrases go to it. */
export const STRIP_TAIL = 400;

export const STRIP_SIZE = { width: 560, height: 72 } as const;
const FROM_BOTTOM = 96;

/** What goes to the strip: the end of the text, with the owner's corrections of names and terms. */
export function stripView(
  state: DictationStrip['state'],
  heard: { done: string; open: string },
  vocabulary: (text: string) => string,
): DictationStrip {
  return {
    state,
    done: vocabulary(heard.done).slice(-STRIP_TAIL),
    open: vocabulary(heard.open).slice(-STRIP_TAIL),
  };
}

type Rect = { x: number; y: number; width: number; height: number };

/** In the middle of the screen's width, a little above its lower edge; never larger than the screen. */
export function stripBounds(work: Rect): Rect {
  const width = Math.min(STRIP_SIZE.width, work.width);
  const height = Math.min(STRIP_SIZE.height, work.height);
  return {
    x: Math.round(work.x + (work.width - width) / 2),
    y: Math.max(work.y, work.y + work.height - height - FROM_BOTTOM),
    width,
    height,
  };
}

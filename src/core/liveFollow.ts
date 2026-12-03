// The transcript pane of the live window follows the newest line while the owner is at its end, and stays where
// they are once they scroll up to read. The window measures the pane and applies the step (src/renderer/live/
// follow.ts); this decides. It goes by the pane's scroll height, not by a count of lines: the last paragraph of a
// speaker grows as they go on (meetingFile/paragraphs.ts), and a pane at its end stays at its end then too.
//
// It never moves the pane while the owner is away from the end: only the Newest button, their own scroll back to
// the end, or a pane that is at its end again by itself (fewer lines, a taller window) makes it follow again.

/** "At its end": the bottom of what is shown is this close to the bottom of the lines, or closer. */
export const AT_END_PX = 40;

/** The pane as the window measures it: scrollTop, clientHeight and scrollHeight, in px. */
export type PaneSize = { top: number; client: number; height: number };

/**
 * opened: the window has shown the pane. grew: its lines grew or changed size (a line came, the last paragraph
 * grew, a width that wraps them otherwise). resized: the pane itself changed size (the window, the notes beside
 * it, the button under it). scrolled: the pane was scrolled. newest: the owner pressed Newest.
 */
export type FollowEvent =
  | 'opened'
  | 'grew'
  | 'resized'
  | 'scrolled'
  | 'newest'
  | 'hold'
  | 'placed'
  | 'release';

/**
 * following: the pane is kept at its end. movedTo: where the code last moved it, until the scroll it causes is
 * told: that scroll is the code's, not the owner scrolling away. hold: while the owner corrects a word
 * (transcript/correction.ts), whether it followed when the panel opened, and whether the owner scrolled since.
 */
export type FollowState = {
  following: boolean;
  movedTo?: number;
  hold?: { following: boolean; scrolled: boolean };
};

/**
 * What to do: the state after it, where to move the pane (nothing: leave it), whether the Newest button shows, and
 * whether the pane takes the focus (after Newest: the button it was on is gone, and the keys go on scrolling it).
 */
export type FollowStep = { state: FollowState; moveTo?: number; button: boolean; focusPane?: true };

/** A window opens following: it lands at the end. */
export const FOLLOW_START: FollowState = { following: true };

/** A scroll this close to where the code moved the pane is the one the move caused. */
const OWN_PX = 1;

export const atEnd = (pane: PaneSize): boolean => pane.height - pane.client - pane.top <= AT_END_PX;

const endOf = (pane: PaneSize): number => Math.max(0, Math.ceil(pane.height - pane.client));

/**
 * hold, placed, release: the owner opens the panel of a correction, the window moved the pane itself under it (to
 * keep the line in view), and the panel closed. Under the hold, lines that come and a pane that changes size move
 * nothing, so the line stays under the owner's eyes; their own scroll and Newest still do. At the release the pane
 * follows as it did when the panel opened, unless the owner scrolled meanwhile: then as they left it.
 */
export function followStep(state: FollowState, event: FollowEvent, pane: PaneSize): FollowStep {
  const { hold } = state;
  if (event === 'hold')
    return {
      state: { ...state, hold: { following: state.following, scrolled: false } },
      button: !state.following,
    };
  if (event === 'placed') return { state: { ...state, movedTo: pane.top }, button: !state.following };
  if (event === 'release') {
    const following = hold === undefined || hold.scrolled ? state.following : hold.following;
    return followStep({ following }, 'resized', pane);
  }
  if (hold && (event === 'grew' || event === 'resized')) return { state, button: !state.following };
  const kept = (next: FollowState, owner: boolean): FollowState =>
    hold ? { ...next, hold: owner ? { ...hold, scrolled: true } : hold } : next;
  if (event === 'scrolled') {
    const own = state.movedTo !== undefined && Math.abs(pane.top - state.movedTo) <= OWN_PX;
    // The code's own scroll keeps what was; the owner's follows when it ends at the end, and not otherwise.
    const follows = own ? state.following : atEnd(pane);
    return { state: kept({ following: follows }, !own), button: !follows };
  }
  // Away, lines that grew or a pane that changed size can still leave it at its end (fewer lines in place of
  // more, a taller window) with no scroll to tell of it: then it follows again.
  const follows = state.following || event === 'opened' || event === 'newest' || atEnd(pane);
  if (!follows) return { state, button: true };
  const newest = event === 'newest';
  const focus = newest ? { focusPane: true as const } : {};
  const end = endOf(pane);
  if (pane.top >= end) return { state: kept({ ...state, following: true }, newest), button: false, ...focus };
  return { state: kept({ following: true, movedTo: end }, newest), moveTo: end, button: false, ...focus };
}

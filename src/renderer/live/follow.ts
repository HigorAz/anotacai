import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { FOLLOW_START, type FollowEvent, type FollowState, followStep } from '../../core/liveFollow.ts';

/**
 * The transcript pane follows the newest line (core/liveFollow.ts decides). This only measures the pane and
 * applies the step: `pane` is the element that scrolls, `lines` the one inside it that holds the lines. A
 * ResizeObserver tells of both: lines that grew, and a pane whose size changed with the window, the notes beside it
 * or the button under it. It reports before the frame is painted, so a pane that follows never shows a line
 * cut off at its end. `still`: while the owner corrects a word (the hold of liveFollow.ts), new lines and a new
 * size move nothing; once it is done the pane follows as it did before, unless the owner scrolled meanwhile.
 * `placed` tells of a move the window made itself under the hold, so its scroll is not taken for the owner's.
 */
export function useFollowNewest(still = false) {
  const pane = useRef<HTMLDivElement>(null);
  const lines = useRef<HTMLDivElement>(null);
  const state = useRef<FollowState>(FOLLOW_START);
  const holding = useRef(still);
  const [behind, setBehind] = useState(false);

  const apply = useCallback((event: FollowEvent) => {
    const el = pane.current;
    if (!el) return;
    const step = followStep(state.current, event, {
      top: el.scrollTop,
      client: el.clientHeight,
      height: el.scrollHeight,
    });
    state.current = step.state;
    if (step.moveTo !== undefined) el.scrollTop = step.moveTo;
    if (step.focusPane) el.focus({ preventScroll: true });
    setBehind(step.button);
  }, []);

  useLayoutEffect(() => {
    const el = pane.current;
    const inner = lines.current;
    if (!el || !inner) return;
    apply('opened');
    const sizes = new ResizeObserver((entries) => {
      for (const entry of entries) apply(entry.target === el ? 'resized' : 'grew');
    });
    sizes.observe(el);
    sizes.observe(inner);
    const scrolled = () => apply('scrolled');
    el.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      sizes.disconnect();
      el.removeEventListener('scroll', scrolled);
    };
  }, [apply]);

  // Before the sizes of this render are told, so a panel that opens is already held.
  useLayoutEffect(() => {
    if (holding.current === still) return;
    holding.current = still;
    apply(still ? 'hold' : 'release');
  }, [still, apply]);

  return {
    pane,
    lines,
    behind,
    toNewest: useCallback(() => apply('newest'), [apply]),
    placed: useCallback(() => apply('placed'), [apply]),
  };
}

import { type RefObject, useEffect, useRef } from 'react';
import { elapsedSeconds, plainBreaks, STAMP_INPUTS, stampEdit } from '../../core/noteStamps.ts';

// The note stamps (core/noteStamps.ts) in the text box. They go in through the browser's own insert
// (execCommand insertText), not by setting the box's value: that keeps the caret where the owner types, every
// character in its order however fast the keys come, and the box's own Undo. A character that starts a line goes
// in with its stamp as one insert, so one Cmd+Z takes both away. A composition (a dead key, an input method) is
// left alone while it is on; once it is over its stamp goes in front of the line as a step of its own.

/** What the box is given to put a stamp in. */
export type NoteStamps = {
  box: RefObject<HTMLTextAreaElement | null>;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  /**
   * `text` put in at `at` through the same insert as a stamp, so Undo and the caret behave the same: the line of a
   * pasted image (images.ts). It never gets a stamp of its own.
   */
  insert: (at: number, text: string) => void;
};

/** What an input event puts into the box, for the kinds a stamp can come with. */
function insertedBy(e: InputEvent): string | undefined {
  if (!STAMP_INPUTS.has(e.inputType)) return undefined;
  const text = e.inputType === 'insertText' ? e.data : e.dataTransfer?.getData('text/plain');
  return text == null ? undefined : plainBreaks(text);
}

/**
 * `text` in place of from..to, as typed. The caret ends after it. The browser's insert may fire a beforeinput of
 * its own (an insertText; not seen in this Chromium): `busy` is on meanwhile, so the handler would let that one
 * through and the insert cannot stamp itself again.
 */
function put(
  box: HTMLTextAreaElement,
  from: number,
  to: number,
  text: string,
  busy: { current: boolean },
): void {
  busy.current = true;
  try {
    box.setSelectionRange(from, to);
    if (document.execCommand('insertText', false, text)) return;
    // A browser without it: the value is changed and React told, as an input event would.
    box.setRangeText(text, from, to, 'end');
    box.dispatchEvent(new Event('input', { bubbles: true }));
  } finally {
    busy.current = false;
  }
}

/** `stampFrom`: the start of the recording while there is one to count from and the switch is on (LiveView). */
export function useNoteStamps(stampFrom: string | undefined, now: () => number = Date.now): NoteStamps {
  const box = useRef<HTMLTextAreaElement>(null);
  const from = useRef(stampFrom);
  from.current = stampFrom;
  const composing = useRef<{ before: string; from: number; to: number }>(undefined);
  const busy = useRef(false);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const before = (e: InputEvent) => {
      if (busy.current || e.isComposing || composing.current !== undefined || el.readOnly) return;
      const inserted = insertedBy(e);
      if (inserted === undefined) return;
      const seconds = elapsedSeconds(from.current, now());
      const { selectionStart: start, selectionEnd: end } = el;
      const { stamp } = stampEdit(el.value, { from: start, to: end, inserted }, seconds);
      if (!stamp) return;
      e.preventDefault();
      put(el, start, end, stamp.text + inserted, busy);
    };
    el.addEventListener('beforeinput', before);
    return () => el.removeEventListener('beforeinput', before);
  }, [now]);

  return {
    box,
    insert(at, text) {
      const el = box.current;
      if (!el || el.readOnly) return;
      // The browser's own insert goes into the box that has the focus: without it, no Undo of it.
      if (document.activeElement !== el) el.focus({ preventScroll: true });
      put(el, at, at, text, busy);
    },
    onCompositionStart() {
      const el = box.current;
      if (el) composing.current = { before: el.value, from: el.selectionStart, to: el.selectionEnd };
    },
    onCompositionEnd() {
      const el = box.current;
      const was = composing.current;
      composing.current = undefined;
      if (!el || !was || el.readOnly) return;
      const after = el.value;
      const kept = was.before.slice(was.to);
      // Only what the composition put in place of the selection; anything else and no stamp is guessed.
      if (!after.startsWith(was.before.slice(0, was.from)) || !after.endsWith(kept)) return;
      const inserted = after.slice(was.from, after.length - kept.length);
      const seconds = elapsedSeconds(from.current, now());
      const { stamp } = stampEdit(was.before, { from: was.from, to: was.to, inserted }, seconds);
      if (!stamp) return;
      const caret = el.selectionEnd + stamp.text.length;
      put(el, stamp.at, stamp.at, stamp.text, busy);
      el.setSelectionRange(caret, caret);
    },
  };
}

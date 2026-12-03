import { useEffect, useRef } from 'react';
import type { PastedImage } from '../../core/liveImages.ts';
import { type BoxState, pasteTakesImage, placeImageLine } from '../../core/meetingFile/images.ts';
import type { ImageNotice } from './model.ts';
import type { NoteStamps } from './stamps.ts';

// A paste of an image into the notes (core/liveImages.ts). The page sends no byte of it: it asks the main process,
// which reads the clipboard itself, and puts the line it is given on a line of its own through the stamps' insert,
// so Undo and the caret are those of typing. Where it goes is decided by the box at the paste and at the answer
// (images.ts placeImageLine): the owner may type on while the image is saved, and nothing they type is moved or
// split. Nothing is put in when it was refused; one saved whose line can no longer go in is said, with where it is.

const boxOf = (el: HTMLTextAreaElement): BoxState => ({
  value: el.value,
  start: el.selectionStart,
  end: el.selectionEnd,
});
const TARGET = /\]\((images\/[^)\s]+)\)$/;

/** `ask`: the main process saves the image; `told`: what to say of it, or undefined once one was added. */
export function useImagePaste(
  stamps: Pick<NoteStamps, 'box' | 'insert'>,
  ask: (() => Promise<PastedImage>) | undefined,
  told: (notice: ImageNotice | undefined) => void,
): void {
  const latest = useRef({ ask, told, insert: stamps.insert });
  latest.current = { ask, told, insert: stamps.insert };
  const { box } = stamps;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // One ask at a time from this page: a paste while its ask is on its way (a held Cmd+V) asks nothing.
    let asking = false;
    const paste = (e: ClipboardEvent) => {
      const { ask } = latest.current;
      if (el.readOnly || ask === undefined || !pasteTakesImage([...(e.clipboardData?.types ?? [])])) return;
      e.preventDefault();
      if (asking) return;
      asking = true;
      const pasted = boxOf(el);
      void ask()
        .finally(() => {
          asking = false;
        })
        .then(
          (result) => {
            const now = latest.current;
            if (!result.ok) return now.told({ refused: result.code });
            if (el.readOnly || !el.isConnected) {
              return now.told({ notPutIn: TARGET.exec(result.line)?.[1] ?? result.name });
            }
            now.told(undefined);
            const place = placeImageLine(pasted, boxOf(el), result.line);
            now.insert(place.at, place.text);
            el.setSelectionRange(place.start, place.end);
          },
          () => latest.current.told({ refused: 'io' }),
        );
    };
    el.addEventListener('paste', paste);
    return () => el.removeEventListener('paste', paste);
  }, [box]);
}

import { type ReactNode, useLayoutEffect, useState } from 'react';
import type { PastedImage } from '../../core/liveImages.ts';
import { MAX_NOTES } from '../../core/liveLines.ts';
import { type Language, languageChoices } from '../../core/recording/language.ts';
import type { CorrectionResult } from '../../core/transcript/correction.ts';
import { Choice } from '../shared/Choice.tsx';
import { CorrectPanel, type Selected, sameSelected, useSelectedWords } from './correct.tsx';
import { useFollowNewest } from './follow.ts';
import { useImagePaste } from './images.ts';
import { type ImageNotice, imageNoticeText, type LiveModel } from './model.ts';
import { useNoteStamps } from './stamps.ts';

const classOf = (line: LiveModel['lines'][number]): string =>
  line.me ? (line.echo ? 'line me echo' : 'line me') : 'line others';

/** A small picture under the notes of an image they point at: its URL is a blob: the page made of the bytes. */
export type ShownImage = { name: string; time: string; url: string };

/** The transcript as it is kept, beside the owner's notes. */
export function Live({
  model,
  text,
  onType,
  notices,
  controls,
  onLanguage,
  onPasteImage,
  imageNotice,
  onImageNotice,
  images = [],
  onOpenImage,
  onCorrect,
  onTerms,
  onDelete,
}: {
  model: LiveModel;
  text: string;
  onType: (text: string) => void;
  /** The owner changed the main language: it applies from now on. */
  onLanguage?: (language: Language) => void;
  /** The recording notices (Notices.tsx), above the panes. */
  notices?: ReactNode;
  /** The buttons of the recording (Controls.tsx), in the bar at the top after what it says. */
  controls?: ReactNode;
  /** A paste of an image and no text: the main process reads the clipboard and saves it. */
  onPasteImage?: () => Promise<PastedImage>;
  /** What is said of the last image pasted; undefined once one was added, or the notice went. */
  imageNotice?: ImageNotice | undefined;
  onImageNotice?: (notice: ImageNotice | undefined) => void;
  /** The images the notes point at that are there, in the order of their lines. */
  images?: ShownImage[];
  onOpenImage?: (name: string) => void;
  /** A word of the transcript corrected: what was heard, and the term it is to be written as. */
  onCorrect?: (heard: string, term: string) => Promise<CorrectionResult>;
  /** The terms of the vocabulary, to pick from. */
  onTerms?: () => Promise<string[]>;
  /** Delete this recording, once it is over: the main process asks the owner and decides. */
  onDelete?: () => void;
}) {
  // The correction open now: the text it was opened with stays, whatever the lines do meanwhile.
  const [correcting, setCorrecting] = useState<Selected & { terms: string[] }>();
  const follow = useFollowNewest(correcting !== undefined);
  const { selected, now } = useSelectedWords(
    follow.pane,
    model.correct && onCorrect !== undefined && correcting === undefined,
    model.lines,
  );
  // The panel takes room under the lines: the line it corrects stays in view. The move is the window's own.
  const { placed } = follow;
  const line = correcting?.line;
  useLayoutEffect(() => {
    if (!line) return;
    line.scrollIntoView({ block: 'nearest' });
    placed();
  }, [line, placed]);
  const startCorrecting = (s: Selected) => {
    setCorrecting({ ...s, terms: [] });
    void onTerms?.()
      .then((terms) =>
        setCorrecting((c) => (c?.line === s.line && c.heard === s.heard ? { ...c, terms } : c)),
      )
      .catch(() => {});
  };
  const doneCorrecting = () => {
    setCorrecting(undefined);
    document.getSelection()?.removeAllRanges();
    follow.pane.current?.focus({ preventScroll: true });
  };
  const stamps = useNoteStamps(model.stampFrom);
  useImagePaste(stamps, onPasteImage, (notice) => onImageNotice?.(notice));
  return (
    <main className="live">
      {/* The bar: what it says, then the buttons of the recording. They wrap under it in a narrow window. */}
      <header className={model.recording ? 'top recording' : 'top'}>
        <p className={model.recording ? 'status recording' : 'status'} role="status">
          {model.status}
        </p>
        {controls}
      </header>
      {((model.deletable && onDelete) || (model.deleteNotice && !model.deleted)) && (
        <div className="delete-bar">
          {model.deleteNotice && !model.deleted && (
            <p className="notice" role="alert">
              {model.deleteNotice}
            </p>
          )}
          {model.deletable && onDelete && (
            <button type="button" className="delete-recording" onClick={onDelete}>
              Delete this recording
            </button>
          )}
        </div>
      )}
      {model.language !== undefined && (
        <label className="language">
          Main language
          <Choice
            name="language"
            value={model.language}
            options={languageChoices()}
            onChange={(next) => onLanguage?.(next as Language)}
          />
          <span className="hint">A change applies from now on.</span>
        </label>
      )}
      {notices}
      {/* Hidden, never taken away, once it is deleted: the follow, the note times and the paste stay attached to
          its elements for the next recording in this window. */}
      <div className="panes" hidden={model.deleted === true}>
        <section className="transcript" aria-label="Transcript">
          {/* In the Tab order, as a pane that scrolls is; it takes the focus after Newest, whose button is then gone. */}
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a pane that scrolls has to be reachable by keyboard */}
          <div className="scroll" ref={follow.pane} tabIndex={0}>
            <div ref={follow.lines}>
              {model.lines.length === 0 ? (
                <p className="empty">{model.empty}</p>
              ) : (
                <ol>
                  {model.lines.map((line, i) => (
                    // The lines only change at the end, where a later phrase may come before them.
                    // biome-ignore lint/suspicious/noArrayIndexKey: the place is what a line is
                    <li key={i} className={classOf(line)}>
                      <span className="time">{line.time}</span> <span className="who">{line.who}</span>{' '}
                      <span className="said">{line.text}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </div>
          {follow.behind && (
            <button type="button" className="newest" onClick={follow.toNewest}>
              Newest
            </button>
          )}
          {selected && !correcting && (
            <button
              type="button"
              className="correct"
              // A press keeps the selection it is for.
              onMouseDown={(e) => e.preventDefault()}
              // Read again at the press: a line rendered again under the selection is never offered as it was.
              onClick={() => {
                const current = now();
                if (sameSelected(current, selected) && current) startCorrecting(current);
              }}
            >
              Correct this word
            </button>
          )}
          {correcting && onCorrect && (
            <CorrectPanel
              heard={correcting.heard}
              terms={correcting.terms}
              onSave={(term) => onCorrect(correcting.heard, term)}
              onDone={doneCorrecting}
              over={!model.correct}
            />
          )}
        </section>
        <section className="notes" aria-label="My notes">
          <textarea
            ref={stamps.box}
            value={text}
            readOnly={model.readOnly}
            maxLength={MAX_NOTES}
            placeholder={model.readOnly ? '' : 'Type your notes here'}
            onChange={(e) => onType(e.target.value)}
            onCompositionStart={stamps.onCompositionStart}
            onCompositionEnd={stamps.onCompositionEnd}
          />
          {images.length > 0 && (
            <ul className="images" aria-label="Images in the notes">
              {images.map((image) => (
                <li key={image.name}>
                  <button
                    type="button"
                    title="Open the image"
                    aria-label={`Open the image of ${image.time}`}
                    onClick={() => onOpenImage?.(image.name)}
                  >
                    <img src={image.url} alt="" />
                    <span className="time">{image.time}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {imageNotice !== undefined && (
            <p className="notice image-refused" role="alert">
              {imageNoticeText(imageNotice)}
            </p>
          )}
          {model.notice && (
            <p className="notice" role="alert">
              {model.notice}
            </p>
          )}
          {model.saved && <p className="saved">{model.saved}</p>}
        </section>
      </div>
    </main>
  );
}

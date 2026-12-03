import { type RefObject, useEffect, useRef, useState } from 'react';
import { type CorrectionResult, selectedHeard, termsLike } from '../../core/transcript/correction.ts';
import { VOCAB_LIMITS } from '../../core/transcript/vocabulary.ts';
import { correctHint, correctionRefusalText } from './model.ts';

// A word of the transcript corrected from the live window (core/transcript/correction.ts). The owner selects a
// wrong word inside one line, presses Correct this word, and names the term in a small panel under the lines.
// The panel keeps the text it was opened with: a line rendered again under it changes nothing of it.

/** A selection the vocabulary can take: inside the words of one line, never its time or its speaker. */
export type Selected = { heard: string; line: HTMLElement };

/** What of the DOM a selection is read from: as the page has it, or made by a test. */
type NodeLike = { parentElement: ElementLike | null } | ElementLike;
type ElementLike = { closest(selector: string): ElementLike | null; contains(other: unknown): boolean };
export type SelectionLike = {
  rangeCount: number;
  isCollapsed: boolean;
  anchorNode: NodeLike | null;
  focusNode: NodeLike | null;
  toString(): string;
};

const saidOf = (node: NodeLike | null): ElementLike | null | undefined =>
  (node && 'closest' in node ? node : node?.parentElement)?.closest('.said');

/**
 * What is selected in the pane now, when it can be corrected: read again from the selection each time, so a line
 * whose text was rendered again under it is read as it is now, never as it was.
 */
export function selectionIn(pane: ElementLike, selection: SelectionLike | null): Selected | undefined {
  if (selection?.rangeCount !== 1 || selection.isCollapsed) return undefined;
  const said = saidOf(selection.anchorNode);
  if (!said || said !== saidOf(selection.focusNode) || !pane.contains(said)) return undefined;
  const heard = selectedHeard(selection.toString());
  const line = said.closest('li');
  return heard === undefined || line === null ? undefined : { heard, line: line as unknown as HTMLElement };
}

/** The same text of the same line: what the control offers is what is selected now. */
export const sameSelected = (a: Selected | undefined, b: Selected | undefined): boolean =>
  a !== undefined && b !== undefined && a.heard === b.heard && a.line === b.line;

/**
 * The selection of the transcript pane, as the owner changes it and as the lines are rendered again (`lines`).
 * Nothing while `on` is false. `now` reads it again, for the press of the control.
 */
export function useSelectedWords(
  pane: RefObject<HTMLElement | null>,
  on: boolean,
  lines: unknown,
): { selected: Selected | undefined; now: () => Selected | undefined } {
  const [selected, setSelected] = useState<Selected>();
  const now = () => (on && pane.current ? selectionIn(pane.current, document.getSelection()) : undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the lines are read again when they change
  useEffect(() => {
    if (!on) {
      setSelected(undefined);
      return;
    }
    const look = () => {
      const el = pane.current;
      const next = el ? selectionIn(el, document.getSelection()) : undefined;
      setSelected((was) => (sameSelected(was, next) ? was : next));
    };
    look();
    document.addEventListener('selectionchange', look);
    return () => document.removeEventListener('selectionchange', look);
  }, [pane, on, lines]);
  return { selected, now };
}

/** The panel of one correction: what was heard, the term to write it as, and Save or Cancel. */
export function CorrectPanel({
  heard,
  terms,
  onSave,
  onDone,
  over = false,
}: {
  heard: string;
  /** The recording stopped while it was open: nothing can be saved, and it says so. */
  over?: boolean;
  /** The terms of the vocabulary, to pick from. */
  terms: readonly string[];
  onSave: (term: string) => Promise<CorrectionResult>;
  /** Saved, or cancelled. */
  onDone: () => void;
}) {
  const [term, setTerm] = useState('');
  const [problem, setProblem] = useState<string>();
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  const offered = termsLike(terms, term).filter((t) => t !== term.trim());
  const save = () => {
    if (saving || over) return;
    setSaving(true);
    onSave(term)
      .then((result) => {
        if (result.ok) onDone();
        else setProblem(correctionRefusalText(result.code, result.term));
      })
      .catch(() => setProblem(correctionRefusalText('not-saved')))
      .finally(() => setSaving(false));
  };
  return (
    <form
      className="correct-panel"
      aria-label="Correct this word"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        onDone();
      }}
    >
      <p className="heard">
        Heard as <strong>{heard}</strong>
      </p>
      <label>
        Write it as
        <input
          ref={field}
          name="term"
          maxLength={VOCAB_LIMITS.text}
          value={term}
          autoComplete="off"
          onChange={(e) => {
            setTerm(e.target.value);
            setProblem(undefined);
          }}
        />
      </label>
      {offered.length > 0 && (
        <ul className="terms" aria-label="Terms in the vocabulary">
          {offered.map((t) => (
            <li key={t}>
              <button
                type="button"
                onClick={() => {
                  setTerm(t);
                  setProblem(undefined);
                  field.current?.focus();
                }}
              >
                {t}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="hint">{correctHint(heard, term, terms)}</p>
      {(over || problem) && (
        <p className="notice" role="alert">
          {over ? correctionRefusalText('over') : problem}
        </p>
      )}
      <div className="form-buttons">
        <button type="submit" disabled={saving || over}>
          Save
        </button>
        <button type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

import { useEffect, useRef, useState } from 'react';
import type { NameView } from '../../shared/ipc.ts';

/**
 * The name of a manual recording. Enter saves what is typed; Escape, Keep the name, or nothing typed leave the one it
 * has. The date and time in front of the file name are shown and never change.
 */
export function NamePrompt({
  view,
  onSave,
  onKeep,
  onDelete,
}: {
  view: NameView;
  onSave: (typed: string) => void;
  onKeep: () => void;
  /** Delete in place of a name: the main process asks the owner and decides. */
  onDelete?: () => void;
}) {
  // Made again for each recording asked (its key in main.tsx): its name, and the cursor in the field.
  const [typed, setTyped] = useState(view.title);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => field.current?.focus(), []);
  return (
    <form
      className="name-prompt"
      onSubmit={(e) => {
        e.preventDefault(); // the page may not submit (form-action 'none')
        if (typed.trim() === '') onKeep();
        else onSave(typed);
      }}
    >
      <h1 className="name-prompt-title">Name this recording</h1>
      <label className="name-prompt-field">
        <span className="name-prompt-stamp">{view.stamp}</span>
        <input
          ref={field}
          className="name-prompt-input"
          name="title"
          value={typed}
          placeholder={view.placeholder}
          maxLength={200}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            onKeep();
          }}
        />
      </label>
      {view.problem && (
        <p className="problem" role="alert">
          {view.problem}
        </p>
      )}
      <div className="name-prompt-buttons">
        <button type="submit">Save</button>
        <button type="button" onClick={onKeep}>
          Keep the name
        </button>
        {onDelete && (
          <button type="button" className="delete-recording" onClick={onDelete}>
            Delete this recording
          </button>
        )}
      </div>
    </form>
  );
}

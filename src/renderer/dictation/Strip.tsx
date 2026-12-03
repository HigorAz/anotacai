import type { DictationStrip } from '../../core/dictation/strip.ts';

/**
 * The words of a dictation while they are spoken. The phrases that are done in the text's colour, and what the
 * phrase that is being spoken says so far after them, muted: it may still change. The end of the text is what
 * shows (the newest words), two lines of it. Before the first word, and once the key is let go, it says what
 * it is doing.
 */
export function Strip({ view }: { view: DictationStrip }) {
  const nothing = view.done === '' && view.open === '';
  return (
    <div className={view.state === 'typing' ? 'strip typing' : 'strip'} role="status" aria-live="off">
      <span className="dot">●</span>
      <div className="words">
        <p>
          {nothing && <span className="hint">{view.state === 'typing' ? 'Typing...' : 'Listening...'}</span>}
          {view.done !== '' && <span className="done">{view.done}</span>}
          {view.done !== '' && view.open !== '' && ' '}
          {view.open !== '' && <span className="open">{view.open}</span>}
        </p>
      </div>
    </div>
  );
}

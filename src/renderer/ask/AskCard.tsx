import { useEffect, useState } from 'react';
import type { AskAction, AskView } from '../../core/display/ask.ts';
import { type Language, languageChoices } from '../../core/recording/language.ts';
import { Choice } from '../shared/Choice.tsx';

/** The seconds left of a question that counts down, from when the page got it. Never under zero. */
export function secondsLeft(countdownSec: number, elapsedMs: number): number {
  return Math.max(0, countdownSec - Math.floor(Math.max(0, elapsedMs) / 1000));
}

function Countdown({ seconds }: { seconds: number }) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => {
    const from = performance.now();
    const tick = () => setLeft(secondsLeft(seconds, performance.now() - from));
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [seconds]);
  return <span className="countdown">{left} s</span>;
}

/**
 * One question with its buttons. What is asked is the label; what it is about (the meeting) is the headline, as
 * on the reminder card. The page only says which button was pressed, and with Record the main language it shows
 * under the buttons: the default it was given, or the one the owner chose there. A choice is only a choice:
 * nothing starts until Record. Its list opens upwards, over the question, since the window is no taller than
 * what it shows.
 */
export function AskCard({
  view,
  onPress,
}: {
  view: AskView;
  onPress: (action: AskAction, language?: Language) => void;
}) {
  // Of this question: a new one (another id) starts from its own default.
  const [chosen, setChosen] = useState<{ id: number; language: Language }>();
  const language = chosen?.id === view.id ? chosen.language : view.language;
  const press = (action: AskAction) =>
    action === 'record' && language !== undefined ? onPress(action, language) : onPress(action);
  const row = view.buttons.filter((b) => b.look !== 'link');
  const links = view.buttons.filter((b) => b.look === 'link');
  return (
    <main className="ask" data-kind={view.kind}>
      <h1>{view.label}</h1>
      <p className="title">
        {view.title}
        {view.countdownSec !== undefined && (
          <>
            {' '}
            <Countdown key={view.id} seconds={view.countdownSec} />
          </>
        )}
      </p>
      {view.notes.map((note) => (
        <p key={note} className="note">
          {note}
        </p>
      ))}
      <div className="buttons">
        {row.map((b) => (
          <button
            key={b.action}
            type="button"
            className={b.look}
            data-ask={b.action}
            onClick={() => press(b.action)}
          >
            {b.label}
          </button>
        ))}
      </div>
      {links.map((b) => (
        <button
          key={b.action}
          type="button"
          className="link"
          data-ask={b.action}
          onClick={() => press(b.action)}
        >
          {b.label}
        </button>
      ))}
      {language !== undefined && (
        <label className="language">
          Language
          <Choice
            name="language"
            value={language}
            options={languageChoices()}
            onChange={(next) => setChosen({ id: view.id, language: next as Language })}
          />
        </label>
      )}
    </main>
  );
}

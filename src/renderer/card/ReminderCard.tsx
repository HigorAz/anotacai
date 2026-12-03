import { useState } from 'react';
import type { ReminderView } from '../../core/display/reminderDesk.ts';
import { type Language, languageChoices } from '../../core/recording/language.ts';
import type { ReminderButtonId } from '../../shared/ipc.ts';
import { Choice } from '../shared/Choice.tsx';
import { cardLines } from './model.ts';

/**
 * Join and record with the main language its recording starts with beside it: the row's default until the
 * owner chooses another. Its list opens over the row, since the card is no taller than what it shows.
 */
function JoinAndRecord({
  label,
  enabled,
  language,
  onPress,
}: {
  label: string;
  enabled: boolean;
  language: Language;
  onPress: (language: Language) => void;
}) {
  const [chosen, setChosen] = useState<Language>();
  const shown = chosen ?? language;
  return (
    <>
      <button type="button" data-button="join-and-record" disabled={!enabled} onClick={() => onPress(shown)}>
        {label}
      </button>
      <span className="short-choice" title="Main language of the recording">
        <Choice
          name="language"
          value={shown}
          options={languageChoices(true)}
          onChange={(next) => setChosen(next as Language)}
        />
      </span>
    </>
  );
}

/** The reminder card, and the full-screen alert: every meeting that is due or collides, each with its buttons. */
export function ReminderCard({
  view,
  onPress,
  onBrief,
  onNever,
}: {
  view: ReminderView;
  /** `language`: with Join and record, the main language the row shows, as the owner left it. */
  onPress: (key: string, button: ReminderButtonId, language?: Language) => void;
  /** The never-record switch of a meeting, or of its series. */
  onNever?: (eventId: string, scope: 'meeting' | 'series') => void;
  /** Opens the brief of a meeting, through the checks of the main process. */
  onBrief?: (eventId: string) => void;
}) {
  const count = view.rows.length;
  return (
    <main className={`reminder ${view.mode}`}>
      <h1>{count > 1 ? `${count} meetings` : 'Meeting'} starting</h1>
      <ul className="rows">
        {view.rows.map((row) => {
          const { time, notes } = cardLines(row);
          return (
            <li key={row.key} className="reminder-row">
              <div className="what">
                <span className="title">{row.title}</span>
                <span className="time">{time}</span>
                {notes.map((note) => (
                  <span key={note} className="note">
                    {note}
                  </span>
                ))}
                {row.brief && (
                  <button
                    type="button"
                    className="link"
                    data-brief={row.eventId}
                    onClick={() => onBrief?.(row.eventId)}
                  >
                    Brief
                  </button>
                )}
              </div>
              <div className="buttons">
                {row.buttons.map((b) =>
                  b.id === 'join-and-record' && row.language !== undefined ? (
                    <JoinAndRecord
                      key={b.id}
                      label={b.label}
                      enabled={b.enabled}
                      language={row.language}
                      onPress={(language) => onPress(row.key, b.id, language)}
                    />
                  ) : (
                    <button
                      key={b.id}
                      type="button"
                      data-button={b.id}
                      disabled={!b.enabled}
                      onClick={() => onPress(row.key, b.id)}
                    >
                      {b.label}
                    </button>
                  ),
                )}
              </div>
              {row.switches && (
                <div className="switches">
                  {row.switches.map((scope) => (
                    <button
                      key={scope}
                      type="button"
                      className="link"
                      data-never={scope}
                      onClick={() => onNever?.(row.eventId, scope)}
                    >
                      {scope === 'series' ? 'Never record this series' : 'Never record this meeting'}
                    </button>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </main>
  );
}

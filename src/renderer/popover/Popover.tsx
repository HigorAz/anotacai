import { useState } from 'react';
import type { AnnounceLanguage } from '../../core/recording/announce.ts';
import { type Language, languageChoices } from '../../core/recording/language.ts';
import { dropNote } from '../../shared/drop.ts';
import { Choice } from '../shared/Choice.tsx';
import type { PopoverModel, PopoverRow, RecordingAction } from './model.ts';

type Actions = {
  onJoin: (eventId: string) => void;
  /** `language`: the one shown beside that Rec, as the owner left it. */
  onRecord: (eventId?: string, language?: Language) => void;
  onSettings: () => void;
  onSummary: (meetingId: string, answer: 'yes' | 'no') => void;
  onLive: () => void;
  /** Stop, and Pause or Resume, of the recording that runs. What they do is decided in the main process. */
  onStop: () => void;
  /** Pause or Resume, whichever the button was when it was pressed. */
  onPause: (action: 'pause' | 'resume') => void;
  /** Copy a recording notice: the main process puts the fixed text of that language on the clipboard. */
  onAnnounce?: (language: AnnounceLanguage) => void;
  /** The never-record switch of a meeting, or of its series. */
  onNever: (eventId: string, scope: 'meeting' | 'series') => void;
  /** Rename of a recent manual recording. */
  onRename?: (meetingId: string) => void;
  /** Delete of a recent recording: the main process asks the owner and decides. */
  onDelete?: (meetingId: string) => void;
};

/** The main language beside a Rec: short, since a row has little room; the list says which is which. */
function LanguageChoice({ value, onChange }: { value: Language; onChange: (language: Language) => void }) {
  return (
    <span className="short-choice" title="Main language of the recording">
      <Choice
        name="language"
        value={value}
        options={languageChoices(true)}
        onChange={(next) => onChange(next as Language)}
      />
    </span>
  );
}

function Row({
  row,
  primary,
  onJoin,
  onRecord,
  onNever,
  language,
  onLanguage,
}: {
  row: PopoverRow;
  primary?: boolean;
  /** What the owner chose beside its Rec, if anything: it wins over the row's default. */
  language?: Language;
  onLanguage?: (language: Language) => void;
} & Pick<Actions, 'onJoin' | 'onRecord' | 'onNever'>) {
  const shown = language ?? row.language;
  return (
    <li className={row.running ? 'row running' : 'row'}>
      <span className="time">{row.time}</span>
      <span className="title">{row.title}</span>
      {row.running && (
        <span className="mark" role="img" aria-label="now" title="Now">
          ●
        </span>
      )}
      {row.overlap && (
        <span
          className="mark warn"
          role="img"
          aria-label="overlaps another meeting"
          title="Overlaps another meeting"
        >
          ⚠
        </span>
      )}
      <span className="buttons">
        {row.join && (
          // The window's one filled button (Popover picks the row).
          <button type="button" className={primary ? 'go' : undefined} onClick={() => onJoin(row.id)}>
            Join
          </button>
        )}
        {row.rec && shown !== undefined && onLanguage && (
          <LanguageChoice value={shown} onChange={onLanguage} />
        )}
        {row.rec && (
          <button type="button" className="rec" onClick={() => onRecord(row.id, shown)}>
            Rec
          </button>
        )}
      </span>
      {row.never && (
        <span className="switches">
          <button type="button" className="link" onClick={() => onNever(row.id, 'meeting')}>
            Never record this meeting
          </button>
          {row.series && (
            <button type="button" className="link" onClick={() => onNever(row.id, 'series')}>
              Never record this series
            </button>
          )}
        </span>
      )}
    </li>
  );
}

const RECORDING_LABELS: Record<RecordingAction, string> = { pause: 'Pause', resume: 'Resume', stop: 'Stop' };

/** The buttons of the recording bar. Pause and Resume say which of the two was pressed. */
export function RecordingButtons({
  actions,
  onStop,
  onPause,
}: {
  actions: RecordingAction[];
  onStop: () => void;
  onPause: (action: 'pause' | 'resume') => void;
}) {
  return (
    <span className="buttons">
      {actions.map((action) => (
        <button
          key={action}
          type="button"
          data-recording={action}
          onClick={action === 'stop' ? onStop : () => onPause(action)}
        >
          {RECORDING_LABELS[action]}
        </button>
      ))}
    </span>
  );
}

/** Today, tomorrow folded, and what can be done from here. */
export function Popover({
  model,
  onJoin,
  onRecord,
  onSettings,
  onSummary,
  onLive,
  onStop,
  onPause,
  onAnnounce,
  onNever,
  onRename,
  onDelete,
}: { model: PopoverModel } & Actions) {
  const [open, setOpen] = useState(false);
  const [dropped, setDropped] = useState<string | undefined>();
  // The languages the owner chose beside a Rec, by meeting id ('' for Start recording now), until one is pressed.
  const [chosen, setChosen] = useState<Record<string, Language>>({});
  const choose = (id: string) => (language: Language) => setChosen((c) => ({ ...c, [id]: language }));
  const record = (id?: string, language?: Language) => {
    setChosen({});
    onRecord(id, language);
  };
  const adhoc = chosen[''] ?? model.recordNow?.language;
  // One filled button at most: Join of the first meeting that is on and can be joined. Two meetings can be on
  // at once; the second one's Join stays quiet.
  const primary = model.today.find((row) => row.running && row.join)?.id;
  return (
    // An audio file dropped here: the preload sends its path to be imported (shared/drop.ts), the page never goes
    // to it, and several files are told to use the menu.
    <main
      className="popover"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        setDropped(dropNote(e.dataTransfer.files.length));
      }}
    >
      {dropped && (
        <p className="notice" role="status">
          {dropped}
        </p>
      )}
      {model.recording && (
        // The red and its dot are drawn by the style sheet (.recording-bar.recording), not typed.
        <div className={`recording-bar ${model.recording.state}`} role="status">
          <span className="lines">
            <span className="what">{model.recording.text}</span>
            {model.recording.since && <span className="time">{model.recording.since}</span>}
            {model.announce && (
              <span className="announce">
                {model.announce.map((entry) => (
                  <button
                    key={entry.language}
                    type="button"
                    data-announce={entry.language}
                    onClick={() => onAnnounce?.(entry.language)}
                  >
                    {entry.label}
                  </button>
                ))}
              </span>
            )}
          </span>
          <RecordingButtons actions={model.recording.actions} onStop={onStop} onPause={onPause} />
        </div>
      )}
      {model.summaries.length > 0 && (
        <ul className="rows summaries">
          {model.summaries.map((line) => (
            <li key={line.id} className="row summary">
              <span className="title">{line.text}</span>
              {line.ask && (
                <span className="buttons">
                  <button type="button" onClick={() => onSummary(line.id, 'yes')}>
                    {line.ask === 'yes' ? 'Yes' : line.ask === 'summarize' ? 'Summarize' : 'Try again'}
                  </button>
                  <button type="button" onClick={() => onSummary(line.id, 'no')}>
                    Not this one
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <header className="heading">
        <h1>Today</h1>
        {model.free && <span className="free chip">{model.free}</span>}
      </header>
      {model.stale && (
        <p className="stale" role="status">
          {model.stale}
        </p>
      )}
      {model.notice && <p className="notice">{model.notice}</p>}
      <ul className="rows">
        {model.today.map((row) => (
          <Row
            key={row.id}
            row={row}
            primary={row.id === primary}
            onJoin={onJoin}
            onRecord={record}
            onNever={onNever}
            {...(chosen[row.id] !== undefined && { language: chosen[row.id] })}
            onLanguage={choose(row.id)}
          />
        ))}
      </ul>
      {model.tomorrow.length > 0 && (
        <section className="tomorrow">
          <button type="button" className="fold" aria-expanded={open} onClick={() => setOpen(!open)}>
            <span>
              Tomorrow <span className="chip">{model.tomorrow.length}</span>
            </span>
            <span aria-hidden="true">{open ? '▾' : '▸'}</span>
          </button>
          {open && (
            <ul className="rows">
              {model.tomorrow.map((row) => (
                <Row
                  key={row.id}
                  row={{ ...row, rec: false }}
                  onJoin={onJoin}
                  onRecord={onRecord}
                  onNever={onNever}
                />
              ))}
            </ul>
          )}
        </section>
      )}
      {model.recent.length > 0 && (
        <section className="recent">
          <h2 className="recent-heading">Recent recordings</h2>
          <ul className="rows">
            {model.recent.map((r) => (
              <li key={r.id} className="row">
                <span className="time">{r.stamp}</span>
                <span className="title">{r.title}</span>
                {r.deleting === undefined ? (
                  <span className="buttons">
                    <button type="button" onClick={() => onRename?.(r.id)}>
                      Rename
                    </button>
                    {onDelete && r.deletable && (
                      <button
                        type="button"
                        aria-label={`Delete the recording ${r.stamp}`}
                        onClick={() => onDelete(r.id)}
                      >
                        Delete
                      </button>
                    )}
                  </span>
                ) : (
                  <span className="deleting" role="status">
                    {r.deleting}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {/* Outside the list, so that it stays when the list becomes empty. */}
      {model.deleteNotice && (
        <p className="notice delete-notice" role="alert">
          {model.deleteNotice}
        </p>
      )}
      <footer className="footer">
        {model.live && (
          <button type="button" className="line" onClick={onLive}>
            {model.live}
          </button>
        )}
        <div className="bar">
          {model.recordNow && adhoc !== undefined && <LanguageChoice value={adhoc} onChange={choose('')} />}
          {model.recordNow && (
            // The red dot is drawn by the style sheet (button.rec), not typed.
            <button type="button" className="rec" onClick={() => record(undefined, adhoc)}>
              <span>{model.recordNow.label}</span>
              <kbd>{model.recordNow.hotkey}</kbd>
            </button>
          )}
          <button type="button" onClick={onSettings}>
            Settings
          </button>
        </div>
      </footer>
    </main>
  );
}

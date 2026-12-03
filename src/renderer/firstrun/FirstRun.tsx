import type { AccountId } from '../../core/calendar/accounts.ts';
import { BrandMark } from '../shared/BrandMark.tsx';
import type { FirstRunModel, StepLine } from './model.ts';

type Props = {
  model: FirstRunModel;
  onModel: (action: 'download' | 'pause') => void;
  onCalendar: () => void;
  onConnect?: (account: AccountId) => void;
  onMicrophone: () => void;
  onFolder: () => void;
  onClose: () => void;
};

type Mark = 'done' | 'current' | 'waiting';

/** The number of a step, or a tick once it is done. A picture of the state: the text beside it says the same. */
function StepMark({ n, mark }: { n: number; mark: Mark }) {
  return (
    <span className={`mark ${mark}`} aria-hidden="true">
      {mark === 'done' ? '✓' : n}
    </span>
  );
}

function Step({
  n,
  mark,
  filled,
  title,
  line,
  onClick,
  onMore,
}: {
  n: number;
  mark: Mark;
  filled: boolean;
  title: string;
  line: StepLine;
  onClick: () => void;
  onMore?: ((account: AccountId) => void) | undefined;
}) {
  return (
    <section className="step">
      <StepMark n={n} mark={mark} />
      <div className="step-body">
        <h2>{title}</h2>
        <p>{line.text}</p>
        {line.button && (
          <button type="button" className={filled ? 'go' : undefined} onClick={onClick}>
            {line.button}
          </button>
        )}
        {line.more?.map((more, i) => (
          <button
            type="button"
            key={more.account}
            // The one filled button of the window, when the step has no button of its own.
            className={filled && line.button === undefined && i === 0 ? 'go' : undefined}
            onClick={() => onMore?.(more.account)}
          >
            {more.label}
          </button>
        ))}
      </div>
    </section>
  );
}

/** The first-run window. Every button is a click the main process acts on; the page asks for nothing itself. */
export function FirstRun({ model, onModel, onCalendar, onConnect, onMicrophone, onFolder, onClose }: Props) {
  const { model: speech } = model;
  // The steps in their order. The mark shows the first one that is not done. The window's filled button is the
  // first thing the owner can do here: the button of the first step that is not done and has one (a step that
  // waits for something outside this window, like a microphone turned off in the system, has none), or Done.
  const done = [true, model.calendar.done === true, model.microphone.done === true, speech.done === true];
  // Pausing a download is never the next thing to do.
  const acts = [
    false,
    model.calendar.button !== undefined || (model.calendar.more?.length ?? 0) > 0,
    model.microphone.button !== undefined,
    speech.button !== undefined && speech.button.action !== 'pause',
  ];
  const current = done.indexOf(false);
  const next = done.findIndex((d, i) => !d && acts[i]);
  const markOf = (i: number): Mark => (done[i] ? 'done' : i === current ? 'current' : 'waiting');
  return (
    <div className="firstrun">
      <header className="hero">
        <BrandMark size={56} />
        <div>
          <h1>Welcome to Anotaçaí</h1>
          <p>{model.intro}</p>
        </div>
      </header>
      <section className="step">
        <StepMark n={1} mark={markOf(0)} />
        <div className="step-body">
          <h2>Meeting notes</h2>
          <p>
            Notes go to <span className="folder">{model.folder}</span>
          </p>
          <button type="button" onClick={onFolder}>
            Change
          </button>
        </div>
      </section>
      <Step
        n={2}
        mark={markOf(1)}
        filled={next === 1}
        title="Calendar"
        line={model.calendar}
        onClick={onCalendar}
        onMore={onConnect}
      />
      <Step
        n={3}
        mark={markOf(2)}
        filled={next === 2}
        title="Microphone"
        line={model.microphone}
        onClick={onMicrophone}
      />
      <section className="step">
        <StepMark n={4} mark={markOf(3)} />
        <div className="step-body">
          <h2>Speech model</h2>
          {speech.failed ? (
            <p className="problem" role="alert">
              {speech.text}
            </p>
          ) : (
            <p>{speech.text}</p>
          )}
          {speech.progress && (
            <progress value={speech.progress.value} max={speech.progress.max} aria-label="Model download" />
          )}
          {speech.button && (
            <button
              type="button"
              className={next === 3 ? 'go' : undefined}
              onClick={() => onModel(speech.button?.action ?? 'download')}
            >
              {speech.button.label}
            </button>
          )}
          {model.recordNow && <p className="note">{model.recordNow}</p>}
        </div>
      </section>
      <div className="actions">
        <button type="button" className={next === -1 ? 'go' : undefined} onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
}

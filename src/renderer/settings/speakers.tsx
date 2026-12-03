import { useState } from 'react';
import type { ModelStep } from '../../core/firstRun/modelSetup.ts';
import type { SpeakerMeetingView } from '../../core/transcript/speakerFlow.ts';
import type { SpeakersView } from '../../shared/ipc.ts';

// The Speakers page of the settings: a name for each voice of the latest meetings, picked from the invite list or
// typed, and voice memory (off by default) with its delete-all button. No print ever comes to this page.

/** A voice memory file that cannot be read now (the keychain refused or is locked, or the file is damaged). */
export const UNREADABLE =
  'The stored voices could not be read now. They are kept, and Anotaçaí tries again when it needs them; Delete all voice prints removes them.';

/** A voice that could not be stored: the system has no encryption now, or it failed (a keychain prompt refused). */
export const CANNOT_STORE =
  'Voices cannot be stored on this computer now: the system could not encrypt them. The names you give are written in the meetings, but their voices are not remembered.';

type Props = {
  view: SpeakersView | undefined;
  onName: (sessionId: string, label: string, name: string) => void;
  onVoiceMemory: (on: boolean) => void;
  onCallWindowNames: (on: boolean) => void;
  onCallWindowOpensPeople: (on: boolean) => void;
  onForget: () => void;
  onDownload: () => void;
  onPause: () => void;
};

/** The speaker models while they are missing: a click downloads them, with pause and resume. */
function Models({
  step,
  onDownload,
  onPause,
}: {
  step: ModelStep;
  onDownload: () => void;
  onPause: () => void;
}) {
  if (step.state === 'ready') return null;
  return (
    <div className="models">
      <p>Telling the voices apart needs the speaker models (37 MB).</p>
      {step.state === 'downloading' && <progress max={step.total} value={step.done} />}
      {step.state === 'failed' && <p className="problem">{step.sentence}</p>}
      {step.state === 'downloading' ? (
        <button type="button" onClick={onPause}>
          Pause
        </button>
      ) : (
        <button type="button" onClick={onDownload}>
          {step.state === 'paused'
            ? 'Resume'
            : step.state === 'failed'
              ? 'Try again'
              : 'Download speaker models'}
        </button>
      )}
    </div>
  );
}

/** The date and time as the meeting was written, whatever the zone of this computer. */
const when = (start: string): string => `${start.slice(0, 10)} ${start.slice(11, 16)}`;

function Meeting({ meeting, onName }: { meeting: SpeakerMeetingView; onName: Props['onName'] }) {
  const list = `invitees-${meeting.sessionId}`;
  return (
    <div className="meeting">
      <div className="card">
        <h3>{meeting.title}</h3>
        <p>{when(meeting.start)}</p>
        <datalist id={list}>
          {meeting.invitees.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        {meeting.labels.map((l) => (
          <Label key={l.label} meeting={meeting.sessionId} list={list} label={l} onName={onName} />
        ))}
      </div>
    </div>
  );
}

function Label(props: {
  meeting: string;
  list: string;
  label: SpeakerMeetingView['labels'][number];
  onName: Props['onName'];
}) {
  const { meeting, list, label, onName } = props;
  const [value, setValue] = useState(label.name ?? label.suggestion ?? '');
  return (
    <form
      className="speaker"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim() !== '') onName(meeting, label.label, value);
      }}
    >
      <label>
        {label.shown}
        <input
          name={`speaker-${meeting}-${label.label}`}
          list={list}
          value={value}
          maxLength={200}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      {label.suggestion && <span className="hint">Sounds like {label.suggestion}</span>}
      {label.byVoice && (
        <span className="hint">Recognised by voice. Save to confirm, or type another name.</span>
      )}
      {label.byInvite && (
        <span className="hint">
          From the invite: the only other person. Save to confirm, or type another name.
        </span>
      )}
      {label.byWindow && (
        <span className="hint">
          From the call window: who Teams showed as speaking. Save to confirm, or type another name.
        </span>
      )}
      <button type="submit">Save</button>
    </form>
  );
}

export function SpeakersPage({
  view,
  onName,
  onVoiceMemory,
  onCallWindowNames,
  onCallWindowOpensPeople,
  onForget,
  onDownload,
  onPause,
}: Props) {
  const [confirming, setConfirming] = useState(false);
  if (!view) return null;
  return (
    <section>
      <h2>Speakers</h2>
      <div className="card">
        <p>
          After a meeting, the voices on the other side are told apart as Speaker 1, Speaker 2 and so on. Give
          each one a name; the meeting file shows it.
        </p>
        {view.problem && (
          <p className="problem" role="alert">
            {view.problem}
          </p>
        )}
        {view.models && <Models step={view.models} onDownload={onDownload} onPause={onPause} />}
        {view.meetings.length === 0 && <p>No meeting has voices to name yet.</p>}
      </div>
      {view.meetings.map((m) => (
        <Meeting key={m.sessionId} meeting={m} onName={onName} />
      ))}
      {view.callWindowNames !== undefined && (
        <div className="card">
          <h3>Names from the call window</h3>
          <label className="switch">
            <input
              type="checkbox"
              name="callWindowNames"
              checked={view.callWindowNames}
              onChange={(e) => onCallWindowNames(e.target.checked)}
            />
            In a Microsoft Teams call, read who Teams shows as speaking, to put names on the voices
          </label>
          <label className="switch">
            <input
              type="checkbox"
              name="callWindowOpensPeople"
              checked={view.callWindowNames && view.callWindowOpensPeople === true}
              disabled={!view.callWindowNames}
              onChange={(e) => onCallWindowOpensPeople(e.target.checked)}
            />
            Open People in the call for two minutes by itself
          </label>
          <p>
            It works while People is open in the call, or live captions are on: Anotaçaí reads the names of
            the participants and who is marked as speaking, and with captions the name of who spoke. With
            "Open People in the call for two minutes by itself" on, Anotaçaí presses the People button of the
            call half a minute into a call that is recorded, and presses it again two minutes later to close
            the panel, so you need not; who speaks in those two minutes can get a name. Close the panel
            yourself, or open Chat in its place, and it stays closed for that call. It presses nothing else in
            Teams. With it off, it reads only what you opened. The words of a caption are never taken out of
            Teams or kept. The names and when each was speaking are kept with the recording, on this computer.
            It needs Accessibility for Anotaçaí (System Settings, Privacy and Security), and switches on the
            screen reader mode of Teams until Teams is quit.
          </p>
        </div>
      )}
      <div className="card">
        <h3>Voice memory</h3>
        <label className="switch">
          <input
            type="checkbox"
            name="voiceMemory"
            checked={view.voiceMemory}
            onChange={(e) => onVoiceMemory(e.target.checked)}
          />
          Remember the voices I name, on this computer only, to suggest their names in later meetings
        </label>
        {!view.voiceMemory && view.remembered > 0 && (
          <p>
            {view.remembered === 1
              ? '1 voice print is still kept on this computer.'
              : `${view.remembered} voice prints are still kept on this computer.`}
          </p>
        )}
        {view.voiceMemory && (
          <p>
            {view.remembered === 1 ? '1 voice is remembered.' : `${view.remembered} voices are remembered.`}
          </p>
        )}
        {view.unreadable && <p>{UNREADABLE}</p>}
        {view.voiceMemory && view.cannotStore && <p>{CANNOT_STORE}</p>}
        {confirming ? (
          <p>
            <button
              type="button"
              onClick={() => {
                setConfirming(false);
                onForget();
              }}
            >
              Delete them now
            </button>{' '}
            <button type="button" onClick={() => setConfirming(false)}>
              Keep them
            </button>
          </p>
        ) : (
          <button type="button" onClick={() => setConfirming(true)}>
            Delete all voice prints
          </button>
        )}
      </div>
    </section>
  );
}

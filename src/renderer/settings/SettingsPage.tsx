import { type ReactNode, useState } from 'react';
import type { CalendarView } from '../../core/calendar/view.ts';
import type { DictationView, PasteResult } from '../../core/dictation/setup.ts';
import { pillOn } from '../../core/display/pill.ts';
import type { ModelStep } from '../../core/firstRun/modelSetup.ts';
import { hotkeyLabel } from '../../core/hotkeys.ts';
import type {
  AppInfo,
  ClaudeView,
  ConnectView,
  FolderView,
  HeldView,
  MicrophoneList,
  SettingsPatch,
} from '../../shared/ipc.ts';
import { BrandMark } from '../shared/BrandMark.tsx';
import { Choice } from '../shared/Choice.tsx';
import { Accounts, type AccountsActions } from './Accounts.tsx';
import { type ConnectActions, ConnectPanel } from './ConnectPanel.tsx';
import {
  ACCESS_TEXT,
  afterFeedSave,
  briefLeadChoices,
  DEFAULT_DAILY_FOLDER,
  dailyFolderPatch,
  FILTERS,
  feedProblemText,
  filterPatch,
  HOTKEYS,
  type HotkeyProblem,
  hotkeyPress,
  leadChoices,
  PAGES,
  PASTE_TEXT,
  type PageId,
  providerLines,
  type Settings,
} from './model.ts';
import { RecordingPage, type RecordingPageActions, RulesPage, VocabularyPage } from './RecordingPages.tsx';

export type SettingsActions = Omit<AccountsActions, 'set'> & {
  set: (patch: SettingsPatch) => void;
  /** While a hotkey field listens, the global hotkeys are let go, so that their own keys can be pressed. */
  listenHotkeys?: (on: boolean) => void;
  /** Answers with why it was not saved, if it was not. */
  saveFeed: (change: { id?: string; name?: string; address?: string }) => Promise<{ problems: string[] }>;
  removeFeed: (id: string) => void;
  allow: () => void;
  refresh: () => void;
  claude: {
    /** The key goes to the main process and is never shown again. */
    saveKey: (key: string) => Promise<ClaudeView>;
    removeKey: () => void;
    findCli: () => void;
    chooseCli: () => void;
  };
  connect?: ConnectActions;
  preview: RecordingPageActions['preview'];
  list: RecordingPageActions['list'];
  addTerms?: RecordingPageActions['addTerms'];
  decideHeld?: RecordingPageActions['decideHeld'];
  lookMicrophones?: RecordingPageActions['lookMicrophones'];
  turbo?: RecordingPageActions['turbo'];
  dictation?: { allow: () => void; testPaste: () => void };
};

type Props = {
  page: PageId;
  settings: Settings;
  /** Of the file the settings came from: a list is saved with it. */
  revision?: string;
  calendar: CalendarView;
  info: AppInfo | undefined;
  folders: FolderView | undefined;
  claude: ClaudeView | undefined;
  /** How to connect Claude to the Anotaçaí server. */
  connect?: ConnectView;
  /** What the last change came to, when it was refused. */
  problems: string[];
  /** What the Vocabulary page says of the last terms added: how many went in, and what did not. */
  vocabNote?: string[];
  /** As the main process knows them. */
  hotkeyProblems: HotkeyProblem[];
  onPage: (page: PageId) => void;
  actions: SettingsActions;
  /** The Speakers page, which has its own channels (speakers.tsx). */
  speakers?: ReactNode;
  /** Recordings held by a never-record rule, for the Recording page. */
  held?: HeldView[];
  /** The download of the second speech model, for the Recording page. */
  turbo?: ModelStep;
  /** The names of the microphones that are connected, for the Recording page; undefined until they are known. */
  microphones?: MicrophoneList | undefined;
  /** Accessibility, for the Dictation page; and the last test paste, or one that waits. */
  dictation?: DictationView;
  pasteTest?: PasteResult | 'waiting';
};

/**
 * The pill, which stands in for the text beside the tray icon that only macOS has, and on Windows whether the
 * microphone detection can read the registry.
 */
function WindowsParts({ settings, actions, info }: Pick<Props, 'settings' | 'actions' | 'info'>) {
  if (!info) return null;
  const mic = info.platform === 'win32' ? info.micWatch : undefined;
  return (
    <>
      <label className="switch">
        <input
          type="checkbox"
          name="pill"
          checked={pillOn(settings, info.platform)}
          onChange={(e) => actions.set({ pill: e.target.checked })}
        />
        Show the next meeting in a small window that stays on top
      </label>
      {mic === 'on' && <p>Anotaçaí offers to record when another app starts using the microphone.</p>}
      {mic === 'off' && (
        <p className="problem" role="status">
          Anotaçaí cannot read which apps use the microphone, so it does not offer to record calls by itself.
          Reminders and starting a recording by hand work as before.
        </p>
      )}
    </>
  );
}

function Calendars({ settings, calendar, actions }: Pick<Props, 'settings' | 'calendar' | 'actions'>) {
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [feedProblem, setFeedProblem] = useState<string>();
  const saved = (r: { problems: string[] }) =>
    setFeedProblem(r.problems.length > 0 ? feedProblemText(r.problems) : undefined);
  return (
    <section>
      <h2>Calendars</h2>
      <div className="card">
        <ul className="providers">
          {providerLines(calendar).map((p) => (
            <li key={p.id}>
              <strong>{p.name}</strong> <span className="state">{p.state}</span>
            </li>
          ))}
        </ul>
        <div className="actions">
          {calendar.actions.allow && (
            <button type="button" onClick={actions.allow}>
              Allow calendar...
            </button>
          )}
          <button type="button" onClick={actions.refresh}>
            Refresh now
          </button>
        </div>
      </div>
      <Accounts settings={settings} calendar={calendar} actions={actions} />
      <div className="card">
        <h3>Calendar links</h3>
        <ul className="feeds">
          {settings.calendars.feeds.map((feed) => (
            <li key={feed.id}>
              <input
                name={`feed-${feed.id}`}
                aria-label="Name"
                defaultValue={feed.name}
                onBlur={(e) => {
                  if (e.target.value !== feed.name)
                    void actions.saveFeed({ id: feed.id, name: e.target.value }).then(saved);
                }}
              />
              <button type="button" onClick={() => actions.removeFeed(feed.id)}>
                Remove
              </button>
            </li>
          ))}
        </ul>
        <fieldset>
          <legend>Add a calendar link</legend>
          {feedProblem && (
            <p className="problem" role="alert">
              {feedProblem}
            </p>
          )}
          <input name="feedName" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
          <input
            name="feedAddress"
            type="password"
            placeholder="Address (https://...)"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
          <button
            type="button"
            onClick={() =>
              void actions.saveFeed({ name, address }).then((result) => {
                const next = afterFeedSave({ name, address }, result);
                setName(next.form.name);
                setAddress(next.form.address);
                setFeedProblem(next.problem);
              })
            }
          >
            Add
          </button>
        </fieldset>
        <label className="switch">
          <input
            type="checkbox"
            name="teamsDesktop"
            checked={settings.teamsDesktop}
            onChange={(e) => actions.set({ teamsDesktop: e.target.checked })}
          />
          Open Teams meetings in the Teams app
        </label>
      </div>
    </section>
  );
}

function Filters({ settings, actions }: Pick<Props, 'settings' | 'actions'>) {
  return (
    <section>
      <h2>Filters</h2>
      <div className="card">
        <p>They apply to the menu bar, the popover and the reminders alike.</p>
        {FILTERS.map((f) => (
          <label key={f.key} className="switch">
            <input
              type="checkbox"
              name={f.key}
              checked={settings.filters[f.key]}
              onChange={(e) => actions.set(filterPatch(f.key, e.target.checked))}
            />
            {f.label}
          </label>
        ))}
      </div>
    </section>
  );
}

function Reminders({ settings, actions, info }: Pick<Props, 'settings' | 'actions' | 'info'>) {
  return (
    <section>
      <h2>Reminders</h2>
      <div className="card">
        <WindowsParts settings={settings} actions={actions} info={info} />
        <label>
          Remind me
          <Choice
            name="reminderLeadSec"
            value={String(settings.reminderLeadSec)}
            options={leadChoices(settings.reminderLeadSec).map((c) => ({
              value: String(c.sec),
              label: c.label,
            }))}
            onChange={(v) => actions.set({ reminderLeadSec: Number(v) })}
          />
        </label>
      </div>
    </section>
  );
}

function Notes({ settings, actions, folders }: Pick<Props, 'settings' | 'actions' | 'folders'>) {
  const [problem, setProblem] = useState<string>();
  return (
    <section>
      <h2>Notes</h2>
      <p>Both are written on this computer only, from the meeting notes that are there.</p>
      <div className="card">
        <h3>Brief before a meeting</h3>
        <label className="switch">
          <input
            type="checkbox"
            name="briefs"
            checked={settings.briefs}
            onChange={(e) => actions.set({ briefs: e.target.checked })}
          />
          Write a brief before each meeting, in the briefs folder of the meeting notes
        </label>
        <label>
          Write it
          <Choice
            name="briefLeadMin"
            value={String(settings.briefLeadMin)}
            options={briefLeadChoices(settings.briefLeadMin).map((c) => ({
              value: String(c.min),
              label: c.label,
            }))}
            onChange={(v) => actions.set({ briefLeadMin: Number(v) })}
          />
        </label>
      </div>
      <div className="card">
        <h3>Daily digest</h3>
        <label className="switch">
          <input
            type="checkbox"
            name="digest"
            checked={settings.digest}
            onChange={(e) => actions.set({ digest: e.target.checked })}
          />
          List the day's meetings and action items in the daily note
        </label>
        <label>
          Daily notes folder
          <input
            key={settings.dailyFolder ?? ''}
            name="dailyFolder"
            defaultValue={settings.dailyFolder ?? ''}
            onBlur={(e) => {
              const result = dailyFolderPatch(e.target.value);
              setProblem(result.problem);
              if (result.patch) actions.set(result.patch);
            }}
          />
          {problem && <span className="problem">{problem}</span>}
        </label>
        {settings.dailyFolder == null ? (
          <p>
            The default folder is used: <code>{folders?.dailyDefault}</code>
          </p>
        ) : (
          <button type="button" onClick={() => actions.set(DEFAULT_DAILY_FOLDER)}>
            Use the default folder
          </button>
        )}
      </div>
    </section>
  );
}

function Claude({
  settings,
  actions,
  claude,
  connect,
}: Pick<Props, 'settings' | 'actions' | 'claude' | 'connect'>) {
  const [key, setKey] = useState('');
  const [problem, setProblem] = useState<string>();
  const [model, setModel] = useState(settings.summaryModel);
  const shown = problem ?? claude?.problem;
  return (
    <section>
      <h2>Claude</h2>
      <div className="card">
        <p>
          Claude writes the Summary and Action items of a meeting. Only the text of a meeting you allow is
          sent to Claude. Audio never leaves this computer.
        </p>
        <label className="switch">
          <input
            type="checkbox"
            name="summaries"
            checked={settings.summaries === 'ask'}
            onChange={(e) => actions.set({ summaries: e.target.checked ? 'ask' : 'off' })}
          />
          Summaries by Claude
        </label>
        <p>
          {settings.summaries === 'ask'
            ? 'Each meeting is asked first. A rule that allows summaries runs without asking, and one that blocks them still blocks.'
            : 'Off: nothing is sent to Claude and nothing is asked, whatever the rules say. A recent meeting is summarized only when you click its Summarize in the menu.'}
        </p>
        <fieldset>
          <legend>How Claude is reached</legend>
          <label className="switch">
            <input
              type="radio"
              name="summaryBackend"
              value="cli"
              checked={settings.summaryBackend === 'cli'}
              onChange={() => actions.set({ summaryBackend: 'cli' })}
            />
            Claude Code on this computer
          </label>
          <label className="switch">
            <input
              type="radio"
              name="summaryBackend"
              value="api"
              checked={settings.summaryBackend === 'api'}
              onChange={() => actions.set({ summaryBackend: 'api' })}
            />
            The Claude API, with a key
          </label>
        </fieldset>
      </div>
      <div className="card">
        <h3>Claude Code</h3>
        {claude?.cliPath ? (
          <p>
            Found at <code>{claude.cliPath}</code>
          </p>
        ) : (
          <p>Claude Code was not found.</p>
        )}
        <button type="button" onClick={actions.claude.findCli}>
          Look for it again
        </button>
        <button type="button" onClick={actions.claude.chooseCli}>
          Choose...
        </button>
      </div>
      <div className="card">
        <h3>API key</h3>
        <p>{claude?.keySet ? 'An API key is set.' : 'No API key is set.'}</p>
        {shown && (
          <p className="problem" role="alert">
            {shown}
          </p>
        )}
        <input
          name="apiKey"
          type="password"
          autoComplete="off"
          placeholder="Paste a key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
        <button
          type="button"
          onClick={() =>
            void actions.claude.saveKey(key).then((r) => {
              setKey('');
              setProblem(r.problem);
            })
          }
        >
          Save the key
        </button>
        {claude?.keySet && (
          <button type="button" onClick={actions.claude.removeKey}>
            Remove the key
          </button>
        )}
        <label>
          Model
          <input
            name="summaryModel"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            onBlur={() => {
              if (model.trim() !== settings.summaryModel) actions.set({ summaryModel: model.trim() });
            }}
          />
        </label>
      </div>
      <ConnectPanel view={connect} actions={actions.connect} />
    </section>
  );
}

function Hotkey({
  setting,
  label,
  settings,
  saved,
  set,
  listen,
  platform,
}: {
  setting: (typeof HOTKEYS)[number]['setting'];
  label: string;
  settings: Settings;
  saved: string | undefined;
  set: SettingsActions['set'];
  listen: ((on: boolean) => void) | undefined;
  platform: string;
}) {
  // What was pressed and refused, else what the main process says of the saved keys.
  const [refused, setProblem] = useState<string>();
  const [listening, setListening] = useState(false);
  const problem = refused ?? saved;
  return (
    <label>
      {label}
      <input
        name={setting}
        readOnly
        value={listening ? 'Press the keys…' : settings[setting]}
        placeholder="Off"
        onFocus={() => {
          setListening(true);
          listen?.(true);
        }}
        onBlur={() => {
          setListening(false);
          listen?.(false);
        }}
        onKeyDown={(e) => {
          const result = hotkeyPress(settings, setting, e, platform);
          if (result.kind === 'pass') return;
          e.preventDefault();
          if (result.kind === 'wait') return;
          if (result.kind === 'problem') return setProblem(result.problem);
          setProblem(undefined);
          if (result.kind === 'save') set(result.patch);
          e.currentTarget.blur();
        }}
      />
      {problem && <span className="problem">{problem}</span>}
    </label>
  );
}

function Hotkeys({
  settings,
  actions,
  hotkeyProblems,
  info,
}: Pick<Props, 'settings' | 'actions' | 'hotkeyProblems' | 'info'>) {
  return (
    <section>
      <h2>Hotkeys</h2>
      <div className="card">
        <p>
          Click a hotkey, then press its keys, for example Control+Alt+J. Backspace turns it off; Escape keeps
          it as it was. Recording hotkeys work once recording is set up.
        </p>
        {HOTKEYS.map((h) => (
          <Hotkey
            key={h.setting}
            setting={h.setting}
            label={h.label}
            settings={settings}
            saved={hotkeyProblems.find((p) => p.setting === h.setting)?.problem}
            set={actions.set}
            listen={actions.listenHotkeys}
            platform={info?.platform ?? ''}
          />
        ))}
      </div>
    </section>
  );
}

function Dictation({
  dictation,
  pasteTest,
  actions,
  settings,
  info,
}: Pick<Props, 'dictation' | 'pasteTest' | 'actions' | 'settings' | 'info'>) {
  const key = hotkeyLabel(settings.hotkeyDictate, info?.platform ?? '');
  if (!dictation)
    return (
      <section>
        <h2>Dictation</h2>
      </section>
    );
  if (!dictation.supported)
    return (
      <section>
        <h2>Dictation</h2>
        <p>Dictation comes later on this system.</p>
      </section>
    );
  // Windows asks no permission; there the page says what its key script can do on this computer.
  const windows = dictation.accessibility === 'not-needed';
  const how =
    windows && dictation.hold === false
      ? `Tap ${key}, talk, and tap it again. Escape drops it. Change the key on the Hotkeys page.`
      : `Hold ${key} and talk, then let go; or tap it, talk, and tap it again. Escape drops it. Change the key on the Hotkeys page.`;
  return (
    <section>
      <h2>Dictation</h2>
      <div className="card">
        {windows ? (
          <p>
            Dictation types what you say into the app you are in, through the clipboard and Ctrl+V; what the
            clipboard held comes back. What you say stays on this computer and is not kept. Windows lets no
            other app type into a window that runs as administrator: there the text is left on the clipboard
            for you to paste. Unlike on a Mac, a password field is typed into like any other.
          </p>
        ) : (
          <p>
            Dictation types what you say into the app you are in. To type there, macOS needs to allow Anotaçaí
            Accessibility, in System Settings, Privacy and Security. Anotaçaí uses it to paste the text you
            dictate, to name a recording of a video after the window in front, and, while Names from the call
            window is on (Speakers), to read who a Teams call shows as speaking and to open and close its
            People panel. What you say stays on this computer and is not kept.
          </p>
        )}
        <p>{key ? how : 'The dictation hotkey is off. Set it on the Hotkeys page.'}</p>
        {windows && dictation.keys === false && (
          <p role="status">
            Windows PowerShell, which Anotaçaí uses to hold the key and to type, could not be run on this
            computer (an organization may restrict it). Dictation still listens on a tap, and leaves the text
            on the clipboard for you to paste.
          </p>
        )}
        {windows && dictation.keys !== false && dictation.hold === false && key && (
          <p role="status">
            Holding the key to talk is off: the key could not be held with its release, so only a tap is told.
          </p>
        )}
        <label className="switch">
          <input
            type="checkbox"
            name="dictationSound"
            checked={settings.dictationSound}
            onChange={(e) => actions.set({ dictationSound: e.target.checked })}
          />
          Play a short sound when the microphone hears
        </label>
        <label className="switch">
          <input
            type="checkbox"
            name="dictationLive"
            checked={settings.dictationLive}
            onChange={(e) => actions.set({ dictationLive: e.target.checked })}
          />
          Show the words while I speak
        </label>
        <p>
          A small strip near the lower edge of the screen shows them. The text is typed once, when you finish.
          Anotaçaí asks the system to leave the strip out of screen sharing and screenshots.
        </p>
        <p>Dictation listens with the microphone chosen on the Recording page.</p>
        {!windows && <p role="status">{ACCESS_TEXT[dictation.accessibility]}</p>}
        {!windows && dictation.accessibility !== 'allowed' && (
          <button type="button" onClick={() => actions.dictation?.allow()}>
            Allow...
          </button>
        )}
        <button
          type="button"
          disabled={pasteTest === 'waiting'}
          onClick={() => actions.dictation?.testPaste()}
        >
          Test paste
        </button>
        {pasteTest && <p role="status">{PASTE_TEXT[pasteTest]}</p>}
      </div>
    </section>
  );
}

function MeetingFiles({ folders, settings, actions }: Pick<Props, 'folders' | 'settings' | 'actions'>) {
  return (
    <section>
      <h2>Meeting files</h2>
      <div className="card">
        <p>
          Each recording ends as a Markdown file in <code>{folders?.meetings}</code>
        </p>
        <label className="switch">
          <input
            type="checkbox"
            name="liveOnStart"
            checked={settings.liveOnStart}
            onChange={(e) => actions.set({ liveOnStart: e.target.checked })}
          />
          Open the live transcript and notes when a recording starts
        </label>
        {folders?.sync !== undefined && (
          <p className="problem" role="alert">
            This folder is in {folders.sync}. Meeting files hold whole transcripts, so they are copied to{' '}
            {folders.sync} too.
          </p>
        )}
      </div>
    </section>
  );
}

function About({ info }: Pick<Props, 'info'>) {
  return (
    <section>
      <h2>About</h2>
      <div className="card">
        <p>Anotaçaí {info?.version}</p>
        <p>
          Build <code>{info?.commit}</code>
        </p>
      </div>
    </section>
  );
}

export function SettingsPage(props: Props) {
  const { page, onPage, problems } = props;
  return (
    <div className="settings">
      <nav>
        <div className="brand">
          <BrandMark size={32} />
          <div>
            <strong>Anotaçaí</strong>
            {props.info && <small>{props.info.version}</small>}
          </div>
        </div>
        {PAGES.map((p) => (
          <button
            key={p.id}
            type="button"
            aria-current={p.id === page ? 'page' : undefined}
            onClick={() => onPage(p.id)}
          >
            {p.label}
          </button>
        ))}
      </nav>
      <main>
        {problems.length > 0 && (
          <p className="problem" role="alert">
            Not saved: {problems.join(', ')}
          </p>
        )}
        {page === 'calendars' && <Calendars {...props} />}
        {page === 'filters' && <Filters {...props} />}
        {page === 'reminders' && <Reminders {...props} />}
        {page === 'rules' && <RulesPage {...props} revision={props.revision ?? ''} />}
        {page === 'recording' && <RecordingPage {...props} />}
        {page === 'vocabulary' && <VocabularyPage {...props} revision={props.revision ?? ''} />}
        {page === 'notes' && <Notes {...props} />}
        {page === 'claude' && <Claude {...props} />}
        {page === 'hotkeys' && <Hotkeys {...props} />}
        {page === 'dictation' && <Dictation {...props} />}
        {page === 'meetings' && <MeetingFiles {...props} />}
        {page === 'speakers' && props.speakers}
        {page === 'about' && <About {...props} />}
      </main>
    </div>
  );
}

import { useEffect, useState } from 'react';
import type { CalendarView } from '../../core/calendar/view.ts';
import type { DictationView, PasteResult } from '../../core/dictation/setup.ts';
import type { ModelStep } from '../../core/firstRun/modelSetup.ts';
import type { HotkeySetting } from '../../core/hotkeys.ts';
import type {
  AppInfo,
  ClaudeView,
  ConnectView,
  FolderView,
  HeldView,
  MicrophoneList,
  SettingsResult,
  SpeakersView,
} from '../../shared/ipc.ts';
import { bridgeOf, mount } from '../shared/bridge.tsx';
import { hotkeyProblemsOf, type PageId } from './model.ts';
import { addedLines, microphoneLook, orRefused, vocabSave } from './recordingModel.ts';
import { SettingsPage } from './SettingsPage.tsx';
import { SpeakersPage } from './speakers.tsx';

const bridge = bridgeOf<'settings'>();

function App() {
  const [result, setResult] = useState<SettingsResult>();
  const [calendar, setCalendar] = useState<CalendarView>();
  const [info, setInfo] = useState<AppInfo>();
  const [page, setPage] = useState<PageId>('calendars');
  const [problems, setProblems] = useState<string[]>([]);
  // Kept here: every term added makes the page again (its key is the revision), which would lose it.
  const [vocabNote, setVocabNote] = useState<string[]>([]);
  const [taken, setTaken] = useState<HotkeySetting[]>([]);
  const [folders, setFolders] = useState<FolderView>();
  const [claude, setClaude] = useState<ClaudeView>();
  const [connect, setConnect] = useState<ConnectView>();
  const [speakers, setSpeakers] = useState<SpeakersView>();
  const [held, setHeld] = useState<HeldView[]>([]);
  const [turbo, setTurbo] = useState<ModelStep>();
  const [microphones, setMicrophones] = useState<MicrophoneList>();
  const [dictation, setDictation] = useState<DictationView>();
  const [pasteTest, setPasteTest] = useState<PasteResult | 'waiting'>();
  // Accessibility is given in System Settings, so it is read again when the window comes back to the front.
  useEffect(() => {
    if (page !== 'dictation') return;
    const look = () => void bridge.invoke('dictation:status').then(setDictation);
    look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [page]);
  // Asked again each time the page is opened: a meeting may have been diarized, or a recording held, since.
  useEffect(() => {
    if (page === 'speakers') void bridge.invoke('speakers:get').then(setSpeakers);
    if (page === 'recording') {
      void bridge.invoke('settings:held').then(setHeld);
      void bridge.invoke('settings:turbo').then(setTurbo);
    }
  }, [page]);
  // The names of the microphones, each time the page is opened. This look never turns the microphone on;
  // Look again may (lookMicrophones).
  useEffect(() => {
    if (page !== 'recording') return;
    void bridge
      .invoke('settings:microphones', false)
      .then((look) => setMicrophones((shown) => microphoneLook(shown, look)));
  }, [page]);
  useEffect(() => {
    void bridge.invoke('settings:connect').then(setConnect);
    void bridge.invoke('settings:claude').then(setClaude);
    void bridge.invoke('settings:get').then(setResult);
    void bridge.invoke('calendar:get').then(setCalendar);
    void bridge.invoke('app:info').then(setInfo);
    void bridge.invoke('settings:hotkeys').then((h) => setTaken(h.taken));
    void bridge.invoke('settings:folders').then(setFolders);
    const stops = [
      bridge.on('settings:changed', (settings) => {
        setResult((r) => r && { ...r, settings });
        void bridge.invoke('settings:hotkeys').then((h) => setTaken(h.taken));
        void bridge.invoke('settings:folders').then(setFolders);
        void bridge.invoke('settings:claude').then(setClaude);
      }),
      bridge.on('calendar:changed', setCalendar),
      bridge.on('speakers:changed', setSpeakers),
      bridge.on('app:info-changed', setInfo),
      bridge.on('settings:turbo-changed', setTurbo),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, []);
  if (!result || !calendar) return null;
  const settled = (r: { problems: string[] }) => setProblems(r.problems);
  // A change main refused before any check (it is larger than a channel takes) is told as such, never lost.
  const refused = () => ({ ...result, problems: ['refused'] });
  const saved = (r: SettingsResult) => {
    settled(r);
    setResult(r); // a refusal keeps the revision, so the forms keep what was typed
    return r;
  };
  return (
    <SettingsPage
      // A new revision makes the forms again, with what was saved.
      key={result.revision}
      page={page}
      settings={result.settings}
      revision={result.revision}
      calendar={calendar}
      info={info}
      folders={folders}
      claude={claude}
      connect={connect}
      problems={problems}
      hotkeyProblems={hotkeyProblemsOf(result.settings, taken)}
      onPage={(next) => {
        setVocabNote([]);
        setPage(next);
      }}
      vocabNote={vocabNote}
      held={held}
      turbo={turbo}
      microphones={microphones}
      dictation={dictation}
      pasteTest={pasteTest}
      speakers={
        <SpeakersPage
          // A new answer makes the fields again, with what was saved.
          key={JSON.stringify(speakers?.meetings)}
          view={speakers}
          onName={(id, label, name) => void bridge.invoke('speakers:name', id, label, name).then(setSpeakers)}
          onVoiceMemory={(on) =>
            void bridge.invoke('settings:set', { voiceMemory: on }).then((r) => {
              settled(r);
              setResult(r);
              void bridge.invoke('speakers:get').then(setSpeakers);
            })
          }
          onCallWindowNames={(on) =>
            void bridge.invoke('settings:set', { callWindowNames: on }).then((r) => {
              settled(r);
              setResult(r);
              void bridge.invoke('speakers:get').then(setSpeakers);
            })
          }
          onCallWindowOpensPeople={(on) =>
            void bridge.invoke('settings:set', { callWindowOpensPeople: on }).then((r) => {
              settled(r);
              setResult(r);
              void bridge.invoke('speakers:get').then(setSpeakers);
            })
          }
          onForget={() => void bridge.invoke('speakers:forget-voices').then(setSpeakers)}
          onDownload={() => void bridge.invoke('speakers:download').then(setSpeakers)}
          onPause={() => void bridge.invoke('speakers:pause').then(setSpeakers)}
        />
      }
      actions={{
        set: (patch) => void orRefused(bridge.invoke('settings:set', patch), refused).then(saved),
        listenHotkeys: (on) => void bridge.invoke('settings:hotkeys-listen', on),
        list: (change) => {
          // An Edit or a Remove: what was said of the last add no longer holds.
          setVocabNote([]);
          return orRefused(bridge.invoke('settings:list', change), refused).then(saved);
        },
        // One term after another through settings:list, each with its limits; the page is made again once.
        async addTerms(entries, notTaken) {
          setVocabNote([]);
          let last: SettingsResult | undefined;
          let problems: string[] = [];
          let added = 0;
          for (const entry of entries) {
            const r = await orRefused(
              bridge.invoke('settings:list', vocabSave(undefined, entry, last?.revision ?? result.revision)),
              refused,
            );
            if (r.problems.length > 0) {
              problems = r.problems;
              break;
            }
            last = r;
            added++;
          }
          setVocabNote(addedLines(added, notTaken, entries.length - added));
          setProblems(problems);
          if (last) setResult(last);
        },
        saveFeed: (change) => bridge.invoke('calendar:save-feed', change),
        preview: (rule) => bridge.invoke('settings:rule-preview', rule),
        decideHeld: (id, choice) => void bridge.invoke('settings:held-decide', id, choice).then(setHeld),
        lookMicrophones: () => void bridge.invoke('settings:microphones', true).then(setMicrophones),
        turbo: (what) =>
          void bridge
            .invoke(what === 'pause' ? 'settings:turbo-pause' : 'settings:turbo-download')
            .then(setTurbo),
        removeFeed: (id) => void bridge.invoke('calendar:remove-feed', id).then(settled),
        dictation: {
          allow: () => void bridge.invoke('dictation:allow').then(setDictation),
          testPaste: () => {
            setPasteTest('waiting');
            void bridge.invoke('dictation:test-paste').then(setPasteTest);
          },
        },
        allow: () => void bridge.invoke('calendar:allow').then(setCalendar),
        connectAccount: (account) => void bridge.invoke('calendar:connect', account).then(setCalendar),
        signInAgain: (account, id) =>
          void bridge.invoke('calendar:sign-in-again', account, id).then(setCalendar),
        disconnectAccount: (account, id) =>
          void bridge.invoke('calendar:disconnect', account, id).then(setCalendar),
        renameAccount: (account, id, name) =>
          void bridge.invoke('calendar:rename-account', account, id, name).then(setCalendar),
        saveGoogleClient: async (client) => {
          const result = await bridge.invoke('calendar:google-client', client);
          setCalendar(result.calendar);
          return result.problem;
        },
        copyAdminLink: () => void bridge.invoke('calendar:copy-admin-link'),
        refresh: () => void bridge.invoke('calendar:refresh').then(setCalendar),
        claude: {
          saveKey: async (key) => {
            const view = await bridge.invoke('settings:claude-key', key);
            setClaude(view);
            return view;
          },
          removeKey: () => void bridge.invoke('settings:claude-key-remove').then(setClaude),
          findCli: () => void bridge.invoke('settings:claude-find').then(setClaude),
          chooseCli: () => void bridge.invoke('settings:claude-choose').then(setClaude),
        },
        connect: {
          copy: (id) => bridge.invoke('settings:connect-copy', id),
          test: () => bridge.invoke('settings:connect-test'),
          look: () => {
            setConnect(undefined);
            void bridge.invoke('settings:connect').then(setConnect);
          },
        },
      }}
    />
  );
}

mount(<App />);

import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  app,
  type BrowserWindow,
  clipboard,
  dialog,
  Menu,
  Notification,
  nativeTheme,
  screen,
  shell,
} from 'electron';
import { AGENDA_FILE } from '../core/calendar/agendaSnapshot.ts';
import { adminConsentUrl, MICROSOFT_CLIENT_ID } from '../core/calendar/clients.ts';
import { createFeedBook, windowPatchProblems } from '../core/calendar/feedBook.ts';
import { withBriefs } from '../core/claude/briefRunner.ts';
import { meetingFileHook } from '../core/claude/digestRunner.ts';
import { createKeptLog, KEPT_LOG_FILE } from '../core/diagnostics/keptLog.ts';
import { stripBounds } from '../core/dictation/strip.ts';
import { trayIconNumber, trayText } from '../core/display/countdown.ts';
import { liveBounds, onPixels, type Screen } from '../core/display/liveBounds.ts';
import { type LiveControls, liveControlsOf, pauseTo } from '../core/display/liveControls.ts';
import { liveStateText, parseLiveState } from '../core/display/liveState.ts';
import { nameBounds, type RecentRecording, recentManual } from '../core/display/namePrompt.ts';
import { PILL_HIDE, pillBounds, pillOn } from '../core/display/pill.ts';
import { cardBounds, popoverBounds } from '../core/display/placement.ts';
import { recordingNowOf } from '../core/display/recordingNow.ts';
import { createReminderDesk, reminderNotice } from '../core/display/reminderDesk.ts';
import type { Reminder } from '../core/display/reminders.ts';
import { createStartScreen } from '../core/display/startScreen.ts';
import { helperEnv } from '../core/helper/runner.ts';
import { macHotkey, winHotkey } from '../core/hotkeyKeys.ts';
import { HOTKEY_SETTINGS, hotkeyLabel, hotkeyPlan } from '../core/hotkeys.ts';
import { createIndexKeeper } from '../core/meetingFile/indexKeeper.ts';
import { type FinishedMeeting, meetingsFolderOf } from '../core/meetingFile/live.ts';
import { EARLIER_FOLDER, fsMoveIo, isEarlierApp, moveEarlierData } from '../core/migration/dataFolder.ts';
import { bringNotesOver, notesNotice } from '../core/migration/run.ts';
import {
  askOnWindow,
  DELETE_DIALOG,
  type DeleteFacts,
  type DeletePlace,
  deleteQuestion,
} from '../core/recording/deleteRecording.ts';
import { offeredBy, recentRows } from '../core/recording/deleteRules.ts';
import { realDisk, replaceFile } from '../core/recording/disk.ts';
import { importablePath } from '../core/recording/importAudio.ts';
import { readManifest } from '../core/recording/manifest.ts';
import { isSafeName } from '../core/recording/sessionDir.ts';
import type { RecordingControl } from '../core/recordingControl.ts';
import { previewRule } from '../core/rules/edit.ts';
import { matchRules } from '../core/rules/rules.ts';
import { addNeverRule, type SwitchScope, withSwitches } from '../core/rules/switch.ts';
import { createStartFresh } from '../core/settings/closed.ts';
import { changeList, setFromWindow } from '../core/settings/lists.ts';
import { defaultFolders, notesFolders } from '../core/settings/schema.ts';
import { createSettingsService } from '../core/settings/service.ts';
import { readSnapshot } from '../core/settings/store.ts';
import { reportStartFailure } from '../core/shell/startup.ts';
import { createUrlInbox, type UrlAction, urlEffect } from '../core/urlScheme.ts';
import { createWindowActions } from '../core/windowActions.ts';
import { APP_MENU, windowOptions } from '../core/windows.ts';
import { BRAND_FILE, BRAND_SLUG } from '../shared/brand.ts';
import type { AppInfo, PopoverView } from '../shared/ipc.ts';
import type { Agenda, CalendarEvent, Rule } from '../shared/types.ts';
import { createAskDesk } from './ask.ts';
import { systemClipboard } from './clipboardImage.ts';
import { createConnect } from './connect.ts';
import { createDictationSetup } from './dictationSetup.ts';
import {
  e2eCapture,
  e2eClaude,
  e2eClipboard,
  e2eClock,
  e2eConfirm,
  e2eDir,
  e2eEvents,
  e2eExpose,
  e2eFetch,
  e2eFirstRun,
  e2eGoogle,
  e2eSecrets,
  e2eSettings,
  e2eShowError,
  e2eSource,
  e2eStt,
  e2eTrash,
  e2eVoiceCipher,
} from './e2e.ts';
import { startFirstRun } from './firstRun.ts';
import { saveGoogleClient } from './googleClient.ts';
import { createHotkeys } from './hotkeys.ts';
import { startHotkeyWatch } from './hotkeyWatch/mac.ts';
import { hasWindows, pushToWindows, registerIpc } from './ipc.ts';
import { startLiveWindow } from './liveWindow.ts';
import { loginItem } from './loginItem.ts';
import { createNamePrompt } from './namePrompt.ts';
import { createPill } from './pill.ts';
import { startRecording, testMediaSwitches } from './recording.ts';
import { startScheduler } from './scheduler.ts';
import { createSecrets, systemCipher } from './secrets.ts';
import { startBriefs } from './services/briefService.ts';
import { startCalendar } from './services/calendarService.ts';
import { startDigest } from './services/digestService.ts';
import { createHelper, helperPath } from './services/helper.ts';
import { speakerHandlers } from './services/speakers.ts';
import { startSummaries } from './services/summaryService.ts';
import { createWinKeys } from './services/winKeys.ts';
import { createStrip } from './strip.ts';
import { createTray, type TrayView } from './tray.ts';
import { listenForUrls, runUrlEffect } from './urlScheme.ts';
import { createWindows } from './windows.ts';

declare const __COMMIT__: string;
// True only in the test build. Everything it guards is gone from the app that ships.
declare const __E2E__: boolean;
declare const __GOOGLE_CLIENT__: { clientId: string; clientSecret: string };

// A tray that is garbage collected disappears, so it is held for the life of the app.
const held: { view?: TrayView; url?: (action: UrlAction) => void } = {};

const logError = (what: string, e: unknown) =>
  console.error(`${what}:`, e instanceof Error ? e.message : 'unknown error');

function start(): void {
  const rendererDir = join(import.meta.dirname, '../renderer');
  const events: CalendarEvent[] = __E2E__ ? e2eEvents() : [];
  // The record buttons, the card and the hotkeys go to the recording (recording.ts), made below.
  const recorder: RecordingControl = {
    available: () => rec.control.available(),
    start: (eventId, language) => rec.control.start(eventId, language),
    togglePause: () => rec.control.togglePause(),
    toggleRecord: () => rec.control.toggleRecord(),
  };
  const platform = process.platform;
  const now = () => new Date();
  // Electron's own menu has the developer tools.
  // Always dark: the pages have no light variant, and the system's own parts of a window (title bar, menus,
  // scroll bars, pickers) follow this, not the system setting.
  nativeTheme.themeSource = 'dark';
  Menu.setApplicationMenu(Menu.buildFromTemplate(APP_MENU.map((m) => ({ ...m, submenu: [...m.submenu] }))));
  const windows = createWindows({
    rendererDir,
    preload: join(import.meta.dirname, '../preload/index.cjs'),
    platform,
    devTools: !app.isPackaged,
    test: __E2E__,
    onOwnerClose(kind) {
      if (kind === 'live') live.closed();
      if (kind !== 'card' && kind !== 'alert') return;
      const at = now();
      desk.dismissAll(calendar.service.agenda(at), at);
      reminderShown = '';
    },
  });

  const dir = app.getPath('userData');
  // The few lines that must be readable afterwards (core/diagnostics/keptLog.ts): numbers and codes only.
  const kept = createKeptLog({
    file: join(dir, KEPT_LOG_FILE),
    disk: {
      append: (file, text) => appendFileSync(file, text, { mode: 0o600 }),
      read: (file) => readFileSync(file, 'utf8'),
      write: (file, text) => writeFileSync(file, text, { mode: 0o600 }),
    },
  });
  /** To the console as before, and to the file. */
  const note = (line: string): void => {
    console.info(line);
    kept.add(line);
  };
  // By the settings' own reading, before anything writes them.
  const firstStart = readSnapshot(dir).state === 'first start';
  const service = createSettingsService({
    dir,
    loginItem: app.isPackaged && !__E2E__ ? loginItem : undefined,
    onChange(next) {
      calendar.service.settingsChanged();
      rec.contextChanged();
      view.rebuildMenu();
      scheduler.refresh();
      hotkeys?.apply();
      pushToWindows(rendererDir, 'settings:changed', next);
      live.settingsChanged();
      tellLiveControls(); // a hotkey may have changed
      tellPopover();
      firstRun.refresh();
      pill.sync();
    },
    now: () => new Date(),
    onError: logError,
  });
  const { problems } = service.get();
  if (problems.length > 0) console.error('settings that could not be used:', problems.join(', '));

  const startFresh = createStartFresh({
    dir,
    startFresh: service.startFresh,
    async ask({ message, detail, yes, no }) {
      app.focus({ steal: true });
      const buttons = [yes, no];
      const opts = { type: 'warning', message, detail, buttons, defaultId: 1, cancelId: 1 } as const;
      return (await dialog.showMessageBox(opts)).response === 0;
    },
    tell: (title, message) => dialog.showErrorBox(title, message),
  });
  const secrets = __E2E__ ? e2eSecrets() : createSecrets();
  const google = __E2E__ ? e2eGoogle() : undefined;
  const calendar = startCalendar({
    settings: service,
    secrets,
    feedWorker: new URL('./feedWorker.js', import.meta.url),
    agendaPath: join(dir, AGENDA_FILE),
    onChange() {
      scheduler.refresh();
      rec.contextChanged();
      if (hasWindows(rendererDir, 'calendar:changed'))
        pushToWindows(rendererDir, 'calendar:changed', calendar.service.windowView(new Date()));
      tellPopover();
      firstRun.refresh();
    },
    googleClient: __E2E__ ? (google?.client ?? { clientId: '', clientSecret: '' }) : __GOOGLE_CLIENT__,
    test: __E2E__
      ? {
          source: () => e2eSource(events),
          fetch: e2eFetch,
          read: () => e2eSettings(service),
          ...(google && { google: google.test }),
        }
      : undefined,
  });
  // The test build never reaches the owner's notes: its default folders are in its own folder.
  const home = __E2E__ ? join(dir, 'home') : app.getPath('home');
  const folders = () => notesFolders(service.current(), platform, home);
  const keeper = createIndexKeeper({ now: () => Date.now() });
  const summaries = startSummaries({
    settings: service,
    secrets,
    events: () => calendar.service.events(),
    meetingsFolder: () => folders().meetings,
    sessionsRoot: join(dir, 'sessions'),
    cutFile: join(dir, 'summary-cut.json'),
    platform,
    env: process.env,
    tell(what) {
      if (__E2E__ || !Notification.isSupported()) return;
      const notice = new Notification({ title: 'Anotaçaí', body: what.text, silent: what.kind === 'failed' });
      notice.on('click', () => {
        if (!windows.get('popover')?.isVisible()) togglePopover();
      });
      notice.show();
    },
    changed: () => tellPopover(),
    log: (line) => console.info(line),
    index: (folder) => keeper.get(folder),
    async choose() {
      const shown = windows.get('settings');
      const options = { title: 'Where is Claude Code?', properties: ['openFile' as const] };
      const picked = shown
        ? await dialog.showOpenDialog(shown, options)
        : await dialog.showOpenDialog(options);
      return picked.canceled ? undefined : picked.filePaths[0];
    },
    ...(__E2E__ && { test: e2eClaude() }),
  });
  app.on('will-quit', () => summaries.stop());
  void summaries.restore(Date.now()).catch(() => console.info('summary: not restored'));
  const briefs = startBriefs({
    settings: service.current,
    meetingsFolder: () => folders().meetings,
    events: () => calendar.service.events(),
    keeper,
    changed: () => scheduler.refresh(),
    synthesize: summaries.synthesize,
    heldNote: summaries.heldNote,
  });
  const digest = startDigest({
    settings: service.current,
    folders,
    keeper,
    sessionsRoot: join(dir, 'sessions'),
    events: () => calendar.service.events(),
    tell(message) {
      if (!__E2E__ && Notification.isSupported())
        new Notification({ title: 'Anotaçaí', body: message }).show();
    },
  });
  /** The meeting files (recording.ts) tell of each file that is finished in the folder. */
  const toDigest = meetingFileHook({ keeper, digest: () => digest, now: () => new Date() });
  const meetingFinished = (meeting: FinishedMeeting) => {
    toDigest(meeting);
    summaries.finished(meeting);
  };

  // Where the owner left the live window, in app data: read when one is made, written when it was moved.
  const windowState = join(dir, 'window-state.json');
  // The screen the pointer is on. The test build may be told where it is at each reading (anotacaiPointer), as
  // no test can move the owner's pointer, nor move it between a click and the window that follows it.
  const pointerScreen = (): Screen => {
    const named = __E2E__
      ? (globalThis as { anotacaiPointer?: () => Electron.Point }).anotacaiPointer?.()
      : undefined;
    const display = screen.getDisplayNearestPoint(named ?? screen.getCursorScreenPoint());
    return { bounds: display.bounds, work: display.workArea };
  };
  // The live window opens on the screen of the click that started the recording (core/display/startScreen.ts).
  const startScreen = createStartScreen(() => performance.now());
  const startClicked = () => startScreen.clicked(pointerScreen());
  const live = startLiveWindow({
    rendererDir,
    windows,
    settings: service.current,
    edit: (id, change) => rec.editMeeting(id, change),
    label: (dir, phrases) => rec.speakers.label(dir, phrases),
    images: {
      folder: () => meetingsFolderOf(service.current(), platform, home).path,
      // The test build never reads the owner's clipboard.
      clipboard: __E2E__ ? e2eClipboard : systemClipboard,
    },
    // The same change of the list as the Settings page's settings:list, with its limits: the window only adds.
    vocabulary: { read: () => service.get(), change: (change) => changeList(service, change) },
    deletion: {
      request: (id) => rec.deletion.request('live', id),
      view: (id) => rec.deletion.view(id),
      mayOffer: (id) => rec.deletion.mayOffer(id),
    },
    bounds: {
      place() {
        let saved: ReturnType<typeof parseLiveState>;
        try {
          saved = parseLiveState(readFileSync(windowState, 'utf8'));
        } catch {
          // None yet, or one that cannot be read: the default.
        }
        const screens = screen.getAllDisplays().map((d) => ({ bounds: d.bounds, work: d.workArea }));
        const bounds = liveBounds(saved, screens, startScreen.screen(pointerScreen, screens));
        // On the pixels of the screen it opens on: Windows gives back other bounds than were set between two.
        return onPixels(bounds, screen.getDisplayMatching(bounds).scaleFactor);
      },
      moved(bounds) {
        // Where it came to rest, in the log: the owner saw it jump while an edge was dragged (2026-11-27 and
        // 2026-11-30) and no drag in a build session did, so the next time it does, the log says where it went.
        note(`live: rested at ${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}`);
        try {
          replaceFile(realDisk, windowState, liveStateText(bounds));
        } catch {
          note('live: its place was not kept');
        }
      },
      // Every step of a drag, in the file only: there are many.
      traced(step, bounds) {
        kept.add(`live: ${step} ${bounds.x},${bounds.y} ${bounds.width}x${bounds.height}`);
      },
    },
  });
  // The strip of a dictation: the screen the pointer is on is where the owner is looking.
  const strip = createStrip({
    windows,
    bounds: () => stripBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea),
    push: (shown) => pushToWindows(rendererDir, 'dictation:strip-changed', shown),
    platform,
  });
  app.on('will-quit', () => strip.close());
  // The ask window: the record offer of a call, which a notification alone loses (Focus, a shared screen).
  const ask = createAskDesk({
    windows,
    work: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
    push: (shown) => pushToWindows(rendererDir, 'ask:changed', shown),
    answers: {
      record: (eventId, language) => rec.offer.record(eventId, language),
      skip: () => rec.offer.skip(),
      never(eventId) {
        const made = neverSwitch(eventId, 'meeting');
        rec.offer.skip();
        tellPopover();
        // No rule was made (the meeting left the calendar, the rules could not be written): the popover shows
        // what there is, where the window alone would have gone as if it had worked.
        if (!made && !windows.get('popover')?.isVisible()) togglePopover();
      },
      // Pressed, and the meeting that is on now is never recorded: the popover shows that, not an empty screen.
      nothing() {
        if (!windows.get('popover')?.isVisible()) togglePopover();
      },
      // To the end of a call, or to the stop suggestion (which checks that it is still shown before it stops).
      // Keep recording, said to the end of a call, is said to the silence too: the stop suggestion is about
      // the same quiet, and would ask again at once. First, so that its question never shows in between.
      keep(kind) {
        rec.notices.press('keep');
        if (kind === 'call-ended') rec.callEnded.keep();
      },
      stop: (kind) => void (kind === 'call-ended' ? rec.service.stop() : rec.notices.press('stop')),
    },
    fresh: () => rec.offer.fresh(),
    now: () => performance.now(),
    platform,
  });
  const rec = startRecording({
    keep: (line) => kept.add(line),
    dir,
    rendererDir,
    ask,
    dictationStrip: strip.show,
    micWatchChanged: () => pushToWindows(rendererDir, 'app:info-changed', appInfo()),
    turboChanged: (step) => pushToWindows(rendererDir, 'settings:turbo-changed', step),
    settings: service.current,
    events: () => calendar.service.events(),
    agenda: (now) => calendar.service.agenda(now),
    changed() {
      view.refreshLines();
      scheduler.refresh();
      tellPopover();
      tellLiveControls();
    },
    openPopover() {
      if (!windows.get('popover')?.isVisible()) togglePopover();
    },
    home,
    meetingFinished,
    // The app's own files reach the index at once (a new recording, a name, a delete); others' edits in 5 minutes.
    meetingFilesChanged: () => keeper.changed(),
    speakersChanged: () => pushToWindows(rendererDir, 'speakers:changed', speakersApi.view()),
    live: {
      ...live.recording,
      started: (meta) => startScreen.started(() => live.recording.started(meta)),
    },
    startClicked,
    notices: (shown) => pushToWindows(rendererDir, 'live:notices-changed', shown),
    test: __E2E__,
    voiceCipher: __E2E__ ? e2eVoiceCipher : systemCipher(),
    ...(__E2E__ && process.env.ANOTACAI_E2E_MODELS ? { modelsDir: process.env.ANOTACAI_E2E_MODELS } : {}),
    ...(__E2E__ ? e2eStt() : {}),
    ...(__E2E__ ? e2eCapture() : {}),
    // Delete this recording: offered by three places, asked in a dialog of the main process, the file and its
    // pictures to the system's Trash. The test build answers and keeps its Trash itself (e2e.ts).
    deletion: {
      offered: (place, id) =>
        offeredBy(place, id, {
          live: live.view(),
          asking: namePrompt.asking(),
          recent: recentShown().flatMap((r) => (r.deletable ? [r.id] : [])),
        }),
      confirm: __E2E__ ? e2eConfirm : confirmDelete,
      trash: __E2E__ ? e2eTrash(dir) : (path) => shell.trashItem(path),
      forget(id) {
        summaries.forget(id);
        keeper.changed();
        refreshRecent();
        namePrompt.deleted(id); // asked about it still: nothing is left to name
      },
      changed() {
        live.deletionChanged();
        tellPopover();
      },
    },
  });
  // The Speakers page of the settings; told again as the speaker models download.
  const speakersApi = speakerHandlers(rec.speakers, service.current, rec.speakerModels);
  const { view: _view, ...speakersHandlers } = speakersApi;

  live.listen(rec.service);

  // A manual recording is named when it stops (namePrompt.ts), and later from the popover's recent ones.
  let recent: RecentRecording[] = [];
  const refreshRecent = () =>
    void keeper
      .get(folders().meetings)
      .then((index) => {
        recent = recentManual(index, now());
        tellPopover();
      })
      .catch(() => {});
  const namePrompt = createNamePrompt({
    windows,
    place(window, quiet) {
      window.setBounds(nameBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea));
      if (quiet) {
        window.showInactive();
        return;
      }
      app.focus({ steal: true });
      window.show();
      window.focus();
    },
    push: (view) => pushToWindows(rendererDir, 'name:changed', view),
    rename: (id, typed) => rec.renameMeeting(id, typed),
    mayDelete: (id) => rec.deletion.mayOffer(id),
    renamed(asked) {
      toDigest(asked);
      refreshRecent();
    },
  });
  // A recording that started, in whatever way, has answered the question about the call.
  rec.service.on((e) => {
    if (e.type === 'change' && e.status.state === 'recording') ask.close('record');
  });
  let named: string | undefined;
  rec.service.on((e) => {
    if (e.type !== 'change' || e.status.state !== 'stopping') return;
    const id = e.status.sessionId;
    if (id === undefined || id === named || !isSafeName(id)) return;
    named = id;
    const meta = readManifest(join(dir, 'sessions', id), realDisk);
    if (meta?.source === 'adhoc')
      namePrompt.ask({ sessionId: id, title: meta.title, start: meta.startedAt }, rec.callEnded.stopped(id));
  });

  // The connect panel of the Claude page. The server is outside the asar (scripts/mcp-bundle.ts).
  const connect = createConnect({
    platform,
    env: process.env,
    scriptPath: app.isPackaged
      ? join(process.resourcesPath, 'mcp', `${BRAND_SLUG}-mcp.mjs`)
      : join(app.getAppPath(), 'out-mcp', `${BRAND_SLUG}-mcp.mjs`),
    agendaPath: join(dir, AGENDA_FILE),
    notesFolder: () => rec.folders().meetings,
    copy: (text) => clipboard.writeText(text),
  });

  const feeds = createFeedBook({
    settings: service,
    secrets,
    newId: randomUUID,
    onAddress: (id) => calendar.service.feedChanged(id),
  });
  const firstRun = startFirstRun({
    dir,
    rendererDir,
    windows,
    settings: service,
    calendar: calendar.service,
    arrived: (dir) => rec.modelArrived(dir),
    changed: () => view.rebuildMenu(),
    ...(__E2E__ && { test: e2eFirstRun() }),
  });
  // The floating window goes for good: the setting is turned off, as by its checkbox in Settings.
  const hidePill = () => void service.set({ pill: false });
  const view = createTray({
    commit: __COMMIT__,
    setup: firstRun.trayLine,
    pill: () => (pillOn(service.current(), platform) ? { label: PILL_HIDE, click: hidePill } : undefined),
    launchAtLogin: () => service.get().settings.launchAtLogin,
    setLaunchAtLogin: (on) => service.set({ launchAtLogin: on }),
    notice: service.notice,
    startFresh: () => void startFresh().catch((e) => logError('start fresh failed', e)),
    calendar: () => calendar.service.menu(new Date()),
    click: calendar.click,
    recording: () => [...rec.menu(), ...live.menu()],
    openPopover: togglePopover,
  });
  held.view = view;
  const pill = createPill({
    windows,
    on: () => pillOn(service.current(), platform),
    bounds: () => pillBounds(screen.getPrimaryDisplay().workArea, platform),
    push: (shown) => pushToWindows(rendererDir, 'pill:changed', shown),
    hide: hidePill,
    platform,
  });

  const desk = createReminderDesk({
    leadSec: () => service.current().reminderLeadSec,
    teamsDesktop: () => service.current().teamsDesktop,
    decide: (e) => {
      const { rules, gongAddress, ownDomains } = service.current();
      return matchRules(e, rules as Rule[], gongAddress, ownDomains);
    },
    canRecord: () => recorder.available(),
    language: (e) => rec.languageFor(e),
  });
  const actions = createWindowActions({
    now,
    agenda: (at) => calendar.service.agenda(at),
    joinAddress: (id, at) => calendar.service.joinAddress(id, at),
    // What goes wrong may quote the address.
    open: (url) => void shell.openExternal(url).catch(() => console.info('windows: a link was not opened')),
    recording: recorder,
    desk,
  });

  /** The meetings of the agenda a rule says never to record. The rules see their copies, the window does not. */
  function neverRecorded(at: Date): string[] {
    const { rules, gongAddress, ownDomains } = service.current();
    const agenda = calendar.service.agenda(at);
    return [...agenda.today, ...agenda.tomorrow]
      .filter((e) => matchRules(e, rules as Rule[], gongAddress, ownDomains).record === 'never')
      .map((e) => e.id);
  }

  /** The confirmation of a delete: Cancel is the default and what Escape answers; only Delete deletes. */
  // On the window that asked, as its own sheet: a message box without one is a window of its own that the
  // installed Electron shows apart from every window (electron.d.ts, dialog.showMessageBox). The popover does not
  // hide on losing the focus to it meanwhile.
  const DELETE_WINDOW = { live: 'live', name: 'name', recent: 'popover' } as const;
  async function confirmDelete(facts: DeleteFacts, place: DeletePlace): Promise<boolean> {
    const kind = DELETE_WINDOW[place];
    const parent = windows.get(kind);
    if (!parent?.isVisible()) return false; // nothing to attach it to: not asked, so not deleted
    const { message, detail } = deleteQuestion(facts);
    windows.holdOpen(kind, true);
    try {
      // Closed as a Cancel when its window hides or closes meanwhile (askOnWindow), so the one-question mark clears.
      return await askOnWindow(parent, (signal) =>
        dialog
          .showMessageBox(parent, {
            type: 'warning',
            message,
            detail,
            buttons: [...DELETE_DIALOG.buttons],
            defaultId: DELETE_DIALOG.defaultId,
            cancelId: DELETE_DIALOG.cancelId,
            noLink: true,
            signal,
          })
          .then((answer) => answer.response),
      );
    } finally {
      windows.holdOpen(kind, false);
    }
  }

  /** The recent ones, with what became of a delete asked for one of them (deleteRules.ts recentRows). */
  const recentShown = (): PopoverView['recent'] =>
    recentRows(recent, rec.deletion.view, rec.deletion.mayOffer);
  let popoverNotice: string | undefined; // a Delete of a recent one that was refused or failed

  function popoverView(): PopoverView {
    const on = recordingNowOf(rec.service.status());
    return {
      calendar: calendar.service.windowView(now()),
      now: now().toISOString(),
      recording: recorder.available(),
      noRecord: recorder.available() ? neverRecorded(now()) : [],
      recordHotkey: hotkeyLabel(service.current().hotkeyRecord, platform),
      platform,
      summaries: summaries.items(),
      ...(live.running() && { live: true as const }),
      ...(on && { recordingNow: on }),
      ...(rec.announce.entries().length > 0 && { announce: rec.announce.entries() }),
      recent: recentShown(),
      ...(popoverNotice !== undefined && { deleteNotice: popoverNotice }),
      ...(recorder.available() && { languages: popoverLanguages(now()) }),
    };
  }

  /** What each Rec of the popover would start with (core/recording/languageRule.ts). */
  function popoverLanguages(at: Date): NonNullable<PopoverView['languages']> {
    const agenda = calendar.service.agenda(at);
    const events = [...agenda.current, ...agenda.today, ...agenda.tomorrow];
    return {
      adhoc: rec.languageFor(undefined),
      events: Object.fromEntries(events.map((e) => [e.id, rec.languageFor(e)])),
    };
  }

  /**
   * Pause or Resume pressed in the popover's bar or the live window's: done only for the state the press meets,
   * so a late second press of Pause does not resume (liveControls.ts pauseTo). The hotkey still toggles.
   */
  function pausePressed(to: 'pause' | 'resume'): undefined {
    const act = pauseTo(rec.service.status().state, to);
    if (act === 'pause') rec.control.pause();
    else if (act === 'resume') rec.control.resume();
    return undefined;
  }

  /** The buttons of the recording in the live window's bar (core/display/liveControls.ts). */
  const liveControls = (): LiveControls => {
    // A hotkey the system did not give the app (another app holds the keys) is not shown on a button.
    const failed = hotkeys?.failed() ?? [];
    const shown = (action: 'pause' | 'record', keys: string): string =>
      failed.includes(action) ? '' : hotkeyLabel(keys, platform);
    return liveControlsOf(rec.service.status(), recorder.available(), rec.announce.entries(), {
      pause: shown('pause', service.current().hotkeyPause),
      record: shown('record', service.current().hotkeyRecord),
    });
  };
  // Told only when what the bar shows changed: the recording says "changed" for much that is not in the bar
  // (levels, notices, the indicator), and each telling draws the whole page again.
  let liveControlsTold = '';
  function tellLiveControls(): void {
    if (!windows.get('live')) {
      liveControlsTold = '';
      return;
    }
    const now = liveControls();
    const key = JSON.stringify(now);
    if (key === liveControlsTold) return;
    liveControlsTold = key;
    pushToWindows(rendererDir, 'live:recording-changed', now);
  }

  function tellPopover(): void {
    if (windows.get('popover')?.isVisible()) pushToWindows(rendererDir, 'popover:changed', popoverView());
  }

  function togglePopover(): void {
    const shown = windows.get('popover');
    // The click that hid it by taking the focus is this one.
    if (windows.justHidden('popover')) return;
    if (shown?.isVisible()) {
      shown.hide();
      return;
    }
    const window = windows.open('popover');
    popoverNotice = undefined;
    refreshRecent();
    const trayAt = view.tray.getBounds();
    const { width, height } = windowOptions('popover', { preload: '', platform, devTools: false });
    const work = screen.getDisplayMatching(trayAt).workArea;
    window.setBounds(popoverBounds(trayAt, work, { width, height }));
    pushToWindows(rendererDir, 'popover:changed', popoverView());
    window.show();
    window.focus();
  }

  function openSettings(): void {
    windows.get('popover')?.hide();
    const window = windows.open('settings');
    app.focus({ steal: true });
    window.show();
    window.focus();
  }

  /** The card, with a link to the brief of each meeting that has one, and the never-record switches. */
  const cardOf = (agenda: Agenda, at: Date) => {
    const card = desk.view(agenda, at);
    if (!card) return card;
    const shown = withBriefs(card, briefs.has);
    if (!recorder.available()) return shown;
    const events = calendar.service.events();
    const { rules, gongAddress, ownDomains } = service.current();
    return withSwitches(
      shown,
      (id) => events.find((e) => e.id === id),
      (e) => matchRules(e, rules as Rule[], gongAddress, ownDomains),
    );
  };
  /** The never-record switch of the popover and the card (rules/switch.ts). */
  const neverSwitch = (eventId: string, scope: SwitchScope): boolean =>
    recorder.available() && addNeverRule(service, calendar.service.events(), eventId, scope);

  let reminderShown = '';
  /** The card or the alert as the desk has it now. `fresh`: the reminders that just came, which show it. */
  function showReminders(agenda: Agenda, at: Date, fresh: Reminder[]): void {
    const card = cardOf(agenda, at);
    if (!card) {
      windows.close('card');
      windows.close('alert');
      reminderShown = '';
      return;
    }
    const kind = card.mode === 'full-screen' ? 'alert' : 'card';
    windows.close(kind === 'alert' ? 'card' : 'alert');
    const isNew = windows.get(kind) === undefined;
    const window = windows.open(kind);
    const text = JSON.stringify(card);
    if (text !== reminderShown || isNew) {
      reminderShown = text;
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      window.setBounds(
        kind === 'alert' ? display.bounds : cardBounds(display.workArea, card.rows.length, platform),
      );
      pushToWindows(rendererDir, 'reminder:changed', card);
    }
    if (fresh.length === 0 && !isNew) return;
    if (kind === 'alert') {
      window.setAlwaysOnTop(true, 'screen-saver');
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      window.show();
      window.focus();
    } else window.showInactive();
    if (fresh.length > 0 && !__E2E__ && Notification.isSupported()) {
      const notice = new Notification({ ...reminderNotice(fresh) });
      notice.on('click', () => windows.get(kind)?.show());
      notice.show();
    }
  }

  // The key script of Windows: it holds the dictation key and types the text (main/services/winKeys.ts).
  const winKeys = platform === 'win32' && !__E2E__ ? createWinKeys() : undefined;
  const hotkeys = __E2E__
    ? undefined
    : createHotkeys({
        plan: () =>
          hotkeyPlan(service.current(), recorder.available(), platform === 'darwin' || platform === 'win32'),
        // Without a watch (it cannot hold the key), a press of the dictation key is a tap.
        run: (action) => (action === 'dictate' ? rec.dictation.down() : actions.hotkey(action)),
        // Electron never says when a key comes up, so the macOS helper holds the dictation key, and on
        // Windows the key script does. Where the script cannot run, Electron holds it and a press is a tap.
        hold(action, accelerator, tell) {
          if (action !== 'dictate') return undefined;
          const timers = {
            set: (action: () => void, ms: number) => setTimeout(action, ms),
            clear: (t: unknown) => clearTimeout(t as NodeJS.Timeout),
          };
          const log = (code: string) => console.info(`hotkeys: ${code}`);
          if (winKeys) {
            const keys = winKeys.available ? winHotkey(accelerator) : undefined;
            if (!keys) return undefined;
            return startHotkeyWatch({
              spawn: (args) => winKeys.watch(args),
              timers,
              keys,
              down: tell.down,
              failed: tell.failed,
              unavailable: tell.unavailable,
              log,
            });
          }
          const keys = platform === 'darwin' ? macHotkey(accelerator) : undefined;
          if (!keys) return undefined;
          return startHotkeyWatch({
            spawn: (args) =>
              spawn(helperPath(), args, { env: helperEnv(process.env), stdio: ['pipe', 'pipe', 'ignore'] }),
            timers,
            keys,
            down: tell.down,
            failed: tell.failed,
            log,
          });
        },
        held: (action, isDown) => {
          if (action !== 'dictate') return;
          if (isDown) rec.dictation.down();
          else rec.dictation.up();
        },
        log: (line) => console.info(line),
      });
  app.on('will-quit', () => hotkeys?.close());
  // A hotkey field listens: the keys come back when it stops, when Settings loses the focus or closes, or when its
  // page is gone (and after 30 s in any case, hotkeys.ts).
  const watchedSettings = new WeakSet<BrowserWindow>();
  function listenHotkeys(on: boolean): void {
    if (!on) {
      hotkeys?.resume();
      return;
    }
    hotkeys?.suspend();
    const window = windows.get('settings');
    if (!window || watchedSettings.has(window)) return;
    watchedSettings.add(window);
    const back = () => hotkeys?.resume();
    window.on('blur', back);
    window.on('closed', back);
    window.webContents.on('render-process-gone', back);
  }

  const scheduler = startScheduler({
    agenda: (now) => calendar.service.agenda(now),
    recording: () => rec.shown(),
    render(agenda, status, now) {
      const known = calendar.service.known();
      // One line for the tray and the pill, so both say the same.
      // While a dictation listens, or its text is being made, the line says so: the microphone is open.
      const dictating = rec.dictation.phase();
      const line =
        dictating === 'listening'
          ? '● Dictating'
          : dictating === 'transcribing'
            ? 'Typing...'
            : trayText(agenda, status, now, { maxTitle: service.current().maxTitle, known });
      view.setText(line);
      pill.setText(line);
      view.setIcon(known ? trayIconNumber(agenda, now) : undefined, status.state !== 'idle');
      view.refreshLines();
      calendar.service.tick(now);
      rec.tick();
      showReminders(agenda, now, desk.tick(agenda, now));
      tellPopover();
      briefs.tick(agenda, now);
      digest.tick(now);
    },
  });

  // The Dictation page: Accessibility and a test paste, through the helper, each call its own run of it.
  const dictation = createDictationSetup({
    platform,
    run(args, input) {
      if (winKeys) return winKeys.run(args, input);
      const helper = createHelper();
      return helper.run(args, input).finally(() => helper.close());
    },
    hold: () => hotkeys?.held().includes('dictate') ?? false,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => console.info(line),
  });

  function appInfo(): AppInfo {
    const micWatch = rec.micWatch();
    return {
      version: app.getVersion(),
      commit: __COMMIT__,
      platform: process.platform,
      ...(micWatch && { micWatch }),
    };
  }

  const reminderNow = () => {
    const at = now();
    return cardOf(calendar.service.agenda(at), at) ?? null;
  };
  registerIpc({
    rendererDir,
    isOurs: windows.isOurs,
    onRefused: (channel) => console.info(`ipc: a message on ${channel} was refused`),
    handlers: {
      'app:info': appInfo,
      'settings:get': service.get,
      // Rules and vocabulary change one item at a time, through settings:list, which bounds the list.
      'settings:set': (patch) => setFromWindow(service, patch, windowPatchProblems(patch)),
      'calendar:get': () => calendar.service.windowView(new Date()),
      async 'calendar:refresh'() {
        await calendar.service.refresh();
        return calendar.service.windowView(new Date());
      },
      'calendar:save-feed': feeds.save,
      'calendar:remove-feed': feeds.remove,
      async 'calendar:allow'() {
        await calendar.service.allow();
        return calendar.service.windowView(now());
      },
      async 'calendar:connect'(account) {
        await calendar.service.connect(account);
        return calendar.service.windowView(now());
      },
      async 'calendar:sign-in-again'(account, id) {
        await calendar.service.connect(account, id);
        return calendar.service.windowView(now());
      },
      async 'calendar:disconnect'(account, id) {
        await calendar.service.disconnect(account, id);
        return calendar.service.windowView(now());
      },
      'calendar:rename-account'(account, id, name) {
        calendar.service.rename(account, id, name);
        return calendar.service.windowView(now());
      },
      async 'calendar:google-client'(client) {
        const problem = await saveGoogleClient(client, {
          signOut: () => calendar.service.disconnectAll('google'),
          secrets,
          save: (google) => service.set({ calendars: { google } }).problems,
        });
        calendar.service.settingsChanged();
        return { ...(problem !== undefined && { problem }), calendar: calendar.service.windowView(now()) };
      },
      'calendar:copy-admin-link'() {
        const own = service.current().calendars.graph.clientId?.trim() ?? '';
        const url = adminConsentUrl(own === '' ? MICROSOFT_CLIENT_ID : own);
        // The test build never writes the owner's clipboard.
        if (url !== undefined && !__E2E__) clipboard.writeText(url);
        return url !== undefined;
      },
      'settings:hotkeys-listen': (on) => void listenHotkeys(on),
      'settings:hotkeys': () => ({
        taken: (hotkeys?.failed() ?? []).map((action) => HOTKEY_SETTINGS[action]),
      }),
      'settings:folders': () => ({
        ...rec.folders(),
        daily: folders().daily,
        dailyDefault: defaultFolders(platform, home).daily,
      }),
      'settings:claude': summaries.handlers.view,
      'settings:claude-key': summaries.handlers.setKey,
      'settings:claude-key-remove': summaries.handlers.removeKey,
      'settings:claude-find': summaries.handlers.findCli,
      'settings:claude-choose': summaries.handlers.chooseCli,
      // Today's meetings as the rules see them, copies and all. Nothing is saved, logged or sent.
      'settings:rule-preview': (rule) =>
        previewRule(rule, calendar.service.agenda(now()).today, service.current().ownDomains),
      'settings:list': (change) => changeList(service, change),
      'settings:turbo': () => rec.turbo.step(),
      'settings:turbo-download': () => rec.turbo.start(),
      'settings:turbo-pause': () => rec.turbo.pause(),
      'settings:held': () => rec.held.list(),
      'settings:microphones': async (asked) => ({ names: await rec.microphones(asked), asked }),
      'settings:held-decide': (sessionId, choice) => rec.held.decide(sessionId, choice),
      'dictation:status': () => dictation.status(),
      'dictation:strip': strip.get,
      'dictation:allow': () => dictation.allow(),
      'dictation:test-paste': () => dictation.testPaste(),
      ...connect.handlers,
      ...speakersHandlers,
      'popover:get': popoverView,
      'popover:summary'(id, answer) {
        const answered = summaries.answer(id, answer === 'yes');
        tellPopover();
        return answered;
      },
      // Only one the popover offers: never an id a window makes up.
      'popover:rename'(id) {
        const found = recent.find((r) => r.id === id);
        if (!found || rec.deletion.asked(id)) return;
        windows.get('popover')?.hide();
        namePrompt.ask({ sessionId: found.id, title: found.title, start: found.start });
      },
      'name:get': () => namePrompt.view(),
      'name:save': (typed) => namePrompt.save(typed),
      'name:keep': () => void namePrompt.keep(),
      // Delete in place of a name: confirmed (or waiting for its transcript), the question goes and nothing is named.
      async 'name:delete'(id) {
        const answer = await rec.deletion.request('name', id);
        if (answer.outcome === 'deleted' || answer.outcome === 'waiting') namePrompt.deleted(id);
        else if (answer.outcome !== 'cancelled') namePrompt.deleted(id, answer.text);
        return answer;
      },
      // Only one of the recent ones the popover offers: the main process asks the owner and decides.
      async 'popover:delete'(id) {
        popoverNotice = undefined;
        const answer = await rec.deletion.request('recent', id);
        if (answer.outcome === 'refused' || answer.outcome === 'failed') popoverNotice = answer.text;
        tellPopover();
        return answer;
      },
      'ask:get': () => ask.seen(),
      'ask:press'(id, action, language) {
        if (action === 'record') startClicked();
        void ask.press(id, action, language);
      },
      'popover:join'(eventId) {
        const opened = actions.join(eventId);
        if (opened) windows.get('popover')?.hide();
        return opened;
      },
      async 'popover:record'(eventId, language) {
        startClicked();
        const result = await actions.record(eventId ?? undefined, language);
        if (!result.ok) startScreen.refused();
        return result;
      },
      'popover:stop': () => rec.service.stop(),
      'popover:pause': pausePressed,
      'popover:announce': (language) => rec.announce.copy(language),
      async 'popover:import'(path) {
        // Only from the preload's drop, and still checked: a regular file of a known format, outside the app's data
        // and the notes folders. A refusal is silent: the owner did not ask for it.
        const { meetings, daily } = folders();
        if (!importablePath(path, { platform, notIn: [dir, meetings, daily] })) return { ok: false };
        return { ok: (await rec.importFile(path)).ok };
      },
      'popover:settings'() {
        openSettings();
        return undefined;
      },
      'reminder:get': reminderNow,
      async 'reminder:press'(key, button, language) {
        if (button === 'join-and-record') startClicked();
        await actions.press(key, button, language);
        const at = now();
        showReminders(calendar.service.agenda(at), at, []);
        return reminderNow();
      },
      'reminder:brief': (eventId) => briefs.open(eventId),
      'reminder:never-record'(eventId, scope) {
        neverSwitch(eventId, scope);
        const at = now();
        showReminders(calendar.service.agenda(at), at, []);
        return reminderNow();
      },
      'popover:never-record'(eventId, scope) {
        const added = neverSwitch(eventId, scope);
        tellPopover();
        return added;
      },
      ...firstRun.handlers,
      ...live.handlers,
      'live:language'(language) {
        rec.setLanguage(language);
        return live.view();
      },
      'live:notices': () => rec.notices.shown(),
      // The buttons of the bar: each does what the popover's does, for the recording that runs when it is pressed.
      'live:recording': liveControls,
      async 'live:record'() {
        startClicked();
        const result = await actions.record();
        if (!result.ok) startScreen.refused();
        return result;
      },
      'live:pause': pausePressed,
      'live:stop': () => rec.service.stop(),
      'live:announce': (language) => rec.announce.copy(language),
      'live:notice-press': (action) => rec.notices.press(action),
      'pill:get': pill.get,
      'pill:menu'() {
        const window = windows.get('pill');
        Menu.buildFromTemplate(pill.menu()).popup(window ? { window } : {});
      },
    },
  });
  pill.sync();
  calendar.service.start();
  if (firstStart) firstRun.open();

  // anotacai:// links (core/urlScheme.ts): none of them records; record-start shows Rec for the owner to click.
  held.url = (action) => {
    const at = now();
    const { rules, gongAddress, ownDomains } = service.current();
    const decide = (e: CalendarEvent) => matchRules(e, rules as Rule[], gongAddress, ownDomains).record;
    runUrlEffect(urlEffect(action, { agenda: calendar.service.agenda(at), now: at, decide }), {
      join: (eventId) => void actions.join(eventId),
      showPopover() {
        if (!windows.get('popover')?.isVisible()) togglePopover();
      },
      stop: () => void rec.control.stop(),
      pause: () => void rec.control.pause(),
      notice(text) {
        if (!__E2E__ && Notification.isSupported())
          new Notification({ title: 'Anotaçaí', body: text }).show();
        else console.info('url: notice');
      },
    });
  };

  // Lets the end-to-end test look at the real tray.
  if (__E2E__) {
    e2eExpose(view, service);
    Object.assign(globalThis, { anotacaiSummaries: summaries });
    Object.assign(globalThis, { anotacaiRecording: rec });
  }
}

function fail(error: unknown): void {
  reportStartFailure(error, {
    showError: __E2E__ ? e2eShowError : (title, message) => dialog.showErrorBox(title, message),
    settled: () => app.whenReady(),
    later: (fn, ms) => setTimeout(fn, ms),
    exit: (code) => app.exit(code),
  });
}

/** Set when the earlier name's data folder is there beside this one's: told once the app is ready. */
let earlierFolderBeside: string | undefined;

/** The program a process runs, or undefined when that cannot be told (and on Windows, where it is not asked). */
function commandOf(pid: number): string | undefined {
  if (process.platform === 'win32') return undefined;
  const ps = spawnSync('/bin/ps', ['-o', 'comm=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 });
  return ps.status === 0 && ps.stdout.trim() !== '' ? ps.stdout : undefined;
}

const tellOwner = (body: string): void => {
  console.info(body);
  if (!__E2E__ && Notification.isSupported()) new Notification({ title: 'Anotaçaí', body }).show();
};

/** How long the notes pass may take before it stops at the next file, and how long the start waits for it. */
const NOTES_STOP_MS = 15_000;
const NOTES_WAIT_MS = 30_000;

/** The notes pass of core/migration, when the data folder says it is pending. Never throws, never waits long. */
async function notesOfEarlierName(): Promise<void> {
  if (earlierFolderBeside)
    tellOwner(
      'Resenha, the earlier name of this app, has a data folder of its own beside this one. Anotaçaí does not ' +
        `read it. Do not open Resenha any more; to end this message, move ${earlierFolderBeside} somewhere else.`,
    );
  const dir = app.getPath('userData');
  const home = __E2E__ ? join(dir, 'home') : app.getPath('home');
  const folders = () => notesFolders(readSnapshot(dir).settings, process.platform, home);
  // A notes folder on a disk that answers slowly must not hold the start: the pass stops at the next file, and
  // what is left is tried at the next start. A disk that does not answer at all is not waited for.
  let stop = false;
  const stopper = setTimeout(() => {
    stop = true;
  }, NOTES_STOP_MS);
  const late = new Promise<'late'>((done) => setTimeout(done, NOTES_WAIT_MS, 'late'));
  const result = await Promise.race([bringNotesOver(dir, folders, {}, () => stop), late]);
  clearTimeout(stopper);
  if (result === 'late') {
    tellOwner(
      'The notes written under the earlier name, Resenha, could not all be checked: their folder does not answer. ' +
        'Anotaçaí tries again at its next start.',
    );
    return;
  }
  if (!result) return;
  console.info(
    `notes of the earlier name: ${result.changed.length} rewritten, ${result.failed.length} failed, ${result.missing.length} folders missing`,
  );
  const notice = notesNotice(result);
  if (notice) tellOwner(notice);
}

/** Where a test build keeps Chromium's files until the test names its folder. */
const E2E_UNSET_FOLDER = 'anotacai-e2e-unset';

export function run(): void {
  try {
    // The lock is per data folder, so a test never disturbs the owner's running app.
    if (__E2E__) {
      // First of all, so that a test build that stops below never writes into the owner's own data folder:
      // Chromium writes to whatever the folder is when the start ends (measured).
      app.setPath('userData', join(app.getPath('temp'), E2E_UNSET_FOLDER));
      e2eClock();
      app.setPath('userData', e2eDir());
      testMediaSwitches();
    } else {
      // The data folder has its own fixed name: it never follows the name people read. What an install under
      // the earlier name left is moved there first, before the lock and before anything reads the folder; a
      // move that is refused ends the start with its sentence (fail).
      const appData = app.getPath('appData');
      const earlierApp = (pid: number) => isEarlierApp(pid, commandOf);
      if (moveEarlierData(appData, fsMoveIo(earlierApp)) === 'both')
        earlierFolderBeside = join(appData, EARLIER_FOLDER);
      app.setPath('userData', join(appData, BRAND_FILE));
    }
    if (!app.requestSingleInstanceLock()) {
      app.quit();
      return;
    }
    // Links that come before the app is ready wait for it (createUrlInbox).
    const urls = createUrlInbox({ run: (action) => held.url?.(action), log: (line) => console.info(line) });
    listenForUrls({
      platform: process.platform,
      argv: process.argv,
      register: process.platform === 'win32' && app.isPackaged && !__E2E__,
      receive: (url) => urls.receive(url, performance.now()),
      log: (line) => console.info(line),
    });
    // Without this handler Electron quits when the last window closes; the app lives in the tray.
    app.on('window-all-closed', () => {});
    app
      .whenReady()
      .then(async () => {
        app.dock?.hide();
        // Before anything reads a meeting file: notes with the earlier name's markers get this build's.
        await notesOfEarlierName();
        start();
        urls.ready(performance.now());
      })
      .catch(fail);
  } catch (e) {
    fail(e);
  }
}

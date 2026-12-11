import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, clipboard, dialog, globalShortcut, Notification, powerMonitor, shell } from 'electron';
import { recordingRefusesDictation } from '../core/dictation/controller.ts';
import { pasteResultOf } from '../core/dictation/setup.ts';
import type { DictationStrip } from '../core/dictation/strip.ts';
import type { Ask } from '../core/display/ask.ts';
import type { EnsurePort, ModelStep } from '../core/firstRun/modelSetup.ts';
import { helperEnv } from '../core/helper/runner.ts';
import { trashImageFolder } from '../core/meetingFile/imageFiles.ts';
import {
  createKeptDelivery,
  type FinishedMeeting,
  FRONT_FILE,
  meetingsFolderOf,
  type SavedFront,
} from '../core/meetingFile/live.ts';
import { replaceOwnedSection } from '../core/meetingFile/sections.ts';
import { createTurboModel } from '../core/models/turbo.ts';
import { createAnnouncer } from '../core/recording/announce.ts';
import { createCallEndWatch } from '../core/recording/callEnd.ts';
import { createCallWatch, offerClick } from '../core/recording/callWatch.ts';
import {
  createRecordingDelete,
  type DeleteFacts,
  type DeletePlace,
  launchAfterDeletes,
} from '../core/recording/deleteRecording.ts';
import { fileThere, fileTrashResult, finishingNow } from '../core/recording/deleteRules.ts';
import { realDisk, replaceFile } from '../core/recording/disk.ts';
import { createHealthTeller, healthLine } from '../core/recording/healthNotice.ts';
import { IMPORT_FORMATS } from '../core/recording/importAudio.ts';
import type { Language } from '../core/recording/language.ts';
import { languageFor } from '../core/recording/languageRule.ts';
import { createLastLanguage } from '../core/recording/lastLanguage.ts';
import { levelsLine } from '../core/recording/levelCounts.ts';
import { readManifest } from '../core/recording/manifest.ts';
import { MICROPHONE_NOTICE, microphoneNotice } from '../core/recording/microphone.ts';
import { connectNotices, type RecordingNotice } from '../core/recording/notices.ts';
import type { Offer } from '../core/recording/prompt.ts';
import type { RecordingService, StartRequest } from '../core/recording/service.ts';
import { eraseSession, finishErasing, pendingDeletes } from '../core/recording/sessionDir.ts';
import { SpeechQuietTracker } from '../core/recording/speechQuiet.ts';
import { videoFactsOf } from '../core/recording/videoFacts.ts';
import { createWakeGate } from '../core/recording/wakeGate.ts';
import type { WindowSource } from '../core/recording/windowSource.ts';
import { matchRules } from '../core/rules/rules.ts';
import type { Cipher } from '../core/secrets.ts';
import { notesFolders, type Settings } from '../core/settings/schema.ts';
import { peopleNoteLine, type WindowRead } from '../core/transcript/callWindow.ts';
import { createPeopleOnce } from '../core/transcript/peopleOnce.ts';
import { createSpeakerModels, speakerModelLine } from '../core/transcript/speakerModels.ts';
import { applyVocabulary } from '../core/transcript/vocabulary.ts';
import type { Agenda, CalendarEvent, Phrase, Rule, SessionMeta } from '../shared/types.ts';
import { captureWindows, createCaptureSource, microphoneLister } from './audioSource/electron.ts';
import { createDecoder, decodeWindows } from './decode.ts';
import { createAppDictation, DICTATION_NOTICES } from './dictation.ts';
import { startMeetingFiles } from './meetingFiles.ts';
import { startMicWatch } from './micWatch/mac.ts';
import { type MicWatchState, ownPaths, regClear, regRead, startWinMicWatch } from './micWatch/win.ts';
import { createHeld } from './services/heldService.ts';
import { createHelper, helperPath } from './services/helper.ts';
import { createImports, IMPORT_MESSAGES, type ImportResult } from './services/importService.ts';
import { createModelProcess } from './services/modelProcess.ts';
import { createRecordingControl } from './services/recordingControl.ts';
import {
  createAppRecording,
  isHeld,
  launchSteps,
  modelArrivedFor,
  realClock,
  realTimers,
  sessionCuts,
  trayStatus,
  watchContext,
} from './services/recordingService.ts';
import { createRecovery, sweepAudio } from './services/recoveryService.ts';
import { createRetranscribe, REDO, retranscribable } from './services/retranscribeService.ts';
import { createAppSpeakers } from './services/speakers.ts';
import { modelsInstalled } from './services/sttModel.ts';
import { createSttService, forkWorker, sttEnv } from './services/sttService.ts';
import { afconvert, videoFirst } from './services/videoImport.ts';
import { createAppVoiceMemory } from './services/voiceMemory.ts';
import { createWinKeys, type WaitingPaste } from './services/winKeys.ts';
import { startTeamsWatch } from './teamsWatch/mac.ts';

// Recording in the app: the capture window, the recording service, the transcription fed from the files, the
// record buttons (RecordingControl), the microphone watch and its ad hoc prompt, sleep and wake. app.ts gives it
// what it needs and puts what comes out where the windows and the tray take it. Logs hold codes only.

declare const __E2E__: boolean;

export type RecordingParts = {
  dir: string; // app data
  rendererDir: string;
  settings(): Settings;
  /**
   * A line that must be readable afterwards (core/diagnostics/keptLog.ts), beside the console: what the voices
   * of a recording were counted as, for a person to read.
   */
  keep?: (line: string) => void;
  events(): CalendarEvent[];
  agenda(now: Date): Agenda;
  /** The tray text and menu are out of date: the recording changed. */
  changed(): void;
  /** Opens the popover, for a card that was clicked long after it was shown. */
  openPopover?(): void;
  /** The ask window (ask.ts): the record offer of a call is shown there, and taken away when the call is over. */
  ask?: { show(ask: Ask): void; close(only?: Ask['kind']): void; kind(): Ask['kind'] | undefined };
  /** Test build only: the tones that stand for both sides stop after this many seconds, as when a call is over. */
  tonesForSec?: number;
  test: boolean;
  /** The encryption of the voice memory file: the system's, the one the secrets use. */
  voiceCipher: Cipher;
  modelsDir?: string; // the test build may name installed models
  /** Test build only: the transcription process with the fake recognizer, which needs no model. */
  fakeStt?: string;
  /** Test build only: how long the meeting speech process stays without work, in ms. */
  sttIdleMs?: number;
  /** Whose default meetings folder is used: the test build gives a folder of its own. */
  home: string;
  /** A meeting file is finished in the folder: the digest and the index of the meetings hear of it. */
  meetingFinished?: (meeting: FinishedMeeting) => void;
  /** A meeting file was made, named or moved to the Trash: the index of the meetings is built again when asked. */
  meetingFilesChanged?: () => void;
  /** The Speakers page is out of date: the download of the speaker models moved. */
  speakersChanged?: () => void;
  /** The download of the second speech model moved. */
  turboChanged?: (step: ModelStep) => void;
  /** The held sessions changed: the Recording page hears of it. */
  heldChanged?: () => void;
  /** Windows: the microphone watch can read the registry now, or no longer (micWatch). */
  micWatchChanged?: () => void;
  /** A click that may start a recording (the notification, the tray): the live window opens on its screen. */
  startClicked?(): void;
  /** The live window hears of each recording and of each phrase kept in its journal. */
  live?: {
    started(meta: SessionMeta): void;
    phrase(sessionId: string): void;
    flush(sessionId: string): Promise<void>;
  };
  /** The recording notices that hold changed: the live window hears of them. */
  notices?(shown: RecordingNotice[]): void;
  /** The strip of a dictation: what it shows now, or undefined to take it away. Without it no words are shown. */
  dictationStrip?(view: DictationStrip | undefined): void;
  /**
   * Delete this recording (core/recording/deleteRecording.ts): whether a place offers it now, the owner's answer
   * to the confirmation, the move of one item to the Trash, and what the rest of the app forgets of it. The test
   * build gives stand-ins for the confirmation and the Trash (e2e.ts). Without it nothing is ever deleted.
   */
  deletion?: {
    offered(place: DeletePlace, id: string): boolean;
    /** Asked on the window of the place that asked, as its own sheet. */
    confirm(facts: DeleteFacts, place: DeletePlace): Promise<boolean>;
    trash(path: string): Promise<void>;
    forget(id: string): void;
    changed(): void;
  };
};

const log = (what: string) => console.info(`recording: ${what}`);

/** In app data: the meetings that had a recording today (recordingService.ts recordedToday). */
const RECORDED_TODAY = 'recorded-today.json';
/** In app data: the main language of the last recording, for one with no attendee list (recording/language.ts). */
const LAST_LANGUAGE = 'last-language.json';

/** A line of the tray menu. */
export type TrayLine = {
  label: string;
  click?: () => void;
  enabled?: boolean;
  submenu?: { label: string; click: () => void }[];
};

const sessionId = () => {
  const now = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  const day = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`;
  const time = `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `${day}-${time}-${randomBytes(3).toString('hex')}`;
};

/**
 * Test build only, before the app is ready: fake devices, so a test never opens a real microphone. Not the fake
 * permission UI: it grants every request past the session's handlers (measured 2026-11-25: video and a foreign
 * page were allowed), and those handlers are what the tests check.
 */
export function testMediaSwitches(): void {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
}

const decideFor = (settings: Settings, event: CalendarEvent | undefined) =>
  matchRules(event, settings.rules as Rule[], settings.gongAddress, settings.ownDomains);

export function startRecording(parts: RecordingParts) {
  const root = join(parts.dir, 'sessions');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const supported = process.platform === 'darwin' || process.platform === 'win32';
  const page = join(parts.rendererDir, 'capture', 'index.html');
  const preload = join(import.meta.dirname, '../preload/capture.cjs');
  // The first-run setup may answer with another spelling of it (modelArrived): the transcription loads from that.
  let modelsDir = parts.modelsDir ?? join(parts.dir, 'models');

  let sttReady = false;
  const spoken = new SpeechQuietTracker();
  // What the microphone watch last said: 'unknown' before it said anything, and when it cannot say.
  let micSaid: 'live' | 'idle' | 'unknown' = 'unknown';
  // The silence before a stop is suggested: the owner's time, until the notices exist, which make it longer
  // after each Keep recording.
  let stopAfterSilenceSec = () => parts.settings().silenceStopSec;
  const stt = createSttService({
    modelsDir: () => modelsDir,
    ...(parts.fakeStt !== undefined && { entry: parts.fakeStt }),
    cuts: sessionCuts,
    isHeld,
    ...(parts.sttIdleMs !== undefined && { idleMs: parts.sttIdleMs }),
    // The voices of the other side while a meeting is recorded: the speech process makes a print of each piece of
    // a phrase and the speakers (services/speakers.ts) tell them apart. Transcribe again, a service of its own
    // below, asks for none.
    voices: {
      wanted: (session) => speakers.wantsPrints(session),
      heard: (session, phrase, prints) => speakers.heard(session, phrase, prints),
    },
    emit(e) {
      if (e.type === 'model') {
        sttReady = e.state === 'ready';
        log(`model ${e.state}${e.detail ? ` ${e.detail}` : ''}`);
      }
      if (e.type === 'failed') log(`transcription failed ${e.reason} ${e.detail}`);
      // The voices of a meeting whose file has its end (speakers.ts); a failure leaves the file as it was.
      if (e.type === 'diarization')
        void speakers.diarized(e.sessionId, e.turns, e.voices).finally(() => deleteWaited());
      if (e.type === 'failed') {
        speakers.failed(e.sessionId);
        deleteWaited();
      }
      if (e.type === 'phrase') parts.live?.phrase(e.sessionId);
      // For how long nobody has spoken, for the stop suggestion (speechQuiet.ts).
      if (e.type === 'phrase') spoken.phrase(e.sessionId, e.phrase.channel, e.phrase.end);
      if (e.type === 'heard') spoken.heard(e.sessionId, e.channel, e.placeSec, e.speaking);
      if (e.type === 'phrase' || e.type === 'heard') {
        const quiet = spoken.quiet(e.sessionId);
        if (quiet) service.speech(e.sessionId, quiet);
      }
      if (e.type === 'done' || e.type === 'failed') spoken.forget(e.sessionId);
      recording.sttEvent(e);
    },
  });

  // The speaker models for an install whose setup finished before they were part of it: only on a click.
  const speakerModelsThere = () =>
    parts.fakeStt !== undefined || modelsInstalled(modelsDir, ['segmentation', 'embedding']);
  let speakerPort: EnsurePort | undefined;
  const speakerModels = createSpeakerModels({
    present: speakerModelsThere(),
    now: () => performance.now(),
    changed() {
      changed();
      parts.speakersChanged?.();
    },
    ensure(progress, signal) {
      speakerPort ??= createModelProcess({
        entry: join(import.meta.dirname, 'modelWorker.js'),
        modelsDir,
        env: sttEnv(process.env),
        set: 'speakers',
      });
      return speakerPort(progress, signal);
    },
  });

  // The second speech model, for Transcribe again: only on a click in the settings (core/models/turbo.ts).
  let turboPort: EnsurePort | undefined;
  const turbo = createTurboModel({
    present: modelsInstalled(modelsDir, ['whisper-turbo', 'vad']),
    now: () => performance.now(),
    changed: (step) => parts.turboChanged?.(step),
    ensure(progress, signal) {
      turboPort ??= createModelProcess({
        entry: join(import.meta.dirname, 'modelWorker.js'),
        modelsDir,
        env: sttEnv(process.env),
        set: 'turbo',
      });
      return turboPort(progress, signal);
    },
  });

  // Who spoke on the Others channel, after the meeting file has its end, and voice memory (off by default).
  const voiceMemory = createAppVoiceMemory({
    appData: parts.dir,
    on: () => parts.settings().voiceMemory,
    cipher: parts.voiceCipher,
    log,
    changed: () => parts.speakersChanged?.(),
  });
  const speakers = createAppSpeakers({
    root,
    settings: parts.settings,
    ready: speakerModelsThere,
    diarize: (session, wavPath, seconds, prints) => stt.diarize(session, wavPath, seconds, prints),
    isHeld,
    edit: (sessionId, change) => meetings.edit(sessionId, change),
    memory: voiceMemory,
    log(line) {
      log(line);
      parts.keep?.(`recording: ${line}`);
    },
    // Still with the transcription, live or caught up after a crash: its voices are not listed or named yet.
    transcribing: (sessionId) => stt.status(sessionId) !== undefined,
  });
  // The voices and names kept for a session go into every render of its file; its end starts the diarization.
  const finishFile = async (id: string, dir: string, phrases: Phrase[], diarize: boolean) => {
    const ok = await meetings.finish(id, dir, speakers.label(dir, phrases));
    if (ok && diarize) speakers.transcribed({ sessionId: id, dir });
    // A file that could not be finished: nothing more of the session is heard in this run.
    else if (!ok) speakers.unhear(id);
    return ok;
  };

  // The meeting that is on now, for the prompt and its rules.
  const onNowAll = () => parts.agenda(new Date()).current;
  const onNow = () => onNowAll()[0];
  // The main language a recording starts with when nobody chose one (core/recording/languageRule.ts).
  const lastLanguage = createLastLanguage({
    read: () => readFileSync(join(parts.dir, LAST_LANGUAGE), 'utf8'),
    write(text) {
      try {
        replaceFile(realDisk, join(parts.dir, LAST_LANGUAGE), text);
      } catch (e) {
        log('last language not kept');
        throw e;
      }
    },
    after(ms, then) {
      const timer = setTimeout(then, ms);
      return () => clearTimeout(timer);
    },
  });
  app.on('will-quit', () => lastLanguage.flush());
  const languageOf = (event: CalendarEvent | undefined): Language =>
    languageFor(event, parts.settings().ownDomains, lastLanguage.get());
  const eventOf = (id: string | undefined) =>
    id === undefined ? undefined : parts.events().find((e) => e.id === id);

  // Every recording ends as a Markdown file in the meetings folder, rendered from its journal as it goes.
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const meetings = startMeetingFiles({
    timeZone,
    settings: parts.settings,
    events: parts.events,
    home: parts.home,
    test: parts.test,
    ...(parts.meetingFinished && { finished: parts.meetingFinished }),
    ...(parts.meetingFilesChanged && { filesChanged: parts.meetingFilesChanged }),
    ...(parts.live && { notesFirst: parts.live.flush }),
    sessions: root,
    // The file shows the voices from its first render on: those heard so far, then those of the split.
    label: (dir, phrases) => speakers.label(dir, phrases),
  });

  // A notice for the owner, never with a title or a file name. The test build logs instead.
  const notice = (body: string) => {
    if (parts.test || !Notification.isSupported()) {
      log('notice');
      return;
    }
    new Notification({ title: 'Anotaçaí', body, silent: true }).show();
  };
  // The tray is made after this, so what changes while it starts is told once it can be.
  const changed = () => setImmediate(() => parts.changed());

  // Sessions a crash or a force quit left recording (task 24): finalized at launch, then caught up below.
  const recovery = createRecovery({
    root,
    openSessions: () => service.openSessions(),
    meetingsFolder: () => meetingsFolderOf(parts.settings(), process.platform, parts.home).path,
    otherFolders: () => {
      const meetingsPath = meetingsFolderOf(parts.settings(), process.platform, parts.home).path;
      return [
        notesFolders(parts.settings(), process.platform, parts.home).daily,
        join(meetingsPath, 'briefs'),
      ];
    },
    notify: notice,
    changed,
    log,
    timeZone,
  });

  // The microphone the owner chose, for every capture window: its name as the settings have it now, and one
  // notification when the system's microphone had to stand in for it.
  const microphone = {
    name: () => parts.settings().microphone,
    opened: microphoneNotice(
      () => parts.settings().microphone,
      (name) => notice(MICROPHONE_NOTICE(name)),
    ),
  };
  let watch: ReturnType<typeof createCallWatch> | undefined;
  let indicator = false;
  let latest: WindowSource | undefined; // the capture of the session that runs, if any
  const lit = new Set<WindowSource>();
  const recording = createAppRecording({
    root,
    createSource() {
      const source: WindowSource = createCaptureSource({
        page,
        preload,
        timers: realTimers,
        tone: parts.test,
        ...(parts.test && parts.tonesForSec !== undefined && { tonesForSec: parts.tonesForSec }),
        microphone,
        lit(on) {
          if (on) lit.add(source);
          else lit.delete(source);
          parts.changed();
        },
      });
      latest = source;
      return source;
    },
    notify(n) {
      // Never the title: a notification can show on a locked screen.
      if (!Notification.isSupported()) return;
      const rule =
        n.rule === undefined ? 'A never-record rule' : `The never-record rule "${n.rule.slice(0, 40)}"`;
      const body =
        n.code === 'neverRecordOn'
          ? 'A meeting that is never recorded is on now. The recording you started goes on.'
          : `${rule} covers the meeting that is on now, so nothing was recorded. You can change the rule in the settings.`;
      new Notification({ title: 'Anotaçaí', body, silent: true }).show();
    },
    current: () => onNowAll(),
    ruleFor(event) {
      const { rules, gongAddress, ownDomains } = parts.settings();
      const list = Array.isArray(rules) ? (rules as Rule[]) : [];
      return list.find(
        (r) =>
          r.effect === 'never-record' && matchRules(event, [r], gongAddress, ownDomains).record === 'never',
      )?.id;
    },
    started(meta) {
      if (meta.language !== undefined) lastLanguage.set(meta.language);
      dictation.recordingStarted();
      meetings.started(
        meta,
        parts.events().find((e) => e.id === meta.eventId),
      );
      parts.live?.started(meta);
    },
    ended(id, held) {
      meetings.ended(id, held);
      // A session that ends held is not transcribed to its end, so nothing else would let go of what its voices
      // sounded like (speakerFlow.ts): nothing of a held session's voices stays in memory.
      if (held) speakers.unhear(id);
    },
    // The one end of every transcript, live or caught up.
    transcribed: (id, phrases, dir) => finishFile(id, dir, phrases, true),
    caughtUp(id, ok) {
      recovery.ended(id, ok);
      if (ok) housekeeping();
    },
    stt,
    sttReady: () => sttReady,
    decide: (request: StartRequest) => decideFor(parts.settings(), request.event),
    callForbidden: () => watch?.forbidden() ?? false,
    indicator(on) {
      indicator = on;
      parts.changed();
    },
    warn: (w) => log(`warning ${w.code}`),
    settings: () => ({ stopAfterSilenceSec: stopAfterSilenceSec() }),
    newSessionId: sessionId,
    timeZone,
    recordedToday: {
      read: () => JSON.parse(readFileSync(join(parts.dir, RECORDED_TODAY), 'utf8')),
      write: (value) => replaceFile(realDisk, join(parts.dir, RECORDED_TODAY), JSON.stringify(value)),
    },
  });
  const service: RecordingService = recording.service;
  // What is in front as the video key is pressed: its title names the recording (macOS, with Accessibility).
  const frontWindow = async () => {
    if (process.platform !== 'darwin' || __E2E__) return videoFactsOf(undefined);
    const helper = createHelper();
    try {
      return videoFactsOf(await helper.run(['front-window']));
    } catch {
      return videoFactsOf(undefined);
    } finally {
      helper.close();
    }
  };
  const control = createRecordingControl({
    supported: () => supported,
    events: parts.events,
    service,
    front: frontWindow,
    language: languageOf,
  });

  // The stop suggestion and not hearing the other side: told once, shown in the tray and the live window.
  // Before the listener below, which rebuilds the tray from what the notices say.
  const notices = connectNotices({
    service,
    platform: process.platform,
    settings: parts.settings,
    notify: notice,
    told(shown) {
      parts.notices?.(shown);
      askOfSilence();
    },
    changed,
    log,
    // No sound from the computer is a notice of a call: not while the watch says that no app has the microphone.
    callLive: () => micSaid !== 'idle',
  });
  stopAfterSilenceSec = notices.stopAfterSec;
  // Copy a recording notice: the clipboard alone, on a press. Never the paste of dictation, never a key event.
  // The test build keeps what would be copied, as it keeps what dictation would paste: its tests run on the
  // owner's Mac, and the owner's clipboard is not theirs to write.
  const copiedInTest: string[] = [];
  const announce = createAnnouncer({
    write: (text) => (parts.test ? void copiedInTest.push(text) : clipboard.writeText(text)),
    running: () => ['recording', 'paused'].includes(service.shown().state),
    changed,
    later: (ms, run) => void setTimeout(run, ms).unref(),
  });
  /**
   * The stop suggestion as a question of the ask window, while it holds and no other question is on the screen
   * (the end of a call has the window first: its recording is about to stop by itself).
   */
  function askOfSilence(): void {
    const suggested = notices.shown().some((n) => n.code === 'stopSuggested');
    if (!suggested) parts.ask?.close('silence');
    else if (parts.ask?.kind() === undefined)
      parts.ask?.show({ kind: 'silence', forSec: notices.stopAfterSec() });
  }
  // A dead stream of the capture: told once in a recording, logged each time (healthNotice.ts).
  const healthSeen: string[] = []; // the test build's record of them
  const health = createHealthTeller({ notify: notice, log });
  service.on((e) => {
    if (e.type === 'change') {
      parts.changed();
      watch?.look();
    }
    health(e);
    if (e.type === 'health' && parts.test) healthSeen.push(healthLine(e));
    if (e.type === 'ended') {
      log(`ended${e.failure ? ` ${e.failure}` : ''}${e.held ? ' held' : ''}`);
      // Counts only, for the silence threshold, which is not calibrated (levelCounts.ts).
      if (e.levels) log(levelsLine(e.levels));
      housekeeping();
    }
  });

  // Held sessions: the owner's Keep or Delete, from the tray or the Recording page (heldService.ts).
  const held = createHeld({
    root,
    service,
    catchUp: () => void recording.catchUp(root),
    emptyTranscript: (id) => meetings.edit(id, (text) => replaceOwnedSection(text, 'Transcript', '')),
    notify: notice,
    changed: () => {
      changed();
      parts.heldChanged?.();
    },
    log,
    timeZone,
  });
  /** The owner's choice for a held session. A delete also forgets what was heard of its voices in this run. */
  const decideHeld = async (sessionId: string, choice: 'keep' | 'delete'): Promise<boolean> => {
    const decided = await held.decide(sessionId, choice);
    if (choice === 'delete') speakers.forget(sessionId);
    return decided;
  };

  // Delete this recording, from the three places that offer it (core/recording/deleteRecording.ts). The meeting
  // file goes through MeetingFiles, in turn with every other write, found by its id; its pictures by the checked
  // folder of that id; the rest by the rule of the held delete. A request is refused without parts.deletion.
  const deletion = createRecordingDelete({
    root,
    platform: process.platform,
    known(dir, id) {
      const m = readManifest(dir, realDisk);
      return m?.sessionId === id ? { title: m.title, startedAt: m.startedAt } : undefined;
    },
    isHeld,
    status: () => service.status(),
    finishing: (id) =>
      finishingNow({ open: service.openSessions(), redo: redo.running(), voices: speakers.running() }, id),
    offered: (place, id) => parts.deletion?.offered(place, id) ?? false,
    folder: () => meetingsFolderOf(parts.settings(), process.platform, parts.home).path,
    confirm: (facts, place) => parts.deletion?.confirm(facts, place) ?? Promise.resolve(false),
    async trashFile(id) {
      const move = parts.deletion?.trash;
      if (!move) return { ok: false, why: 'trash-refused' };
      return fileTrashResult(await meetings.trash(id, move));
    },
    fileThere: async (id) => fileThere(await meetings.has(id)),
    async trashImages(id) {
      const move = parts.deletion?.trash;
      if (!move) throw new Error('no Trash');
      return trashImageFolder(
        meetingsFolderOf(parts.settings(), process.platform, parts.home).path,
        id,
        move,
      );
    },
    erase: (dir) => eraseSession(dir),
    forget(id) {
      speakers.forget(id);
      parts.deletion?.forget(id);
      housekeeping();
    },
    notify: notice,
    changed: () => parts.deletion?.changed(),
    log,
  });
  /** A transcript, a second one or the voices may have ended: a delete that waited for it is done now. */
  const deleteWaited = () =>
    setImmediate(() => void deletion.look().catch(() => log('delete: a waiting one failed')));
  service.on((e) => {
    if (e.type === 'ended') deleteWaited();
  });

  // Audio and video files dropped on the popover or picked from the tray, decoded in a hidden window of their own;
  // on macOS a video is made a WAV by afconvert first (videoImport.ts).
  const decodePage = join(parts.rendererDir, 'decode', 'index.html');
  const staging = join(parts.dir, 'importing');
  const imports = createImports({
    root,
    staging,
    decode: videoFirst({
      platform: process.platform,
      staging,
      decode: createDecoder({
        page: decodePage,
        preload: join(import.meta.dirname, '../preload/decode.cjs'),
      }),
      convert: afconvert(),
      newName: () => `video-${randomBytes(8).toString('hex')}`,
    }),
    decide: () => decideFor(parts.settings(), undefined),
    catchUp: (r) => recording.catchUp(r),
    newSessionId: sessionId,
    timeZone,
    log,
  });
  const importFile = async (path: string): Promise<ImportResult> => {
    const result: ImportResult = await imports
      .importFile(path)
      .catch(() => ({ ok: false, message: IMPORT_MESSAGES.notSaved }));
    if (!result.ok) notice(result.message);
    return result;
  };
  async function pickAndImport(): Promise<void> {
    app.focus({ steal: true });
    const picked = await dialog.showOpenDialog({
      title: 'Import audio or video',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio and video', extensions: [...IMPORT_FORMATS] }],
    });
    for (const path of picked.canceled ? [] : picked.filePaths) await importFile(path);
  }

  // A kept meeting transcribed again, with the other model when it is installed.
  const otherModel = () =>
    modelsInstalled(modelsDir, ['whisper-turbo', 'vad'])
      ? ('whisper-turbo' as const)
      : ('parakeet-v3' as const);
  const redo = createRetranscribe({
    createStt: (_model, emit) =>
      createSttService({
        modelsDir: () => modelsDir,
        ...(parts.fakeStt !== undefined && { entry: parts.fakeStt }),
        cuts: sessionCuts,
        isHeld,
        emit,
        journalDir: (dir) => join(dir, REDO),
      }),
    model: otherModel,
    finish: (id, dir, phrases) => finishFile(id, dir, phrases, false),
    notify: notice,
    changed() {
      offered = retranscribable(root);
      changed();
      deleteWaited();
    },
    log,
  });

  // Audio that retention lets go, once its transcript is on disk; and what the tray offers to transcribe again.
  let offered: ReturnType<typeof retranscribable> = [];
  function housekeeping(): void {
    try {
      const gone = sweepAudio({
        root,
        clockFile: join(parts.dir, 'retention-clock.json'),
        now: new Date(),
        keepDays: parts.settings().audioRetention,
        open: [...service.openSessions(), ...redo.running(), ...speakers.running()],
      });
      if (gone.length > 0) log(`audio deleted ${gone.length}`);
    } catch {
      log('audio sweep failed');
    }
    try {
      offered = retranscribable(root);
    } catch {
      offered = [];
    }
    changed();
  }
  // Meetings kept in app data while their folder was missing go into it once it is there: at launch (below), on
  // this timer, and when the folder setting names another folder.
  const kept = createKeptDelivery({
    root,
    files: meetings,
    folder: () => meetingsFolderOf(parts.settings(), process.platform, parts.home).path,
  });
  const keptWaiting = ({ waiting }: { waiting: string[] }) => {
    if (waiting.length > 0) log(`kept meetings waiting ${waiting.length}`);
  };
  const sweepTimer = setInterval(() => {
    housekeeping();
    void kept.timer().then(keptWaiting, () => log('kept meetings not delivered'));
  }, 6 * 3600_000);
  sweepTimer.unref();

  // The ad hoc prompt, as a notification with a click to record.
  let shown: Notification | undefined;
  // A meeting under an auto-record rule records by itself when the watch sees the call (recordingService.ts):
  // the indicator is on as for any recording, and the owner is told, never with the title, with a way to stop.
  let autoStarts = 0; // for the test build
  function startedByRule(): void {
    autoStarts++;
    if (parts.test || !Notification.isSupported()) {
      log('started by a rule');
      return;
    }
    // Notification buttons are macOS only; on Windows a click on the notification stops it.
    const mac = process.platform === 'darwin';
    const n = new Notification({
      title: 'Anotaçaí',
      body: mac ? 'Recording started by a rule' : 'Recording started by a rule. Click to stop.',
      silent: true,
      ...(mac && { actions: [{ type: 'button' as const, text: 'Stop' }] }),
    });
    n.on('action', () => void service.stop());
    n.on('click', () => {
      if (mac) parts.openPopover?.();
      else void service.stop();
    });
    n.show();
  }
  function callOffered(o: Offer): void {
    void recording.offered(o, { ask: offer, started: startedByRule });
  }

  function offer(o: Offer): void {
    // An offer that took its time (a start by a rule that was refused): the call may be over by now.
    if (watch?.micLive() === false) return;
    // The window first: it stays until it is answered. The notification is the second place the offer shows.
    parts.ask?.show({
      kind: 'record',
      ...(o.event && { event: o.event }),
      gongOnCall: o.gongOnCall,
      language: languageOf(eventOf(o.event?.id)),
    });
    if (parts.test || !Notification.isSupported()) return;
    shown?.close();
    // Never the meeting's title: a notification can show on a locked screen.
    const lines = ['Your microphone is on.'];
    if (o.record === 'auto') lines.push('An auto-record rule matches the meeting that is on.');
    if (o.gongOnCall) lines.push('Gong is on this call');
    const n = new Notification({ title: 'Record this call?', body: lines.join('\n'), silent: true });
    const shownAt = realClock.monotonic();
    n.on('click', () => {
      if (offerClick(shownAt, realClock.monotonic()) === 'open') {
        if (parts.openPopover) parts.openPopover();
        else log('card too old');
        return;
      }
      parts.startClicked?.();
      offerAnswers.record(o.event?.id);
    });
    n.on('close', () => watch?.dismissed());
    n.show();
    shown = n;
  }
  /** The answers to the offer, from the ask window or from a click on the notification. */
  const offerAnswers = {
    record(eventId: string | undefined, language?: Language): void {
      parts.ask?.close('record');
      // The notification asked the same: it goes too, so a later click on it does not start another recording.
      shown?.close();
      void control.start(eventId, language).then((r) => {
        if (r.ok) return;
        log(`start refused ${r.code}`);
        // Record was pressed and nothing records: the popover shows what there is.
        parts.openPopover?.();
      });
    },
    /**
     * The question as it would be asked now: about the meeting that is on now, or about none. Nothing when that
     * meeting is never recorded, or the call was live under such a rule.
     */
    fresh(): Ask | undefined {
      const event = onNow();
      const decision = decideFor(parts.settings(), event);
      if (decision.record === 'never' || watch?.forbidden()) return undefined;
      return {
        kind: 'record',
        ...(event && { event: { id: event.id, title: event.title } }),
        gongOnCall: decision.gongOnCall,
        language: languageOf(event),
      };
    },
    /** Not this call: it is not offered again. */
    skip(): void {
      shown?.close();
      watch?.dismissed();
    },
  };

  // A recording whose call is over is stopped, after a question that says so (callEnd.ts).
  let endedStops = 0; // for the test build
  let endedSession: string | undefined; // the recording that was stopped here last
  const callEnd = createCallEndWatch({
    timers: realTimers,
    now: realClock.monotonic,
    on: () => parts.settings().stopWhenCallEnds,
    ask(stopInMs) {
      parts.ask?.show({ kind: 'call-ended', stopInSec: stopInMs / 1000 });
    },
    unask() {
      parts.ask?.close('call-ended');
      askOfSilence(); // the window is free again
    },
    showing: () => parts.ask?.kind() === 'call-ended',
    stop() {
      endedStops++;
      log('stopped: the call ended');
      endedSession = service.status().sessionId;
      service.stop();
      if (parts.test || !Notification.isSupported()) return;
      // Never the title: a notification can show on a locked screen.
      new Notification({
        title: 'Anotaçaí',
        body: 'Recording stopped: the call ended.',
        silent: true,
      }).show();
    },
  });
  service.on((e) => {
    if (e.type === 'change') callEnd.status(e.status);
  });
  // The watch of the window of a call (below), and what it did about the People panel in the call that is on:
  // People is opened once in a call, whatever recordings run in it, and a helper lives only as long as a
  // recording does, so it is kept here (core/transcript/peopleOnce.ts). A helper that runs is told when it changes.
  let teamsWatch: { stop(): void; tell(): void } | undefined;
  const peopleOnce = createPeopleOnce({
    timers: realTimers,
    changed() {
      // When a call is taken to be over goes to the kept log, to be read against real calls: fixed words.
      if (peopleOnce.may()) {
        log('teams: call over, people may be opened again');
        parts.keep?.('recording: teams: call over, people may be opened again');
      }
      teamsWatch?.tell();
    },
  });
  /** What the microphone watch says goes to the offer and to the end of a call alike. */
  const heard = (on: boolean) => {
    micSaid = on ? 'live' : 'idle';
    peopleOnce.mic(micSaid);
    watch?.mic(on);
    callEnd.mic(on ? 'live' : 'idle');
    notices.look();
  };
  const micUnknown = () => {
    micSaid = 'unknown';
    peopleOnce.mic('unknown');
    callEnd.mic('unknown');
    notices.look();
  };

  let micWatch: { stop(): void } | undefined;
  // Windows only: whether the registry can be read, for the settings.
  let micState: MicWatchState | undefined;
  const micExport = join(parts.dir, 'mic-watch.reg');
  // The test build has the watch too, with no microphone: the test says when a call is live (test.mic).
  if (supported)
    watch = createCallWatch({
      timers: realTimers,
      now: realClock.monotonic,
      context() {
        const event = onNow();
        return watchContext(service.status(), decideFor(parts.settings(), event), event, indicator);
      },
      offer: callOffered,
      // The question about a call goes with the call.
      over: () => parts.ask?.close('record'),
    });
  if (watch && !parts.test) {
    micWatch =
      process.platform === 'darwin'
        ? startMicWatch({
            spawn: () =>
              spawn(helperPath(), ['mic', 'watch'], {
                env: helperEnv(process.env),
                stdio: ['pipe', 'pipe', 'ignore'],
              }),
            timers: realTimers,
            live: heard,
            unknown: micUnknown,
            log,
          })
        : startWinMicWatch({
            // In app data, which only the owner can open; removed after each read.
            read: regRead({ env: process.env, temp: micExport }),
            clear: regClear(micExport),
            timers: realTimers,
            own: ownPaths(process.execPath),
            live: heard,
            // A registry that cannot be read does not say that the microphone is idle.
            unknown: micUnknown,
            state: (s) => {
              micState = s;
              parts.micWatchChanged?.();
            },
            log,
          });
  }

  // The window of a call (Microsoft Teams on macOS): who it shows as speaking is read while a recording runs,
  // to name its voices (core/transcript/callWindow.ts). The helper runs only then, and only while the owner has
  // that on. The test build has no helper: a test says what the window showed (test.window).
  const seenInWindow = (read: Omit<WindowRead, 'at'>): void => {
    const status = service.status();
    // Not once the owner turned it off, whatever the helper still says before it is stopped. And not while it
    // is paused: nothing is recorded then, and its clock stands still.
    if (!parts.settings().callWindowNames) return;
    if (status.state !== 'recording' || status.sessionId === undefined) return;
    speakers.seen(
      { sessionId: status.sessionId, dir: join(root, status.sessionId) },
      { ...read, at: status.recordedMs / 1000 },
    );
  };
  /** The people on the invite of the recording that runs, by name: a caption by one of them can be told. */
  const invitedNames = (): string[] => {
    const { sessionId } = service.status();
    if (sessionId === undefined) return [];
    try {
      const saved = JSON.parse(readFileSync(join(root, sessionId, FRONT_FILE), 'utf8')) as SavedFront;
      const people = [
        ...(saved.front.attendees ?? []),
        ...(saved.front.organizer ? [saved.front.organizer] : []),
      ];
      return [
        ...new Set(people.flatMap((p) => (typeof p.name === 'string' && p.name.trim() ? [p.name] : []))),
      ];
    } catch {
      return []; // no invite, or a front that cannot be read: the People panel still tells
    }
  };
  // Asked for once, ever: macOS shows its own question, and the answer is the owner's to give in System Settings.
  const askedAccessibility = join(parts.dir, 'call-window-asked');
  const cannotLook = (code: string): void => {
    if (code !== 'not-trusted' || existsSync(askedAccessibility)) return;
    try {
      writeFileSync(askedAccessibility, '');
    } catch {
      return; // not asked when it cannot be remembered: the question would come at every recording
    }
    const helper = createHelper();
    void helper
      .run(['accessibility', 'request'])
      .catch(() => log('teams-watch-ask'))
      .finally(() => helper.close());
  };
  const watchCallWindow = (state: string): void => {
    const wanted =
      process.platform === 'darwin' &&
      !parts.test &&
      parts.settings().callWindowNames &&
      (state === 'recording' || state === 'paused');
    if (wanted && !teamsWatch)
      teamsWatch = startTeamsWatch({
        spawn: () =>
          spawn(helperPath(), ['teams', 'watch'], {
            env: helperEnv(process.env),
            stdio: ['pipe', 'pipe', 'ignore'],
          }),
        timers: realTimers,
        names: invitedNames,
        // The owner's switch, read each time the helper is told: off, the helper presses nothing.
        opens: () => parts.settings().callWindowOpensPeople && peopleOnce.may(),
        allows: () => parts.settings().callWindowOpensPeople,
        // What the helper did about the People panel goes to the log that is kept: a line of words, no name.
        did(code) {
          const line = peopleNoteLine(code);
          if (line === undefined) return;
          // Whatever it did, the panel of this call is settled: no helper opens it again before the call is over.
          peopleOnce.did();
          log(line);
          parts.keep?.(`recording: ${line}`);
        },
        // What the helper's clock says is not used: the recording's own clock is, when the line comes.
        read: ({ at: _, ...read }) => seenInWindow(read),
        cannot: cannotLook,
        log,
      });
    if (!wanted && teamsWatch) {
      teamsWatch.stop();
      teamsWatch = undefined;
    }
  };
  service.on((e) => {
    if (e.type === 'change') watchCallWindow(e.status.state);
  });

  // Sleep and wake (rulings FK and FM): a resume alone is not a wake of the owner.
  const gate = createWakeGate({
    timers: realTimers,
    idleSec: () => powerMonitor.getSystemIdleTime(),
    suspend() {
      service.suspend();
      callEnd.sleep();
      // Nothing stays open through the sleep: the wake reacquires both channels, a resume opens them again.
      void latest?.sleep();
    },
    wake() {
      service.wake();
      callEnd.wake();
    },
  });
  powerMonitor.on('suspend', gate.suspend);
  powerMonitor.on('resume', gate.resume);
  powerMonitor.on('unlock-screen', gate.unlocked);
  powerMonitor.on('user-did-become-active', gate.unlocked);

  // Without a model nothing is transcribed, so the tray says nothing of recovering until one is there.
  let modelExpected = parts.fakeStt !== undefined || modelsInstalled(modelsDir);
  if (modelExpected) stt.load('parakeet-v3');
  else log('no model');
  // Sessions of earlier runs that were finished but not transcribed; they wait for the model. Before them,
  // meetings that were kept in app data go into the folder if it is back.
  // Before them, what a crash left of an import or a re-transcription goes, and recordings a crash cut off are
  // finalized, so the catch-up takes them like any stopped one.
  imports.clearStaging();
  redo.clearLeftovers(root);
  // What a crash left in the middle of a delete: its folder is emptied before anything else reads the sessions.
  const erased = finishErasing(root);
  if (erased > 0) log(`delete: finished ${erased}`);
  // Deletes that a crash, a quit or a failed move cut off are finished first, then recovery and the catch-up
  // (which skip their folders meanwhile, sessionDir.ts DELETING).
  const steps = () =>
    launchSteps({
      recover: () => recovery.run(),
      deliverKept: () => meetings.deliverKept(root),
      catchUp: () => recording.catchUp(root),
      // Running from the moment the call returns, though their WAV is still being written.
      resume: () => void speakers.resume(),
      sweep: housekeeping,
      log,
    });
  void launchAfterDeletes(pendingDeletes(root).length, deletion.finishPending, steps, log);

  // The app quits once nothing is left to write (FH): a recording is stopped and its files closed first. A
  // transcription that runs is caught up at the next launch.
  let quitting = false;
  app.on('before-quit', (event) => {
    if (recording.quitReady()) {
      gate.stop();
      micWatch?.stop();
      teamsWatch?.stop();
      watch?.stop();
      callEnd.stop();
      stt.stop();
      return;
    }
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    service.stop();
    const check = () => {
      if (!recording.quitReady()) return;
      off();
      app.quit();
    };
    const off = service.on(check);
    // A meeting file that is being finished is waited for, up to FINAL_WAIT_MS.
    void recording.finalsWritten().then(check);
  });

  // Dictation: a capture window of its own with the microphone alone, a speech process of its own, and the
  // paste through the helper (macOS) or the key script (Windows). The test build keeps what would be pasted,
  // and plays and grabs nothing.
  const pastedInTest: string[] = [];
  const winKeys = process.platform === 'win32' && !parts.test ? createWinKeys() : undefined;
  // On Windows the paste is started when a dictation begins, so that it is ready when the text is.
  let waiting: WaitingPaste | undefined;
  async function winPaste(keys: NonNullable<typeof winKeys>, text: string) {
    const paste = waiting ?? keys.startPaste();
    waiting = undefined;
    let result: ReturnType<typeof pasteResultOf>;
    try {
      result = pasteResultOf(await paste.send(text));
    } catch {
      result = 'no-keys';
    }
    // The script never had the text: it is put on the clipboard here, as the notice says it is.
    if (result === 'no-keys') clipboard.writeText(text);
    return result;
  }
  const dictation = createAppDictation({
    timers: realTimers,
    now: () => Date.now(),
    modelReady: () => parts.fakeStt !== undefined || modelsInstalled(modelsDir, ['parakeet-v3', 'vad']),
    recording: () => recordingRefusesDictation(service.shown().state),
    createSource: () =>
      createCaptureSource({ page, preload, timers: realTimers, tone: parts.test, microphone }),
    spawnWorker: (handlers) =>
      forkWorker(parts.fakeStt ?? join(import.meta.dirname, 'stt.js'), modelsDir, handlers),
    vocabulary: (text) => applyVocabulary(text, parts.settings().vocabulary),
    async paste(text) {
      if (parts.test) {
        pastedInTest.push(text);
        return 'pasted';
      }
      if (winKeys) return winPaste(winKeys, text);
      const helper = createHelper();
      try {
        return pasteResultOf(await helper.run(['paste'], text));
      } catch {
        return 'failed';
      } finally {
        helper.close();
      }
    },
    ...(winKeys && {
      ready: {
        prepare() {
          waiting?.drop();
          waiting = winKeys.startPaste();
        },
        drop() {
          waiting?.drop();
          waiting = undefined;
        },
      },
    }),
    sound() {
      if (parts.settings().dictationSound && !parts.test) shell.beep();
    },
    escape: {
      on(cancel) {
        if (!parts.test && !globalShortcut.isRegistered('Escape')) globalShortcut.register('Escape', cancel);
      },
      off() {
        if (!parts.test && globalShortcut.isRegistered('Escape')) globalShortcut.unregister('Escape');
      },
    },
    notify: (n) => {
      // The code alone, so that a press that did nothing can be read afterwards.
      parts.keep?.(`recording: dictation: ${n}`);
      notice(DICTATION_NOTICES[n]);
    },
    live: () => parts.dictationStrip !== undefined && parts.settings().dictationLive,
    show: (view) => parts.dictationStrip?.(view),
    changed: () => parts.changed(),
    log,
  });
  app.on('will-quit', () => dictation.close());
  // A paused recording lets dictation go on; one that goes on again takes a listening dictation away.
  service.on((e) => {
    if (e.type === 'change') dictation.recordingChanged();
  });

  return {
    control,
    service,
    /** The main language a recording of this meeting, or of none, would start with. */
    languageFor: languageOf,
    /** Copy a recording notice (core/recording/announce.ts): the press, and the entries of the popover. */
    announce: {
      copy: announce.copy,
      entries: () => announce.entries(service.status().language, true),
    },
    /**
     * The owner changed the main language of the recording that runs, in the live window: into the session, its
     * meeting file, and the last one used. False when no recording runs.
     */
    setLanguage(language: Language): boolean {
      const { sessionId } = service.status();
      if (!service.setLanguage(language)) return false;
      if (sessionId !== undefined) meetings.language(sessionId, language);
      lastLanguage.set(language);
      return true;
    },
    /** The dictation key's press and release, and what it is doing, for the hotkeys and the tray. */
    dictation: {
      down: dictation.down,
      up: dictation.up,
      cancel: dictation.cancel,
      phase: dictation.phase,
    },
    /** The voices of the meetings and their names, for the naming page of the settings. */
    speakers,
    /** The download of the speaker models, while they are missing and voices would be told apart. */
    speakerModels: {
      step: () => (modelExpected || sttReady ? speakerModels.step() : undefined),
      start: speakerModels.start,
      pause: speakerModels.pause,
    },
    /** For the live window: the file of a session changed in turn with the other writes (MeetingFiles.edit). */
    editMeeting: meetings.edit,
    renameMeeting: meetings.rename,
    /** For the settings: the meetings folder in use and its sync service. */
    folders() {
      const { path, sync } = meetingsFolderOf(parts.settings(), process.platform, parts.home);
      return { meetings: path, ...(sync !== undefined && { sync }) };
    },
    /** For the settings: the names of the microphones that are connected. */
    microphones: microphoneLister({ page, preload, timers: realTimers, tone: parts.test }),
    /** Windows: whether the microphone watch can read the registry; undefined before its first read and elsewhere. */
    micWatch: () => micState,
    /** For the tray: the session's status, or recording while a capture may still capture. */
    shown: () => trayStatus(service.shown(), lit.size > 0),
    /** The first-run setup put the model in place: the transcription loads it and catches up. */
    modelArrived: modelArrivedFor(recording, root, {
      modelsAt: (dir) => {
        modelsDir = dir;
        modelExpected = true;
      },
      load: (model) => stt.load(model),
    }),
    /** Rules, settings or the calendar changed. */
    contextChanged() {
      callEnd.look(); // the setting may have changed
      watchCallWindow(service.status().state); // and so may the one for the window of a call: stopped at once
      teamsWatch?.tell(); // or whether it may open the People panel: told at once
      recording.contextChanged(onNowAll());
      watch?.look();
      void kept.settingsChanged().then(keptWaiting, () => log('kept meetings not delivered'));
    },
    /** Each tick of the display clock: a meeting may have come on as time passed. */
    tick() {
      recording.tick();
      watch?.look();
    },
    /** Lines for the tray menu: the recording that runs, recovery, import and transcribing again. */
    menu(): TrayLine[] {
      const { state } = service.shown();
      const lines: TrayLine[] = notices
        .menu()
        .map(({ label, action }) =>
          action ? { label, click: () => void notices.press(action) } : { label, enabled: false },
        );
      if (state === 'recording')
        lines.push(
          { label: 'Pause recording', click: () => void service.pause() },
          { label: 'Stop recording', click: () => void service.stop() },
        );
      if (state === 'paused')
        lines.push(
          { label: 'Resume recording', click: () => void service.resume() },
          { label: 'Stop recording', click: () => void service.stop() },
        );
      for (const { language, label } of announce.entries(service.status().language))
        lines.push({ label, click: () => void announce.copy(language) });
      // Never the title in the tray: the Recording page shows it.
      for (const h of held.shown())
        lines.push({
          label: `Held recording of ${h.startedAt.slice(0, 10)} ${h.startedAt.slice(11, 16)}`,
          submenu: [
            { label: 'Keep and transcribe it', click: () => void decideHeld(h.sessionId, 'keep') },
            { label: 'Delete it', click: () => void decideHeld(h.sessionId, 'delete') },
          ],
        });
      const speakerLine = speakerModelLine(
        speakerModels.step(),
        modelExpected || sttReady,
        speakerModels.start,
      );
      if (speakerLine) lines.push(speakerLine);
      const recovering = modelExpected || sttReady ? recovery.line() : undefined;
      if (recovering) lines.push({ label: recovering, enabled: false });
      // The menu leaves the app in front as it was, so the recording is named after its window.
      if (state === 'idle' && supported)
        lines.push({
          label: "Record a video's sound",
          click: () => {
            parts.startClicked?.();
            void control.toggleVideo();
          },
        });
      lines.push({ label: 'Import audio or video...', click: () => void pickAndImport() });
      if (redo.running().length > 0) lines.push({ label: 'Transcribing a meeting again...', enabled: false });
      else if (offered.length > 0)
        lines.push({
          label: 'Transcribe again',
          submenu: offered.map((m) => ({
            label: `${Array.from(m.title).slice(0, 40).join('')} (${m.startedAt.slice(0, 10)})`,
            click: () => void redo.start(m.sessionId, m.dir),
          })),
        });
      return lines;
    },
    importFile,
    /** The second speech model, for the Recording page. */
    turbo: {
      step: () => turbo.step(),
      start() {
        turbo.start();
        return turbo.step();
      },
      pause() {
        turbo.pause();
        return turbo.step();
      },
    },
    /** Delete this recording: a request from one of the three places, and what became of it. */
    deletion: {
      request: deletion.request,
      view: deletion.view,
      asked: deletion.asked,
      mayOffer: deletion.mayOffer,
    },
    /** The held sessions and the owner's choice, for the Recording page. */
    held: {
      list: () => held.list(),
      async decide(sessionId: string, choice: 'keep' | 'delete') {
        await decideHeld(sessionId, choice);
        return held.list();
      },
    },
    /** For the live window. */
    notices: { shown: notices.shown, press: notices.press },
    /** For the ask window: what the owner answered to the offer of a call. */
    offer: offerAnswers,
    /** For the ask window: Keep recording, when the call seems to be over. `stopped`: this one was stopped by it. */
    callEnded: { keep: () => callEnd.keep(), stopped: (sessionId: string) => sessionId === endedSession },
    test: {
      root,
      /** The window of a call was read, as the helper would say: who its panel or its captions show as speaking. */
      window: seenInWindow,
      page,
      captureWindows: () => captureWindows(page),
      /** What dictation would have pasted. */
      pasted: () => [...pastedInTest],
      /** What Copy a recording notice would have put on the clipboard. */
      copied: () => [...copiedInTest],
      suspend: gate.suspend,
      wake: gate.unlocked,
      decodeWindows: () => decodeWindows(decodePage),
      retranscribe: redo,
      offered: () => offered,
      /** A call goes live or idle, as the microphone watch would say. */
      mic: (live: boolean) => heard(live),
      endedStops: () => endedStops,
      /** The dead streams the capture found, as their log lines. */
      health: () => [...healthSeen],
      autoStarts: () => autoStarts,
    },
  };
}

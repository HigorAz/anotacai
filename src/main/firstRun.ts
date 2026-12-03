import { homedir } from 'node:os';
import { join } from 'node:path';
import { app, dialog, systemPreferences } from 'electron';
import type { AccountId } from '../core/calendar/accounts.ts';
import type { CalendarView } from '../core/calendar/view.ts';
import { createFirstRun, type FirstRun } from '../core/firstRun/firstRun.ts';
import type { SettingsService } from '../core/settings/service.ts';
import { pushToWindows } from './ipc.ts';
import { createModelProcess } from './services/modelProcess.ts';
import { modelsInstalled } from './services/sttModel.ts';
import { sttEnv } from './services/sttService.ts';
import type { Windows } from './windows.ts';

// The first-run window in the app: the steps of core/firstRun with the system's own calls. The download runs in
// a utility process of its own (modelWorker.js); the models folder is the app's, under its data folder.

export type FirstRunParts = {
  dir: string; // app data
  rendererDir: string;
  windows: Windows;
  settings: SettingsService;
  calendar: {
    windowView(now: Date): CalendarView;
    allow(): Promise<void>;
    connect(account: AccountId, id?: string): Promise<void>;
  };
  /** The model is in place in this models folder: the transcription loads it and catches up on what waits. */
  arrived(dir: string): void;
  /** The tray's line about the model changed. */
  changed(): void;
  /** The test build: the microphone is a fake and the model comes from the test's server. */
  test?: { microphone: { status(): string; ask(): Promise<unknown> }; env: Record<string, string> };
};

const realMicrophone = {
  status: () => systemPreferences.getMediaAccessStatus('microphone'),
  // macOS only, and only for a click: microphoneStep offers it nowhere else.
  ask: () => systemPreferences.askForMediaAccess('microphone'),
};

export function startFirstRun(parts: FirstRunParts): FirstRun {
  const modelsDir = join(parts.dir, 'models');
  const { windows } = parts;
  const ensure = createModelProcess({
    entry: join(import.meta.dirname, 'modelWorker.js'),
    modelsDir,
    env: { ...sttEnv(process.env), ...parts.test?.env },
  });
  return createFirstRun({
    platform: process.platform,
    home: homedir(),
    meetingsFolder: () => parts.settings.current().meetingsFolder,
    calendar: {
      view: () => parts.calendar.windowView(new Date()),
      allow: () => parts.calendar.allow(),
      connect: (account, id) => parts.calendar.connect(account, id),
    },
    microphone: parts.test?.microphone ?? realMicrophone,
    async chooseFolder(current) {
      const window = windows.get('firstrun');
      const options = {
        title: 'Folder for meeting notes',
        defaultPath: current,
        properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
      };
      return window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options);
    },
    saveFolder(patch) {
      const { problems } = parts.settings.set(patch);
      if (problems.length > 0) console.info('first run: the folder was not saved');
    },
    ensure,
    now: () => performance.now(),
    // By the sizes of the files: hashing 671 MB is ensureModel's work, when the owner clicks.
    present: modelsInstalled(modelsDir),
    arrived: parts.arrived,
    modelChanged: parts.changed,
    window: {
      show() {
        const window = windows.open('firstrun');
        app.focus({ steal: true });
        window.show();
        window.focus();
      },
      close: () => windows.close('firstrun'),
      isOpen: () => windows.get('firstrun') !== undefined,
      push: (view) => pushToWindows(parts.rendererDir, 'firstrun:changed', view),
    },
  });
}

import type { AccountId } from '../calendar/accounts.ts';
import type { CalendarView } from '../calendar/view.ts';
import { defaultSettings } from '../settings/schema.ts';
import { createModelSetup, type EnsurePort, MODEL_SIZE } from './modelSetup.ts';
import {
  calendarStep,
  chosenFolder,
  connectable,
  type FirstRunView,
  meetingsFolderOf,
  microphoneStep,
  needsSignIn,
} from './view.ts';

// The first-run window's steps: what each click does, and what the window is told. Every request to the system
// (the calendar, the microphone, a folder dialog, the download) is the answer to a click on its own button;
// opening or reading the window asks for nothing.

export type FirstRunDeps = {
  platform: string;
  home: string;
  /** As saved; undefined until the owner chooses one. */
  meetingsFolder: () => string | undefined;
  calendar: {
    view(): CalendarView;
    allow(): Promise<void>;
    /** Signs in to one more account of a service, or again to the one named. */
    connect(account: AccountId, id?: string): Promise<void>;
  };
  /** Electron's getMediaAccessStatus and askForMediaAccess, for the microphone. */
  microphone: { status(): string; ask(): Promise<unknown> };
  chooseFolder(current: string): Promise<{ canceled: boolean; filePaths: string[] }>;
  saveFolder(patch: { meetingsFolder: string }): void;
  ensure: EnsurePort;
  now: () => number;
  /** The model is in place already. */
  present: boolean;
  /** The model arrived, in this models folder: the transcription loads it and catches up. */
  arrived: (dir: string) => void;
  /** Whether the model is missing changed, so the tray's line did. */
  modelChanged: () => void;
  window: { show(): void; close(): void; isOpen(): boolean; push(view: FirstRunView): void };
};

export type FirstRun = ReturnType<typeof createFirstRun>;

export function createFirstRun(deps: FirstRunDeps) {
  const setup = createModelSetup({
    ensure: deps.ensure,
    now: deps.now,
    changed(step) {
      if (step.state === 'ready') deps.modelChanged();
      refresh();
    },
    arrived: deps.arrived,
    present: deps.present,
  });

  function view(): FirstRunView {
    const settings = { ...defaultSettings(), meetingsFolder: deps.meetingsFolder() };
    return {
      platform: deps.platform,
      folder: meetingsFolderOf(settings, deps.platform, deps.home),
      calendar: calendarStep(deps.calendar.view()),
      // Left out when there is none, so a window of a build without a registration is as it was.
      ...(connectable(deps.calendar.view()).length > 0 && { connect: connectable(deps.calendar.view()) }),
      microphone: microphoneStep(deps.microphone.status(), deps.platform),
      model: setup.step(),
      size: MODEL_SIZE.text,
    };
  }

  function refresh(): void {
    if (deps.window.isOpen()) deps.window.push(view());
  }

  const open = () => deps.window.show();

  return {
    open,
    refresh,
    view,
    /** For the tray, while the model is missing. */
    trayLine: () =>
      setup.step().state === 'ready' ? undefined : { label: 'Set up Anotaçaí...', click: open },
    handlers: {
      'firstrun:get': view,
      'firstrun:download'() {
        setup.start();
        return view();
      },
      'firstrun:pause'() {
        setup.pause();
        return view();
      },
      async 'firstrun:calendar'() {
        const step = calendarStep(deps.calendar.view());
        if (step === 'allow') await deps.calendar.allow();
        else if (step === 'sign-in') {
          const again = needsSignIn(deps.calendar.view());
          if (again) await deps.calendar.connect(again.account, again.id);
        }
        return view();
      },
      async 'firstrun:connect'(account: AccountId) {
        // Only what the window was offered: an account that is on already is not asked again from here.
        if (connectable(deps.calendar.view()).includes(account)) await deps.calendar.connect(account);
        return view();
      },
      async 'firstrun:microphone'() {
        if (microphoneStep(deps.microphone.status(), deps.platform) === 'ask') await deps.microphone.ask();
        return view();
      },
      async 'firstrun:folder'() {
        const patch = chosenFolder(await deps.chooseFolder(view().folder));
        if (patch) deps.saveFolder(patch);
        return view();
      },
      'firstrun:close'(): undefined {
        deps.window.close();
        return undefined;
      },
    },
  };
}

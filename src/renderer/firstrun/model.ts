import type { AccountId } from '../../core/calendar/accounts.ts';
import type { ModelStep } from '../../core/firstRun/modelSetup.ts';
import type { FirstRunView } from '../../core/firstRun/view.ts';

/** `done`: the step needs nothing more from the owner. `more`: accounts to connect with a click. */
export type StepLine = {
  text: string;
  button?: string;
  done?: true;
  more?: { label: string; account: AccountId }[];
};

const CONNECT: Record<AccountId, string> = { google: 'Connect Google Calendar', graph: 'Connect Microsoft' };
const CALENDAR = 'Anotaçaí reads your calendar to show your next meeting.';
export type ModelLine = {
  text: string;
  progress?: { value: number; max: number };
  failed?: true;
  done?: true;
  button?: { label: string; action: 'download' | 'pause' };
};
export type FirstRunModel = {
  intro: string;
  folder: string;
  calendar: StepLine;
  microphone: StepLine;
  model: ModelLine;
  recordNow?: string;
};

const mb = (bytes: number) => Math.floor(bytes / 1_000_000);
const PHASES = { download: 'Downloading', unpack: 'Unpacking' } as const;

function modelLine(step: ModelStep, size: string): ModelLine {
  const progress = { value: step.done, max: step.total };
  switch (step.state) {
    case 'missing':
      return {
        text: `The speech model transcribes on this computer: ${size}.`,
        button: { label: 'Download', action: 'download' },
      };
    case 'downloading':
      return {
        text:
          step.phase === 'verify'
            ? 'Checking the model'
            : `${PHASES[step.phase]}: ${mb(step.done)} of ${mb(step.total)} MB`,
        progress,
        button: { label: 'Pause', action: 'pause' },
      };
    case 'paused':
      return {
        text: `Paused at ${mb(step.done)} of ${mb(step.total)} MB`,
        progress,
        button: { label: 'Resume', action: 'download' },
      };
    case 'failed':
      return { text: step.sentence, failed: true, button: { label: 'Try again', action: 'download' } };
    case 'ready':
      return { text: 'The speech model is ready.', done: true };
  }
}

function calendarLine(view: FirstRunView): StepLine {
  const line = calendarStepLine(view);
  const more = (view.connect ?? []).map((account) => ({ label: CONNECT[account], account }));
  if (more.length === 0) return line;
  // Nothing else to press here: the accounts are the step.
  const text =
    view.calendar === 'settings'
      ? `${CALENDAR} The sign-in opens in your browser. Your own registration or a calendar link: in Settings, Calendars.`
      : line.text;
  return { ...line, text, more };
}

function calendarStepLine(view: FirstRunView): StepLine {
  switch (view.calendar) {
    case 'allow':
      return {
        text: 'Anotaçaí reads your calendar to show your next meeting.',
        button: 'Allow calendar access',
      };
    case 'sign-in':
      return {
        text: 'Anotaçaí reads your calendar to show your next meeting.',
        button: 'Sign in to Microsoft',
      };
    case 'connected':
      return { text: 'Your calendar is connected.', done: true };
    case 'settings':
      return { text: 'Add a calendar in Settings when you are ready.' };
  }
}

function microphoneLine(view: FirstRunView): StepLine {
  const mac = view.platform === 'darwin';
  switch (view.microphone) {
    case 'ask':
      return {
        text: 'Anotaçaí uses your microphone only while you record a meeting.',
        button: 'Allow microphone',
      };
    case 'granted':
      return { text: 'The microphone is allowed.', done: true };
    case 'denied':
      return {
        text: mac
          ? 'The microphone is off for Anotaçaí. Turn it on in System Settings, Privacy and Security, Microphone.'
          : 'The microphone is off for Anotaçaí. Turn it on in Settings, Privacy and security, Microphone.',
      };
    case 'unknown':
      return { text: 'The system asks for the microphone when you first record.' };
  }
}

export function firstRunModel(view: FirstRunView): FirstRunModel {
  const bar = view.platform === 'darwin' ? 'menu bar' : 'task bar';
  return {
    intro:
      `Anotaçaí shows your next meeting in the ${bar}, records the meetings you choose and transcribes them ` +
      'on this computer. Audio never leaves it.',
    folder: view.folder,
    calendar: calendarLine(view),
    microphone: microphoneLine(view),
    model: modelLine(view.model, view.size),
    ...(view.model.state !== 'ready' && {
      recordNow: 'You can record meetings now: they are transcribed once the model is in.',
    }),
  };
}

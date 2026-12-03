import type { Language } from '../recording/language.ts';
import { length } from '../recording/notices.ts';
import type { Rect } from './placement.ts';

// The ask window: one small window that stays on top and asks one thing at a time, with buttons. It is for a
// question a notification loses (Focus, a shared screen, a banner nobody saw): it stays until it is answered or
// until what it asks about is over. Nothing here records: an answer goes to the main process, which decides.
//
// Its questions:
// - the record offer of a call (recording/prompt.ts): Record, Not this one, and for a meeting of the calendar,
//   Never record this meeting; under them the main language the recording starts with (recording/language.ts),
//   which can be changed before Record is pressed and goes back with Record;
// - the end of a call that is recorded (recording/callEnd.ts): the recording stops by itself when the time
//   shown runs out, unless Keep recording is pressed; Stop now stops it at once;
// - nobody has spoken for a while (the stop suggestion of recording/notices.ts): Keep recording or Stop
//   recording, and nothing stops by itself.

/** What is asked. */
export type Ask =
  | {
      kind: 'record';
      /** The meeting of the calendar that is on, when one matches the call. */
      event?: { id: string; title: string };
      gongOnCall: boolean;
      /** The main language the recording would start with. */
      language: Language;
    }
  | {
      kind: 'call-ended';
      /** In how many seconds the recording stops by itself. */
      stopInSec: number;
    }
  | {
      kind: 'silence';
      /** For how many seconds nobody has spoken. */
      forSec: number;
    };

export type AskAction = 'record' | 'skip' | 'never' | 'keep' | 'stop';
export const ASK_ACTIONS = [
  'record',
  'skip',
  'never',
  'keep',
  'stop',
] as const satisfies readonly AskAction[];

/**
 * How a button is drawn: `rec` with the red dot of recording, `go` filled (the one action of the window that
 * keeps what the owner has), `quiet` as text at the far side, `link` under them.
 */
export type AskButton = { action: AskAction; label: string; look: 'rec' | 'go' | 'quiet' | 'link' };

/**
 * What the page shows. `id` goes back with the answer, so an answer to an older question does nothing.
 * `countdownSec`: the title is followed by that many seconds, which the page counts down by itself.
 */
export type AskView = {
  id: number;
  kind: Ask['kind'];
  label: string;
  title: string;
  countdownSec?: number;
  notes: string[];
  buttons: AskButton[];
  /** The record offer: the main language shown, which the owner may change before Record. */
  language?: Language;
};

export const ASK_NO_MEETING = 'Your microphone is on';

export function askView(ask: Ask, id: number): AskView {
  if (ask.kind === 'call-ended')
    return {
      id,
      kind: ask.kind,
      label: 'The call seems to be over',
      title: 'Recording stops in',
      countdownSec: Math.max(0, Math.round(ask.stopInSec)),
      notes: [],
      buttons: [
        { action: 'keep', label: 'Keep recording', look: 'go' },
        { action: 'stop', label: 'Stop now', look: 'quiet' },
      ],
    };
  if (ask.kind === 'silence')
    return {
      id,
      kind: ask.kind,
      label: `Nobody has spoken for ${length(Math.max(0, Math.round(ask.forSec)))}`,
      title: 'Stop recording?',
      notes: [],
      buttons: [
        { action: 'keep', label: 'Keep recording', look: 'go' },
        { action: 'stop', label: 'Stop recording', look: 'quiet' },
      ],
    };
  return {
    id,
    kind: ask.kind,
    label: 'Record this call?',
    title: ask.event?.title ?? ASK_NO_MEETING,
    notes: ask.gongOnCall ? ['Gong is on this call'] : [],
    language: ask.language,
    buttons: [
      { action: 'record', label: 'Record', look: 'rec' },
      { action: 'skip', label: 'Not this one', look: 'quiet' },
      ...(ask.event
        ? [{ action: 'never' as const, label: 'Never record this meeting', look: 'link' as const }]
        : []),
    ],
  };
}

/** Whether the question that is shown offers this answer: the page is not trusted to send only what it drew. */
export function askOffers(view: AskView | undefined, id: number, action: AskAction): boolean {
  return view !== undefined && view.id === id && view.buttons.some((b) => b.action === action);
}

/**
 * Whether two questions are about the same thing: the same kind, about the same meeting or about none. A
 * question that was shown for one meeting is not an answer about another one, which may be on by now.
 */
export function askSameSubject(a: Ask, b: Ask): boolean {
  if (a.kind !== 'record' || b.kind !== 'record') return a.kind === b.kind;
  return a.event?.id === b.event?.id;
}

/**
 * How long a question must have been on the page before a press counts. The window comes by itself, over the
 * app the owner is working in, and one click on it answers: a click that was on its way to what is under it, or
 * the second click of a double click on a question that was asked again, must not be taken for Record.
 */
export const ASK_SETTLE_MS = 700;

export const ASK_WIDTH = 380;
// Measured on the page (tests/e2e/ask.spec.ts holds each of them to what is drawn).
const BASE = 106; // the label, the title and the row of buttons, with the padding
const NOTE = 22;
const LINK = 24;
const LANGUAGE = 32; // the row of the language under the buttons
const MARGIN = 12;

/** The size its window opens at, before a question is known: the plain record offer. */
export const ASK_SIZE = { width: ASK_WIDTH, height: BASE + LANGUAGE } as const;

/**
 * At the top of the screen, in the middle: beside neither the reminder card nor the pill, which have the right
 * corner, and where a question is seen. As tall as what it shows, and never outside the work area.
 */
export function askBounds(work: Rect, view: Pick<AskView, 'notes' | 'buttons' | 'language'>): Rect {
  const wanted =
    BASE +
    NOTE * view.notes.length +
    (view.buttons.some((b) => b.look === 'link') ? LINK : 0) +
    (view.language === undefined ? 0 : LANGUAGE);
  const width = Math.min(ASK_WIDTH, work.width);
  const height = Math.min(wanted, work.height);
  return {
    x: Math.round(work.x + (work.width - width) / 2),
    y: Math.min(work.y + MARGIN, work.y + work.height - height),
    width,
    height,
  };
}

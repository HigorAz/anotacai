import type { RecordingService, Status } from './service.ts';

// The recording notices the owner sees (design section 8): the stop suggestion, when nobody has spoken for a
// while, "no sound from the computer", and "not allowed to hear the other side" when the system audio was
// refused, which stands for the other one while it holds. The service says when each holds (Status); this says
// what is shown, and when the system is told.
//
// - A notification for each, without the meeting's title: it can show on a locked screen. The stop suggestion is
//   told once per occurrence: each time it comes again after it was gone. No sound from the computer is told once
//   in a session, as the service warns, and so is the refusal, at once, and the loss of the system audio, once
//   its reacquires ran out (Status.lost, session.ts), whatever made it end.
// - A line in the tray menu and in the live window while it holds. The stop suggestion has Stop and Keep recording.
// - Keep recording silences the stop suggestion for that silence: it is asked again only after someone has
//   spoken, and then after a silence twice as long, and once more twice as long (60, 120, 240 s with the default).
// - No sound from the computer is shown only while another app has the microphone, where that is known: the
//   service cannot tell a call in which nobody has spoken yet, or a recording with nothing playing, from a
//   sound it is not given.

export type NoticeCode = 'stopSuggested' | 'noOtherSide' | 'otherSideRefused' | 'otherSideLost';
export type NoticeAction = 'stop' | 'keep';
export type RecordingNotice = { code: NoticeCode; text: string; actions: NoticeAction[] };

/** The short lines of the tray menu. */
export const NOTICE_LINES: Record<NoticeCode, string> = {
  stopSuggested: 'Nobody has spoken for a while',
  noOtherSide: 'No sound from the computer yet',
  otherSideRefused: 'Not allowed to hear the other side',
  otherSideLost: 'The sound from the computer stopped',
};

/** How many times Keep recording makes the silence longer before the next question: 1, 2 and 4 times. */
export const MAX_KEEPS = 2;

const KEEP = 'Keep recording';

/** A length of time as the notices say it: `90 seconds`, `1 minute`, `3 minutes`. */
export function length(sec: number): string {
  if (sec % 60 !== 0) return `${sec} seconds`;
  const min = sec / 60;
  return min === 1 ? '1 minute' : `${min} minutes`;
}

/** What the notification and the live window say. */
export function noticeTexts(platform: string, stopAfterSec: number): Record<NoticeCode, string> {
  const check =
    platform === 'darwin'
      ? 'Check in System Settings, Privacy and Security, Screen and System Audio Recording, that Anotaçaí is allowed under System Audio Recording Only.'
      : 'Check that the sound of the call plays on this computer.';
  return {
    stopSuggested: `Nobody has spoken for ${length(stopAfterSec)}. Stop recording?`,
    noOtherSide: `No sound from the computer yet. If someone is speaking, ${check[0]?.toLowerCase()}${check.slice(1)}`,
    // The reacquires of the system audio ran out (session.ts): it stands for "no sound" while it holds.
    otherSideLost:
      'The sound from the computer stopped and could not be started again, so the other side of the call is not recorded now. Stop the recording and start a new one to try again.',
    otherSideRefused:
      platform === 'darwin'
        ? 'Anotaçaí is not allowed to record the system audio, so the other side of the call is not recorded. Allow Anotaçaí in System Settings, Privacy and Security, Screen and System Audio Recording, under System Audio Recording Only, then quit Anotaçaí and open it again.'
        : 'Anotaçaí could not record the sound of this computer, so the other side of the call is not recorded.',
  };
}

export type NoticeDesk = {
  /** Each status of the service. True when what is shown changed. */
  see(
    status: Pick<Status, 'state' | 'sessionId' | 'suggestStop' | 'noOtherSide' | 'otherSideRefused'> &
      Partial<Pick<Status, 'lost'>>,
  ): boolean;
  /** Keep recording. False when no stop suggestion is shown. */
  keep(): boolean;
  /**
   * By how much the silence before a stop suggestion is longer now: 1, then 2 and 4 as Keep recording was
   * pressed and someone spoke again. The service is given the owner's time multiplied by it.
   */
  factor(): number;
  /** Something the notices depend on changed besides the status (who has the microphone). True when what is shown changed. */
  look(): boolean;
  /** What the live window shows now. */
  shown(): RecordingNotice[];
  /** The lines of the tray menu now. */
  menu(): { label: string; action?: NoticeAction }[];
};

type Seen = Pick<Status, 'state' | 'sessionId' | 'suggestStop' | 'noOtherSide' | 'otherSideRefused'> &
  Partial<Pick<Status, 'spokeAtSec' | 'lost'>>;

export function createNoticeDesk(deps: {
  platform: string;
  /** The owner's silence before a stop is suggested (the setting, not multiplied), for the text. */
  stopAfterSec: () => number;
  notify: (text: string) => void;
  /**
   * Whether another app has the microphone now: a call is on. Where nobody can say (no watch, a watch that
   * cannot read), yes: the notice is then shown as it always was.
   */
  callLive?: () => boolean;
}): NoticeDesk {
  let session: string | undefined;
  let stop = false;
  let other = false;
  let refused = false;
  let kept = false; // Keep recording, for the silence that is on
  let keeps = 0; // how often it was pressed and someone spoke again, in this session; never above MAX_KEEPS
  let keptAtSec = 0; // when someone had last spoken when Keep recording was pressed
  let toldOther = false; // in this session
  let toldRefused = false; // in this session
  let lost = false; // the system audio, given up after its reacquires
  let toldLost = false; // in this session
  let last: Seen | undefined;

  const factor = () => 2 ** keeps;
  const texts = () => noticeTexts(deps.platform, deps.stopAfterSec() * factor());
  const tell = (code: NoticeCode) => {
    try {
      deps.notify(texts()[code]);
    } catch {
      // A notice that cannot be shown changes nothing.
    }
  };
  const key = () => `${stop && !kept}${other}${refused}${lost}`;

  function see(status: Seen): boolean {
    last = status;
    const before = key();
    const id = status.state === 'idle' ? undefined : status.sessionId;
    if (id !== session) {
      session = id;
      kept = false;
      keeps = 0;
      toldOther = false;
      toldRefused = false;
      toldLost = false;
      lost = false;
      stop = false;
      other = false;
      refused = false;
    }
    const nextStop = id !== undefined && status.suggestStop;
    const nextRefused = id !== undefined && status.otherSideRefused;
    const live = deps.callLive?.() ?? true;
    // A refusal says more than a loss, and either says more than no sound.
    const nextLost = id !== undefined && (status.lost ?? []).includes('others') && !nextRefused;
    const nextOther = id !== undefined && status.noOtherSide && !nextRefused && !nextLost && live;
    // Someone spoke after Keep recording: that silence is over, and the next one must be longer to be asked.
    // A suggestion that went away for another reason (a pause, a transcription that fell behind) is still
    // that silence: it stays kept.
    if (kept && (status.spokeAtSec ?? 0) > keptAtSec) {
      kept = false;
      keeps = Math.min(keeps + 1, MAX_KEEPS);
    }
    if (nextStop && !stop && !kept) tell('stopSuggested');
    if (nextRefused && !toldRefused) {
      toldRefused = true;
      tell('otherSideRefused');
    }
    if (nextLost && !toldLost) {
      toldLost = true;
      tell('otherSideLost');
    }
    if (nextOther && !toldOther) {
      toldOther = true;
      tell('noOtherSide');
    }
    stop = nextStop;
    other = nextOther;
    refused = nextRefused;
    lost = nextLost;
    return key() !== before;
  }

  return {
    see,
    factor,
    look: () => (last === undefined ? false : see(last)),
    keep() {
      if (!stop || kept) return false;
      kept = true;
      keptAtSec = last?.spokeAtSec ?? 0;
      return true;
    },
    shown() {
      const t = texts();
      return [
        ...(refused ? [{ code: 'otherSideRefused' as const, text: t.otherSideRefused, actions: [] }] : []),
        ...(lost ? [{ code: 'otherSideLost' as const, text: t.otherSideLost, actions: [] }] : []),
        ...(other ? [{ code: 'noOtherSide' as const, text: t.noOtherSide, actions: [] }] : []),
        ...(stop && !kept
          ? [
              {
                code: 'stopSuggested' as const,
                text: t.stopSuggested,
                actions: ['stop', 'keep'] as NoticeAction[],
              },
            ]
          : []),
      ];
    },
    menu() {
      return [
        ...(refused ? [{ label: NOTICE_LINES.otherSideRefused }] : []),
        ...(lost ? [{ label: NOTICE_LINES.otherSideLost }] : []),
        ...(other ? [{ label: NOTICE_LINES.noOtherSide }] : []),
        ...(stop && !kept
          ? [{ label: NOTICE_LINES.stopSuggested }, { label: KEEP, action: 'keep' as const }]
          : []),
      ];
    },
  };
}

/**
 * The desk as the app has it: it hears the service, notifies, tells the live window (`told`) and the tray
 * (`changed`) of what holds, and answers the buttons. Stop stops only while the stop suggestion is shown.
 */
export function connectNotices(deps: {
  service: Pick<RecordingService, 'on' | 'stop'>;
  platform: string;
  settings: () => { silenceStopSec: number };
  notify: (text: string) => void;
  told: (shown: RecordingNotice[]) => void;
  changed: () => void;
  log: (what: string) => void;
  /** Whether another app has the microphone now; yes where nobody can say (createNoticeDesk). */
  callLive?: () => boolean;
}) {
  const desk = createNoticeDesk({
    platform: deps.platform,
    stopAfterSec: () => deps.settings().silenceStopSec,
    notify: deps.notify,
    ...(deps.callLive && { callLive: deps.callLive }),
  });
  deps.service.on((e) => {
    if (e.type === 'change' && desk.see(e.status)) deps.told(desk.shown());
  });
  return {
    shown: () => desk.shown(),
    menu: () => desk.menu(),
    /** The silence before a stop is suggested, in seconds: the owner's time, longer after each Keep recording. */
    stopAfterSec: () => deps.settings().silenceStopSec * desk.factor(),
    /** Who has the microphone changed: what is shown may have. */
    look(): void {
      if (!desk.look()) return;
      deps.told(desk.shown());
      deps.changed();
    },
    press(action: NoticeAction): RecordingNotice[] {
      const stopShown = desk.shown().some((n) => n.code === 'stopSuggested');
      if (action === 'stop' && stopShown) deps.service.stop();
      if (action === 'keep' && desk.keep()) {
        deps.log('stop suggestion kept');
        deps.told(desk.shown());
        deps.changed();
      }
      return desk.shown();
    },
  };
}

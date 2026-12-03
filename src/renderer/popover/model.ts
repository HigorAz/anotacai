import type { EventView } from '../../core/calendar/view.ts';
import { isoInZone } from '../../core/calendar/zone.ts';
import { cutTitle } from '../../core/display/title.ts';
import type { AnnounceEntry } from '../../core/recording/announce.ts';
import type { Language } from '../../core/recording/language.ts';
import type { PopoverView } from '../../shared/ipc.ts';
import { rowsOf } from '../shared/rows.ts';

export type PopoverRow = {
  id: string;
  time: string;
  title: string;
  overlap: boolean;
  running: boolean;
  join: boolean;
  rec: boolean;
  /** The never-record switch: offered where Rec would be, and for a series also by series. */
  never?: true;
  series?: true;
  /** With Rec: the main language its recording would start with, shown beside it. */
  language?: Language;
};

export type RecordingAction = 'pause' | 'resume' | 'stop';
/** `state` is how it is drawn: red with the dot while it records, quiet while paused or being finished. */
export type RecordingBar = {
  state: 'recording' | 'paused' | 'stopping';
  text: string;
  since?: string;
  actions: RecordingAction[];
};

const BAR: Record<RecordingBar['state'], { word: string; actions: RecordingAction[] }> = {
  recording: { word: 'Recording', actions: ['pause', 'stop'] },
  paused: { word: 'Paused', actions: ['resume', 'stop'] },
  // Nothing to press: it is on its way to its file.
  stopping: { word: 'Finishing', actions: [] },
};

/** A meeting Claude may summarize: `ask` offers Yes, `failed` offers Try again, both offer Not this one. */
export type SummaryLine = { id: string; text: string; ask?: 'yes' | 'retry' | 'summarize' };

export type PopoverModel = {
  summaries: SummaryLine[];
  /** Manual recordings of the last days, each with Rename and Delete; `deleting` once a delete of it was asked. */
  recent: { id: string; title: string; stamp: string; deleting?: string; deletable?: true }[];
  /** A Delete of a recent recording that was refused or failed, in one line. */
  deleteNotice?: string;
  today: PopoverRow[];
  tomorrow: PopoverRow[];
  free?: string;
  stale?: string;
  notice?: string;
  recordNow?: { label: string; hotkey: string; language?: Language };
  /** The recording that runs: what the bar at the top says, and its buttons. */
  recording?: RecordingBar;
  /** Copy notice, in the recording bar while it records or is paused: never while it is being finished. */
  announce?: AnnounceEntry[];
  /** The line that opens the live window, while a recording runs. */
  live?: string;
};

const MAX_TITLE = 50;
const MAX_OFFERS = 3;

/** What the popover shows, from what the main process sent and the clock of the window. */
export function popoverModel(view: PopoverView, now: Date, timeZone: string): PopoverModel {
  const { agenda, providers, staleSince } = view.calendar;
  const at = now.getTime();
  const on = view.recordingNow;
  const busy = on !== undefined;
  const row = (e: EventView, overlaps: Set<string>, running: boolean): PopoverRow => {
    // What could be recorded has its never-record switch; Rec itself is not offered while a recording runs.
    const could = !e.isAllDay && view.recording && !view.noRecord.includes(e.id);
    const language = could && !busy ? view.languages?.events[e.id] : undefined;
    return {
      id: e.id,
      time: e.isAllDay ? 'All day' : e.start.slice(11, 16),
      title: cutTitle(e.title, MAX_TITLE),
      overlap: overlaps.has(e.id),
      running,
      join: !e.isAllDay && e.joinUrl !== undefined,
      rec: could && !busy,
      ...(could && { never: true as const }),
      ...(could && e.seriesId !== undefined && { series: true as const }),
      ...(language !== undefined && { language }),
    };
  };
  const today = rowsOf(agenda.today, at, row);
  const tomorrow = rowsOf(agenda.tomorrow, Number.NEGATIVE_INFINITY, row);
  const localToday = isoInZone(at, timeZone).slice(0, 10);
  const known = providers.some((p) => p.lastSync !== undefined) && !agenda.stale;
  // Free only by a calendar that answered and is up to date.
  const free =
    agenda.current.length > 0 || !known
      ? undefined
      : agenda.freeUntil?.slice(0, 10) === localToday
        ? `free until ${agenda.freeUntil.slice(11, 16)}`
        : 'free for the rest of today';
  const since = staleSince && isoInZone(Date.parse(staleSince), timeZone).slice(11, 16);
  const stale = agenda.stale ? (since ? `Not up to date since ${since}` : 'Not up to date') : undefined;
  const notice =
    providers.length === 0
      ? 'No calendar is set up. Add one in Settings.'
      : !providers.some((p) => p.lastSync !== undefined)
        ? 'Waiting for the calendar...'
        : today.length === 0
          ? 'No more meetings today'
          : undefined;
  // Offers are the meetings of the last days while summaries are off: the newest few are enough.
  const offers = view.summaries.filter((s) => s.state === 'offer').slice(0, MAX_OFFERS);
  const shownSummaries = [...view.summaries.filter((s) => s.state !== 'offer'), ...offers];
  const summaries = shownSummaries.map((s): SummaryLine => {
    const title = cutTitle(s.title, MAX_TITLE);
    if (s.state === 'offer') return { id: s.id, text: title, ask: 'summarize' };
    if (s.state === 'running') return { id: s.id, text: `Summarizing ${title}...` };
    if (s.state === 'failed')
      return { id: s.id, text: `${title} was not summarized. ${s.message ?? ''}`.trim(), ask: 'retry' };
    return { id: s.id, text: `Summarize ${title}?`, ask: 'yes' };
  });
  return {
    summaries,
    recent: (view.recent ?? []).map(({ id, title, stamp, deleting, deletable }) => ({
      id,
      title,
      stamp,
      ...(deleting !== undefined && { deleting }),
      ...(deletable === true && { deletable }),
    })),
    ...(view.deleteNotice !== undefined && { deleteNotice: view.deleteNotice }),
    today,
    tomorrow,
    ...(free !== undefined && { free }),
    ...(stale !== undefined && { stale }),
    ...(notice !== undefined && { notice }),
    // One recording at a time: while one runs the bar at the top has Stop, and nothing offers to start another.
    ...(view.recording &&
      !busy && {
        recordNow: {
          label: 'Start recording now',
          hotkey: view.recordHotkey,
          ...(view.languages && { language: view.languages.adhoc }),
        },
      }),
    ...(on && { recording: recordingBar(on, timeZone) }),
    ...(on &&
      on.state !== 'stopping' &&
      view.announce &&
      view.announce.length > 0 && { announce: view.announce }),
    ...(view.live && { live: 'Live transcript and notes' }),
  };
}

function recordingBar(on: NonNullable<PopoverView['recordingNow']>, timeZone: string): RecordingBar {
  const { word, actions } = BAR[on.state];
  const started = on.startedAt === undefined ? Number.NaN : Date.parse(on.startedAt);
  return {
    state: on.state,
    text: on.title === '' ? word : `${word} ${on.title}`,
    ...(Number.isFinite(started) && { since: `since ${isoInZone(started, timeZone).slice(11, 16)}` }),
    actions,
  };
}

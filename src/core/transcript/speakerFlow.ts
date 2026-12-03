import type { MeetingFront, Phrase, VocabEntry } from '../../shared/types.ts';
import { otherName, renderTranscript, updateFront } from '../meetingFile/format.ts';
import type { SessionTimeline } from '../meetingFile/live.ts';
import { meetingPhrases, speakersOf } from '../meetingFile/live.ts';
import { replaceOwnedSection } from '../meetingFile/sections.ts';
import { errorCode } from '../recording/disk.ts';
import type { PiecePrint, VoicePrint } from '../stt/protocol.ts';
import { DIARIZE_MAX_SEC } from '../stt/voices.ts';
import { namesFromWindow, type WindowRead } from './callWindow.ts';
import { type LiveTurn, LiveVoices, sameShare, shownTurns, voiceLabels } from './liveVoices.ts';
import {
  labelPhrases,
  nameOf,
  readsAsLabel,
  type SpeakerFile,
  shownLabel,
  speakerLabels,
  type Turn,
} from './speakers.ts';
import { RECOGNISE, type VoiceMemory } from './voiceMemory.ts';

// The voices of a meeting after its transcript, and the names the owner gives them. After the meeting file has
// its end (transcribed), the Others audio is written as a WAV and diarized; that never holds up the file, and a
// diarization that fails or hangs leaves it as it was. The turns, and later the names, are kept in the session
// folder (SpeakerFile), so every later render of the file shows them. A held session is never diarized, and a
// hold that comes meanwhile keeps nothing of it.
//
// The prints of the voices stay in memory only, for the naming of this run; voice memory (off by default) keeps
// one per named voice. Logs hold codes, never a name, a voice or a word of the meeting.

export type SpeakerSession = { sessionId: string; dir: string };
export type SpeakerFlowDeps = {
  /** Anything but a clear no counts as yes. */
  isHeld(dir: string): boolean;
  /** The speaker models are in place. */
  ready(): boolean;
  /** How long the Others audio of the session is, in seconds. May throw. */
  othersSeconds(dir: string): number;
  /** The Others audio as a WAV beside it, written a piece at a time; its path. May reject. */
  makeWav(dir: string): Promise<string>;
  /** May throw. */
  dropWav(dir: string): void;
  /** prints: also a print of each voice, for voice memory; asked only while it is on. */
  diarize(session: SpeakerSession, wavPath: string, seconds: number, prints: boolean): void;
  /** The speaker file of the session, if there is one that can be read. May throw. */
  load(dir: string): SpeakerFile | undefined;
  /** May throw. */
  save(dir: string, file: SpeakerFile): void;
  /** Notes in the session folder that its diarization was asked for and has no answer yet. May throw. */
  mark(dir: string, on: boolean): void;
  /** The sessions that have that note: their diarization was cut by a crash or a quit. */
  markedSessions(): SpeakerSession[];
  /** The phrases of the session's journal. May throw. */
  journal(dir: string): Phrase[];
  /**
   * The voices heard while the session was recorded (liveVoices.ts), as kept in its folder: when each spoke, no
   * print and no word. Undefined when none were kept. May throw.
   */
  liveTurns(dir: string): LiveTurn[] | undefined;
  /** More of them, added to what is kept. May throw. */
  keepLiveTurns(dir: string, turns: LiveTurn[]): void;
  /**
   * The names voice memory gave the voices heard while the session was recorded, by the number of the voice, as
   * kept with those turns; none when there are none. May throw.
   */
  liveNames(dir: string): Map<number, string>;
  /** One more of them, kept with the turns. May throw. */
  keepLiveName(dir: string, voice: number, name: string): void;
  /**
   * The session is still being transcribed: a recording that runs, or one caught up after a crash. Its voices may
   * still change, and a name given now would stop its split. Without it, only what this flow knows of counts.
   */
  transcribing?(sessionId: string): boolean;
  /**
   * When the recording started, the frontmatter it was made with, and its main language with the changes
   * (session.json), so a relabel leaves out what the file left out. other: the one person its invite listed
   * beside the owner when it began, for a meeting of two (calendar/onlyOther.ts); absent for any other. group:
   * a guest of its event was a group address, so the front does not list everybody who was invited.
   */
  meeting(
    dir: string,
  ):
    | ({ startedAt: string; front?: MeetingFront; other?: string; group?: true } & SessionTimeline)
    | undefined;
  /**
   * Changes the meeting file of the session (or its copy in app data) by `change`, re-read right before the write.
   * True when the file holds the change. Never makes a file.
   */
  edit(session: SpeakerSession, change: (text: string) => string): Promise<boolean>;
  vocabulary(): VocabEntry[];
  memory: VoiceMemory;
  /** Voice memory is on. */
  remembering(): boolean;
  /**
   * What the window of the call showed while the session was recorded (callWindow.ts), as kept in its folder; none
   * when there is none. May throw. Without it no name comes from the window.
   */
  windowReads?(dir: string): WindowRead[];
  /** One more read, kept with the session. May throw. */
  keepWindowRead?(dir: string, read: WindowRead): void;
  log(code: string): void;
};

/** Why a name was not taken, as the Speakers page says it. */
export const NAME_PROBLEMS = {
  label:
    'A voice cannot be named Me or Others, or Speaker or S and a number: those are the labels Anotaçaí writes.',
  empty: 'Type a name first.',
  meeting: 'This meeting cannot be changed now.',
  file: 'The meeting file could not be changed. The name is kept and is written the next time it is.',
} as const;
export type NameResult = { ok: true } | { ok: false; problem: string };

/**
 * shown: what the label is called where no name was given, in the file and on the page (Speaker 1 for S1).
 * byVoice: the name was given by voice memory and the owner has not confirmed it.
 * byInvite: the name is the only other person on the invite, and the owner has not confirmed it.
 */
export type SpeakerLabelView = {
  label: string;
  shown: string;
  name?: string;
  byVoice?: true;
  byInvite?: true;
  /** The name is who the call window showed as speaking (callWindow.ts), and the owner has not confirmed it. */
  byWindow?: true;
  suggestion?: string;
};
export type SpeakerMeetingView = {
  sessionId: string;
  title: string;
  start: string;
  /** Names from the invite list, or the address of someone invited without one. */
  invitees: string[];
  labels: SpeakerLabelView[];
};

/** How many meetings' prints are kept for naming in one run. */
const KEPT_PRINTS = 20;

/**
 * The Transcript rendered from these phrases, the speakers key that goes with it and the start of the recording its
 * times count from (`startedAt`, SessionMeta.startedAt), which a file of an older version did not have; nothing else
 * changes.
 */
export function relabelText(
  text: string,
  startedAt: string,
  phrases: Phrase[],
  vocab: VocabEntry[],
  language?: SessionTimeline,
): string {
  const shown = meetingPhrases(phrases, vocab, language);
  const body = replaceOwnedSection(text, 'Transcript', renderTranscript(startedAt, shown));
  return updateFront(body, { recording_start: startedAt, speakers: speakersOf(shown) });
}

function inviteesOf(front: MeetingFront | undefined): string[] {
  const people = [...(front?.attendees ?? []), ...(front?.organizer ? [front.organizer] : [])];
  const names = people.map((p) => p.name?.trim() || p.email?.trim() || '').filter((n) => n !== '');
  return [...new Set(names)];
}

/**
 * More voices than the people on the invite by more than this are not believed: the split went wrong (noise,
 * one voice cut into many), and names on wrong labels are worse than Others. A room that shares one invite, or
 * two people who joined without one, still pass.
 */
export const VOICES_OVER_INVITED = 2;

/** The voices of these turns are more than a meeting with this many people invited can have. Never without an invite. */
export function tooManyVoices(turns: Turn[], invited: number): boolean {
  return invited > 0 && speakerLabels(turns).length > invited + VOICES_OVER_INVITED;
}

/**
 * A voice of the split after the meeting counts against the invite only with this share of the other side's
 * speech or more. Measured on a meeting of 2 h 44 min with 11 people invited (2026-12-02): the split gave 23
 * voices, of which 7 had 1% or more, 11 had 0.5% or more, and 7 had under 10 s each; the whole split was
 * dropped for voices that said almost nothing. The count is the same from 0.5% to 2% there.
 */
export const VOICE_SHARE_LEAST = 0.01;

/**
 * A voice of the split after the meeting that spoke less than this in the whole meeting is no speaker of its
 * own. It is what a voice needs before anything may give it a name (LIVE_NAME_SEC).
 */
export const VOICE_LEAST_SEC = 10;

const spokenBy = (turns: Turn[]): Map<string, number> => {
  const spoken = new Map<string, number>();
  for (const t of turns) spoken.set(t.speaker, (spoken.get(t.speaker) ?? 0) + t.end - t.start);
  return spoken;
};

/** How many voices of a split count against an invite: those with VOICE_SHARE_LEAST of its speech or more. */
export function countedVoices(turns: Turn[]): number {
  const spoken = [...spokenBy(turns).values()];
  const all = spoken.reduce((sum, sec) => sum + sec, 0);
  return spoken.filter((sec) => sec >= VOICE_SHARE_LEAST * all).length;
}

/**
 * The voices of a split that count are more than a meeting with this many people invited can have
 * (VOICES_OVER_INVITED). Never without an invite. The voices heard while it is recorded keep the plain count
 * (tooManyVoices): their small voices are already shown with the voice before them.
 */
export function splitHasTooManyVoices(turns: Turn[], invited: number): boolean {
  return invited > 0 && countedVoices(turns) > invited + VOICES_OVER_INVITED;
}

/**
 * The turns of a split without its small voices: a voice that spoke under VOICE_LEAST_SEC in all has no label, and
 * what it said goes with the voice before it (the next, at the very start), as with the voices heard while it is
 * recorded (liveVoices.ts shownTurns). The voices that stay are numbered again S1, S2, ... in the order they
 * first speak, and `kept` says which label each had (for its voice print). `moved`: the small voices and their
 * seconds. A split in which no voice reaches the bar is left as it is: a short recording still has its speaker.
 */
export function withoutSmallVoices(turns: Turn[]): {
  turns: Turn[];
  kept: Map<string, string>;
  moved: { voices: number; seconds: number };
} {
  const spoken = spokenBy(turns);
  const small = new Set([...spoken].filter(([, sec]) => sec < VOICE_LEAST_SEC).map(([label]) => label));
  const sorted = turns.toSorted((a, b) => a.start - b.start || a.end - b.end);
  const first = sorted.find((t) => !small.has(t.speaker))?.speaker;
  const kept = new Map<string, string>();
  if (first === undefined || small.size === 0) {
    for (const label of speakerLabels(turns)) kept.set(label, label);
    return { turns, kept, moved: { voices: 0, seconds: 0 } };
  }
  let before = first;
  const out = sorted.map((t) => {
    const was = small.has(t.speaker) ? before : t.speaker;
    before = was;
    const speaker = kept.get(was) ?? `S${kept.size + 1}`;
    kept.set(was, speaker);
    return { start: t.start, end: t.end, speaker };
  });
  const seconds = [...small].reduce((sum, label) => sum + (spoken.get(label) ?? 0), 0);
  return { turns: out, kept, moved: { voices: small.size, seconds } };
}

/** No name of a voice is longer: what the owner types is refused beyond it, and an invite's is not given. */
const NAME_MAX = 200;

/** A voice must have been heard this long while it is recorded before voice memory gives it a name. */
export const LIVE_NAME_SEC = 10;

/** A session being recorded: its voices, when each spoke, and what was read or worked out for it once. */
type Hearing = {
  sessionId: string;
  voices: LiveVoices;
  turns: LiveTurn[];
  invited?: number;
  /** The one person its invite says the other side is; null when it says none. Read once, as invited is. */
  other?: string | null;
  /** The names voice memory gave its voices, by the number of the voice. A name once given stays. */
  names: Map<number, string>;
  /** How many turns it had when voice memory was last asked and had prints to answer with. */
  asked?: number;
};

/** A name voice memory keeps that reads like a label of the app is never written by itself (readsAsLabel). */
const mayBeGiven = (name: string): boolean => {
  const shown = otherName(name);
  return shown !== 'Others' && !readsAsLabel(shown);
};

/** The file with these names, which voice memory gave, on the labels the owner has not named. */
function withVoiceNames(file: SpeakerFile, given: Record<string, string>): SpeakerFile {
  // Written as any name is (format.ts otherName): one line, no colon. The names come from voice memory or from the
  // file beside the turns, which the owner may have changed by hand.
  const fresh = Object.entries(given)
    .filter(([label, name]) => nameOf(file, label) === undefined && mayBeGiven(name))
    .map(([label, name]) => [label, otherName(name)] as const);
  if (fresh.length === 0) return file;
  const byVoice = [...new Set([...(file.byVoice ?? []), ...fresh.map(([label]) => label)])];
  return { ...file, names: { ...file.names, ...Object.fromEntries(fresh) }, byVoice };
}

/**
 * The file of a meeting of two, whose invite lists this one person beside the owner: every voice of the other
 * side is shown as that person, whatever the split made of one voice, and marked as named by the invite
 * (byInvite), which is never kept in the session's folder. A label the owner named keeps its name; a name voice
 * memory gave gives way, because who was invited is known and a voice only sounds like somebody.
 */
export function asOnePerson(file: SpeakerFile, name: string): SpeakerFile {
  const byVoice = new Set(file.byVoice ?? []);
  const given = speakerLabels(file.turns).filter((l) => nameOf(file, l) === undefined || byVoice.has(l));
  if (given.length === 0) return file;
  const { byVoice: _, ...rest } = file;
  const stillByVoice = [...byVoice].filter((l) => !given.includes(l));
  return {
    ...rest,
    names: { ...file.names, ...Object.fromEntries(given.map((l) => [l, name])) },
    ...(stillByVoice.length > 0 && { byVoice: stillByVoice }),
    byInvite: given,
  };
}

/**
 * The file with the names the window of the call gave its voices (callWindow.ts namesFromWindow), on the labels
 * the owner has not named, and marked as such (byWindow), which is never kept in the session's folder. A name
 * voice memory gave gives way: the window showed who was speaking, a voice only sounds like somebody. A name is
 * written as any name is, and one that reads like a label of the app, or is longer than a name the owner can
 * type, is not given: whoever joined the call chose it.
 */
export function asSeenInWindow(file: SpeakerFile, seen: Record<string, string>): SpeakerFile {
  const byVoice = new Set(file.byVoice ?? []);
  const labels = new Set(speakerLabels(file.turns));
  const given = Object.entries(seen)
    .filter(([label]) => labels.has(label) && (nameOf(file, label) === undefined || byVoice.has(label)))
    .filter(([, name]) => mayBeGiven(name) && otherName(name).length <= NAME_MAX)
    .map(([label, name]) => [label, otherName(name)] as const);
  if (given.length === 0) return file;
  const named = given.map(([label]) => label);
  const { byVoice: _, ...rest } = file;
  const stillByVoice = [...byVoice].filter((l) => !named.includes(l));
  return {
    ...rest,
    names: { ...file.names, ...Object.fromEntries(given) },
    ...(stillByVoice.length > 0 && { byVoice: stillByVoice }),
    byWindow: named,
  };
}

/**
 * What the other side said where no voice was told (a phrase no turn reaches, or a meeting with no voices at all)
 * is that one person's too. When the owner gave every voice of the meeting one other name, it is that name: the
 * owner said who the other side is.
 */
export function unheardAs(phrases: Phrase[], file: SpeakerFile | undefined, name: string): Phrase[] {
  // A voice without a name says nothing of who it is: then, and with two names or with no voice, the invite's.
  const names = new Set(file ? speakerLabels(file.turns).map((l) => nameOf(file, l)) : []);
  const [only] = names;
  const speaker = names.size === 1 && only !== undefined ? only : name;
  return phrases.map((p) => (p.channel === 'others' && p.speaker === undefined ? { ...p, speaker } : p));
}

export function createSpeakerFlow(deps: SpeakerFlowDeps) {
  const pending = new Map<string, string>(); // session id to folder, while it is diarized
  // The sessions being recorded whose voices are told apart as they come, by folder. Only in this run: a session
  // an earlier run heard has its turns in its folder, and what its voices sounded like is gone.
  const hearing = new Map<string, Hearing>();
  const unheard = new Set<string>(); // folders that are not listened to in this run, once it was looked at
  const unkept = new Set<string>(); // folders whose live turns could not be kept, said once
  const unseen = new Set<string>(); // folders whose reads of the call window could not be kept, said once
  const resumed = new Set<string>(); // asked again in this run, after a crash or a quit cut it
  const prints = new Map<string, VoicePrint[]>(); // of this run, by session id

  const held = (dir: string): boolean => {
    try {
      return deps.isHeld(dir) !== false;
    } catch {
      return true;
    }
  };
  const loaded = (dir: string): SpeakerFile | undefined => {
    try {
      return deps.load(dir);
    } catch {
      return undefined;
    }
  };
  const mark = (dir: string, on: boolean): void => {
    try {
      deps.mark(dir, on);
    } catch (e) {
      deps.log(`speakers: note not kept ${errorCode(e)}`);
    }
  };
  const dropWav = (dir: string): void => {
    try {
      deps.dropWav(dir);
    } catch (e) {
      deps.log(`speakers: audio not removed ${errorCode(e)}`);
    }
  };

  /**
   * How many people the invite of the session lists; 0 without one, or when it cannot be read. Also 0 when a
   * guest was a group address: a list is as many people as it holds, so the invite is no measure of the voices.
   */
  const invitedTo = (dir: string): number => {
    try {
      const meeting = deps.meeting(dir);
      return meeting?.group === true ? 0 : inviteesOf(meeting?.front).length;
    } catch {
      return 0;
    }
  };

  /** The one person the invite of the session lists beside the owner, as a name is written; none when it cannot be read. */
  const otherIn = (dir: string): string | undefined => {
    try {
      const name = deps.meeting(dir)?.other;
      if (name === undefined || !mayBeGiven(name)) return undefined;
      // Somebody else chose it: one too long for a name the owner could type is not written on every line.
      const written = otherName(name);
      return written.length > NAME_MAX ? undefined : written;
    } catch {
      return undefined;
    }
  };
  /** Read once for a session that is being recorded: its transcript is made again several times a second. */
  const otherOf = (dir: string): string | undefined => {
    const heard = hearing.get(dir);
    if (!heard) return otherIn(dir);
    if (heard.other === undefined) heard.other = otherIn(dir) ?? null;
    return heard.other ?? undefined;
  };
  // The names the window gave the voices of a session, for the reads and turns they were worked out from: a
  // transcript that is being recorded is made again several times a second.
  const seenFor = new Map<
    string,
    { reads: number; turns: number; until: number; names: Record<string, string> }
  >();
  /** The names the window of the call gave these voices; none without reads, or when they cannot be read. */
  const seenIn = (dir: string, turns: Turn[]): Record<string, string> => {
    let reads: WindowRead[];
    try {
      reads = deps.windowReads?.(dir) ?? [];
    } catch {
      return {};
    }
    if (reads.length === 0) return {};
    const until = turns.reduce((end, t) => Math.max(end, t.end), 0);
    const had = seenFor.get(dir);
    if (had && had.reads === reads.length && had.turns === turns.length && had.until === until)
      return had.names;
    const names = namesFromWindow(turns, reads);
    seenFor.set(dir, { reads: reads.length, turns: turns.length, until, names });
    return names;
  };
  /**
   * The file as it is shown: for a meeting of two, with the other side as one person; for any other, with the
   * names the window of the call gave its voices.
   */
  const shownAs = (dir: string, file: SpeakerFile): SpeakerFile => {
    const other = otherOf(dir);
    return other === undefined ? asSeenInWindow(file, seenIn(dir, file.turns)) : asOnePerson(file, other);
  };
  /** The phrases with the voices and names of the file, and for a meeting of two with nobody left as Others. */
  const labelled = (dir: string, phrases: Phrase[], file: SpeakerFile | undefined): Phrase[] => {
    const named = file ? labelPhrases(phrases, file) : phrases;
    const other = otherOf(dir);
    return other === undefined ? named : unheardAs(named, file, other);
  };

  const liveKept = (dir: string): LiveTurn[] | undefined => {
    try {
      return deps.liveTurns(dir);
    } catch {
      return undefined;
    }
  };

  /**
   * The voices of a session, and the names given to them: the turns of the split after the meeting when it has
   * any, else what was heard while it was recorded, as long as that is not more voices than its invite can have
   * (the check the split has to pass). In a meeting of two they are all the one other person (asOnePerson), so
   * there is no such thing as too many. Undefined when there are none to show.
   */
  function voicesOf(dir: string): SpeakerFile | undefined {
    const file = loaded(dir);
    if (file && file.turns.length > 0) return shownAs(dir, file);
    const heard = hearing.get(dir);
    const shown = shownTurns(heard?.turns ?? liveKept(dir) ?? []);
    if (shown.length === 0) return undefined;
    // Read once for a session that is being recorded: its transcript is made again several times a second.
    const invited = heard?.invited ?? invitedTo(dir);
    if (heard) heard.invited = invited;
    if (otherOf(dir) === undefined && tooManyVoices(shown, invited)) return undefined;
    const kept: SpeakerFile = { turns: shown, names: file?.names ?? {} };
    // The names voice memory gave its voices, by the labels the voices have now. The owner's names stand.
    const given: Record<string, string> = {};
    const labels = voiceLabels(heard?.turns ?? liveKept(dir) ?? []);
    for (const [voice, name] of heard ? namesByVoice(dir, heard) : liveNamed(dir)) {
      const label = labels.get(voice);
      if (label !== undefined) given[label] = name;
    }
    return shownAs(dir, withVoiceNames(kept, given));
  }

  const liveNamed = (dir: string): Map<number, string> => {
    try {
      return deps.liveNames(dir);
    } catch {
      return new Map();
    }
  };

  /**
   * The names voice memory gives the voices of a session that is being recorded, by the number of the voice: a
   * voice that is shown, was heard for LIVE_NAME_SEC or more and is much like one voice memory keeps
   * (voiceMemory.ts RECOGNISE) takes that name, each name for one voice. A name once given stays with its voice
   * and is kept with the turns at once, so nothing of it is only in memory. Nothing new while voice memory is
   * off. Asked again only when more was heard, or while voice memory has nothing to answer with yet (it may
   * still be reading its file).
   */
  function namesByVoice(dir: string, heard: Hearing): Map<number, string> {
    // Nothing new for a session that is held: no name is kept for it from then on. And none for a meeting of
    // two: its invite says who the other side is, so voice memory is not asked who a voice sounds like.
    if (!deps.remembering() || heard.asked === heard.turns.length || held(dir)) return heard.names;
    if (otherOf(dir) !== undefined) return heard.names;
    try {
      const labels = voiceLabels(heard.turns);
      const unnamed = heard.voices
        .heardVoices()
        .filter((v) => labels.has(v.voice) && v.seconds >= LIVE_NAME_SEC && !heard.names.has(v.voice))
        .map((v) => ({ speaker: String(v.voice), print: v.print }));
      const taken = new Set(heard.names.values());
      const found = unnamed.length > 0 ? deps.memory.suggest(unnamed, RECOGNISE) : {};
      for (const [voice, name] of Object.entries(found)) {
        if (taken.has(name) || !mayBeGiven(name)) continue;
        taken.add(name);
        heard.names.set(Number(voice), name);
        try {
          deps.keepLiveName(dir, Number(voice), name);
        } catch (e) {
          if (!unkept.has(dir)) deps.log(`speakers: live voices not kept ${errorCode(e)}`);
          unkept.add(dir);
        }
      }
      if (deps.memory.count() > 0) heard.asked = heard.turns.length;
    } catch {
      // Voice memory could not be asked: the voices keep the names they have.
    }
    return heard.names;
  }

  /** Being recorded or transcribed, or its split is awaited: its voices may still change, so it is not listed or named yet. */
  const unsettled = (session: SpeakerSession): boolean => {
    if (hearing.has(session.dir) || pending.has(session.sessionId)) return true;
    try {
      return deps.transcribing?.(session.sessionId) === true;
    } catch {
      return true;
    }
  };

  /** Nothing more is heard of a session in this run: what its voices sounded like is let go of. */
  const letGo = (dir: string): void => {
    if (hearing.delete(dir)) unheard.add(dir);
  };

  const letGoOf = (sessionId: string): void => {
    for (const [dir, state] of hearing) if (state.sessionId === sessionId) letGo(dir);
  };

  async function relabel(session: SpeakerSession, file: SpeakerFile): Promise<boolean> {
    const meeting = deps.meeting(session.dir);
    if (!meeting) return false;
    const phrases = labelled(session.dir, deps.journal(session.dir), file);
    const vocab = deps.vocabulary();
    // Asked again at the moment of each attempt: a hold that came meanwhile writes nothing and holds nothing.
    let refused = false;
    const written = await deps.edit(session, (text) => {
      refused = held(session.dir);
      return refused ? text : relabelText(text, meeting.startedAt, phrases, vocab, meeting);
    });
    return written && !refused;
  }

  /** The meeting file has its end: the Others audio is diarized, once per session. Never throws. */
  async function transcribed(session: SpeakerSession): Promise<void> {
    const { sessionId, dir } = session;
    // Nothing more is heard of it: what was kept in its folder, the names voice memory gave its voices too,
    // stands for it from here. Voice memory is asked once more first, for a voice that just reached its time.
    const heard = hearing.get(dir);
    if (heard) namesByVoice(dir, heard);
    letGo(dir);
    if (pending.has(sessionId) || held(dir) || !deps.ready() || loaded(dir) !== undefined) return;
    const unasked = (code: string) => {
      deps.log(`speakers: ${code}`);
      mark(dir, false); // nothing to ask again at a later launch
    };
    let seconds: number;
    try {
      seconds = deps.othersSeconds(dir);
    } catch (e) {
      return unasked(`no audio ${errorCode(e)}`);
    }
    if (seconds < 1) return unasked('no audio too-short');
    if (seconds > DIARIZE_MAX_SEC) return unasked('too long');
    pending.set(sessionId, dir);
    mark(dir, true);
    let path: string;
    try {
      path = await deps.makeWav(dir);
    } catch (e) {
      pending.delete(sessionId);
      dropWav(dir);
      return unasked(`no audio ${errorCode(e)}`);
    }
    // Given up or held while the WAV was written: a hold keeps the note for when the owner keeps it.
    if (pending.get(sessionId) !== dir || held(dir)) {
      pending.delete(sessionId);
      dropWav(dir);
      return;
    }
    deps.diarize(session, path, seconds, deps.remembering());
  }

  return {
    /** The phrases as a render of the file shows them: with the voices and names kept for the session. */
    label(dir: string, phrases: Phrase[]): Phrase[] {
      return labelled(dir, phrases, voicesOf(dir));
    },

    /**
     * Whether the audio of the other side of this session is to come with voice prints (stt/service.ts asks for
     * each piece of audio). Not for a held session, without the speaker models, or for a session that has voices
     * already: split, or heard by an earlier run, whose voices this run could not carry on.
     */
    /**
     * The window of the call was read while the session is recorded (callWindow.ts): kept with it, for the names
     * of its voices now and after its split. Nothing is kept for a session that is held.
     */
    seen(session: SpeakerSession, read: WindowRead): void {
      const { dir } = session;
      if (!deps.keepWindowRead || held(dir)) return;
      try {
        deps.keepWindowRead(dir, read);
      } catch (e) {
        if (!unseen.has(dir)) deps.log(`speakers: call window not kept ${errorCode(e)}`);
        unseen.add(dir);
      }
    },

    wantsPrints(session: SpeakerSession): boolean {
      const { dir } = session;
      if (held(dir)) {
        letGo(dir); // a hold ends it: nothing of the voices is kept in memory for a session that is held
        return false;
      }
      if (!deps.ready()) return false;
      if (hearing.has(dir)) return true;
      if (unheard.has(dir)) return false;
      let kept: LiveTurn[] | undefined;
      try {
        kept = deps.liveTurns(dir);
      } catch {
        kept = []; // cannot be read: not added to
      }
      if (loaded(dir) !== undefined || kept !== undefined) {
        unheard.add(dir);
        return false;
      }
      hearing.set(dir, {
        sessionId: session.sessionId,
        voices: new LiveVoices(),
        turns: [],
        names: new Map(),
      });
      return true;
    },

    /** A phrase of the other side that is in the journal, with the prints of its pieces. Never throws. */
    heard(session: SpeakerSession, phrase: Phrase, prints: readonly PiecePrint[]): void {
      const state = hearing.get(session.dir);
      if (!state || phrase.channel !== 'others') return;
      if (held(session.dir)) {
        letGo(session.dir);
        return;
      }
      const turns = state.voices.add(
        prints.map((p) => ({ start: phrase.start + p.from, end: phrase.start + p.to, print: p.print })),
      );
      if (turns.length === 0) return;
      state.turns.push(...turns);
      try {
        deps.keepLiveTurns(session.dir, turns);
      } catch (e) {
        if (!unkept.has(session.dir)) deps.log(`speakers: live voices not kept ${errorCode(e)}`);
        unkept.add(session.dir);
      }
    },

    transcribed,

    /**
     * At launch: the diarizations a crash or a quit cut are asked again, once in this run. One held since is
     * left for when the owner keeps it; a session that is gone is not listed.
     */
    async resume(): Promise<void> {
      let found: SpeakerSession[];
      try {
        found = deps.markedSessions();
      } catch (e) {
        deps.log(`speakers: not resumed ${errorCode(e)}`);
        return;
      }
      const asked: Promise<void>[] = [];
      for (const session of found) {
        if (resumed.has(session.sessionId) || pending.has(session.sessionId)) continue;
        resumed.add(session.sessionId);
        if (loaded(session.dir) !== undefined)
          mark(session.dir, false); // its answer was kept after all
        else asked.push(transcribed(session));
      }
      await Promise.all(asked);
    },

    /** The turns (and prints) of a diarization this asked for. */
    async diarized(sessionId: string, split: Turn[], given: VoicePrint[] = []): Promise<void> {
      const dir = pending.get(sessionId);
      if (dir === undefined) return;
      pending.delete(sessionId);
      dropWav(dir);
      mark(dir, false);
      if (held(dir)) return;
      // A voice that said next to nothing is no speaker: what it said goes with the voice before it, and its
      // print is of no use. Counts only in the log.
      const { turns, kept: labels, moved } = withoutSmallVoices(split);
      const voices = given.flatMap((v) => {
        const speaker = labels.get(v.speaker);
        return speaker === undefined ? [] : [{ ...v, speaker }];
      });
      if (moved.voices > 0)
        deps.log(
          `speakers: ${moved.voices} small voices of ${speakerLabels(split).length} go with the voice before, ${Math.round(moved.seconds)} s`,
        );
      // Against the invite: too many voices that count (VOICE_SHARE_LEAST) are kept as none, so the file stays
      // as it was while it was recorded, the naming page does not list the split and voice memory learns nothing
      // of it. The empty answer is kept, so it is not asked again.
      // In a meeting of two every voice is the one other person, so however many they are, they are kept.
      const invited = invitedTo(dir);
      const other = otherOf(dir);
      const believed = other !== undefined || !splitHasTooManyVoices(turns, invited);
      if (!believed)
        deps.log(
          `speakers: ${countedVoices(turns)} voices that count, of ${speakerLabels(turns).length}, for ${invited} invited, left as Others`,
        );
      // How the voices heard while it was recorded compare with these: counts and a share, to judge the live
      // ones over many meetings. No name, no word.
      const live = shownTurns(liveKept(dir) ?? []);
      const same = live.length > 0 && turns.length > 0 ? sameShare(live, turns) : undefined;
      if (same !== undefined)
        deps.log(
          `speakers: live ${speakerLabels(live).length} voices, final ${speakerLabels(turns).length}, same ${Math.round(same * 100)}%`,
        );
      // With turns to use, a voice that voice memory knows well has its name at once, marked as given by voice
      // (prints come only while voice memory is on), as long as the split heard it for LIVE_NAME_SEC, as a voice
      // must be heard while it is recorded. Without turns to use, the names given to the live voices stand:
      // they are kept with those voices (voicesOf).
      // In a meeting of two the invite names them, and voice memory is not asked.
      const usable = believed && turns.length > 0 && other === undefined;
      let recognised: Record<string, string> = {};
      try {
        const spoken = new Map<string, number>();
        for (const t of turns) spoken.set(t.speaker, (spoken.get(t.speaker) ?? 0) + t.end - t.start);
        const long = voices.filter((v) => (spoken.get(v.speaker) ?? 0) >= LIVE_NAME_SEC);
        recognised = usable && long.length > 0 ? deps.memory.suggest(long, RECOGNISE) : {};
      } catch {
        recognised = {};
      }
      const file = withVoiceNames({ turns: believed ? turns : [], names: {} }, recognised);
      try {
        deps.save(dir, file);
      } catch (e) {
        deps.log(`speakers: not kept ${errorCode(e)}`);
        return;
      }
      if (!believed) return;
      // Kept only while voice memory is on; switched on later, it learns from later meetings.
      if (deps.remembering()) prints.set(sessionId, voices);
      if (prints.size > KEPT_PRINTS) prints.delete(prints.keys().next().value ?? '');
      if (turns.length === 0) return;
      try {
        if (!(await relabel({ sessionId, dir }, shownAs(dir, file)))) deps.log('speakers: file not written');
      } catch (e) {
        deps.log(`speakers: file not written ${errorCode(e)}`);
      }
    },

    /** The diarization failed, or hung until the service gave it up: the file stays as it is. */
    failed(sessionId: string): void {
      letGoOf(sessionId); // its transcription failed: no more of it is heard
      const dir = pending.get(sessionId);
      if (dir === undefined) return;
      pending.delete(sessionId);
      dropWav(dir);
      mark(dir, false);
      deps.log('speakers: diarization failed');
    },

    /** Sessions whose audio is being diarized, which the audio sweep must leave alone. */
    running: (): string[] => [...pending.keys()],

    /**
     * The owner names a label. Every label that shows the same name now takes the new one: they were said to be
     * one person. False when nothing was changed.
     */
    async name(session: SpeakerSession, label: string, name: string): Promise<NameResult> {
      const to = otherName(name);
      // otherName gives Others for a name with nothing in it once cleaned.
      if (to === 'Others' && !/^\s*others\s*$/i.test(name))
        return { ok: false, problem: NAME_PROBLEMS.empty };
      if (readsAsLabel(to)) return { ok: false, problem: NAME_PROBLEMS.label };
      if (to.length > NAME_MAX) return { ok: false, problem: NAME_PROBLEMS.empty };
      const known = unsettled(session) ? undefined : voicesOf(session.dir);
      if (!known || held(session.dir) || !speakerLabels(known.turns).includes(label))
        return { ok: false, problem: NAME_PROBLEMS.meeting };
      // What the speaker file holds: the owner's names, and for a split the names voice memory gave its voices
      // (marked). It is written also for a session whose voices are the live ones, with no turns in it.
      const kept = loaded(session.dir) ?? { turns: [], names: {} };
      // A name by the invite or by the window of the call is as unconfirmed as one by voice: the owner never
      // said it.
      const unconfirmed = new Set([
        ...(known.byVoice ?? []),
        ...(known.byInvite ?? []),
        ...(known.byWindow ?? []),
      ]);
      const shownOf = (l: string) => nameOf(known, l) ?? l;
      const from = shownOf(label);
      // The labels the owner said are this one person: those that show the same name by the owner's own word, and
      // the label itself. A label that has that name only because voice memory gave it is not one of them: it
      // keeps its name and its mark, and nothing is learned from it. And when it is such a label that is named,
      // it is named alone: the owner never said it is the person the others with that name are.
      const group = unconfirmed.has(label)
        ? [label]
        : speakerLabels(known.turns).filter(
            (l) => l === label || (!unconfirmed.has(l) && shownOf(l) === from),
          );
      const next: SpeakerFile = { turns: kept.turns, names: { ...kept.names } };
      for (const l of group) next.names[l] = to;
      // A name the owner saves is theirs, also where voice memory had given it: the mark goes.
      const stillByVoice = (kept.byVoice ?? []).filter((l) => !group.includes(l));
      if (stillByVoice.length > 0) next.byVoice = stillByVoice;
      try {
        deps.save(session.dir, next);
      } catch (e) {
        deps.log(`speakers: not kept ${errorCode(e)}`);
        return { ok: false, problem: NAME_PROBLEMS.file };
      }
      // The Transcript is rendered again from the journal with the turns and the names: never edited as text.
      let written = false;
      try {
        written = await relabel(session, voicesOf(session.dir) ?? { turns: known.turns, names: next.names });
      } catch (e) {
        deps.log(`speakers: file not written ${errorCode(e)}`);
      }
      if (!written) return { ok: false, problem: NAME_PROBLEMS.file };
      // Learned only once the file holds the name.
      const voices = prints.get(session.sessionId) ?? [];
      for (const v of voices) if (group.includes(v.speaker)) await deps.memory.remember(to, v.print);
      return { ok: true };
    },

    /** What the naming page shows of a session, or undefined when it has no voices. */
    view(session: SpeakerSession): SpeakerMeetingView | undefined {
      const file = unsettled(session) ? undefined : voicesOf(session.dir);
      const meeting = deps.meeting(session.dir);
      if (!file || !meeting || file.turns.length === 0 || held(session.dir)) return undefined;
      const unnamed = (prints.get(session.sessionId) ?? []).filter(
        (v) => nameOf(file, v.speaker) === undefined,
      );
      const suggested = deps.memory.suggest(unnamed);
      // A name another voice of the meeting carries is not offered for a second one.
      const carried = new Set(speakerLabels(file.turns).flatMap((l) => nameOf(file, l) ?? []));
      return {
        sessionId: session.sessionId,
        title: meeting.front?.title || 'Meeting',
        start: meeting.front?.start ?? meeting.startedAt,
        invitees: inviteesOf(meeting.front),
        labels: speakerLabels(file.turns).map((label) => {
          const name = nameOf(file, label);
          const offered = Object.hasOwn(suggested, label) ? suggested[label] : undefined;
          const suggestion = offered !== undefined && !carried.has(offered) ? offered : undefined;
          return {
            label,
            shown: shownLabel(label),
            ...(name && { name }),
            ...(name && file.byVoice?.includes(label) && { byVoice: true as const }),
            ...(name && file.byInvite?.includes(label) && { byInvite: true as const }),
            ...(name && file.byWindow?.includes(label) && { byWindow: true as const }),
            ...(!name && suggestion && { suggestion }),
          };
        }),
      };
    },

    /**
     * The owner deleted the recording: the prints of this run go, so voice memory learns nothing of it from now
     * on, and an answer of its diarization that comes later is dropped.
     */
    forget(sessionId: string): void {
      prints.delete(sessionId);
      pending.delete(sessionId);
      letGoOf(sessionId);
    },

    /** A session that will not reach the end of its transcript in this run (its file could not be finished). */
    unhear(sessionId: string): void {
      letGoOf(sessionId);
    },

    /** Delete-all of voice memory; also the prints of this run, so none is learned from later. */
    forgetVoices(): void {
      for (const dir of [...hearing.keys()]) letGo(dir);
      prints.clear();
      deps.memory.deleteAll();
    },
  };
}

export type SpeakerFlow = ReturnType<typeof createSpeakerFlow>;

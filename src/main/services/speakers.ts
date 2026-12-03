import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import { open, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { ModelStep } from '../../core/firstRun/modelSetup.ts';
import { FRONT_FILE, KEPT_FILE, type SavedFront } from '../../core/meetingFile/live.ts';
import type { WriteResult } from '../../core/meetingFile/writer.ts';
import { realDisk, replaceFile } from '../../core/recording/disk.ts';
import { readGaps } from '../../core/recording/gaps.ts';
import { CHANNEL_FILES, readManifest } from '../../core/recording/manifest.ts';
import { isDeleted, scanSessions } from '../../core/recording/sessionDir.ts';
import { wavHeader } from '../../core/recording/wav.ts';
import type { Settings } from '../../core/settings/schema.ts';
import { readJournal } from '../../core/stt/journal.ts';
import { RATE } from '../../core/stt/protocol.ts';
import { parseWindowReads, type WindowRead, windowReadLine } from '../../core/transcript/callWindow.ts';
import { parseLiveNames, parseLiveTurns } from '../../core/transcript/liveVoices.ts';
import {
  createSpeakerFlow,
  NAME_PROBLEMS,
  type SpeakerFlow,
  type SpeakerMeetingView,
  type SpeakerSession,
} from '../../core/transcript/speakerFlow.ts';
import { parseSpeakerFile } from '../../core/transcript/speakers.ts';
import type { VoiceMemory } from '../../core/transcript/voiceMemory.ts';
import type { SpeakersView } from '../../shared/ipc.ts';

// The speakers of the recordings on this computer (core/transcript/speakerFlow.ts): the Others audio as a WAV
// beside it for the diarization, the turns and names in the session folder, edits through a writer of the
// meetings folder. Nothing here imports Electron. Logs hold codes only.

/** In each session folder: the turns of its voices and the names the owner gave them. */
export const SPEAKERS_FILE = 'speakers.json';
/** The Others audio while it is diarized. */
export const SPEAKERS_WAV = 'speakers.wav';
/** There while a diarization was asked for and has no answer: a crash or a quit cut it, so it runs again. */
export const SPEAKERS_PENDING = 'speakers-pending';
/** Beside the journal: the voices heard while the session was recorded, a turn a line (core/transcript/liveVoices.ts). */
export const LIVE_VOICES_FILE = 'live-voices.jsonl';
/** The largest such file that is read: 4 MB is about a hundred thousand turns. */
const LIVE_VOICES_MOST = 4 << 20;
/**
 * Beside it: what the window of the call showed while the session was recorded, a read a line
 * (core/transcript/callWindow.ts). Names of people and the form of their row, never a word that was said.
 */
export const CALL_WINDOW_FILE = 'call-window.jsonl';
/** What the WAV of the diarization is copied in. */
const WAV_PIECE = 1 << 20;
/** The naming page lists this many of the latest meetings that have voices. */
const LISTED = 20;

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
};
const failure = (code: string) => Object.assign(new Error(code), { code });

export type AppSpeakers = SpeakerFlow & {
  /** How many prints the voice memory file holds, also while it is off. */
  remembered(): number;
  /** There is a voice memory file that cannot be read now; it is kept. */
  unreadable(): boolean;
  /** The last voice could not be stored: no encryption now, or it failed. */
  cannotStore(): boolean;
  /** The Speakers page is open and asks: the voice memory file is read now if it was not, or could not be. */
  look(): void;
  /** The latest meetings with voices, for the naming page. */
  list(): SpeakerMeetingView[];
  /** The session of this id, if it is one in the sessions folder. */
  session(sessionId: string): SpeakerSession | undefined;
};

/**
 * The file of a session's live voices, or undefined when there is none. Opened without following a link, and what
 * is read is what was looked at: the size and kind are asked of the open file. Not a plain file, or far more than
 * a recording of a day makes (a turn is about 40 bytes): not read, and it counts as a file with nothing in it, so
 * nothing is added to it either.
 */
function readLive(dir: string, name = LIVE_VOICES_FILE): string | undefined {
  const path = join(dir, name);
  if (!lstatSync(path, { throwIfNoEntry: false })) return undefined;
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : '';
  }
  try {
    const seen = fstatSync(fd);
    return !seen.isFile() || seen.size > LIVE_VOICES_MOST ? '' : readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

/** Lines added to it, as the journal is written: never through a link, and for the owner alone also when it was there. */
function addLive(dir: string, lines: object[], name = LIVE_VOICES_FILE): void {
  const fd = openSync(
    join(dir, name),
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    if (process.platform !== 'win32') fchmodSync(fd, 0o600);
    writeSync(fd, lines.map((line) => `${JSON.stringify(line)}\n`).join(''));
  } finally {
    closeSync(fd);
  }
}

export function createAppSpeakers(parts: {
  root: string; // the sessions folder
  settings(): Settings;
  /** The speaker models are in place (or the test build's fake process stands in for them). */
  ready(): boolean;
  diarize(session: SpeakerSession, wavPath: string, seconds: number, prints: boolean): void;
  isHeld(dir: string): boolean;
  /** The session's meeting file changed in turn with the other writes (MeetingFiles.edit). */
  edit(sessionId: string, change: (text: string) => string): Promise<WriteResult>;
  memory: VoiceMemory;
  log(what: string): void;
  /** The session is still being transcribed (SpeakerFlowDeps.transcribing). */
  transcribing?(sessionId: string): boolean;
}): AppSpeakers {
  /** The reads of the call window of the session last asked about, and the length of the file they are from. */
  let seen: { dir: string; size: number; reads: WindowRead[] } | undefined;
  const flow = createSpeakerFlow({
    // A recording the owner deleted is as held for the voices: never diarized, named or written again.
    isHeld: (dir) => parts.isHeld(dir) || isDeleted(dir),
    ready: parts.ready,
    othersSeconds: (dir) =>
      Math.floor((statSync(join(dir, CHANNEL_FILES.others), { throwIfNoEntry: false })?.size ?? 0) / 2) /
      RATE,
    // A piece at a time with awaits between them: an hour is 115 MB, never copied in one go on the main thread.
    async makeWav(dir) {
      const path = join(dir, SPEAKERS_WAV);
      const temp = `${path}.tmp`;
      const source = await open(join(dir, CHANNEL_FILES.others), 'r');
      try {
        const size = 2 * Math.floor((await source.stat()).size / 2);
        const target = await open(temp, 'w', 0o600);
        try {
          const head = wavHeader(size, RATE);
          await target.write(head, 0, head.length, 0);
          const block = Buffer.alloc(WAV_PIECE);
          for (let at = 0; at < size; ) {
            const { bytesRead } = await source.read(block, 0, Math.min(block.length, size - at), at);
            if (bytesRead === 0) throw failure('short-read');
            await target.write(block, 0, bytesRead, head.length + at);
            at += bytesRead;
          }
        } finally {
          await target.close();
        }
      } finally {
        await source.close();
      }
      await rename(temp, path);
      return path;
    },
    diarize: parts.diarize,
    remembering: () => parts.settings().voiceMemory,
    dropWav(dir) {
      rmSync(join(dir, SPEAKERS_WAV), { force: true });
      rmSync(join(dir, `${SPEAKERS_WAV}.tmp`), { force: true });
    },
    load(dir) {
      const text = readText(join(dir, SPEAKERS_FILE));
      return text === undefined ? undefined : parseSpeakerFile(text);
    },
    save: (dir, file) => replaceFile(realDisk, join(dir, SPEAKERS_FILE), JSON.stringify(file)),
    mark(dir, on) {
      if (on) replaceFile(realDisk, join(dir, SPEAKERS_PENDING), '');
      else rmSync(join(dir, SPEAKERS_PENDING), { force: true });
    },
    markedSessions: () =>
      scanSessions(parts.root)
        .sessions.filter((s) => existsSync(join(s.dir, SPEAKERS_PENDING)))
        .map((s) => ({ sessionId: s.sessionId, dir: s.dir })),
    journal: (dir) => readJournal(dir),
    liveTurns(dir) {
      const text = readLive(dir);
      return text === undefined ? undefined : parseLiveTurns(text);
    },
    keepLiveTurns(dir, turns) {
      addLive(
        dir,
        turns.map((t) => ({ start: t.start, end: t.end, voice: t.voice })),
      );
    },
    liveNames: (dir) => parseLiveNames(readLive(dir) ?? ''),
    keepLiveName(dir, voice, name) {
      addLive(dir, [{ voice, name }]);
    },
    // Read again only when the file changed (its length): a transcript that is being recorded asks several
    // times a second, and a file that is gone (a hold, a delete) is no reads from then on.
    windowReads(dir) {
      const size = lstatSync(join(dir, CALL_WINDOW_FILE), { throwIfNoEntry: false })?.size ?? -1;
      if (seen?.dir !== dir || seen.size !== size)
        seen = { dir, size, reads: size < 0 ? [] : parseWindowReads(readLive(dir, CALL_WINDOW_FILE) ?? '') };
      return seen.reads;
    },
    keepWindowRead(dir, read) {
      // As a line of the file is read back: what would not be read is not written.
      const line = windowReadLine(read);
      if (parseWindowReads(line).length !== 1) return;
      // A file past the size that is read would be no reads at all: what it has is kept, and no more is added
      // (hours of a panel with many rows).
      const size = lstatSync(join(dir, CALL_WINDOW_FILE), { throwIfNoEntry: false })?.size ?? 0;
      if (size + Buffer.byteLength(line) > LIVE_VOICES_MOST) throw failure('EFBIG');
      addLive(dir, [JSON.parse(line)], CALL_WINDOW_FILE);
    },
    ...(parts.transcribing && { transcribing: parts.transcribing }),
    meeting(dir) {
      const manifest = readManifest(dir, realDisk);
      if (!manifest) return undefined;
      let front: SavedFront['front'] | undefined;
      let other: string | undefined;
      let group = false;
      try {
        const saved = JSON.parse(readText(join(dir, FRONT_FILE)) ?? 'null') as SavedFront | null;
        front = saved?.front.id === manifest.sessionId ? saved.front : undefined;
        // The one other person of a meeting of two, as it was kept when the recording began.
        other =
          front && typeof saved?.other === 'string' && saved.other.trim() !== '' ? saved.other : undefined;
        // A guest of its event was a group address: the front does not list who was invited. (Without a
        // front of this session nobody is invited, so the word then changes nothing.)
        group = saved?.group === true;
      } catch {
        front = undefined;
        other = undefined;
        group = false;
      }
      return {
        startedAt: manifest.startedAt,
        ...(front && { front }),
        ...(other !== undefined && { other }),
        ...(group && { group: true as const }),
        ...(manifest.language !== undefined && { language: manifest.language }),
        ...(manifest.languageChanges !== undefined && { languageChanges: manifest.languageChanges }),
        // Where its clock left real time out, which the times of the Transcript count in.
        clock: readGaps(dir),
      };
    },
    async edit(session, change) {
      // In turn with the other writes of the meeting files (MeetingFiles.edit).
      const result = await parts.edit(session.sessionId, change);
      if (result.ok) return true;
      // A meeting kept in app data, since the folder could not take it, goes there later as it is now.
      const keptPath = join(session.dir, KEPT_FILE);
      const kept =
        result.code === 'not-found' || result.code === 'folder-missing' ? readText(keptPath) : undefined;
      if (kept === undefined) {
        parts.log(`speakers: file not written ${result.code}`);
        return false;
      }
      const next = change(kept);
      if (next !== kept) replaceFile(realDisk, keptPath, next);
      return true;
    },
    vocabulary: () => parts.settings().vocabulary,
    memory: parts.memory,
    log: parts.log,
  });

  const sessions = (): SpeakerSession[] =>
    scanSessions(parts.root)
      .sessions.filter(
        (s) =>
          !s.held && (existsSync(join(s.dir, SPEAKERS_FILE)) || existsSync(join(s.dir, LIVE_VOICES_FILE))),
      )
      .toSorted((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map((s) => ({ sessionId: s.sessionId, dir: s.dir }));

  return {
    ...flow,
    list: () =>
      sessions()
        .flatMap((s) => flow.view(s) ?? [])
        .slice(0, LISTED),
    session: (id) => sessions().find((s) => s.sessionId === id),
    remembered: () => parts.memory.kept(),
    unreadable: () => parts.memory.unreadable(),
    cannotStore: () => parts.memory.cannotStore(),
    look: () => parts.memory.look(),
  };
}

/** The channels of the Speakers page of the settings. */
export function speakerHandlers(
  speakers: AppSpeakers,
  settings: () => Settings,
  models: { step(): ModelStep | undefined; start(): void; pause(): void },
) {
  const view = (): SpeakersView => {
    const step = models.step();
    return {
      meetings: speakers.list(),
      voiceMemory: settings().voiceMemory,
      // Offered where the helper can read the window of a call: macOS.
      ...(process.platform === 'darwin' && {
        callWindowNames: settings().callWindowNames,
        callWindowOpensPeople: settings().callWindowOpensPeople,
      }),
      remembered: speakers.remembered(),
      ...(speakers.unreadable() && { unreadable: true as const }),
      ...(speakers.cannotStore() && { cannotStore: true as const }),
      ...(step && step.state !== 'ready' && { models: step }),
    };
  };
  // view() is also built for every push to the windows, also with none open: only what the page asks reads the file.
  return {
    view,
    'speakers:download'() {
      models.start();
      return view();
    },
    'speakers:pause'() {
      models.pause();
      return view();
    },
    'speakers:get'() {
      speakers.look();
      return view();
    },
    async 'speakers:name'(sessionId: string, label: string, name: string) {
      const session = speakers.session(sessionId);
      const result = session
        ? await speakers.name(session, label, name)
        : { ok: false as const, problem: NAME_PROBLEMS.meeting };
      return { ...view(), ok: result.ok, ...(!result.ok && { problem: result.problem }) };
    },
    'speakers:forget-voices'() {
      speakers.forgetVoices();
      return view();
    },
  };
}

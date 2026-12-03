import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import {
  createMeetingFiles,
  KEPT_FILE,
  type MeetingFiles,
  type MeetingFilesDeps,
  type MeetingWarning,
} from '../../../src/core/meetingFile/live.ts';
import { realDisk, replaceFile } from '../../../src/core/recording/disk.ts';
import { CHANNEL_FILES, readManifest } from '../../../src/core/recording/manifest.ts';
import { isHeld } from '../../../src/core/recording/sessionDir.ts';
import { Engine } from '../../../src/core/stt/engine.ts';
import { Journal, readJournal } from '../../../src/core/stt/journal.ts';
import type { WorkerRequest } from '../../../src/core/stt/protocol.ts';
import { type ServiceEvent, SttService } from '../../../src/core/stt/service.ts';
import { createAppRecording } from '../../../src/main/services/recordingService.ts';
import type { Channel, Phrase } from '../../../src/shared/types.ts';
import { fakeModel } from '../stt/speech.ts';

// The app's way from the files in app data to a meeting file, without Electron: the real transcription service
// with the real engine in this process (the recognizer of speech.ts names exactly the samples it hears), the real
// meeting files in a folder of the test, and the recording service of the app for the catch-up. A launch is a new
// set of all of them on the same folders; a crash is one that is dropped without a word.

export type Launch = ReturnType<typeof launchApp>;

export function launchApp(
  root: string,
  meetings: string,
  options: {
    written?: (sessionId: string) => boolean;
    caughtUp?: (id: string, ok: boolean) => void;
    writerIo?: MeetingFilesDeps['writerIo'];
    finished?: MeetingFilesDeps['finished'];
    /** How long the speech process stays without work (IDLE_MS of core/stt/service.ts when not given). */
    idleMs?: number;
  } = {},
) {
  let spawns = 0;
  let kills = 0;
  const warnings: MeetingWarning[] = [];
  const events: ServiceEvent[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const after = (ms: number, then: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      then();
    }, ms);
    timers.add(t);
    return () => {
      clearTimeout(t);
      timers.delete(t);
    };
  };
  const files: MeetingFiles = createMeetingFiles({
    folder: () => ({ path: meetings, isDefault: false }),
    ...(options.writerIo && { writerIo: options.writerIo }),
    ...(options.finished && { finished: options.finished }),
    journal: readJournal,
    session(dir) {
      const m = readManifest(dir, realDisk);
      return m && { ...m, dir };
    },
    event: () => undefined,
    vocabulary: () => [],
    summaries: () => 'ask',
    timeZone: () => 'America/Sao_Paulo',
    isHeld,
    keep: (dir, text) => replaceFile(realDisk, join(dir, KEPT_FILE), text),
    kept: (dir) =>
      existsSync(join(dir, KEPT_FILE)) ? readFileSync(join(dir, KEPT_FILE), 'utf8') : undefined,
    dropKept: (dir) => rmSync(join(dir, KEPT_FILE)),
    saveFront: (dir, front) => writeFileSync(join(dir, 'front.json'), JSON.stringify(front)),
    savedFront: (dir) =>
      existsSync(join(dir, 'front.json'))
        ? JSON.parse(readFileSync(join(dir, 'front.json'), 'utf8'))
        : undefined,
    deliveryNote: () => undefined,
    noteDelivery: () => {},
    now: () => 0,
    warn: (w) => warnings.push(w),
    // Renders while a session records come only when a test asks for them.
    after: () => () => {},
  });
  let app: ReturnType<typeof createAppRecording> | undefined;
  const stt = new SttService({
    spawn(handlers) {
      spawns++;
      let alive = true;
      const engine = new Engine({
        load: async () => fakeModel(),
        readWav: async function* () {},
        diarize: async () => [],
        emit: (e) => setImmediate(() => alive && handlers.message(e)),
      });
      return {
        post: (m: WorkerRequest) => setImmediate(() => alive && engine.handle(m)),
        kill: () => {
          alive = false;
          kills++;
        },
      };
    },
    audio: { length: audioLength, read: audioRead },
    journal: (dir) => new Journal(dir),
    cuts: () => [],
    isHeld,
    emit(e) {
      events.push(e);
      app?.sttEvent(e);
    },
    after,
    ...(options.idleMs !== undefined && { idleMs: options.idleMs }),
  });
  app = createAppRecording({
    root,
    createSource: () => {
      throw new Error('no capture in these tests');
    },
    stt,
    sttReady: () => true,
    decide: () => ({ record: 'ask', alert: 'card', summary: 'ask', gongOnCall: false, uncheckedRules: [] }),
    callForbidden: () => false,
    indicator: () => {},
    warn: () => {},
    settings: () => ({}),
    transcribed: async (id, phrases, dir) => {
      if (options.written && !options.written(id)) return false;
      return files.finish(id, dir, phrases);
    },
    ...(options.caughtUp && { caughtUp: options.caughtUp }),
    newSessionId: () => 'unused',
    timeZone: 'America/Sao_Paulo',
  });
  return {
    files,
    stt,
    app,
    warnings,
    events,
    /** Speech processes started by this launch. */
    spawns: () => spawns,
    /** Speech processes this launch ended. */
    kills: () => kills,
    /** The process is gone: nothing more is done or written by this launch. */
    crash() {
      stt.stop();
      for (const t of timers) clearTimeout(t);
      timers.clear();
    },
  };
}

async function audioLength(dir: string, channel: Channel): Promise<number> {
  try {
    return Math.floor((await stat(join(dir, CHANNEL_FILES[channel]))).size / 2);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw e;
  }
}

async function audioRead(dir: string, channel: Channel, from: number, count: number): Promise<Int16Array> {
  const file = await open(join(dir, CHANNEL_FILES[channel]), 'r');
  try {
    const bytes = new Uint8Array(count * 2);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, from * 2);
    return new Int16Array(bytes.buffer, 0, Math.floor(bytesRead / 2));
  } finally {
    await file.close();
  }
}

/** Waits until the session is marked transcribed, and gives its meeting file. */
export async function meetingFileOf(dir: string, meetings: string, timeout = 8000): Promise<string> {
  await expect.poll(() => readManifest(dir, realDisk)?.transcribed, { timeout, interval: 5 }).toBe(true);
  const names = readdirSync(meetings).filter((n) => n.endsWith('.md'));
  expect(names).toHaveLength(1);
  return readFileSync(join(meetings, names[0] ?? ''), 'utf8');
}

export function folders(base: string): { root: string; meetings: string } {
  const root = join(base, 'sessions');
  const meetings = join(base, 'meetings');
  mkdirSync(root, { recursive: true });
  mkdirSync(meetings, { recursive: true });
  return { root, meetings };
}

export const transcriptOf = (text: string): string =>
  text.slice(text.indexOf('<!-- anotacai:transcript -->'), text.indexOf('<!-- /anotacai:transcript -->'));

export const phrasesOf = (dir: string): Phrase[] => readJournal(dir);

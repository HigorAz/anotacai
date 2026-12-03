import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { type UtilityProcess, utilityProcess } from 'electron';
import { CHANNEL_FILES } from '../../core/recording/manifest.ts';
import { Journal } from '../../core/stt/journal.ts';
import {
  type ServiceEvent,
  type SttPort,
  type SttPortHandlers,
  SttService,
  type SttServiceParts,
} from '../../core/stt/service.ts';
import type { Channel } from '../../shared/types.ts';

// What the process needs of the environment. Not NODE_OPTIONS, not DYLD_*: no code from outside.
const ENV_NAMES = ['HOME', 'TMPDIR', 'SystemRoot', 'TEMP', 'TMP'];

export function sttEnv(env: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(ENV_NAMES.flatMap((n) => (env[n] === undefined ? [] : [[n, env[n]]])));
}

export type SttServiceOptions = {
  /** `dirname` of what ensureModel answered; read again at each start of the process. */
  modelsDir: string | (() => string);
  emit(event: ServiceEvent): void;
  cuts: SttServiceParts['cuts'];
  isHeld: SttServiceParts['isHeld'];
  /** The bundled worker, next to the main process's own file. */
  entry?: string;
  /** Where the journal of a session's folder is: the folder itself unless given (re-transcribe). */
  journalDir?: (dir: string) => string;
  /** How long the process stays without work (core/stt/service.ts IDLE_MS unless given). */
  idleMs?: number;
  /** The app tells the voices of the other side apart while it records (SttServiceParts.voices). */
  voices?: SttServiceParts['voices'];
};

/** The transcription, in a utility process of its own. Only codes and phrases come out of it. */
export function createSttService(options: SttServiceOptions): SttService {
  const entry = options.entry ?? join(import.meta.dirname, 'stt.js');
  return new SttService({
    spawn: (handlers) => {
      const { modelsDir } = options;
      return forkWorker(entry, typeof modelsDir === 'string' ? modelsDir : modelsDir(), handlers);
    },
    audio: { length, read },
    journal: (dir) => new Journal(options.journalDir ? options.journalDir(dir) : dir),
    cuts: options.cuts,
    isHeld: options.isHeld,
    emit: options.emit,
    ...(options.idleMs !== undefined && { idleMs: options.idleMs }),
    ...(options.voices && { voices: options.voices }),
    after: (ms, then) => {
      const timer = setTimeout(then, ms);
      return () => clearTimeout(timer);
    },
  });
}

/** The speech worker in a utility process of its own; dictation forks one too (dictation.ts). */
export function forkWorker(entry: string, modelsDir: string, handlers: SttPortHandlers): SttPort {
  const child: UtilityProcess = utilityProcess.fork(entry, [modelsDir], {
    serviceName: 'Anotacai transcription',
    stdio: 'ignore', // what the speech library prints
    env: sttEnv(process.env),
  });
  let unwanted = false;
  let exited = false; // its number may belong to another process by now
  child.on('message', handlers.message);
  child.on('exit', () => {
    exited = true;
    handlers.exit();
  });
  // Not child.kill(), which asks nicely: a process that hangs in the speech library would not hear it.
  const kill = () => {
    unwanted = true;
    if (child.pid !== undefined && !exited) process.kill(child.pid, 'SIGKILL');
  };
  child.on('spawn', () => {
    if (unwanted) kill();
  });
  return { post: (message) => child.postMessage(message), kill };
}

async function length(dir: string, channel: Channel): Promise<number> {
  try {
    return Math.floor((await stat(join(dir, CHANNEL_FILES[channel]))).size / 2);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw e;
  }
}

/** Fewer samples than asked for when the file ends before. */
async function read(dir: string, channel: Channel, from: number, count: number): Promise<Int16Array> {
  const file = await open(join(dir, CHANNEL_FILES[channel]), 'r');
  try {
    const bytes = new Uint8Array(count * 2);
    let done = 0;
    while (done < bytes.length) {
      const { bytesRead } = await file.read(bytes, done, bytes.length - done, from * 2 + done);
      if (bytesRead === 0) break;
      done += bytesRead;
    }
    return new Int16Array(bytes.buffer, 0, Math.floor(done / 2));
  } finally {
    await file.close();
  }
}

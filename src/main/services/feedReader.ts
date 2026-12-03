import { Worker } from 'node:worker_threads';
import type { FeedReader } from '../../core/calendar/providers/ics.ts';
import { unpackAnswer } from '../../core/calendar/providers/icsAnswer.ts';
import type { FeedEvents, ReadOptions } from '../../core/calendar/providers/icsEvents.ts';
import { FeedError } from '../../core/calendar/providers/icsLimits.ts';
import { paceFrom } from '../../core/pace.ts';

/** What goes into a worker and what comes out of it. Both are plain data. */
/** `pace`: how slow this computer is (core/pace.ts), measured once by who made the reader. */
export type FeedTask = { text: string; options: ReadOptions; pace?: number };
export type FeedAnswer = Uint8Array<ArrayBuffer> | string;

const WALL_MS = 5000;
const MEMORY_MB = 512;
const AT_ONCE = 2;
const SENTENCE = /^[a-z0-9 ,]{1,100}$/i;

export type FeedReaderOptions = {
  worker: URL; // the built feedWorker
  wallMs?: number;
  memoryMb?: number;
  /** How slow this computer is (core/pace.ts): the worker's limit and the time on the clock are that much longer. */
  pace?: number;
};

/** Reads one feed in a worker of its own, which is gone when this settles. */
async function readInWorker(
  { worker: url, wallMs = WALL_MS, memoryMb = MEMORY_MB, pace }: FeedReaderOptions,
  task: FeedTask,
  signal: AbortSignal,
): Promise<FeedEvents> {
  if (signal.aborted) throw new FeedError('was stopped');
  const worker = new Worker(url, {
    workerData: task,
    env: {}, // nothing of this process
    argv: [],
    execArgv: [],
    stdin: false,
    stdout: true, // kept here and dropped, not passed on
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: memoryMb },
  });
  worker.stdout.resume();
  worker.stderr.resume();
  let abort = () => {};
  let timer: NodeJS.Timeout | undefined;
  try {
    const answer = await new Promise<unknown>((resolve, reject) => {
      const fail = (sentence: string) => reject(new FeedError(sentence));
      timer = setTimeout(() => fail('took too long to read'), wallMs * paceFrom(pace));
      abort = () => fail('was stopped');
      signal.addEventListener('abort', abort);
      worker.once('message', resolve);
      worker.once('messageerror', () => fail('could not be read'));
      worker.once('exit', () => fail('could not be read'));
      // Stays, since an error after the answer must not reach the app either. Its message may quote the feed.
      // It may be anything, also null.
      worker.on('error', (error: unknown) => {
        const { code } = Object(error) as { code?: unknown };
        fail(code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'needs too much memory' : 'could not be read');
      });
    });
    if (typeof answer === 'string') throw new FeedError(SENTENCE.test(answer) ? answer : 'could not be read');
    return unpackAnswer(answer);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    await worker.terminate();
  }
}

/** A reader that reads each feed in a worker, two at once, and kills what takes too long or too much. */
export function createFeedReader(options: FeedReaderOptions): FeedReader {
  const waiting: (() => void)[] = [];
  let running = 0;
  return async (text, readOptions, signal) => {
    if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    try {
      return await readInWorker(
        options,
        { text, options: readOptions, pace: paceFrom(options.pace) },
        signal,
      );
    } finally {
      // The place goes to the next one, so nobody can take it in between.
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

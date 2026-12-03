import { parentPort, workerData } from 'node:worker_threads';
import { packAnswer } from '../../core/calendar/providers/icsAnswer.ts';
import { readFeed } from '../../core/calendar/providers/icsEvents.ts';
import { FeedError, Work } from '../../core/calendar/providers/icsLimits.ts';
import { paced, paceFrom } from '../../core/pace.ts';
import type { FeedAnswer, FeedTask } from './feedReader.ts';

// Reads one feed and ends. Runs in a worker that `feedReader.ts` starts and may kill.

const cpu = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};

/** The answer as bytes, which are handed over and not copied, or a sentence. */
async function read({ text, options, pace }: FeedTask): Promise<FeedAnswer> {
  try {
    // The limit is counted on a clock that is slower by this computer's pace (core/pace.ts).
    const work = new Work(paced(cpu, paceFrom(pace)));
    return packAnswer(await readFeed(text, { ...options, work }));
  } catch (error) {
    // Any other message may quote the feed.
    return error instanceof FeedError ? error.message : 'could not be read';
  }
}

const answer = await read(workerData as FeedTask);
parentPort?.postMessage(answer, typeof answer === 'string' ? [] : [answer.buffer]);

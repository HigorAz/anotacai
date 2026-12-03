import type { RecordingStatus } from '../../shared/types.ts';
import { cutTitle } from './title.ts';

// What the popover is told of a recording that runs: enough to say so and to offer Pause and Stop there. Before,
// the popover showed nothing of it and still offered to start one.

export type RecordingNow = {
  state: 'recording' | 'paused' | 'stopping';
  title: string;
  /** When it started, as the service has it. */
  startedAt?: string;
};

const MAX_TITLE = 60;

/** Nothing while no recording runs. The title is cleaned and cut as every title a window shows. */
export function recordingNowOf(
  status: Pick<RecordingStatus, 'state' | 'title' | 'startedAt'>,
): RecordingNow | undefined {
  if (status.state === 'idle') return undefined;
  // No title is no title: the bar then says only that it records.
  const title = status.title ? cutTitle(status.title, MAX_TITLE) : '';
  return {
    state: status.state,
    title,
    ...(status.startedAt !== undefined && { startedAt: status.startedAt }),
  };
}

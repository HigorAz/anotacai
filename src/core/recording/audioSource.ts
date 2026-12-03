import type { Channel } from '../../shared/types.ts';
import type { HealthFault } from './captureHealth.ts';
import type { HealthStepDone } from './captureProtocol.ts';

// What the recording service needs from a capture. One AudioSource serves one session and is thrown away.
//
// The session clock counts 16 kHz samples from the session's start, pauses left out. The service tells the
// source where it stands when a stretch begins (Position); the source adds the time that passed until a sample
// was captured, with one clock for both channels, and counts on from there while its stream runs.
// - start: opens both streams, or only the `channels` given (a video's sound, without the microphone): the others
//   stay closed for the whole session and are never asked for again. Rejects when none can be opened; a single one
//   that cannot is 'ended'. There may be a permission question in between, so it may take long.
// - stop: closes everything, also a start or reacquire that has not answered yet, which then rejects. What was
//   captured before is still delivered. When it resolves nothing is captured and no chunk follows. It may be
//   called again.
// - pause: holds every stream, also one that is still opening as soon as it is open. It may come at any time and
//   more than once. A source that still has audio from before it returns a promise and resolves it when all of
//   that is delivered; one that returns nothing has thrown it away.
// - resume: streams run again. Chunks from here on carry the new run, so that nothing captured while it was
//   paused, however late it arrives, is taken for new audio. A stream that cannot run again is 'ended'.
// - reacquire: closes what is left of the channel's stream and opens it again, with the device that is the
//   default now; its chunks carry the run it was asked with, and those of the old stream come before the answer.
//   A newer one for the same channel replaces an older one. When the source is paused, the stream is opened held.
// - pcm: 16 kHz mono, 16-bit, in chunks of at most a second. In order for each channel; between the channels the
//   order is open, and after the app was blocked all of one may come before all of the other. Only the place a
//   chunk carries says when it was captured. The receiver copies what it keeps.
//   Levels come from the samples (levelOf in timeline.ts).
// - ended: a stream ended on its own. Chunks of it come before.
// - health: the source found a stream dead and what it did about it (captureHealth.ts). 'failed' is followed by
//   'ended', and so is 'again' (a second fault, which the service's reacquires take over).
export type Position = { run: number; offset: number };

export interface AudioSource {
  start(from: Position, channels?: readonly Channel[]): Promise<void>;
  stop(): Promise<void>;
  pause(): void | Promise<void>;
  resume(from: Position): void;
  reacquire(channel: Channel, from: Position): Promise<void>;
  on(ev: 'pcm', cb: (channel: Channel, pcm: Int16Array, at: Position) => void): void;
  on(ev: 'ended', cb: (channel: Channel) => void): void;
  on(ev: 'health', cb: (channel: Channel, fault: HealthFault, step: HealthStepDone) => void): void;
}

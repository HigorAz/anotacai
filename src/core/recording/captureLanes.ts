import type { Channel } from '../../shared/types.ts';
import type { Position } from './audioSource.ts';
import { OUTPUT_RATE, Resampler } from './resample.ts';

// The two channels inside the capture window's AudioWorklet. Both count frames of the one AudioContext, so they
// share a clock. A lane is given its place on the session clock and the frame that place belongs to (begin);
// a stream that opens later starts as much later on the session clock. Out come chunks of 16 kHz mono 16-bit,
// each with the place of its first sample, one after the other for as long as the stream gives frames.
//
// A stream that gives nothing for a while (not connected) ends there; when it gives again it starts at its frame.
// begin of a channel first gives what the old stream still had, under its old place. hold gives the rest of both
// and then nothing until resume, which begins both again with the new run. A lane begun while held stays held.
// Nothing is made per sample but the output view, and nothing is imported but the resampler (it runs in a worklet).

export type LaneChunk = { channel: Channel; at: Position; pcm: Int16Array };

type Lane = {
  readonly channel: Channel;
  readonly resampler: Resampler;
  readonly buf: Int16Array;
  place?: { at: Position; frame: number };
  stream?: number; // place on the session clock of the next sample of the stream that runs
  filled: number;
  bufAt: number; // offset of buf[0]
  bufRun: number;
};

export const LANE_CHUNK = 1600; // a tenth of a second

export class CaptureLanes {
  readonly #rate: number;
  readonly #emit: (chunk: LaneChunk) => void;
  readonly #lanes: Record<Channel, Lane>;
  #held = false;

  constructor(rate: number, emit: (chunk: LaneChunk) => void, chunk = LANE_CHUNK) {
    this.#rate = rate;
    this.#emit = emit;
    const lane = (channel: Channel): Lane => ({
      channel,
      resampler: new Resampler(rate),
      buf: new Int16Array(chunk),
      filled: 0,
      bufAt: 0,
      bufRun: 0,
    });
    this.#lanes = { me: lane('me'), others: lane('others') };
  }

  get held(): boolean {
    return this.#held;
  }

  begin(channel: Channel, at: Position, frame: number): void {
    const lane = this.#lanes[channel];
    this.#close(lane);
    lane.place = { at, frame };
  }

  push(channel: Channel, input: readonly Float32Array[], frame: number): void {
    const lane = this.#lanes[channel];
    if (this.#held || !lane.place) return;
    if (input.length === 0 || (input[0]?.length ?? 0) === 0) {
      this.#close(lane);
      return;
    }
    if (lane.stream === undefined) {
      const { at, frame: from } = lane.place;
      lane.stream = at.offset + Math.round(((frame - from) * OUTPUT_RATE) / this.#rate);
    }
    this.#add(lane, lane.resampler.push(input));
  }

  hold(): void {
    this.#held = true;
    this.#close(this.#lanes.me);
    this.#close(this.#lanes.others);
  }

  resume(at: Position, frame: number): void {
    this.#held = false;
    this.begin('me', at, frame);
    this.begin('others', at, frame);
  }

  end(channel: Channel): void {
    const lane = this.#lanes[channel];
    this.#close(lane);
    lane.place = undefined;
  }

  // Gives what the stream still had and what waits in the chunk.
  #close(lane: Lane): void {
    if (lane.stream !== undefined) this.#add(lane, lane.resampler.flush());
    lane.stream = undefined;
    this.#send(lane);
  }

  #add(lane: Lane, out: Int16Array): void {
    const run = lane.place?.at.run ?? 0;
    for (let i = 0; i < out.length; ) {
      if (lane.filled === 0) {
        lane.bufAt = lane.stream ?? 0;
        lane.bufRun = run;
      }
      const n = Math.min(out.length - i, lane.buf.length - lane.filled);
      lane.buf.set(out.subarray(i, i + n), lane.filled);
      lane.filled += n;
      lane.stream = (lane.stream ?? 0) + n;
      i += n;
      if (lane.filled === lane.buf.length) this.#send(lane);
    }
  }

  #send(lane: Lane): void {
    if (lane.filled === 0) return;
    const pcm = lane.buf.subarray(0, lane.filled);
    lane.filled = 0;
    this.#emit({ channel: lane.channel, at: { run: lane.bufRun, offset: lane.bufAt }, pcm });
  }
}

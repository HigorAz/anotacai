import type { Position } from '../../core/recording/audioSource.ts';
import { CaptureLanes } from '../../core/recording/captureLanes.ts';
import type { Channel } from '../../shared/types.ts';

// The AudioWorklet of the capture window. Input 0 is the microphone (me), input 1 the system audio (others); both
// run on the frames of one AudioContext, which is the clock they share (captureLanes.ts). It is told what to do
// by the page and answers each command with 'done' after what it gave because of it.

// What an AudioWorkletGlobalScope has, which the DOM types do not know.
declare const currentFrame: number;
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

export type WorkletCommand =
  | { type: 'begin'; id: number; channel: Channel; at: Position }
  | { type: 'hold'; id: number }
  | { type: 'resume'; id: number; at: Position }
  | { type: 'end'; id: number; channel: Channel };
export type WorkletMessage =
  | { type: 'pcm'; channel: Channel; at: Position; pcm: Int16Array }
  | { type: 'done'; id: number };

const INPUT: Record<Channel, number> = { me: 0, others: 1 };

class CaptureProcessor extends AudioWorkletProcessor {
  readonly #lanes: CaptureLanes;

  constructor() {
    super();
    this.#lanes = new CaptureLanes(sampleRate, ({ channel, at, pcm }) => {
      const copy = pcm.slice();
      const message: WorkletMessage = { type: 'pcm', channel, at, pcm: copy };
      this.port.postMessage(message, [copy.buffer]);
    });
    this.port.onmessage = ({ data }: MessageEvent<WorkletCommand>) => {
      if (data.type === 'begin') this.#lanes.begin(data.channel, data.at, currentFrame);
      if (data.type === 'hold') this.#lanes.hold();
      if (data.type === 'resume') this.#lanes.resume(data.at, currentFrame);
      if (data.type === 'end') this.#lanes.end(data.channel);
      const done: WorkletMessage = { type: 'done', id: data.id };
      this.port.postMessage(done);
    };
  }

  process(inputs: Float32Array[][]): boolean {
    for (const channel of ['me', 'others'] as const)
      this.#lanes.push(channel, inputs[INPUT[channel]] ?? [], currentFrame);
    return true;
  }
}

registerProcessor('anotacai-capture', CaptureProcessor);

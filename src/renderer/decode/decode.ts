import { DECODE_PIECE, type DecodeInput, type DecodeMessage } from '../../core/recording/decodeProtocol.ts';
import { toMono16 } from '../../core/recording/importAudio.ts';

// The hidden decode window of an import: Chromium decodes the file's bytes, which the main process read and sent,
// resampled to 16 kHz by an OfflineAudioContext of that rate; the channels are mixed to one and go back as 16-bit
// pieces. It plays nothing, asks for nothing, and has no Node and no network.

type Bridge = { send(message: DecodeMessage): void; on(listener: (input: DecodeInput) => void): void };
declare global {
  interface Window {
    decode: Bridge;
  }
}

const bridge = window.decode;

bridge.on(async ({ id, bytes }) => {
  let pcm: Int16Array;
  try {
    const context = new OfflineAudioContext(1, 1, 16_000);
    const data = bytes instanceof ArrayBuffer ? bytes : bytes.slice().buffer;
    const buffer = await context.decodeAudioData(data as ArrayBuffer);
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
    pcm = toMono16(channels);
  } catch {
    bridge.send({ type: 'failed', id });
    return;
  }
  bridge.send({ type: 'length', id, samples: pcm.length });
  for (let at = 0; at < pcm.length; at += DECODE_PIECE)
    bridge.send({ type: 'pcm', id, pcm: pcm.slice(at, at + DECODE_PIECE).buffer });
  bridge.send({ type: 'done', id, samples: pcm.length });
});
bridge.send({ type: 'ready' });

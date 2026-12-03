import type { Position } from '../../core/recording/audioSource.ts';
import {
  CaptureHealth,
  HEALTH_CHECK_MS,
  HEALTH_WATCHED,
  type HealthVerdict,
} from '../../core/recording/captureHealth.ts';
import { PageState } from '../../core/recording/capturePage.ts';
import { SYSTEM_AUDIO_REQUEST } from '../../core/recording/capturePermission.ts';
import {
  type CaptureCode,
  type CaptureCommand,
  type CaptureMessage,
  MAX_DEVICES,
  parseCaptureCommand,
} from '../../core/recording/captureProtocol.ts';
import {
  type MicrophoneIo,
  microphoneNames,
  openMicrophone,
  systemChanged,
} from '../../core/recording/microphone.ts';
import type { Channel } from '../../shared/types.ts';
import type { WorkletCommand, WorkletMessage } from './worklet.ts';
import workletUrl from './worklet.ts?worker&url';

// The hidden capture window (G1 route (a)): the microphone through getUserMedia, the system audio through
// getDisplayMedia, which the main process answers with loopback audio and no video. Both go into one AudioContext
// that plays nothing, and its worklet makes 16 kHz mono chunks with their places on the session clock. Every
// command of the main process is answered after what it caused was sent, in the order of captureProtocol.ts.
//
// In the test build each channel is a known tone made here (`?audio=tone`: 440 Hz as me, 1000 Hz as others),
// through the same streams and worklet: loopback would be the real system audio, and Chromium's fake microphone
// gave only silence in this build (measured 2026-11-25, with and without a file to play). Nothing here can reach the network, and the page has no Node.

type Bridge = { send(message: CaptureMessage): void; on(listener: (command: unknown) => void): void };
declare global {
  interface Window {
    capture: Bridge;
  }
}

const bridge = window.capture;
// True only in the test build. The tones are gone from the app that ships.
declare const __E2E__: boolean;
const tone = __E2E__ && new URLSearchParams(location.search).get('audio') === 'tone';
// With the tones, for how many seconds they sound: after that both sides are silent, as when a call is over
// and nobody talks, for the tests of its end. Without it they sound for as long as they are captured.
const tonesFor = tone ? Number(new URLSearchParams(location.search).get('tones') ?? Number.NaN) : Number.NaN;
const TONE_HZ: Record<Channel, number> = { me: 440, others: 1000 };

// chosen: the microphone the owner chose by name, not the system's.
type Stream = {
  stream: MediaStream;
  node: MediaStreamAudioSourceNode;
  tone?: OscillatorNode;
  chosen?: boolean;
};
type Got = { stream: MediaStream; tone?: OscillatorNode; chosen?: boolean | undefined };
const streams: Partial<Record<Channel, Stream>> = {};
const opening: Partial<Record<Channel, number>> = {}; // the newest open of each channel
let context: AudioContext | undefined;
let worklet: AudioWorkletNode | undefined;
const state = new PageState();
// Whether the system audio's stream is dead (captureHealth.ts): rebuilt here once, told again after that.
const health = new CaptureHealth();
let stopped = false;
let nextId = 1;
// The name of the microphone the owner chose, as the last start or reacquire gave it; empty for the system's.
let microphone = '';

// As it is caught: none of what a call app does to a voice, which the transcription does not want.
const MICROPHONE = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
const microphones: MicrophoneIo<MediaStream> = {
  devices: () => navigator.mediaDevices.enumerateDevices(),
  open: (deviceId) =>
    navigator.mediaDevices.getUserMedia({
      audio: deviceId === undefined ? MICROPHONE : { ...MICROPHONE, deviceId: { exact: deviceId } },
      video: false,
    }),
  close(stream) {
    for (const t of stream.getTracks()) t.stop();
  },
  groupOf: (stream) => stream.getAudioTracks()[0]?.getSettings().groupId,
};
const done = new Map<number, () => void>();

function tell(message: CaptureMessage): void {
  bridge.send(message);
}

type Unnumbered<T> = T extends unknown ? Omit<T, 'id'> : never;

function toWorklet(command: Unnumbered<WorkletCommand>): Promise<void> {
  const id = nextId++;
  return new Promise((resolve) => {
    if (!worklet) return resolve();
    done.set(id, resolve);
    worklet.port.postMessage({ ...command, id });
  });
}

async function graph(): Promise<void> {
  // No sink: the context runs on its own clock and plays nothing.
  const options = { latencyHint: 'interactive', sinkId: { type: 'none' } } as AudioContextOptions;
  context = new AudioContext(options);
  await context.audioWorklet.addModule(workletUrl);
  worklet = new AudioWorkletNode(context, 'anotacai-capture', {
    numberOfInputs: 2,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  });
  worklet.connect(context.destination);
  await context.resume();
  worklet.port.onmessage = ({ data }: MessageEvent<WorkletMessage>) => {
    if (data.type === 'pcm') {
      health.frames(data.channel, performance.now());
      tell({ type: 'pcm', channel: data.channel, at: data.at, pcm: data.pcm });
    } else {
      done.get(data.id)?.();
      done.delete(data.id);
    }
  };
}

function codeOf(e: unknown): CaptureCode {
  const name = e instanceof DOMException ? e.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'no-device';
  return 'no-stream';
}

async function media(channel: Channel): Promise<Got> {
  if (tone && context) {
    const oscillator = new OscillatorNode(context, { frequency: TONE_HZ[channel] });
    const out = new MediaStreamAudioDestinationNode(context);
    if (Number.isFinite(tonesFor) && tonesFor > 0) {
      const gain = new GainNode(context, { gain: 1 });
      gain.gain.setValueAtTime(0, context.currentTime + tonesFor);
      oscillator.connect(gain).connect(out);
    } else oscillator.connect(out);
    oscillator.start();
    return { stream: out.stream, tone: oscillator };
  }
  if (channel === 'me') return openMicrophone(microphone, microphones);
  const stream = await systemAudio();
  for (const t of stream.getVideoTracks()) {
    t.stop();
    stream.removeTrack(t);
  }
  return { stream };
}

// The system audio: loopback from the main process, audio alone. Asking for video too makes Electron refuse the
// answer, which has none (measured 2026-11-26: every recording had a silent Others channel).
function systemAudio(): Promise<MediaStream> {
  return navigator.mediaDevices.getDisplayMedia(SYSTEM_AUDIO_REQUEST);
}

function close(channel: Channel): void {
  const s = streams[channel];
  delete streams[channel];
  health.closed(channel);
  if (!s) return;
  s.node.disconnect();
  s.tone?.stop();
  for (const t of s.stream.getTracks()) {
    t.onended = null;
    t.stop();
  }
}

function hold(on: boolean): void {
  for (const s of Object.values(streams)) for (const t of s?.stream.getTracks() ?? []) t.enabled = !on;
}

async function lost(channel: Channel, s: Stream): Promise<void> {
  if (streams[channel] !== s) return;
  close(channel);
  await toWorklet({ type: 'end', channel });
  tell({ type: 'ended', channel });
}

// Opens the channel's stream into the worklet. Fails with a code; a newer open of the channel or a stop wins.
async function open(channel: Channel): Promise<CaptureCode | undefined> {
  const mine = nextId++;
  opening[channel] = mine;
  let got: Got;
  try {
    got = await media(channel);
  } catch (e) {
    return codeOf(e);
  }
  const audio = got.stream.getAudioTracks();
  if (stopped || opening[channel] !== mine || !context || !worklet || audio.length === 0) {
    got.tone?.stop();
    for (const t of got.stream.getTracks()) t.stop();
    return stopped || opening[channel] !== mine ? 'stopped' : 'no-stream';
  }
  const node = new MediaStreamAudioSourceNode(context, { mediaStream: got.stream });
  node.connect(worklet, 0, channel === 'me' ? 0 : 1);
  const s: Stream = {
    stream: got.stream,
    node,
    ...(got.tone && { tone: got.tone }),
    ...(got.chosen && { chosen: true }),
  };
  streams[channel] = s;
  // A name was asked for: the main process hears whether this is that microphone or the system's in its place.
  if (got.chosen !== undefined) tell({ type: 'microphone', chosen: got.chosen });
  // The system audio's end is the health check's: it opens it again once (captureHealth.ts).
  const watched = HEALTH_WATCHED.includes(channel);
  for (const t of audio) {
    t.enabled = !state.paused;
    t.onended = watched ? () => checkHealth() : () => void lost(channel, s);
  }
  if (watched) health.opened(channel, performance.now());
  if (!state.paused) health.release(performance.now());
  return undefined;
}

async function begin(channel: Channel, at: Position): Promise<void> {
  close(channel);
  await toWorklet({ type: 'begin', channel, at });
}

async function run(command: CaptureCommand): Promise<void> {
  switch (command.type) {
    case 'start': {
      if (stopped) return tell({ type: 'answer', id: command.id, ok: false, code: 'stopped' });
      if (!worklet) return tell({ type: 'answer', id: command.id, ok: false, code: 'failed' });
      microphone = command.microphone ?? '';
      // A video's sound alone opens the system audio and never the microphone, in this session at all.
      const wanted = command.channels ?? (['me', 'others'] as const);
      state.started(command.at, wanted);
      health.start();
      await Promise.all(wanted.map((c) => begin(c, command.at)));
      const codes = await Promise.all(wanted.map((c) => open(c)));
      if (stopped) return tell({ type: 'answer', id: command.id, ok: false, code: 'stopped' });
      if (codes.every((code) => code !== undefined)) {
        await Promise.all(wanted.map((channel) => toWorklet({ type: 'end', channel })));
        return tell({ type: 'answer', id: command.id, ok: false, code: codes[0] ?? 'failed' });
      }
      for (const [i, channel] of wanted.entries()) {
        if (!codes[i]) continue;
        await toWorklet({ type: 'end', channel });
        tell({ type: 'ended', channel });
      }
      return tell({ type: 'answer', id: command.id, ok: true });
    }
    case 'pause':
      state.pause();
      health.hold();
      await toWorklet({ type: 'hold' });
      hold(true);
      return tell({ type: 'answer', id: command.id, ok: true });
    case 'resume': {
      const again = state.resume(command.at);
      hold(false);
      health.release(performance.now());
      await toWorklet({ type: 'resume', at: command.at });
      // Closed by a sleep: opened again here, or told ended so that the service reacquires them.
      for (const channel of again) {
        if (stopped) return;
        if (!(await open(channel))) continue;
        await toWorklet({ type: 'end', channel });
        tell({ type: 'ended', channel });
      }
      return;
    }
    case 'sleep':
      // Opens that are under way come to nothing, and every stream is closed until a wake or a resume.
      opening.me = nextId++;
      opening.others = nextId++;
      state.sleep();
      health.hold();
      close('me');
      close('others');
      await Promise.all(state.channels.map((channel) => toWorklet({ type: 'end', channel })));
      return tell({ type: 'answer', id: command.id, ok: true });
    case 'reacquire': {
      if (command.channels) state.know(command.channels);
      microphone = command.microphone ?? '';
      // A channel this session does not open (the microphone, for a video's sound) is never opened here.
      if (!state.channels.includes(command.channel))
        return tell({ type: 'answer', id: command.id, ok: false, code: 'failed' });
      // A run older than what a resume gave since keeps that place; held or not is the page's own state.
      if (state.reacquire(command.channel, command.at) === 'begin') await begin(command.channel, command.at);
      else close(command.channel);
      const failed = stopped ? 'stopped' : await open(command.channel);
      if (failed && opening[command.channel] !== undefined)
        await toWorklet({ type: 'end', channel: command.channel });
      return tell(
        failed
          ? { type: 'answer', id: command.id, ok: false, code: failed }
          : { type: 'answer', id: command.id, ok: true },
      );
    }
    case 'devices':
      return tell({ type: 'devices', id: command.id, names: await names(command.hold === true) });
    case 'stop':
      stopped = true;
      health.hold();
      await toWorklet({ type: 'hold' });
      close('me');
      close('others');
      await context?.close().catch(() => {});
      return tell({ type: 'answer', id: command.id, ok: true });
  }
}

// The names of the microphones, for the settings. Where the page may read them only while it holds a
// microphone, the system's is opened for the moment of the look, when the owner asked for the look (hold).
async function names(hold: boolean): Promise<string[]> {
  try {
    let listed = microphoneNames(await microphones.devices());
    if (listed.length === 0 && hold && !tone && !streams.me) {
      const held = await microphones.open();
      try {
        listed = microphoneNames(await microphones.devices());
      } finally {
        microphones.close(held);
      }
    }
    return listed.slice(0, MAX_DEVICES);
  } catch {
    return [];
  }
}

// A default microphone that is another one now: the stream ends here and the service asks for the new one.
// The microphone the owner chose is not the system's choice: it stays until it is gone itself.
navigator.mediaDevices.addEventListener('devicechange', async () => {
  const s = streams.me;
  const track = s?.stream.getAudioTracks()[0];
  if (!s || !track) return;
  const open = { chosen: s.chosen === true, group: track.getSettings().groupId };
  if (systemChanged(open, await navigator.mediaDevices.enumerateDevices())) await lost('me', s);
});

// The health check, once a second and at a track's end. What it finds waits behind the opens, as they do.
function checkHealth(): void {
  const ended = (c: Channel) =>
    streams[c]?.stream.getAudioTracks().some((t) => t.readyState === 'ended') ?? false;
  for (const verdict of health.check(performance.now(), ended)) {
    const s = streams[verdict.channel];
    opens = opens.then(() => mend(verdict, s)).catch(() => {});
  }
}
setInterval(checkHealth, HEALTH_CHECK_MS);

// The first fault of a recording: closed and opened again here, at the place its frames give. A later one, or a
// first one that cannot be opened again, is an ended stream as before: the service's own reacquires decide, and
// the side is lost only when they run out (captureHealth.ts).
async function mend({ channel, fault, step }: HealthVerdict, dead: Stream | undefined): Promise<void> {
  if (stopped || !dead || streams[channel] !== dead) return; // closed or replaced since
  if (step === 'report') {
    tell({ type: 'health', channel, fault, step: 'again' });
    return lost(channel, dead);
  }
  close(channel);
  const failed = await open(channel);
  if (!failed) return tell({ type: 'health', channel, fault, step: 'rebuilt' });
  if (failed === 'stopped') return;
  await toWorklet({ type: 'end', channel });
  tell({ type: 'health', channel, fault, step: 'failed' });
  tell({ type: 'ended', channel });
}

// Opening streams runs one after the other, as asked. Pause, resume and stop do not wait behind an open, which
// may wait for a permission question: a stop cancels it, and a pause holds what it opens.
let opens = Promise.resolve();
let controls = Promise.resolve();
bridge.on((raw) => {
  const command = parseCaptureCommand(raw);
  if (!command) return;
  if (command.type === 'start' || command.type === 'reacquire')
    opens = opens.then(() => run(command)).catch(() => {});
  else controls = controls.then(() => run(command)).catch(() => {});
});

// The test build counts the tracks that are open, to see that a sleep closes them.
if (__E2E__) {
  const open = () =>
    Object.values(streams).reduce(
      (n, s) => n + (s?.stream.getTracks().filter((t) => t.readyState === 'live').length ?? 0),
      0,
    );
  // The microphone as the page opens it for a name (the test build's channels are tones, which never ask for
  // one): which it got, and that it was live. It is closed again at once.
  const microphoneOf = async (name: string) => {
    const got = await openMicrophone(name, microphones);
    const tracks = got.stream.getAudioTracks();
    const seen = {
      chosen: got.chosen ?? null,
      label: tracks[0]?.label ?? '',
      live: tracks.filter((t) => t.readyState === 'live').length,
    };
    microphones.close(got.stream);
    return { ...seen, after: tracks.map((t) => t.readyState) };
  };
  // systemAudio as the page calls it, for the test that runs it through Electron's real permission step.
  // Ends the channel's track as a device that goes away would, without an ended event (stop() fires none), so
  // that only the health check can find it.
  const endTrack = (channel: Channel) => {
    for (const t of streams[channel]?.stream.getAudioTracks() ?? []) t.stop();
  };
  Object.assign(window, {
    anotacaiEndTrack: endTrack,
    anotacaiOpenTracks: open,
    anotacaiSystemAudio: systemAudio,
    anotacaiMicrophone: microphoneOf,
  });
}

graph()
  .catch(() => {
    worklet = undefined;
  })
  .finally(() => tell({ type: 'ready' }));

import type { Channel } from '../../shared/types.ts';
import type { Position } from './audioSource.ts';
import type { HealthFault } from './captureHealth.ts';
import { MICROPHONE_NAME_MAX } from './microphone.ts';

// What the main process and the hidden capture window say to each other (windowSource.ts on one side,
// src/renderer/capture on the other). Commands go to the window; messages come back in the order they were made,
// so the chunks of a stream come before the answer that closes it and before its 'ended'.
//
// The window is code of the app, but what it sends is checked all the same: a message of the wrong shape is
// dropped, never half used.

export type CaptureCommand =
  /** channels: only these are opened (a video's sound alone); both when absent.
   * microphone: the name of the one the owner chose (microphone.ts); the system's when absent. */
  | { type: 'start'; id: number; at: Position; channels?: Channel[]; microphone?: string }
  | { type: 'pause'; id: number }
  | { type: 'resume'; at: Position }
  /** channels: the session's, so that a window a crash made new, which never had a start, knows them. */
  | {
      type: 'reacquire';
      id: number;
      channel: Channel;
      at: Position;
      held: boolean;
      channels?: Channel[];
      microphone?: string;
    }
  | { type: 'stop'; id: number }
  // Closes both streams and keeps the window; a reacquire or a resume opens them again.
  | { type: 'sleep'; id: number }
  // The names of the microphones, for the settings. Answered by a 'devices' message, never by an 'answer'.
  // hold: where names show only while a microphone is held, the system's may be opened for the moment of the
  // look. Only for a look the owner asked for: opening the settings never turns the microphone on.
  | { type: 'devices'; id: number; hold?: true };

// Why the window could not do what it was asked, as a code.
export const CAPTURE_CODES = ['no-device', 'denied', 'no-stream', 'stopped', 'failed'] as const;
export type CaptureCode = (typeof CAPTURE_CODES)[number];

/** What a capture call of the window source rejects with: `capture <why>`, and the why as data. */
export class CaptureFailed extends Error {
  readonly why: string;
  constructor(why: string) {
    super(`capture ${why}`);
    this.why = why;
  }
}

/** The window's own code of a failure, when it gave one (not a window that went away or a replaced call). */
export function captureCodeOf(e: unknown): CaptureCode | undefined {
  if (!(e instanceof CaptureFailed)) return undefined;
  return CAPTURE_CODES.find((code) => code === e.why);
}

export type CaptureMessage =
  | { type: 'ready' }
  | { type: 'pcm'; channel: Channel; at: Position; pcm: Int16Array }
  | { type: 'ended'; channel: Channel }
  | { type: 'answer'; id: number; ok: true }
  | { type: 'answer'; id: number; ok: false; code: CaptureCode }
  /** After the microphone opened with a name asked for: whether it is that one, or the system's in its place. */
  | { type: 'microphone'; chosen: boolean }
  /** Names only: the ids of the devices never leave the window. */
  | { type: 'devices'; id: number; names: string[] }
  /** The window found the channel's stream dead (captureHealth.ts) and did this: opened it again ('rebuilt'),
   * could not ('failed'), or, since it was rebuilt once already, left it to the service ('again'). An 'ended'
   * follows the last two, so that the service reacquires as for any stream that ends. */
  | { type: 'health'; channel: Channel; fault: HealthFault; step: HealthStepDone };

export const HEALTH_STEPS = ['rebuilt', 'failed', 'again'] as const;
export type HealthStepDone = (typeof HEALTH_STEPS)[number];
const HEALTH_FAULTS: readonly HealthFault[] = ['ended', 'no-frames'];

export const CAPTURE_CHANNEL = 'capture:message';
export const CAPTURE_COMMAND = 'capture:command';
export const MAX_CHUNK = 16_000; // a second
export const MAX_DEVICES = 64; // names in one answer

const isName = (v: unknown): v is string =>
  typeof v === 'string' && v !== '' && v.length <= MICROPHONE_NAME_MAX;

const isChannel = (v: unknown): v is Channel => v === 'me' || v === 'others';
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

function position(v: unknown): Position | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const { run, offset } = v as Record<string, unknown>;
  return isCount(run) && isCount(offset) ? { run, offset } : undefined;
}

/** The message, or undefined when it is not one. The samples are the ones that came, not a copy. */
export function parseCaptureMessage(raw: unknown): CaptureMessage | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const m = raw as Record<string, unknown>;
  switch (m.type) {
    case 'ready':
      return { type: 'ready' };
    case 'pcm': {
      const at = position(m.at);
      const { pcm, channel } = m;
      if (!at || !isChannel(channel) || !(pcm instanceof Int16Array)) return undefined;
      if (pcm.length === 0 || pcm.length > MAX_CHUNK) return undefined;
      return { type: 'pcm', channel, at, pcm };
    }
    case 'ended':
      return isChannel(m.channel) ? { type: 'ended', channel: m.channel } : undefined;
    case 'answer': {
      if (!isCount(m.id)) return undefined;
      if (m.ok === true) return { type: 'answer', id: m.id, ok: true };
      const code = CAPTURE_CODES.find((c) => c === m.code);
      return m.ok === false && code ? { type: 'answer', id: m.id, ok: false, code } : undefined;
    }
    case 'microphone':
      return typeof m.chosen === 'boolean' ? { type: 'microphone', chosen: m.chosen } : undefined;
    case 'devices': {
      const { names } = m;
      if (!isCount(m.id) || !Array.isArray(names) || names.length > MAX_DEVICES) return undefined;
      return names.every(isName) ? { type: 'devices', id: m.id, names: [...names] } : undefined;
    }
    case 'health': {
      const fault = HEALTH_FAULTS.find((f) => f === m.fault);
      const step = HEALTH_STEPS.find((x) => x === m.step);
      if (!isChannel(m.channel) || !fault || !step) return undefined;
      return { type: 'health', channel: m.channel, fault, step };
    }
    default:
      return undefined;
  }
}

/** One or both channels, each once; undefined otherwise. */
function channelsOf(v: unknown): Channel[] | undefined {
  if (!Array.isArray(v) || v.length === 0 || v.length > 2) return undefined;
  if (!v.every(isChannel) || new Set(v).size !== v.length) return undefined;
  return [...v];
}

/** The chosen microphone of a command: none, its name, or false when what stands there is not a name. */
function microphoneOf(v: unknown): { microphone?: string } | false {
  if (v === undefined) return {};
  return isName(v) ? { microphone: v } : false;
}

/** The command, or undefined when it is not one. The window checks what it is told too. */
export function parseCaptureCommand(raw: unknown): CaptureCommand | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const m = raw as Record<string, unknown>;
  const { id } = m;
  switch (m.type) {
    case 'start': {
      const at = position(m.at);
      if (!at || !isCount(id)) return undefined;
      const microphone = microphoneOf(m.microphone);
      if (microphone === false) return undefined;
      if (m.channels === undefined) return { type: 'start', id, at, ...microphone };
      const channels = channelsOf(m.channels);
      return channels ? { type: 'start', id, at, channels, ...microphone } : undefined;
    }
    case 'devices':
      if (!isCount(id) || (m.hold !== undefined && m.hold !== true)) return undefined;
      return m.hold ? { type: 'devices', id, hold: true } : { type: 'devices', id };
    case 'pause':
    case 'stop':
    case 'sleep':
      return isCount(id) ? { type: m.type, id } : undefined;
    case 'resume': {
      const at = position(m.at);
      return at ? { type: 'resume', at } : undefined;
    }
    case 'reacquire': {
      const at = position(m.at);
      const { channel, held } = m;
      if (!at || !isCount(id) || !isChannel(channel) || typeof held !== 'boolean') return undefined;
      const microphone = microphoneOf(m.microphone);
      if (microphone === false) return undefined;
      if (m.channels === undefined) return { type: 'reacquire', id, channel, at, held, ...microphone };
      const channels = channelsOf(m.channels);
      if (!channels?.includes(channel)) return undefined;
      return { type: 'reacquire', id, channel, at, held, channels, ...microphone };
    }
    default:
      return undefined;
  }
}

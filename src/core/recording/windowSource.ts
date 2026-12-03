import type { Channel } from '../../shared/types.ts';
import type { AudioSource, Position } from './audioSource.ts';
import type { HealthFault } from './captureHealth.ts';
import {
  type CaptureCommand,
  CaptureFailed,
  type HealthStepDone,
  parseCaptureMessage,
} from './captureProtocol.ts';
import type { Timers } from './captures.ts';

// The AudioSource of the app: a hidden capture window does the capturing (src/renderer/capture), this keeps the
// contract of audioSource.ts over the messages it sends (captureProtocol.ts). One source, one window at a time.
//
// The window says 'ready' when it can be told something; commands wait for that. Its messages come in the order
// they were made, so what it captured before a stop, pause or reacquire comes before the answer. A window that
// goes (a crash, or closed by the system) takes its streams with it: what it had not answered rejects, and each
// channel that was up is 'ended', so that the service reacquires it. A reacquire then opens a new window.
//
// A stop always ends with the window destroyed, also when it does not answer within STOP_ANSWER_MS or says it
// failed: a window that is gone captures nothing, so that is what makes the promise of stop true. That covers a
// stop the service makes when the machine goes to sleep.

export type CapturePort = {
  /** Makes the window. listen gets what it sends, gone that it is not there any more. May throw. */
  open(listen: (raw: unknown) => void, gone: () => void): void;
  send(command: CaptureCommand): void;
  /** Destroys the window. Nothing more comes from it. */
  close(): void;
};

export const STOP_ANSWER_MS = 3000;

/** sleep: before the machine sleeps, both streams are closed, so that nothing stays open through it (dark wakes
 * included). What was captured before still comes. No channel is told ended: the service reacquires both at a
 * real wake, or a resume opens them again. A window that does not answer within STOP_ANSWER_MS is destroyed. */
export type WindowSource = AudioSource & { sleep(): Promise<void> };

type Waiter = { resolve(): void; reject(e: Error): void };
type Window = { ready: boolean; gone: boolean; queue: CaptureCommand[] };

const failed = (why: string) => new CaptureFailed(why);

type Kind = 'start' | 'reacquire' | 'pause' | 'stop' | 'sleep';

/** The microphone the owner chose. name: as the settings have it when a stream is opened, empty for the
 * system's. opened: the window opened the microphone with a name asked for, and it is that one or it is not. */
export type ChosenMicrophone = { name(): string; opened?(chosen: boolean): void };

/** lit: a stream of the window may be open, from the first one that opened until the window is gone. For the
 * indicator, which must not go out while anything could still capture. */
export function createWindowSource(
  port: CapturePort,
  timers: Timers,
  lit: (on: boolean) => void = () => {},
  microphone?: ChosenMicrophone,
): WindowSource {
  const named = (): { microphone?: string } => {
    const name = microphone?.name() ?? '';
    return name === '' ? {} : { microphone: name };
  };
  let win: Window | undefined;
  let shown = false;
  const light = (on: boolean) => {
    if (on === shown) return;
    shown = on;
    lit(on);
  };
  let next = 1;
  let paused = false;
  let stopping: Promise<void> | undefined;
  let over = false; // stop resolved: nothing is taken any more
  const up = new Set<Channel>();
  let wanted: readonly Channel[] = ['me', 'others']; // the channels the start opens
  const waiting = new Map<number, Waiter & { kind: Kind; channel?: Channel }>();
  let onPcm: (c: Channel, pcm: Int16Array, at: Position) => void = () => {};
  let onEnded: (c: Channel) => void = () => {};
  let onHealth: (c: Channel, fault: HealthFault, step: HealthStepDone) => void = () => {};

  function open(): Window {
    if (win && !win.gone) return win;
    const w: Window = { ready: false, gone: false, queue: [] };
    win = w;
    port.open(
      (raw) => {
        if (win === w && !w.gone) heard(w, raw);
      },
      () => {
        if (win === w) gone(w);
      },
    );
    return w;
  }

  function send(command: CaptureCommand): void {
    const w = win;
    if (!w || w.gone) return;
    if (w.ready) port.send(command);
    else w.queue.push(command);
  }

  function ask(kind: Kind, make: (id: number) => CaptureCommand, channel?: Channel) {
    const id = next++;
    const answer = new Promise<void>((resolve, reject) => {
      waiting.set(id, { resolve, reject, kind, ...(channel && { channel }) });
    });
    send(make(id));
    return { id, answer };
  }

  function heard(w: Window, raw: unknown): void {
    if (over) return;
    const m = parseCaptureMessage(raw);
    if (!m) return;
    switch (m.type) {
      case 'ready': {
        if (w.ready) return;
        w.ready = true;
        const queued = w.queue.splice(0);
        for (const c of queued) port.send(c);
        return;
      }
      case 'pcm':
        onPcm(m.channel, m.pcm, m.at);
        return;
      case 'ended':
        up.delete(m.channel);
        onEnded(m.channel);
        return;
      case 'health':
        onHealth(m.channel, m.fault, m.step);
        return;
      case 'microphone':
        // From the stop on nothing is told: a dictation of one tap is over before its window says it.
        if (!stopping) microphone?.opened?.(m.chosen);
        return;
      case 'devices':
        return; // the answer to a question a source never asks
      case 'answer': {
        const waiter = waiting.get(m.id);
        if (!waiter) return;
        waiting.delete(m.id);
        if (m.ok) {
          if (waiter.kind === 'start' || waiter.kind === 'reacquire') light(true);
          if (waiter.kind === 'start') for (const c of wanted) up.add(c);
          if (waiter.kind === 'reacquire' && waiter.channel) up.add(waiter.channel);
          waiter.resolve();
        } else if (waiter.kind === 'pause' || waiter.kind === 'stop' || waiter.kind === 'sleep')
          waiter.resolve();
        else waiter.reject(failed(m.code));
        return;
      }
    }
  }

  // Everything it had not answered is over; pauses and stops have their answer, since nothing is captured now.
  function gone(w: Window): void {
    w.gone = true;
    light(false);
    for (const [id, waiter] of [...waiting]) {
      waiting.delete(id);
      if (waiter.kind === 'pause' || waiter.kind === 'stop' || waiter.kind === 'sleep') waiter.resolve();
      else waiter.reject(failed('window gone'));
    }
    const lost = [...up];
    up.clear();
    if (!over && stopping === undefined) for (const c of lost) onEnded(c);
  }

  function rejectOpen(why: string): void {
    for (const [id, waiter] of [...waiting]) {
      if (waiter.kind !== 'start' && waiter.kind !== 'reacquire') continue;
      waiting.delete(id);
      waiter.reject(failed(why));
    }
  }

  function close(): void {
    const w = win;
    if (w) w.gone = true;
    up.clear();
    try {
      port.close();
    } catch {
      // A window that cannot be destroyed is gone already.
    }
    light(false);
  }

  // Waits for the answer, at most STOP_ANSWER_MS. False when it did not come.
  async function answered(answer: Promise<void>): Promise<boolean> {
    let timer: unknown;
    let late = false;
    const timeout = new Promise<void>((resolve) => {
      timer = timers.set(() => {
        late = true;
        resolve();
      }, STOP_ANSWER_MS);
    });
    await Promise.race([answer, timeout]);
    timers.clear(timer);
    return !late;
  }

  async function sleepNow(): Promise<void> {
    const w = win;
    if (stopping || !w || w.gone) return;
    up.clear(); // closed on purpose: nothing to reacquire before the wake
    const { id, answer } = ask('sleep', (id) => ({ type: 'sleep', id }));
    if (await answered(answer)) return;
    waiting.delete(id);
    if (win === w) close();
  }

  async function stopNow(): Promise<void> {
    rejectOpen('stopped');
    const w = win;
    if (w && !w.gone && w.ready) {
      const { id, answer } = ask('stop', (id) => ({ type: 'stop', id }));
      await answered(answer);
      waiting.delete(id);
    }
    over = true;
    close();
  }

  return {
    start(from, channels) {
      if (stopping) return Promise.reject(failed('stopped'));
      try {
        open();
      } catch {
        return Promise.reject(failed('no window'));
      }
      if (channels) wanted = [...channels];
      return ask('start', (id) => ({
        type: 'start',
        id,
        at: from,
        ...(channels && { channels: [...channels] }),
        ...named(),
      })).answer;
    },
    stop() {
      stopping ??= stopNow();
      return stopping;
    },
    sleep: sleepNow,
    pause() {
      paused = true;
      const w = win;
      if (stopping || !w || w.gone) return undefined;
      return ask('pause', (id) => ({ type: 'pause', id })).answer;
    },
    resume(from) {
      paused = false;
      if (!stopping) send({ type: 'resume', at: from });
    },
    reacquire(channel, from) {
      if (stopping) return Promise.reject(failed('stopped'));
      for (const [id, waiter] of [...waiting]) {
        if (waiter.kind !== 'reacquire' || waiter.channel !== channel) continue;
        waiting.delete(id);
        waiter.reject(failed('replaced'));
      }
      up.delete(channel);
      try {
        open();
      } catch {
        return Promise.reject(failed('no window'));
      }
      const held = paused;
      // The session's channels go with it: a window a crash made new never had a start to learn them from.
      const channels = [...wanted];
      return ask(
        'reacquire',
        (id) => ({ type: 'reacquire', id, channel, at: from, held, channels, ...named() }),
        channel,
      ).answer;
    },
    on(ev: 'pcm' | 'ended' | 'health', cb: never) {
      if (ev === 'pcm') onPcm = cb;
      else if (ev === 'health') onHealth = cb;
      else onEnded = cb;
    },
  } as WindowSource;
}

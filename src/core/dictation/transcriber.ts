import type { Timers } from '../recording/captures.ts';
import { LIMITS, parseEvent, RATE, toSeconds, type WorkerRequest } from '../stt/protocol.ts';

// The text of a dictation, from a speech process of its own (the meeting one is never touched): the same worker as
// the meetings', told with its usual messages, under a session id of its own. The audio goes to it while the owner
// speaks, so the phrases before a pause are made then and only the last one is left at the end. The model is
// loaded at the first press (about a second, while the owner speaks) and the process ends after IDLE_MS without a
// dictation, or when told, so that it takes no memory when unused. The audio is only in memory, in this process and
// the worker; the text is never logged.

export const IDLE_MS = 5 * 60_000;
export const ANSWER_MS = 30_000;

export type TranscriberPort = { post(message: WorkerRequest): void; kill(): void };
export type TranscriberDeps = {
  spawn(handlers: { message(m: unknown): void; exit(): void }): TranscriberPort;
  timers: Timers;
  log(code: string): void;
  /** For a dictation that shows its words (begin(true)): the finished phrases as one text, and what the
   * phrase that is being spoken says so far. Told at each phrase and each partial of the worker. */
  said?(heard: { done: string; open: string }): void;
};

type Current = {
  id: string;
  place: number; // samples sent
  live: boolean; // `said` is told of its phrases and partials
  partials: boolean; // the worker is asked for partials: while it listens, not once its end is near
  open?: { start: number; text: string }; // the newest partial of the phrase that is not done
  phrases: { start: number; text: string }[];
  answer?: { resolve(text: string): void; reject(e: Error): void; timer: unknown };
};

export function createTranscriber(deps: TranscriberDeps) {
  let port: TranscriberPort | undefined;
  let current: Current | undefined;
  let idle: unknown;
  let n = 0;

  const fail = (why: string) => {
    const c = current;
    current = undefined;
    if (c?.answer) {
      deps.timers.clear(c.answer.timer);
      c.answer.reject(new Error(`dictation: ${why}`));
    }
  };

  function post(message: WorkerRequest): void {
    try {
      port?.post(message);
    } catch {
      deps.log('dictation-post');
      end();
    }
  }

  function heard(raw: unknown): void {
    const event = parseEvent(raw);
    if (!event || event.type === 'progress' || event.type === 'dropped') return;
    if (event.type === 'error' && event.sessionId === undefined) {
      deps.log(`dictation-${event.message}`);
      fail(event.message);
      return;
    }
    if (!('sessionId' in event) || !current || event.sessionId !== current.id) return;
    if (event.type === 'phrase') {
      current.phrases.push({ start: event.phrase.start, text: event.phrase.text });
      // The phrase is the last word on its partials.
      if (current.open && current.open.start <= event.phrase.start) delete current.open;
      tell(current);
    }
    if (
      event.type === 'partial' &&
      current.partials &&
      !current.phrases.some((p) => p.start >= event.start)
    ) {
      current.open = { start: event.start, text: event.text };
      tell(current);
    }
    if (event.type === 'error') {
      deps.log(`dictation-${event.message}`);
      fail(event.message);
    }
    if (event.type === 'done' && current.answer) {
      const { answer, phrases } = current;
      current = undefined;
      deps.timers.clear(answer.timer);
      answer.resolve(textOf(phrases));
      rest();
    }
  }

  function tell(c: Current): void {
    if (c.live) deps.said?.({ done: textOf(c.phrases), open: c.open?.text.trim() ?? '' });
  }

  function end(): void {
    const p = port;
    port = undefined;
    fail('gone');
    p?.kill();
  }

  function rest(): void {
    if (idle !== undefined) deps.timers.clear(idle);
    idle = deps.timers.set(() => {
      idle = undefined;
      if (!current) end();
    }, IDLE_MS);
  }

  function warm(): void {
    if (idle !== undefined) deps.timers.clear(idle);
    idle = undefined;
    if (port) return;
    try {
      const mine: { port?: TranscriberPort } = {};
      mine.port = deps.spawn({
        message: (m) => mine.port === port && heard(m),
        exit: () => {
          if (mine.port !== port) return;
          port = undefined;
          deps.log('dictation-exit');
          fail('exit');
        },
      });
      port = mine.port;
      post({ type: 'load', model: 'parakeet-v3' });
    } catch {
      deps.log('dictation-spawn');
    }
  }

  return {
    /** Starts the process and the model when they are not there; called at the press. */
    warm,
    /** A dictation begins: what was not finished is dropped. live: its words are told while they are spoken. */
    begin(live = false): void {
      warm();
      if (current) drop();
      current = { id: `dictation-${++n}`, place: 0, live, partials: live, phrases: [] };
    },
    /** Audio of the microphone, 16 kHz mono, in order. */
    audio(pcm: Int16Array): void {
      const c = current;
      if (!c || c.answer || !port) return;
      for (let at = 0; at < pcm.length; at += LIMITS.audioSamples) {
        const piece = pcm.slice(at, at + LIMITS.audioSamples);
        const audio = {
          type: 'audio',
          sessionId: c.id,
          channel: 'me',
          pcm: piece,
          offsetSec: toSeconds(c.place),
        } as const;
        post(c.partials ? { ...audio, partials: true } : audio);
        c.place += piece.length;
      }
    },
    /** The key was let go: the audio that still comes asks for no partial, so nothing stands before the end. */
    closing(): void {
      if (!current) return;
      current.partials = false;
      delete current.open;
    },
    /** The text of what was said; empty when nothing was. Rejects when the process fails or does not answer. */
    finish(): Promise<string> {
      const c = current;
      if (!c || !port) return Promise.reject(new Error('dictation: nothing to finish'));
      if (c.answer) return Promise.reject(new Error('dictation: finished twice'));
      return new Promise<string>((resolve, reject) => {
        const timer = deps.timers.set(() => {
          deps.log('dictation-timeout');
          end();
        }, ANSWER_MS);
        c.answer = { resolve, reject, timer };
        post({ type: 'flush', sessionId: c.id });
      });
    },
    /** Escape, or a recording that starts: nothing is made of it. */
    drop,
    /** A recording starts, or the app quits: the model's memory goes back now. */
    close: end,
    /** For tests and the menu: whether the process is up. */
    running: () => port !== undefined,
  };

  function drop(): void {
    const c = current;
    if (!c) return;
    if (c.place > 0) post({ type: 'drop', sessionId: c.id });
    fail('dropped');
    rest();
  }
}

/** The phrases in the order they were said, as one text. */
function textOf(phrases: readonly { start: number; text: string }[]): string {
  return phrases
    .toSorted((a, b) => a.start - b.start)
    .map((p) => p.text.trim())
    .filter((t) => t !== '')
    .join(' ');
}

/** The shortest dictation that is worth a text: a tap with nothing said makes none. */
export const MIN_SAMPLES = Math.round(0.3 * RATE);

import type { AudioSource } from './audioSource.ts';

// Which captures may be running, so that there is never more than one and nobody takes one for stopped too
// early. A capture may be running from before its source is started until a stop has succeeded, and a stop
// counts only when the source is not still starting. A stop that fails or does not answer is made again for as
// long as it takes. When the start has not answered 5 s after a good stop, the source's promise that nothing
// will come of it is believed; if something does, it is stopped again at once.

export type Timers = { set(action: () => void, ms: number): unknown; clear(timer: unknown): void };
export type Capture = {
  readonly source: AudioSource;
  readonly sessionId: string;
  starting: boolean; // start has not answered
  stopping: boolean;
  stopped: boolean; // the newest stop that counts succeeded
  tries: number; // of stop
  since: number; // the first try that counts
  onStopped?: () => void; // when a stop succeeded for the first time
  stuck?: unknown; // timer until the owner is told, once each time it does not stop
};

const ANSWER_MS = 5000;
const AGAIN_MS = 1000;
const STUCK_MS = 10_000;

export class Captures {
  readonly #timers: Timers;
  readonly #changed: () => void;
  readonly #stuck: (c: Capture) => void;
  readonly #running = new Set<Capture>();
  readonly #waiting: { go: (free: boolean) => void; timer: unknown }[] = [];

  constructor(timers: Timers, changed: () => void, stuck: (c: Capture) => void) {
    this.#timers = timers;
    this.#changed = changed;
    this.#stuck = stuck;
  }

  mayRun(): boolean {
    return this.#running.size > 0;
  }

  // To be called before the source is started, with the indicator on.
  begin(source: AudioSource, sessionId: string): Capture {
    const c = {
      source,
      sessionId,
      starting: true,
      stopping: false,
      stopped: false,
      tries: 0,
      since: 1,
    };
    this.#running.add(c);
    return c;
  }

  // The source's start answered.
  started(c: Capture, ok: boolean): void {
    c.starting = false;
    if (!c.stopping) return;
    if (ok) this.cameUp(c);
    else if (c.stopped) this.#over(c);
  }

  // onStopped: the source said that it stopped, so that all it captured was delivered.
  release(c: Capture, onStopped: () => void): void {
    if (c.stopping) return;
    c.stopping = true;
    c.onStopped = onStopped;
    this.#stop(c);
  }

  // Something of a capture that was told to stop is running.
  cameUp(c: Capture): void {
    c.stopped = false;
    c.since = c.tries + 1;
    this.#running.add(c);
    this.#changed();
    this.#stop(c);
  }

  // Calls back once, with true as soon as nothing may be running, or with false after ms.
  whenFree(ms: number, go: (free: boolean) => void): void {
    if (!this.mayRun()) {
      go(true);
      return;
    }
    const entry = {
      go,
      timer: this.#timers.set(() => {
        this.#waiting.splice(this.#waiting.indexOf(entry), 1);
        go(false);
      }, ms),
    };
    this.#waiting.push(entry);
  }

  #stop(c: Capture): void {
    const n = ++c.tries;
    c.stuck ??= this.#timers.set(() => this.#stuck(c), STUCK_MS);
    const again = () => {
      if (c.tries === n && !c.stopped) this.#stop(c);
    };
    let timer = this.#timers.set(again, ANSWER_MS);
    settle(
      () => c.source.stop(),
      () => {
        this.#timers.clear(timer);
        if (n < c.since || c.stopped) return;
        c.stopped = true;
        c.onStopped?.();
        c.onStopped = undefined;
        if (!c.starting) return this.#over(c);
        this.#timers.set(() => {
          if (c.stopped) this.#over(c);
        }, ANSWER_MS);
      },
      () => {
        this.#timers.clear(timer);
        timer = this.#timers.set(again, AGAIN_MS);
      },
    );
  }

  #over(c: Capture): void {
    if (!this.#running.delete(c)) return;
    this.#timers.clear(c.stuck);
    c.stuck = undefined;
    const waiting = this.mayRun() ? [] : this.#waiting.splice(0);
    for (const w of waiting) {
      this.#timers.clear(w.timer);
      w.go(true);
    }
    this.#changed();
  }
}

// Calls and reports, whether the call throws, rejects or works.
export function settle<T>(
  call: () => Promise<T>,
  ok: (value: T) => void,
  failed: (e: unknown) => void,
): void {
  let answer: Promise<T>;
  try {
    answer = call();
  } catch (e) {
    failed(e);
    return;
  }
  Promise.resolve(answer).then(ok, failed);
}

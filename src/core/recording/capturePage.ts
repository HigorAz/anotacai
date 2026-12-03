import type { Channel } from '../../shared/types.ts';
import type { Position } from './audioSource.ts';

// What the capture page remembers between commands. Pause, resume and sleep do not wait behind an open, so a
// reacquire may run after a resume it was asked before: its run is then older, and the place the resume gave
// stays ('keep'). Whether streams are held is the page's own state, never what a reacquire carried. After a
// sleep the streams are closed; a resume opens again what no reacquire has opened since.

export class PageState {
  #newest = -1;
  #paused = false;
  readonly #slept = new Set<Channel>();
  #channels: readonly Channel[] = ['me', 'others'];

  get paused(): boolean {
    return this.#paused;
  }

  /** channels: the ones this session opens; the others are never opened, also after a sleep. */
  started(at: Position, channels: readonly Channel[] = ['me', 'others']): void {
    this.#newest = Math.max(this.#newest, at.run);
    this.#channels = [...channels];
  }

  get channels(): readonly Channel[] {
    return this.#channels;
  }

  /** The session's channels, as a reacquire tells them: a page a crash made new had no start. */
  know(channels: readonly Channel[]): void {
    this.#channels = [...channels];
    for (const c of [...this.#slept]) if (!channels.includes(c)) this.#slept.delete(c);
  }

  pause(): void {
    this.#paused = true;
  }

  /** The channels to open again. */
  resume(at: Position): Channel[] {
    this.#paused = false;
    this.#newest = Math.max(this.#newest, at.run);
    // Never a channel the session does not capture (the microphone, for a video's sound).
    const again = [...this.#slept].filter((c) => this.#channels.includes(c));
    this.#slept.clear();
    return again;
  }

  sleep(): void {
    for (const c of this.#channels) this.#slept.add(c);
  }

  reacquire(channel: Channel, at: Position): 'begin' | 'keep' {
    this.#slept.delete(channel);
    if (at.run < this.#newest) return 'keep';
    this.#newest = at.run;
    return 'begin';
  }
}

/** Starts a timer and returns what cancels it. */
export type SetTimer = (fn: () => void, ms: number) => () => void;

/** The work did not end in its time. */
export class Late extends Error {
  override name = 'Late';
}

/** Timers that can all be ended at once. */
export class Timers {
  readonly #set: SetTimer;
  readonly #running = new Set<() => void>();
  #closed = false;

  constructor(set: SetTimer) {
    this.#set = set;
  }

  /** Returns what cancels it. */
  after(ms: number, fn: () => void): () => void {
    if (this.#closed) return () => {};
    const cancel = this.#set(() => {
      this.#running.delete(cancel);
      fn();
    }, ms);
    this.#running.add(cancel);
    return () => {
      this.#running.delete(cancel);
      cancel();
    };
  }

  /** What the work gives, or a rejection with `Late`. The work itself goes on. */
  async within<T>(ms: number, work: Promise<T>): Promise<T> {
    let cancel = () => {};
    const late = new Promise<never>((_, reject) => {
      cancel = this.after(ms, () => reject(new Late()));
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      cancel();
    }
  }

  close(): void {
    this.#closed = true;
    for (const cancel of [...this.#running]) cancel();
    this.#running.clear();
  }
}

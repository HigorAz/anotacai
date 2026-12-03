// What a feed may cost. Feeds come from strangers, so every loop whose size one controls asks a `Work`
// whether there is time left, and nothing here grows with the square of a feed.

/** A failure described without the address of the feed, which is a secret, and without its content. */
export class FeedError extends Error {}

/** Pieces an answer may come in. */
export const MAX_PIECES = 100_000;
/** Components inside each other; a calendar has three. */
export const MAX_DEPTH = 20;
/** Properties of a whole feed. */
export const MAX_PROPERTIES = 600_000;
/** Properties of one event, with what is nested in it. One with more is not read, and the rest does not count. */
export const MAX_OWN_PROPERTIES = 100_000;
/** Parameters of one property. The rest are left out. */
export const MAX_PARAMETERS = 20;
/** Characters of one property. A longer one is cut, and one that must be whole makes its event bad. */
export const MAX_PROPERTY = 1_000_000;
/** Characters of a UID, since it is part of the id of each occurrence. */
export const MAX_UID = 2000;
/** Names of zones that a feed defines; later ones are ignored. */
export const MAX_ZONES = 50;
/** Dates in one zone definition, not counting those more than a year outside the window. */
export const MAX_ZONE_DATES = 400;
/** Blocks of rules of all zones that are looked up by their rules. */
export const MAX_BLOCKS = 1000;
/** Blocks of rules in the zones that events define, all together. */
export const MAX_INNER_BLOCKS = 20;
/** EXDATE and RDATE values of a feed. Those that bring the most are skipped and counted when there are more. */
export const MAX_DATES = 5000;
/** Guests of one event. With more, the list is not known. */
export const MAX_GUESTS = 500;
/** Code points of the texts of an event that are kept. */
export const MAX_TITLE = 500;
export const MAX_LOCATION = 1000;
export const MAX_BODY = 20_000;
export const MAX_NAME = 200; // also an address, and the name of a zone
/** Characters of a join link as it is kept, which is encoded. A longer one is left out. */
export const MAX_URL = 10_000;
/** Bytes of what is read of a feed. */
export const MAX_ANSWER = 8_000_000;
/** Occurrences of a feed in a window. */
export const MAX_OCCURRENCES = 5000;
/** Occurrences of one event that count before those of others. The rest only fill what is left. */
export const MAX_OF_ONE = 1000;
/** Occurrences one rule may give while it is expanded. */
export const MAX_EXPANDED = 20_000;
/** Times a rule with COUNT may have to be walked through, from its start to the window. */
export const MAX_WALKED = 60_000;
/** Milliseconds a feed may cost. A reader in a worker also stops what does not come to ask. */
export const MAX_MS = 2000;
/** The parts of that after which no more text is read, no more events, and no more dates of them. */
export const TEXT_PART = 0.45;
export const EVENTS_PART = 0.55;
export const DATES_PART = 0.7;
/** Milliseconds one component may cost, such as an event with its overrides. Also all zones in events together. */
export const COMPONENT_MS = 300;
/** Milliseconds all zones of the calendar itself may cost. */
export const ZONES_MS = 600;
/** Milliseconds after which the rest of the app gets a turn. */
const SLICE_MS = 30;
/** Cheap steps between two looks at the clock. */
const STEPS = 64;

/** The feed had its time. */
export class OutOfTime extends FeedError {
  constructor() {
    super('took too long to read');
  }
}

/** A component had its time. The others go on. */
export class TooDear extends Error {}

/** What a component may cost, and has cost. */
export class Share {
  readonly limit: number;
  spent = 0;

  constructor(limit = COMPONENT_MS) {
    this.limit = limit;
  }

  get isOver(): boolean {
    return this.spent > this.limit;
  }
}

/** Counts the time spent on a feed, without the time others had in between, and that spent on a component. */
export class Work {
  readonly #clock: () => number;
  readonly #most: number;
  readonly #signal: AbortSignal | undefined;
  #limit: number;
  #since: number;
  #spent = 0;
  #steps = 0;
  #share: Share | undefined;
  #shareSince: number;

  constructor(clock: () => number, most = MAX_MS, signal?: AbortSignal) {
    this.#clock = clock;
    this.#most = most;
    this.#limit = most;
    this.#signal = signal;
    this.#since = clock();
    this.#shareSince = this.#since;
  }

  /** From now on the feed may cost this part of its time, with what it has cost. */
  until(part: number): void {
    this.#limit = this.#most * part;
  }

  /** From now on this share pays, or none. Gives the one that paid before. */
  pay(share: Share | undefined): Share | undefined {
    const before = this.#share;
    if (before === share) return before;
    const now = this.#clock();
    if (before) before.spent += now - this.#shareSince;
    this.#share = share;
    this.#shareSince = now;
    return before;
  }

  /** Does something that another share pays. */
  paidBy<T>(share: Share, task: () => T): T {
    const before = this.pay(share);
    try {
      return task();
    } finally {
      this.pay(before);
    }
  }

  /** Whether it is time for `turn`. Throws when the feed or the component had its time. `steps` says how dear a step is. */
  due(steps = STEPS): boolean {
    this.#steps += steps;
    if (this.#steps < STEPS) return false;
    this.#steps = 0;
    if (this.#signal?.aborted) throw new FeedError('was stopped');
    const now = this.#clock();
    const slice = now - this.#since;
    if (this.#spent + slice > this.#limit) throw new OutOfTime();
    if (this.#share && this.#share.spent + now - this.#shareSince > this.#share.limit) {
      this.#share.spent += now - this.#shareSince;
      this.#shareSince = now;
      throw new TooDear();
    }
    return slice > SLICE_MS;
  }

  async turn(): Promise<void> {
    const before = this.#clock();
    this.#spent += before - this.#since;
    if (this.#share) this.#share.spent += before - this.#shareSince;
    await new Promise((resolve) => setImmediate(resolve));
    this.#since = this.#clock();
    this.#shareSince = this.#since;
  }
}

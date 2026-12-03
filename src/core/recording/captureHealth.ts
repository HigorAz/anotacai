import type { Channel } from '../../shared/types.ts';

// Whether a stream of the capture page is dead (plan item 11). The page asks this once a second while it
// records, and does what the answer says: open the stream again the first time, only tell the second time.
//
// Dead, and only that, which the page can know for certain:
// - 'ended': the track's readyState is 'ended' (or its ended event came). Nothing more can come from it.
// - 'no-frames': the stream has given no frame at all for NO_FRAMES_MS while the page records, is not held
//   and runs on time. A stream that runs gives frames whatever is played, silence included.
// Silent is not dead: a stream that gives frames of exactly zero is left alone. Loopback gives digital zero
// whenever nothing plays on the computer (a muted call, a call where nobody speaks yet), and nothing here can
// tell that from a stream that gives zeros for some fault. Those seconds are counted (levelCounts.ts) and the
// notice "No sound from the computer yet" speaks of them; this never acts on them.
//
// A pause or a sleep holds the watch: no time counts until release, and then every window starts again. So does
// a check that comes late (the page did not run: a sleep that was not announced, a blocked renderer), since
// frames that did not come while nothing ran say nothing.
//
// Once a channel had a fault it is not watched until it is opened again, so a fault is told once. The faults
// are counted per recording (start clears them): the first is to be rebuilt by the page, quickly and without
// the service; every later one is reported and handed to the service as an ended stream, whose own capped
// reacquires (session.ts) decide, as for any stream that ends. So a later fault never gets less than before.
//
// Only the ended track is known to work (seen on the test build). 'no-frames' is inferred from how the
// worklet's lanes treat an empty input and may never fire in real use: a live source that stalls most likely
// gives zeros, not an empty input, and zeros are silence here.

/** The sides the page watches: the system audio. The microphone keeps its own ended path. */
export const HEALTH_WATCHED: readonly Channel[] = ['others'];
export const NO_FRAMES_MS = 5000;
export const HEALTH_CHECK_MS = 1000;
/** A check later than this after the one before: the page did not run in between. */
export const LATE_CHECK_MS = 2500;

export type HealthFault = 'ended' | 'no-frames';
export type HealthStep = 'rebuild' | 'report';
export type HealthVerdict = { channel: Channel; fault: HealthFault; step: HealthStep };

type Watched = { lastFrame: number };

export class CaptureHealth {
  readonly #watched = new Map<Channel, Watched>();
  readonly #faults: Record<Channel, number> = { me: 0, others: 0 };
  #held = false;
  #lastCheck: number | undefined;

  /** A new recording: no faults yet, nothing watched. */
  start(): void {
    this.#watched.clear();
    this.#faults.me = 0;
    this.#faults.others = 0;
    this.#held = false;
    this.#lastCheck = undefined;
  }

  /** A stream of the channel was opened now: watched, and its window starts now. */
  opened(channel: Channel, now: number): void {
    this.#watched.set(channel, { lastFrame: now });
  }

  /** The channel's stream was closed on purpose: not watched. */
  closed(channel: Channel): void {
    this.#watched.delete(channel);
  }

  /** Frames of the channel came now (any frames: zeros count as frames). */
  frames(channel: Channel, now: number): void {
    const w = this.#watched.get(channel);
    if (w) w.lastFrame = now;
  }

  /** A pause or a sleep: nothing counts until release. */
  hold(): void {
    this.#held = true;
  }

  /** A resume: the windows start again now. */
  release(now: number): void {
    this.#held = false;
    this.#restart(now);
  }

  get faults(): Readonly<Record<Channel, number>> {
    return this.#faults;
  }

  /** ended: whether the channel's track says it has ended. */
  check(now: number, ended: (channel: Channel) => boolean): HealthVerdict[] {
    const last = this.#lastCheck;
    this.#lastCheck = now;
    if (this.#held) return [];
    if (last !== undefined && now - last > LATE_CHECK_MS) {
      this.#restart(now);
      return [];
    }
    const out: HealthVerdict[] = [];
    for (const [channel, w] of [...this.#watched]) {
      const fault: HealthFault | undefined = ended(channel)
        ? 'ended'
        : now - w.lastFrame >= NO_FRAMES_MS
          ? 'no-frames'
          : undefined;
      if (!fault) continue;
      this.#watched.delete(channel);
      this.#faults[channel]++;
      out.push({ channel, fault, step: this.#faults[channel] === 1 ? 'rebuild' : 'report' });
    }
    return out;
  }

  #restart(now: number): void {
    for (const w of this.#watched.values()) w.lastFrame = now;
  }
}

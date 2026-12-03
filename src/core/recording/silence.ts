import type { Channel } from '../../shared/types.ts';

// Follows how loud each channel is. Levels are RMS values of samples scaled to -1..1, about one per second.
//
// threshold: a level at or above it is audible. The default is the value the capture gate test used for
//   clearly audible. Not measured: where the room noise of a live microphone lies compared with it. If the
//   noise is above it, both channels never count as silent and Me always counts as talking.
// maxGapSec: a longer time between two levels of one channel is a gap (sleep, pause, a lost device). Nobody
//   knows what happened in it, so it ends silence and speech alike. While levels come further apart than
//   this, both checks start again at every level and health() says 'gaps'.
// speechPauseSec: how long someone may pause and still count as talking.
export type SilenceOptions = { threshold?: number; maxGapSec?: number; speechPauseSec?: number };

export const DEFAULT_SILENCE: Required<SilenceOptions> = {
  threshold: 0.0005,
  maxGapSec: 6,
  speechPauseSec: 10,
};

type Heard = {
  at: number; // the newest level
  afterGap: boolean; // it came after a gap
  silentFrom?: number; // the first level of the silence it ends in
  speechFrom?: number; // the latest stretch of speech, pauses included
  speechTo?: number;
};

export class SilenceTracker {
  readonly #options: Required<SilenceOptions>;
  readonly #heard = new Map<Channel, Heard>();
  readonly #audible = new Set<Channel>();

  constructor(options: SilenceOptions = {}) {
    this.#options = { ...DEFAULT_SILENCE, ...options };
  }

  // Levels of one channel should come in time order. A loud level that is repeated or up to maxGapSec late
  // still ends the silence; a quiet one is ignored. So are levels that cannot be used.
  push(channel: Channel, rms: number, atSec: number): void {
    if (!Number.isFinite(rms) || rms < 0 || !Number.isFinite(atSec)) return;
    const { threshold, maxGapSec, speechPauseSec } = this.#options;
    const last = this.#heard.get(channel);
    const continues = last !== undefined && Math.abs(atSec - last.at) <= maxGapSec;
    const loud = rms >= threshold;
    const late = continues && atSec <= last.at;
    if (late && !loud) return;

    const next: Heard = continues
      ? { ...last, at: Math.max(last.at, atSec), afterGap: late && last.afterGap }
      : { at: atSec, afterGap: last !== undefined };
    if (loud) {
      this.#audible.add(channel);
      const pausedFor = next.speechTo === undefined ? Number.POSITIVE_INFINITY : atSec - next.speechTo;
      if (pausedFor > speechPauseSec) next.speechFrom = atSec;
      next.speechTo = Math.max(next.speechTo ?? atSec, atSec);
      next.silentFrom = undefined;
    } else next.silentFrom ??= atSec;
    this.#heard.set(channel, next);
  }

  // Whether the checks can be trusted now. 'no-levels': a channel never reported or stopped before the other.
  // 'gaps': a channel's newest level came after a gap. Both checks are false in the first case, and have just
  // started again in the second.
  health(): 'ok' | 'no-levels' | 'gaps' {
    const pair = this.#pair();
    if (!pair) return 'no-levels';
    return pair.me.afterGap || pair.others.afterGap ? 'gaps' : 'ok';
  }

  // Me has been talking for forSec, normal pauses included, and Others was silent all that time.
  othersSilentWhileMicActive(forSec: number): boolean {
    const pair = this.#pair();
    if (!pair) return false;
    const { me, others } = pair;
    if (others.silentFrom === undefined || me.speechFrom === undefined || me.speechTo === undefined)
      return false;
    if (me.at - me.speechTo > this.#options.speechPauseSec) return false;
    return Math.min(me.speechTo, others.at) - Math.max(me.speechFrom, others.silentFrom) >= forSec;
  }

  // Both channels have reported silence, at the same time, for sec.
  bothSilentFor(sec: number): boolean {
    const pair = this.#pair();
    if (!pair) return false;
    const { me, others } = pair;
    if (me.silentFrom === undefined || others.silentFrom === undefined) return false;
    return Math.min(me.at, others.at) - Math.max(me.silentFrom, others.silentFrom) >= sec;
  }

  // Whether a channel has ever had an audible level. A channel that only ever gave silence may be one that
  // cannot be heard at all (the system's sound refused, or given as zeros): its silence says nothing.
  everAudible(channel: Channel): boolean {
    return this.#audible.has(channel);
  }

  // Whether a channel has been audible since its last quiet level.
  audible(channel: Channel): boolean {
    const heard = this.#heard.get(channel);
    return heard !== undefined && heard.silentFrom === undefined;
  }

  // Both channels, if both are reporting now.
  #pair(): { me: Heard; others: Heard } | undefined {
    const me = this.#heard.get('me');
    const others = this.#heard.get('others');
    if (!me || !others || Math.abs(me.at - others.at) > this.#options.maxGapSec) return undefined;
    return { me, others };
  }
}

import { describe, expect, test } from 'vitest';
import {
  CALL_END_AFTER_MS,
  CALL_END_COUNTDOWN_MS,
  CALL_END_QUIET_SEC,
  createCallEndWatch,
} from '../../../src/core/recording/callEnd.ts';

class Clock {
  now = 1_000_000;
  #timers = new Map<number, { at: number; action: () => void }>();
  #n = 0;
  readonly timers = {
    set: (action: () => void, ms: number) => {
      this.#timers.set(++this.#n, { at: this.now + ms, action });
      return this.#n;
    },
    clear: (t: unknown) => void this.#timers.delete(t as number),
  };
  pending(): number {
    return this.#timers.size;
  }
  move(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      const due = [...this.#timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.#timers.delete(due[0]);
      this.now = due[1].at;
      due[1].action();
    }
    this.now = end;
  }
}

function setup(on = true) {
  const clock = new Clock();
  const said: string[] = [];
  // `showing`: whether the question is on the screen, as the shell would say: from ask to unask, unless a test
  // says that it went some other way.
  const world = { on, showing: false };
  const watch = createCallEndWatch({
    timers: clock.timers,
    now: () => clock.now,
    on: () => world.on,
    ask: (stopInMs) => {
      world.showing = true;
      said.push(`ask ${stopInMs}`);
    },
    unask: () => {
      world.showing = false;
      said.push('unask');
    },
    showing: () => world.showing,
    stop: () => said.push('stop'),
  });
  const recording = (callQuiet: boolean, sessionId = 's1') =>
    watch.status({ state: 'recording', sessionId, callQuiet });
  return { clock, said, world, watch, recording };
}

/** A call that is recorded: another app has the microphone, a recording runs, the other side is heard. */
function inCall(on = true) {
  const s = setup(on);
  s.watch.mic('live');
  s.recording(false);
  s.clock.move(60_000);
  return s;
}

/** The call ends: the app lets go of the microphone and the other side goes silent. */
function ended(s: ReturnType<typeof setup>) {
  s.watch.mic('idle');
  s.recording(true);
}

describe('a recording whose call is over', () => {
  test('15 s after the microphone was let go, with the other side silent: asked, and stopped 30 s later', () => {
    const s = inCall();
    ended(s);
    s.clock.move(CALL_END_AFTER_MS - 100);
    expect(s.said).toEqual([]);
    s.clock.move(100);
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`]);
    expect(s.watch.asking()).toBe(true);
    s.clock.move(CALL_END_COUNTDOWN_MS - 100);
    expect(s.said).toHaveLength(1);
    s.clock.move(100);
    // The question goes when its time is up, and then the recording is stopped.
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`, 'unask', 'stop']);
    expect(s.watch.asking()).toBe(false);
  });

  test('stopped once: nothing more is said while the recording is being finished or after it', () => {
    const s = inCall();
    ended(s);
    s.clock.move(CALL_END_AFTER_MS + CALL_END_COUNTDOWN_MS);
    s.clock.move(600_000);
    s.watch.status({ state: 'stopping', sessionId: 's1', callQuiet: true });
    s.watch.status({ state: 'idle', callQuiet: false });
    s.clock.move(600_000);
    expect(s.said.filter((x) => x === 'stop')).toHaveLength(1);
    expect(s.said.filter((x) => x.startsWith('ask'))).toHaveLength(1);
    expect(s.clock.pending()).toBe(0);
  });

  test('the silence of the other side may come after the microphone was let go: asked once both hold', () => {
    const s = inCall();
    s.watch.mic('idle');
    s.clock.move(40_000);
    expect(s.said).toEqual([]);
    s.recording(true); // quiet for CALL_END_QUIET_SEC by now, as the service says
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`]);
  });

  test('the service is asked for a silence as long as the wait', () => {
    expect(CALL_END_QUIET_SEC * 1000).toBe(CALL_END_AFTER_MS);
  });
});

describe('a call that goes on is not stopped', () => {
  // Some apps let go of the microphone when the owner mutes: the other side is still talking.
  test('muted: the microphone was let go but the other side is heard, for as long as it takes', () => {
    const s = inCall();
    s.watch.mic('idle');
    s.clock.move(30 * 60_000);
    expect(s.said).toEqual([]);
  });

  test('the other side is silent but the app still has the microphone', () => {
    const s = inCall();
    s.recording(true);
    s.clock.move(30 * 60_000);
    expect(s.said).toEqual([]);
  });

  test('during the countdown the app takes the microphone again: the question goes and nothing stops', () => {
    const s = inCall();
    ended(s);
    s.clock.move(CALL_END_AFTER_MS + 10_000);
    s.watch.mic('live');
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`, 'unask']);
    s.clock.move(600_000);
    expect(s.said).toHaveLength(2);
  });

  test('during the countdown the other side is heard again: the same', () => {
    const s = inCall();
    ended(s);
    s.clock.move(CALL_END_AFTER_MS + 29_000);
    s.recording(false);
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`, 'unask']);
    s.clock.move(600_000);
    expect(s.said).toHaveLength(2);
  });

  test('a 2 s blip of the microphone starts the 15 s again', () => {
    const s = inCall();
    ended(s);
    s.clock.move(14_000);
    s.watch.mic('live');
    s.clock.move(2000);
    s.watch.mic('idle');
    s.clock.move(14_900);
    expect(s.said).toEqual([]);
    s.clock.move(100);
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`]);
  });

  // The helper that watches the microphone ended: nobody knows whether the call goes on.
  test('a microphone watch that cannot say is not an idle microphone', () => {
    const s = inCall();
    s.watch.mic('unknown');
    s.recording(true);
    s.clock.move(30 * 60_000);
    expect(s.said).toEqual([]);
  });

  test('the watch stops knowing during the countdown: the question goes and nothing stops', () => {
    const s = inCall();
    ended(s);
    s.clock.move(CALL_END_AFTER_MS + 5000);
    s.watch.mic('unknown');
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`, 'unask']);
    s.clock.move(600_000);
    expect(s.said).toHaveLength(2);
  });

  test('from unknown to idle counts from when it was known to be idle', () => {
    const s = inCall();
    s.watch.mic('unknown');
    s.recording(true);
    s.clock.move(60_000);
    s.watch.mic('idle');
    s.clock.move(CALL_END_AFTER_MS - 1);
    expect(s.said).toEqual([]);
    s.clock.move(1);
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`]);
  });
});

describe('recordings that are not of a call', () => {
  test('made by hand with no app on the microphone (a room, a video): never asked', () => {
    const s = setup();
    s.watch.mic('idle');
    s.recording(true);
    s.clock.move(30 * 60_000);
    expect(s.said).toEqual([]);
  });

  test("a call that ended before the recording started is not this recording's call", () => {
    const s = setup();
    s.watch.mic('live');
    s.clock.move(60_000);
    s.watch.mic('idle');
    s.clock.move(5000);
    s.recording(true);
    s.clock.move(30 * 60_000);
    expect(s.said).toEqual([]);
  });

  test('a call that starts during a recording made by hand makes it one of a call', () => {
    const s = setup();
    s.watch.mic('idle');
    s.recording(true);
    s.clock.move(60_000);
    s.watch.mic('live');
    s.recording(false);
    s.clock.move(60_000);
    ended(s);
    s.clock.move(CALL_END_AFTER_MS);
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`]);
  });

  test('the next recording starts clean: the call of the one before is not its call', () => {
    const s = inCall();
    s.watch.mic('idle');
    s.watch.status({ state: 'idle', callQuiet: false });
    s.recording(true, 's2');
    s.clock.move(30 * 60_000);
    expect(s.said).toEqual([]);
  });
});

describe('Keep recording', () => {
  test('takes the question away and the recording goes on, however long the quiet lasts', () => {
    const s = inCall();
    ended(s);
    s.clock.move(CALL_END_AFTER_MS + 5000);
    s.watch.keep();
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`, 'unask']);
    s.clock.move(60 * 60_000);
    expect(s.said).toHaveLength(2);
    expect(s.clock.pending()).toBe(0);
  });

  test("holds until another app takes the microphone again: the next call's end is asked", () => {
    const s = inCall();
    ended(s);
    s.clock.move(CALL_END_AFTER_MS + 5000);
    s.watch.keep();
    s.watch.mic('live');
    s.recording(false);
    s.clock.move(60_000);
    ended(s);
    s.clock.move(CALL_END_AFTER_MS);
    expect(s.said.filter((x) => x.startsWith('ask'))).toHaveLength(2);
  });

  test('pressed with no question shown, it does nothing: the end of the call is still asked', () => {
    const s = inCall();
    s.watch.keep();
    ended(s);
    s.clock.move(CALL_END_AFTER_MS);
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`]);
  });
});

describe('paused, asleep or being finished', () => {
  // Pressing Resume says that the recording goes on: the wait starts again from there.
  test('a paused recording is not asked; resumed, it is asked 15 s after the resume, not at once', () => {
    const s = inCall();
    s.watch.status({ state: 'paused', sessionId: 's1', callQuiet: true });
    s.watch.mic('idle');
    s.clock.move(10 * 60_000);
    expect(s.said).toEqual([]);
    s.recording(true);
    expect(s.said).toEqual([]);
    s.clock.move(CALL_END_AFTER_MS - 1);
    expect(s.said).toEqual([]);
    s.clock.move(1);
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`]);
  });

  test('paused during the countdown: the question goes, and nothing stops', () => {
    const s = inCall();
    ended(s);
    s.clock.move(CALL_END_AFTER_MS + 5000);
    s.watch.status({ state: 'paused', sessionId: 's1', callQuiet: true });
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`, 'unask']);
    s.clock.move(600_000);
    expect(s.said).toHaveLength(2);
  });

  test('stopped by hand during the countdown: the question goes, and it is not stopped again', () => {
    const s = inCall();
    ended(s);
    s.clock.move(CALL_END_AFTER_MS + 5000);
    s.watch.status({ state: 'stopping', sessionId: 's1', callQuiet: true });
    s.watch.status({ state: 'idle', callQuiet: false });
    s.clock.move(600_000);
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`, 'unask']);
  });
});

describe('sleep', () => {
  // The clock counts the sleep. Before, a lid closed during the countdown and opened an hour later in the same
  // call stopped the recording at the wake, with no question shown.
  test('asleep during the countdown: the question goes, nothing stops at the wake, and the wait starts again', () => {
    const s = inCall();
    ended(s);
    s.clock.move(CALL_END_AFTER_MS + 5000);
    s.watch.sleep();
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`, 'unask']);
    s.clock.move(60 * 60_000);
    expect(s.said).toHaveLength(2);
    s.watch.wake();
    expect(s.said).toHaveLength(2);
    s.clock.move(CALL_END_AFTER_MS - 1);
    expect(s.said).toHaveLength(2);
    s.clock.move(1);
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`, 'unask', `ask ${CALL_END_COUNTDOWN_MS}`]);
  });

  test('asleep before it was asked: not asked while asleep, however long', () => {
    const s = inCall();
    ended(s);
    s.clock.move(5000);
    s.watch.sleep();
    s.clock.move(8 * 60 * 60_000);
    expect(s.said).toEqual([]);
  });

  test('woken while another app has the microphone again: nothing to wait for', () => {
    const s = inCall();
    ended(s);
    s.watch.sleep();
    s.watch.mic('live');
    s.watch.wake();
    s.clock.move(60 * 60_000);
    expect(s.said).toEqual([]);
  });
});

describe('a question that is not on the screen any more', () => {
  // Closed some other way, or another question took its place: it was not left unanswered.
  test('when its time is up nothing is stopped, and the same quiet is not asked again', () => {
    const s = inCall();
    ended(s);
    s.clock.move(CALL_END_AFTER_MS + 5000);
    s.world.showing = false;
    s.clock.move(CALL_END_COUNTDOWN_MS);
    expect(s.said.filter((x) => x === 'stop')).toEqual([]);
    s.clock.move(60 * 60_000);
    expect(s.said.filter((x) => x.startsWith('ask'))).toHaveLength(1);
  });
});

describe('the setting', () => {
  test('off: nothing is asked and nothing stops', () => {
    const s = inCall(false);
    ended(s);
    s.clock.move(30 * 60_000);
    expect(s.said).toEqual([]);
    expect(s.clock.pending()).toBe(0);
  });

  test('turned on while the call has been over: asked then, with the whole countdown', () => {
    const s = inCall(false);
    ended(s);
    s.clock.move(5 * 60_000);
    s.world.on = true;
    s.watch.look();
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`]);
    s.clock.move(CALL_END_COUNTDOWN_MS);
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`, 'unask', 'stop']);
  });

  test('turned off during the countdown: the question goes and nothing stops', () => {
    const s = inCall();
    ended(s);
    s.clock.move(CALL_END_AFTER_MS + 5000);
    s.world.on = false;
    s.watch.look();
    expect(s.said).toEqual([`ask ${CALL_END_COUNTDOWN_MS}`, 'unask']);
    s.clock.move(600_000);
    expect(s.said).toHaveLength(2);
  });
});

test('a watch that was stopped says nothing more and leaves no timer', () => {
  const s = inCall();
  ended(s);
  s.watch.stop();
  s.clock.move(600_000);
  expect(s.said).toEqual([]);
  expect(s.clock.pending()).toBe(0);
});

test('a clock that cannot be read changes nothing', () => {
  const clock = { now: Number.NaN };
  const said: string[] = [];
  const watch = createCallEndWatch({
    timers: { set: () => 0, clear: () => {} },
    now: () => clock.now,
    on: () => true,
    ask: () => said.push('ask'),
    unask: () => said.push('unask'),
    showing: () => true,
    stop: () => said.push('stop'),
  });
  watch.mic('live');
  watch.status({ state: 'recording', sessionId: 's1', callQuiet: true });
  watch.mic('idle');
  expect(said).toEqual([]);
});

import { describe, expect, test } from 'vitest';
import {
  CALL_OVER_MS,
  createCallWatch,
  OFFER_CLICK_MS,
  offerClick,
  parseMicLine,
} from '../../../src/core/recording/callWatch.ts';
import type { Offer, PromptContext } from '../../../src/core/recording/prompt.ts';
import { createWakeGate, WAKE_POLL_MS } from '../../../src/core/recording/wakeGate.ts';
import type { RuleDecision } from '../../../src/shared/types.ts';

const decision = (record: RuleDecision['record']): RuleDecision => ({
  record,
  alert: 'card',
  summary: 'ask',
  gongOnCall: false,
  uncheckedRules: [],
});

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

function setup(over: Partial<PromptContext> = {}) {
  const clock = new Clock();
  const offers: Offer[] = [];
  const ctx: PromptContext = { ownCapture: false, recording: 'idle', decision: decision('ask'), ...over };
  const overs: number[] = [];
  const watch = createCallWatch({
    timers: clock.timers,
    now: () => clock.now,
    context: () => ctx,
    offer: (o) => offers.push(o),
    over: () => overs.push(clock.now),
  });
  return { clock, offers, overs, ctx, watch };
}

describe('the lines of `mic watch`', () => {
  test('live and idle', () => {
    expect(parseMicLine('{"live":true}')).toEqual({ live: true });
    expect(parseMicLine('{"live":false}\r')).toEqual({ live: false });
  });
  test('an error code', () => {
    expect(parseMicLine('{"error":"no-device"}')).toEqual({ error: 'no-device' });
  });
  test.each([
    '',
    'live',
    '{"live":"yes"}',
    '{"error":"a long sentence with a /path"}',
    '[true]',
    '{"live":true',
  ])('%j is nothing', (line) => {
    expect(parseMicLine(line)).toBeUndefined();
  });
});

describe('the ad hoc prompt', () => {
  test('comes 5 s after the microphone went live, once, without anything else happening', () => {
    const { clock, offers, watch } = setup();
    watch.mic(true);
    clock.move(4999);
    expect(offers).toEqual([]);
    clock.move(1);
    expect(offers).toEqual([{ record: 'ask', gongOnCall: false, uncheckedRules: [] }]);
    clock.move(60_000);
    expect(offers).toHaveLength(1);
  });

  test('a 2 s blip does not trigger the prompt', () => {
    const { clock, offers, watch } = setup();
    watch.mic(true);
    clock.move(2000);
    watch.mic(false);
    clock.move(10_000);
    expect(offers).toEqual([]);
    // What is left is the one timer that says the call is over, not one of the offer.
    expect(clock.pending()).toBe(1);
    clock.move(CALL_OVER_MS);
    expect(offers).toEqual([]);
    expect(clock.pending()).toBe(0);
  });

  test('no prompt while already recording', () => {
    const { clock, offers, watch } = setup({ recording: 'recording', ownCapture: true });
    watch.mic(true);
    clock.move(10_000);
    expect(offers).toEqual([]);
  });

  test("Anotaçaí's own microphone use does not trigger the prompt", () => {
    const { clock, offers, watch, ctx } = setup({ ownCapture: true });
    watch.mic(true);
    clock.move(10_000);
    ctx.ownCapture = false;
    watch.look();
    clock.move(10_000);
    expect(offers).toEqual([]);
  });

  test('no prompt for a never-record meeting, and what is accepted then is forbidden', () => {
    const { clock, offers, watch } = setup({
      decision: decision('never'),
      event: { id: 'e1', title: 'Board' },
    });
    watch.mic(true);
    clock.move(10_000);
    expect(offers).toEqual([]);
    expect(watch.forbidden()).toBe(true);
  });

  test('the card carries the meeting that is on now', () => {
    const { clock, offers, watch } = setup({ event: { id: 'e1', title: 'Planejamento' } });
    watch.mic(true);
    clock.move(5000);
    expect(offers[0]?.event).toEqual({ id: 'e1', title: 'Planejamento' });
  });

  test('a dismissed card is not offered again in the same call', () => {
    const { clock, offers, watch } = setup();
    watch.mic(true);
    watch.dismissed();
    clock.move(10_000);
    expect(offers).toEqual([]);
  });

  test('stop ends the timers', () => {
    const { clock, offers, watch } = setup();
    watch.mic(true);
    watch.stop();
    clock.move(10_000);
    expect(offers).toEqual([]);
    expect(clock.pending()).toBe(0);
  });
});

describe('sleep and wake', () => {
  function gate() {
    const clock = new Clock();
    const calls: string[] = [];
    let idle = 600;
    const g = createWakeGate({
      timers: clock.timers,
      idleSec: () => idle,
      suspend: () => calls.push('suspend'),
      wake: () => calls.push('wake'),
    });
    return { clock, calls, g, setIdle: (s: number) => (idle = s) };
  }

  test('a resume nobody uses is a dark wake: nothing wakes', () => {
    const { clock, calls, g } = gate();
    g.suspend();
    g.resume();
    clock.move(5 * 60_000);
    g.suspend(); // still asleep for the service
    expect(calls).toEqual(['suspend']);
    expect(clock.pending()).toBe(0);
  });

  test('a resume after which the owner touches the machine wakes once', () => {
    const { clock, calls, g, setIdle } = gate();
    g.suspend();
    g.resume();
    clock.move(WAKE_POLL_MS * 3);
    setIdle(0);
    clock.move(WAKE_POLL_MS);
    clock.move(WAKE_POLL_MS * 3);
    expect(calls).toEqual(['suspend', 'wake']);
    expect(clock.pending()).toBe(0);
  });

  test('input exactly as long ago as the resume does not count', () => {
    const { clock, calls, g, setIdle } = gate();
    g.suspend();
    g.resume();
    setIdle(WAKE_POLL_MS / 1000);
    clock.move(WAKE_POLL_MS);
    expect(calls).toEqual(['suspend']);
  });

  test('input from before the sleep does not count', () => {
    const { clock, calls, g, setIdle } = gate();
    setIdle(1);
    g.suspend();
    g.resume();
    setIdle(400); // the idle time of the system went on through the sleep
    clock.move(WAKE_POLL_MS * 2);
    expect(calls).toEqual(['suspend']);
  });

  test('an unlock or an active user wakes at once', () => {
    const { calls, g } = gate();
    g.suspend();
    g.resume();
    g.unlocked();
    g.unlocked();
    expect(calls).toEqual(['suspend', 'wake']);
    g.suspend();
    g.unlocked();
    expect(calls).toEqual(['suspend', 'wake', 'suspend', 'wake']);
  });

  test('an unlock without a sleep does nothing', () => {
    const { calls, g } = gate();
    g.unlocked();
    g.resume();
    expect(calls).toEqual([]);
  });

  test('a suspend that repeats is told once', () => {
    const { calls, g } = gate();
    g.suspend();
    g.suspend();
    expect(calls).toEqual(['suspend']);
  });

  test('an idle time that cannot be read wakes nothing', () => {
    const clock = new Clock();
    const calls: string[] = [];
    const g = createWakeGate({
      timers: clock.timers,
      idleSec: () => {
        throw new Error('no');
      },
      suspend: () => calls.push('suspend'),
      wake: () => calls.push('wake'),
    });
    g.suspend();
    g.resume();
    clock.move(WAKE_POLL_MS * 5);
    expect(calls).toEqual(['suspend']);
  });
});

describe('a click on the card', () => {
  test('records within 2 minutes of the offer, and opens the popover after', () => {
    expect(offerClick(1000, 1000)).toBe('record');
    expect(offerClick(1000, 1000 + OFFER_CLICK_MS)).toBe('record');
    expect(offerClick(1000, 1001 + OFFER_CLICK_MS)).toBe('open');
  });
  test('a clock that went back opens the popover', () => {
    expect(offerClick(5000, 4000)).toBe('open');
  });
});

describe('when a call is over', () => {
  test('the microphone idle for as long as makes the next use another call (60 s): over, once', () => {
    expect(CALL_OVER_MS).toBe(60_000);
    const { clock, overs, watch } = setup();
    watch.mic(true);
    clock.move(60_000);
    watch.mic(false);
    const idleAt = clock.now;
    clock.move(CALL_OVER_MS - 100);
    expect(overs).toEqual([]);
    clock.move(100);
    expect(overs).toEqual([idleAt + CALL_OVER_MS]);
    clock.move(600_000);
    expect(overs).toHaveLength(1);
  });

  test('an app that lets go for 2 s and takes it again is the same call', () => {
    const { clock, overs, watch } = setup();
    watch.mic(true);
    clock.move(30_000);
    watch.mic(false);
    clock.move(2000);
    watch.mic(true);
    clock.move(600_000);
    expect(overs).toEqual([]);
    watch.mic(false);
    clock.move(CALL_OVER_MS);
    expect(overs).toHaveLength(1);
  });

  test('idle said again does not start the wait again', () => {
    const { clock, overs, watch } = setup();
    watch.mic(true);
    watch.mic(false);
    clock.move(CALL_OVER_MS - 5000);
    watch.mic(false);
    clock.move(5000);
    expect(overs).toHaveLength(1);
  });

  // Some apps let go of the microphone on mute. With the call over after 15 s and offered again only after 60 s,
  // a mute of 20 s took the question away for the rest of the call.
  test('a mute of 20 s is the same call: not over, and the call is still not offered twice', () => {
    const { clock, offers, overs, watch } = setup();
    watch.mic(true);
    clock.move(10_000);
    expect(offers).toHaveLength(1);
    watch.mic(false);
    clock.move(20_000);
    watch.mic(true);
    clock.move(600_000);
    expect(overs).toEqual([]);
    expect(offers).toHaveLength(1);
  });

  test('once it is over, what comes next is another call and is offered', () => {
    const { clock, offers, overs, watch } = setup();
    watch.mic(true);
    clock.move(10_000);
    watch.mic(false);
    clock.move(CALL_OVER_MS);
    expect(overs).toHaveLength(1);
    watch.mic(true);
    clock.move(10_000);
    expect(offers).toHaveLength(2);
  });

  test('whether another app has the microphone now', () => {
    const { watch } = setup();
    expect(watch.micLive()).toBe(false);
    watch.mic(true);
    expect(watch.micLive()).toBe(true);
    watch.mic(false);
    expect(watch.micLive()).toBe(false);
  });

  test('no call, no end: idle at the start says nothing', () => {
    const { clock, overs, watch } = setup();
    watch.mic(false);
    clock.move(600_000);
    expect(overs).toEqual([]);
  });

  test('also while a recording runs, which the offer does not look at', () => {
    const { clock, overs, watch } = setup({ recording: 'recording' });
    watch.mic(true);
    clock.move(120_000);
    watch.mic(false);
    clock.move(CALL_OVER_MS);
    expect(overs).toHaveLength(1);
  });

  test('a watch that was stopped says nothing more', () => {
    const { clock, overs, watch } = setup();
    watch.mic(true);
    watch.mic(false);
    watch.stop();
    clock.move(600_000);
    expect(overs).toEqual([]);
    expect(clock.pending()).toBe(0);
  });
});

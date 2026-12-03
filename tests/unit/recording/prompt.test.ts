import { describe, expect, test } from 'vitest';
import {
  isForbidden,
  NO_CALL,
  type Offer,
  type PromptContext,
  type PromptEvent,
  type PromptState,
  prompt,
} from '../../../src/core/recording/prompt.ts';
import type { RuleDecision } from '../../../src/shared/types.ts';

const ASK: RuleDecision = {
  record: 'ask',
  alert: 'card',
  summary: 'ask',
  gongOnCall: false,
  uncheckedRules: [],
};
const FREE: PromptContext = { ownCapture: false, recording: 'idle', decision: ASK };
const OWN: PromptContext = { ...FREE, ownCapture: true, recording: 'recording' };

// A microphone, a clock and a shell that looks again when told to, in seconds.
class Desk {
  state: PromptState = NO_CALL;
  now = 0;
  offers: { at: number; offer: Offer }[] = [];
  ctx: PromptContext;
  #lookAt: number | undefined;

  constructor(ctx: PromptContext = FREE) {
    this.ctx = ctx;
  }

  #send(e: PromptEvent): void {
    const step = prompt(this.state, e, this.ctx);
    this.state = step.state;
    this.#lookAt = step.lookAt;
    if (step.offer) this.offers.push({ at: e.at / 1000, offer: step.offer });
  }

  // Runs on, looking whenever asked.
  until(sec: number): this {
    const end = sec * 1000;
    for (let i = 0; this.#lookAt !== undefined && this.#lookAt <= end; i++) {
      if (i > 50) throw new Error('asked to look without end');
      this.now = Math.max(this.now, this.#lookAt);
      this.#send({ type: 'look', at: this.now });
    }
    this.now = end;
    return this;
  }

  mic(live: boolean, sec: number): this {
    this.until(sec);
    this.#send({ type: 'mic', live, at: this.now });
    return this;
  }

  dismiss(sec: number): this {
    this.until(sec);
    this.#send({ type: 'dismissed', at: this.now });
    return this;
  }

  // What the shell does when its recording or the matching event changes.
  become(ctx: PromptContext, sec: number): this {
    this.until(sec);
    this.ctx = ctx;
    this.#send({ type: 'look', at: this.now });
    return this;
  }

  times(): number[] {
    return this.offers.map((o) => o.at);
  }
}

describe('when a call is offered', () => {
  test('5 s after the microphone went live, once', () => {
    expect(new Desk().mic(true, 10).until(4000).times()).toEqual([15]);
  });

  test('a 2 s blip does not trigger the prompt', () => {
    expect(new Desk().mic(true, 10).mic(false, 12).until(100).times()).toEqual([]);
  });

  test('blips in a row do not add up', () => {
    const desk = new Desk();
    for (let t = 10; t < 60; t += 5) desk.mic(true, t).mic(false, t + 4);
    expect(desk.until(100).times()).toEqual([]);
  });

  test('4.999 s is a blip and 5 s is not', () => {
    expect(new Desk().mic(true, 10).mic(false, 14.999).until(60).times()).toEqual([]);
    expect(new Desk().mic(true, 10).mic(false, 15).until(60).times()).toEqual([15]);
  });

  test('a repeated live does not start the 5 s again', () => {
    expect(new Desk().mic(true, 10).mic(true, 13).until(60).times()).toEqual([15]);
  });

  test('a look that comes late offers late', () => {
    const step = prompt(NO_CALL, { type: 'mic', live: true, at: 0 }, FREE);
    expect(step.lookAt).toBe(5000);
    expect(prompt(step.state, { type: 'look', at: 4999 }, FREE)).toMatchObject({ lookAt: 5000 });
    expect(prompt(step.state, { type: 'look', at: 4999 }, FREE).offer).toBeUndefined();
    expect(prompt(step.state, { type: 'look', at: 90_000 }, FREE).offer).toBeDefined();
  });

  test('time that goes back does nothing', () => {
    const step = prompt(NO_CALL, { type: 'mic', live: true, at: 100_000 }, FREE);
    const back = prompt(step.state, { type: 'look', at: 1000 }, FREE);
    expect(back.offer).toBeUndefined();
    expect(prompt(back.state, { type: 'look', at: 105_000 }, FREE).offer).toBeDefined();
  });

  test.each([Number.NaN, Number.POSITIVE_INFINITY])('a time of %s changes nothing', (at) => {
    const step = prompt(NO_CALL, { type: 'mic', live: true, at: 0 }, FREE);
    expect(prompt(step.state, { type: 'look', at }, FREE).state).toEqual(step.state);
    expect(prompt(step.state, { type: 'look', at }, FREE).offer).toBeUndefined();
  });

  test('nothing is asked for while the microphone is idle and nothing is remembered', () => {
    expect(prompt(NO_CALL, { type: 'look', at: 0 }, FREE)).toEqual({ state: NO_CALL });
  });

  test('the state that goes in is not changed', () => {
    const state = Object.freeze({ ...NO_CALL });
    expect(() => prompt(state, { type: 'mic', live: true, at: 0 }, FREE)).not.toThrow();
  });
});

describe('what the card shows', () => {
  test('the event, the Gong note and the rules that were not checked', () => {
    const event = { id: 'e1', title: 'Planning' };
    const decision: RuleDecision = { ...ASK, gongOnCall: true, uncheckedRules: ['n1'] };
    const desk = new Desk({ ...FREE, decision, event }).mic(true, 0).until(6);
    expect(desk.offers[0]?.offer).toEqual({ event, record: 'ask', gongOnCall: true, uncheckedRules: ['n1'] });
  });

  test('an ad hoc call has no event', () => {
    const offer = new Desk().mic(true, 0).until(6).offers[0]?.offer;
    expect(offer).toEqual({ record: 'ask', gongOnCall: false, uncheckedRules: [] });
  });

  test('a meeting with an auto-record rule says so', () => {
    const desk = new Desk({ ...FREE, decision: { ...ASK, record: 'auto' } }).mic(true, 0).until(6);
    expect(desk.offers[0]?.offer.record).toBe('auto');
  });

  test('the decision counts at the time of the offer', () => {
    const desk = new Desk().mic(true, 0);
    desk.become({ ...FREE, decision: { ...ASK, gongOnCall: true } }, 3).until(60);
    expect(desk.offers.map((o) => o.offer.gongOnCall)).toEqual([true]);
  });
});

describe('never', () => {
  test('no prompt for a never-record meeting', () => {
    const decision: RuleDecision = { ...ASK, record: 'never' };
    expect(new Desk({ ...FREE, decision }).mic(true, 0).until(4000).times()).toEqual([]);
  });

  const NEVER: PromptContext = { ...FREE, decision: { ...ASK, record: 'never' } };

  test('a call that went live under a never-record rule is not offered when the meeting is over', () => {
    const desk = new Desk(NEVER).mic(true, 0).become(FREE, 3600);
    expect(desk.until(9000).times()).toEqual([]);
    expect(isForbidden(desk.state, desk.now)).toBe(true);
    const event = { id: 'e2', title: 'Next' };
    expect(
      desk
        .become({ ...FREE, event }, 9001)
        .until(9100)
        .times(),
    ).toEqual([]);
  });

  test('nor one that came under the rule before the 5 s were over', () => {
    expect(new Desk().mic(true, 0).become(NEVER, 3).become(FREE, 4).until(900).times()).toEqual([]);
  });

  test('it is a new call once the microphone was idle for 60 s', () => {
    const desk = new Desk(NEVER).mic(true, 0).become(FREE, 100).mic(false, 200);
    expect(isForbidden(desk.state, 259_999)).toBe(true);
    expect(isForbidden(desk.state, 260_000)).toBe(false);
    expect(desk.mic(true, 259).until(300).times()).toEqual([]);
    const other = new Desk(NEVER).mic(true, 0).become(FREE, 100).mic(false, 200).mic(true, 260);
    expect(isForbidden(other.state, other.now)).toBe(false);
    expect(other.until(300).times()).toEqual([265]);
  });

  test("Anotaçaí's own microphone use under such a meeting forbids nothing", () => {
    const desk = new Desk({ ...NEVER, ownCapture: true }).mic(true, 0).become(FREE, 60);
    expect(isForbidden(desk.state, desk.now)).toBe(false);
  });

  test('other calls are not forbidden', () => {
    expect(isForbidden(NO_CALL, 0)).toBe(false);
    expect(isForbidden(new Desk().mic(true, 0).dismiss(8).state, 9000)).toBe(false);
    expect(isForbidden(new Desk(NEVER).mic(false, 5).state, 9000)).toBe(false);
  });

  test('no prompt while already recording', () => {
    for (const recording of ['recording', 'paused'] as const)
      expect(new Desk({ ...FREE, recording }).mic(true, 0).until(4000).times()).toEqual([]);
  });

  test('a recording that is being saved does not stand in the way', () => {
    expect(new Desk({ ...FREE, recording: 'stopping' }).mic(true, 0).until(60).times()).toEqual([5]);
  });

  test("Anotaçaí's own microphone use does not trigger the prompt", () => {
    const desk = new Desk({ ...FREE, ownCapture: true }).mic(true, 0).until(600);
    expect(desk.times()).toEqual([]);
    // The watcher says idle a moment after the capture ended.
    expect(desk.become(FREE, 600).mic(false, 603).until(700).times()).toEqual([]);
  });

  test('the microphone that stays live after a recording is the same call', () => {
    const desk = new Desk().mic(true, 0).until(6).become(OWN, 6).become(FREE, 600);
    expect(desk.until(5000).times()).toEqual([5]);
  });

  test('a recording begun before the 5 s are over is not offered', () => {
    expect(new Desk().mic(true, 0).become(OWN, 3).become(FREE, 60).until(500).times()).toEqual([]);
  });
});

describe('what was offered or dismissed', () => {
  test('a dismissed call is not offered again', () => {
    expect(new Desk().mic(true, 0).dismiss(8).until(9000).times()).toEqual([5]);
  });

  test('not after the microphone was idle for less than 60 s', () => {
    const desk = new Desk().mic(true, 0).dismiss(8).mic(false, 100).mic(true, 159.999);
    expect(desk.until(9000).times()).toEqual([5]);
  });

  test('again after it was idle for 60 s', () => {
    const desk = new Desk().mic(true, 0).dismiss(8).mic(false, 100).mic(true, 160);
    expect(desk.until(9000).times()).toEqual([5, 165]);
  });

  test('a blip starts the 60 s again', () => {
    const desk = new Desk().mic(true, 0).dismiss(8).mic(false, 100).mic(true, 140).mic(false, 141);
    expect(desk.mic(true, 190).until(300).times()).toEqual([5]);
    const other = new Desk().mic(true, 0).dismiss(8).mic(false, 100).mic(true, 140).mic(false, 141);
    expect(other.mic(true, 201).until(300).times()).toEqual([5, 206]);
  });

  test('a repeated idle does not start the 60 s again', () => {
    const desk = new Desk().mic(true, 0).dismiss(8).mic(false, 100).mic(false, 150).mic(true, 161);
    expect(desk.until(300).times()).toEqual([5, 166]);
  });

  test('an offer nobody answered is not made again in the same call', () => {
    expect(new Desk().mic(true, 0).mic(false, 30).mic(true, 50).until(500).times()).toEqual([5]);
    expect(new Desk().mic(true, 0).mic(false, 30).mic(true, 90).until(500).times()).toEqual([5, 95]);
  });

  test('a dismissal holds when the event changes during the call', () => {
    const event = { id: 'e2', title: 'Other' };
    const desk = new Desk()
      .mic(true, 0)
      .dismiss(8)
      .become({ ...FREE, event }, 60);
    expect(desk.until(500).times()).toEqual([5]);
  });

  test('a dismissal of the reminder card before the 5 s holds too', () => {
    expect(new Desk().mic(true, 0).dismiss(2).until(500).times()).toEqual([5].slice(1));
  });

  test('a reminder that is dismissed does not suppress the call that is joined later', () => {
    expect(new Desk().dismiss(0).mic(true, 20).until(500).times()).toEqual([25]);
    const after = new Desk().mic(true, 0).mic(false, 30).dismiss(100).mic(true, 110);
    expect(after.until(500).times()).toEqual([5, 115]);
  });

  test('one that is dismissed in the 60 s after a call changes nothing either way', () => {
    expect(new Desk().mic(true, 0).mic(false, 30).dismiss(80).mic(true, 95).until(500).times()).toEqual([
      5, 100,
    ]);
    expect(new Desk().mic(true, 0).mic(false, 30).dismiss(60).mic(true, 80).until(500).times()).toEqual([5]);
  });

  test('a dismissal with the microphone idle for long changes nothing for the next call', () => {
    expect(new Desk().dismiss(0).mic(true, 100).until(500).times()).toEqual([105]);
  });

  test('after a recording the 60 s count from its end', () => {
    const recorded = () => new Desk().mic(true, 0).become(OWN, 6).mic(false, 600).become(FREE, 601);
    expect(recorded().mic(true, 660).until(900).times()).toEqual([5]);
    expect(recorded().mic(true, 662).until(900).times()).toEqual([5, 667]);
  });
});

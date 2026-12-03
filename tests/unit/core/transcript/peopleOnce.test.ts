import { expect, test } from 'vitest';
import { CALL_OVER_MS } from '../../../../src/core/recording/callWatch.ts';
import { createPeopleOnce, PEOPLE_SETTLED_MOST_MS } from '../../../../src/core/transcript/peopleOnce.ts';

/** Timers by hand: `pass` lets time go by and runs what came due, in order. */
function setup() {
  let now = 0;
  let timers: { at: number; action: () => void }[] = [];
  let changes = 0;
  const people = createPeopleOnce({
    timers: {
      set(action, ms) {
        const timer = { at: now + ms, action };
        timers.push(timer);
        return timer;
      },
      clear(timer) {
        timers = timers.filter((t) => t !== timer);
      },
    },
    changed: () => changes++,
  });
  const pass = (ms: number) => {
    now += ms;
    for (const due of timers.filter((t) => t.at <= now).sort((a, b) => a.at - b.at)) {
      timers = timers.filter((t) => t !== due);
      due.action();
    }
  };
  return { people, pass, changes: () => changes, waiting: () => timers.length };
}

test('the call is over as for the rest of the app: a minute after the other apps let go of the microphone', () => {
  expect(CALL_OVER_MS).toBe(60_000);
});

test('People may be opened until a helper said what it did; then no more in that call, whatever recording runs', () => {
  const { people, pass, changes } = setup();
  people.mic('live');
  expect(people.may()).toBe(true);
  people.did();
  expect(people.may()).toBe(false);
  expect(changes()).toBe(1);
  // The call goes on for two hours, through however many recordings: each new helper is told the same.
  pass(2 * 3600_000);
  expect(people.may()).toBe(false);
  // More notes of the same call change nothing and tell nobody.
  people.did();
  people.did();
  expect(changes()).toBe(1);
});

test('when the call is over, the next one is a new call: People may be opened again, and a helper is told', () => {
  const { people, pass, changes } = setup();
  people.mic('live');
  people.did();
  people.mic('idle');
  pass(CALL_OVER_MS - 1);
  expect(people.may()).toBe(false);
  pass(1);
  expect(people.may()).toBe(true);
  expect(changes()).toBe(2);
  // And that call is settled in its turn.
  people.mic('live');
  people.did();
  expect(people.may()).toBe(false);
  expect(changes()).toBe(3);
});

test('a microphone let go for a moment (a mute, a change of device) does not end the call', () => {
  const { people, pass } = setup();
  people.mic('live');
  people.did();
  people.mic('idle');
  pass(CALL_OVER_MS - 1000);
  people.mic('live');
  pass(10 * CALL_OVER_MS);
  expect(people.may()).toBe(false);
  // Let go again: the minute counts from then, not from the first time.
  people.mic('idle');
  pass(CALL_OVER_MS - 1);
  expect(people.may()).toBe(false);
  pass(1);
  expect(people.may()).toBe(true);
});

test('said while the microphone was already let go: the minute counts from when it was said', () => {
  const { people, pass } = setup();
  people.mic('idle');
  pass(10 * CALL_OVER_MS);
  people.did();
  pass(CALL_OVER_MS - 1);
  expect(people.may()).toBe(false);
  pass(1);
  expect(people.may()).toBe(true);
});

test('a microphone watch that cannot tell ends no call; the longest a call lasts does', () => {
  const { people, pass, changes } = setup();
  people.mic('live');
  people.did();
  people.mic('idle');
  pass(CALL_OVER_MS / 2);
  // It can no longer tell: the minute that was counting is dropped.
  people.mic('unknown');
  pass(PEOPLE_SETTLED_MOST_MS - CALL_OVER_MS / 2 - 1);
  expect(people.may()).toBe(false);
  pass(1);
  expect(people.may()).toBe(true);
  expect(changes()).toBe(2);
  expect(PEOPLE_SETTLED_MOST_MS).toBe(6 * 3600_000);
});

test('with nothing said, the microphone changes nothing, tells nobody and leaves no timer', () => {
  const { people, pass, changes, waiting } = setup();
  people.mic('idle');
  pass(10 * CALL_OVER_MS);
  people.mic('live');
  people.mic('unknown');
  expect(people.may()).toBe(true);
  expect(changes()).toBe(0);
  expect(waiting()).toBe(0);
});

test('once a call is over no timer of it is left to end the next one early', () => {
  const { people, pass, waiting } = setup();
  people.mic('live');
  people.did();
  people.mic('idle');
  pass(CALL_OVER_MS);
  expect(waiting()).toBe(0);
  // The next call, five hours and fifty-nine minutes after the first was settled: its own six hours count.
  pass(PEOPLE_SETTLED_MOST_MS - 2 * CALL_OVER_MS);
  people.mic('live');
  people.did();
  pass(2 * CALL_OVER_MS);
  expect(people.may()).toBe(false);
});

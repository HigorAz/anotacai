import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, test } from 'vitest';
import type { WatchChild } from '../../../src/main/micWatch/mac.ts';
import { END_GRACE_MS, startTeamsWatch } from '../../../src/main/teamsWatch/mac.ts';

class Child extends EventEmitter {
  stdout = new PassThrough();
  stdin = new PassThrough();
  killed = false;
  kill() {
    this.killed = true;
    return true;
  }
}

function setup(options: { spawnThrows?: boolean; names?: string[]; opens?: boolean; allows?: boolean } = {}) {
  const state = {
    opens: options.opens ?? true,
    allows: options.allows ?? options.opens ?? true,
    names: options.names ?? ['Ana Souza', 'Bia Lima'],
  };
  const did: string[] = [];
  const children: Child[] = [];
  const reads: unknown[] = [];
  const cannot: string[] = [];
  const logs: string[] = [];
  const timers: { action: () => void; ms: number }[] = [];
  const cleared: unknown[] = [];
  const watch = startTeamsWatch({
    spawn: () => {
      if (options.spawnThrows) throw new Error('ENOENT /some/path');
      const c = new Child();
      children.push(c);
      return c as unknown as WatchChild;
    },
    timers: {
      set: (action, ms) => timers.push({ action, ms }) - 1,
      clear: (timer) => cleared.push(timer),
    },
    names: () => state.names,
    opens: () => state.opens,
    allows: () => state.allows,
    did: (code) => did.push(code),
    read: (read) => reads.push(read),
    cannot: (code) => cannot.push(code),
    log: (code) => logs.push(code),
  });
  return { children, reads, cannot, logs, timers, cleared, watch, state, did };
}

const flush = () => new Promise((r) => setImmediate(r));
const PANEL = { at: 1_796_212_581_866, people: [{ id: '1a2b3c4d', name: 'Ana Souza', form: '9f8e7d6c' }] };

test('the helper is told the names the app knows, on one line, when it starts', async () => {
  const { children } = setup();
  const c = children[0] as Child;
  await flush();
  expect(c.stdin.read()?.toString()).toBe(
    '{"names":["Ana Souza","Bia Lima"],"openPeople":true,"peopleAllowed":true}\n',
  );
});

test('with the switch off the helper is told not to open the People panel', async () => {
  const { children } = setup({ opens: false });
  await flush();
  expect((children[0] as Child).stdin.read()?.toString()).toBe(
    '{"names":["Ana Souza","Bia Lima"],"openPeople":false,"peopleAllowed":false}\n',
  );
});

test("the owner's switch is told apart from whether this call's panel may still be opened", async () => {
  // The call is settled (something was done about its panel), the switch is still on: the helper may open
  // again a panel that Teams closed at once, and nothing else.
  const settled = setup({ opens: false, allows: true });
  await flush();
  expect((settled.children[0] as Child).stdin.read()?.toString()).toBe(
    '{"names":["Ana Souza","Bia Lima"],"openPeople":false,"peopleAllowed":true}\n',
  );
  // The owner turned it off during that call: told at once, so that nothing more is opened.
  settled.state.allows = false;
  settled.watch.tell();
  await flush();
  expect((settled.children[0] as Child).stdin.read()?.toString()).toBe(
    '{"names":["Ana Souza","Bia Lima"],"openPeople":false,"peopleAllowed":false}\n',
  );
});

test('a change of the switch or of the names is told to the helper that runs, at once', async () => {
  const { children, state, watch } = setup();
  const c = children[0] as Child;
  await flush();
  c.stdin.read();
  state.opens = false;
  watch.tell();
  await flush();
  expect(c.stdin.read()?.toString()).toBe(
    '{"names":["Ana Souza","Bia Lima"],"openPeople":false,"peopleAllowed":true}\n',
  );
  state.opens = true;
  state.names = ['Rui Lima'];
  watch.tell();
  await flush();
  expect(c.stdin.read()?.toString()).toBe('{"names":["Rui Lima"],"openPeople":true,"peopleAllowed":true}\n');
  // Nothing to tell once it is stopped.
  watch.stop();
  expect(() => watch.tell()).not.toThrow();
});

test('what the helper did about the People panel is passed on by its code, each time, and is no look', async () => {
  const { children, did, reads, logs, cannot } = setup();
  const c = children[0] as Child;
  c.stdout.write('{"note":"people-pressed"}\n{"note":"people-opened"}\n');
  c.stdout.write(`${JSON.stringify(PANEL)}\n{"note":"people-gone-612s"}\n`);
  // Not a code: a note with anything else in it is left out.
  c.stdout.write('{"note":"Ana Souza left"}\n{"note":"people-opened","name":"Ana Souza"}\n');
  await flush();
  expect(did).toEqual(['people-pressed', 'people-opened', 'people-gone-612s']);
  expect(reads).toEqual([PANEL]);
  expect(logs).toEqual([]);
  expect(cannot).toEqual([]);
});

test('each line of the helper is a look at the window, also when lines come in pieces; what is none is left out', async () => {
  const { children, reads, logs } = setup();
  const c = children[0] as Child;
  const line = JSON.stringify(PANEL);
  c.stdout.write(`${line.slice(0, 20)}`);
  c.stdout.write(`${line.slice(20)}\n{"at":5,"caption":"Bia Lima"}\nnoise\n`);
  c.stdout.write('{"at":6,"caption":"Bia Lima","text":"what was said"}\n');
  await flush();
  expect(reads).toEqual([PANEL, { at: 5, caption: 'Bia Lima' }]);
  expect(logs).toEqual([]);
});

test('that it cannot look is told and logged once a run, by its code and nothing else', async () => {
  const { children, cannot, logs, reads } = setup();
  const c = children[0] as Child;
  c.stdout.write('{"error":"not-trusted"}\n{"error":"not-trusted"}\n{"error":"Not trusted: /Users/ana"}\n');
  await flush();
  expect(cannot).toEqual(['not-trusted']);
  expect(logs).toEqual(['teams-watch-not-trusted']);
  expect(reads).toEqual([]);
});

test('a helper that ends is started again, later each time, and sooner again once it has said something', async () => {
  const { children, timers } = setup();
  (children[0] as Child).emit('exit');
  expect(timers.map((t) => t.ms)).toEqual([1000]);
  timers[0]?.action();
  (children[1] as Child).emit('exit');
  expect(timers.map((t) => t.ms)).toEqual([1000, 5000]);
  timers[1]?.action();
  const third = children[2] as Child;
  third.stdout.write(`${JSON.stringify(PANEL)}\n`);
  await flush();
  third.emit('exit');
  expect(timers.map((t) => t.ms)).toEqual([1000, 5000, 1000]);
});

test('a helper that ends right after it pressed People is not started again any sooner for having said so', async () => {
  const { children, timers, did } = setup();
  (children[0] as Child).emit('exit');
  timers[0]?.action();
  const second = children[1] as Child;
  second.stdout.write('{"note":"people-pressed"}\n');
  await flush();
  second.emit('exit');
  expect(did).toEqual(['people-pressed']);
  // As if it had said nothing: the wait goes on growing.
  expect(timers.map((t) => t.ms)).toEqual([1000, 5000]);
});

test('a helper that cannot be started is tried again, and only a code is logged', () => {
  const { logs, timers, children } = setup({ spawnThrows: true });
  expect(children).toHaveLength(0);
  expect(logs).toEqual(['teams-watch-spawn']);
  expect(timers.map((t) => t.ms)).toEqual([1000]);
});

test('an error of the helper counts as its end, once', () => {
  const { children, logs, timers } = setup();
  const c = children[0] as Child;
  c.emit('error', new Error('EPIPE /Users/ana'));
  c.emit('exit');
  expect(logs).toEqual(['teams-watch-error']);
  expect(timers).toHaveLength(1);
});

test('stop closes its stdin and starts nothing more; the helper is given two seconds to close its panel, then ended', async () => {
  const { children, timers, watch, reads } = setup();
  const c = children[0] as Child;
  let closed = false;
  c.stdin.on('finish', () => {
    closed = true;
  });
  watch.stop();
  await flush();
  expect(closed).toBe(true);
  // Not ended at once: a panel it opened is closed by it first (TeamsWatch.swift).
  expect(c.killed).toBe(false);
  expect(timers.map((t) => t.ms)).toEqual([END_GRACE_MS]);
  expect(END_GRACE_MS).toBe(2000);
  timers[0]?.action();
  expect(c.killed).toBe(true);
  c.emit('exit');
  expect(timers).toHaveLength(1); // nothing is started again
  expect(reads).toEqual([]);
});

test('a helper that went by itself after the stop is not ended again', async () => {
  const { children, timers, watch, cleared } = setup();
  const c = children[0] as Child;
  watch.stop();
  c.emit('exit');
  expect(cleared).toEqual([0]); // the wait for it is over
  timers[0]?.action(); // and should it run all the same, there is nothing to end
  expect(c.killed).toBe(false);
  expect(timers).toHaveLength(1);
});

test('after the stop the helper is still heard on its panel, and on nothing else', async () => {
  const { children, watch, reads, did, cannot, logs } = setup();
  const c = children[0] as Child;
  watch.stop();
  c.stdout.write(`${JSON.stringify(PANEL)}\n{"note":"people-closed"}\n{"error":"not-trusted"}\n`);
  await flush();
  expect(did).toEqual(['people-closed']);
  expect(reads).toEqual([]); // a look belongs to a recording that is over
  expect(cannot).toEqual([]);
  expect(logs).toEqual([]);
});

test('stop with no helper running waits for nothing', () => {
  const { timers, watch } = setup({ spawnThrows: true });
  expect(timers).toHaveLength(1); // the next try
  watch.stop();
  expect(timers).toHaveLength(1);
});

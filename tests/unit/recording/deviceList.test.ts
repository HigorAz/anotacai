import { expect, test } from 'vitest';
import type { CaptureCommand } from '../../../src/core/recording/captureProtocol.ts';
import { askMicrophones, DEVICES_ANSWER_MS, oneLookAtATime } from '../../../src/core/recording/deviceList.ts';
import type { CapturePort } from '../../../src/core/recording/windowSource.ts';

// A capture window opened only to be asked for the names of the microphones, and timers the test moves.
function fake(opts: { openThrows?: boolean } = {}) {
  let listen: ((raw: unknown) => void) | undefined;
  let gone: (() => void) | undefined;
  const timers = new Map<number, () => void>();
  let n = 0;
  const state = { opened: 0, closed: 0, sent: [] as CaptureCommand[] };
  const port: CapturePort = {
    open(l, g) {
      if (opts.openThrows) throw new Error('no window');
      state.opened++;
      listen = l;
      gone = g;
    },
    send: (c) => void state.sent.push(c),
    close: () => void state.closed++,
  };
  return {
    state,
    port,
    say: (raw: unknown) => listen?.(raw),
    die: () => gone?.(),
    timers: {
      set: (action: () => void, ms: number) => {
        expect(ms).toBe(DEVICES_ANSWER_MS);
        timers.set(++n, action);
        return n;
      },
      clear: (t: unknown) => void timers.delete(t as number),
    },
    late: () => {
      for (const [k, action] of [...timers]) {
        timers.delete(k);
        action();
      }
    },
    waiting: () => timers.size,
  };
}

test('the window is asked once it is ready, answers with the names, and is closed', async () => {
  const w = fake();
  const asked = askMicrophones(w.port, w.timers);
  expect(w.state.sent).toEqual([]);
  w.say({ type: 'ready' });
  expect(w.state.sent).toEqual([{ type: 'devices', id: 1 }]);
  w.say({ type: 'devices', id: 1, names: ['Built-in', 'Jabra'] });
  expect(await asked).toEqual(['Built-in', 'Jabra']);
  expect(w.state).toMatchObject({ opened: 1, closed: 1 });
  expect(w.waiting()).toBe(0);
});

test('what is not the answer is passed over: another id, another kind, something malformed', async () => {
  const w = fake();
  const asked = askMicrophones(w.port, w.timers);
  w.say({ type: 'ready' });
  w.say({ type: 'ready' });
  w.say({ type: 'devices', id: 2, names: ['Other'] });
  w.say({ type: 'devices', id: 1, names: [7] });
  w.say({ type: 'ended', channel: 'me' });
  w.say('devices');
  expect(w.state.sent).toEqual([{ type: 'devices', id: 1 }]);
  w.say({ type: 'devices', id: 1, names: ['Jabra'] });
  expect(await asked).toEqual(['Jabra']);
});

test('no answer in time: no names, and the window is closed all the same', async () => {
  const w = fake();
  const asked = askMicrophones(w.port, w.timers);
  w.say({ type: 'ready' });
  w.late();
  expect(await asked).toEqual([]);
  expect(w.state.closed).toBe(1);
  w.say({ type: 'devices', id: 1, names: ['Late'] });
  expect(w.state.closed).toBe(1);
});

test('a window that goes away, or cannot be made: no names', async () => {
  const gone = fake();
  const asked = askMicrophones(gone.port, gone.timers);
  gone.die();
  expect(await asked).toEqual([]);
  expect(gone.waiting()).toBe(0);
  const none = fake({ openThrows: true });
  expect(await askMicrophones(none.port, none.timers)).toEqual([]);
  expect(none.waiting()).toBe(0);
});

test('only a look the owner asked for lets the window hold the microphone for it', async () => {
  const quiet = fake();
  void askMicrophones(quiet.port, quiet.timers);
  quiet.say({ type: 'ready' });
  expect(quiet.state.sent).toEqual([{ type: 'devices', id: 1 }]);
  const asked = fake();
  void askMicrophones(asked.port, asked.timers, true);
  asked.say({ type: 'ready' });
  expect(asked.state.sent).toEqual([{ type: 'devices', id: 1, hold: true }]);
});

// Looks that are asked for while one runs: however many, one more runs after it, and each gets its answer.
test('one look runs and at most one waits; a waiting look holds the microphone if any of its askers may', async () => {
  const runs: { hold: boolean; answer(names: string[]): void }[] = [];
  const look = oneLookAtATime((hold) => new Promise<string[]>((answer) => void runs.push({ hold, answer })));
  const first = look(false);
  const waiting = [look(false), look(true), look(false)];
  for (let i = 0; i < 100; i++) waiting.push(look(false));
  await Promise.resolve();
  expect(runs).toHaveLength(1);
  runs[0]?.answer(['A']);
  expect(await first).toEqual(['A']);
  await Promise.resolve();
  expect(runs).toHaveLength(2);
  expect(runs[1]?.hold).toBe(true);
  runs[1]?.answer(['A', 'B']);
  for (const w of waiting) expect(await w).toEqual(['A', 'B']);
  // Idle again: the next one runs at once, on its own terms.
  const later = look(false);
  await Promise.resolve();
  expect(runs).toHaveLength(3);
  expect(runs[2]?.hold).toBe(false);
  runs[2]?.answer([]);
  expect(await later).toEqual([]);
});

test('a look that fails gives no names and does not stop the next one', async () => {
  let n = 0;
  const look = oneLookAtATime(async () => {
    if (++n === 1) throw new Error('no window');
    return ['A'];
  });
  expect(await look(false)).toEqual([]);
  expect(await look(false)).toEqual(['A']);
});

test('a look asked for the moment one ends, while another waits, joins the one that waits: never two at once', async () => {
  const runs: { answer(names: string[]): void }[] = [];
  let together = 0;
  let most = 0;
  const look = oneLookAtATime(
    () =>
      new Promise<string[]>((answer) => {
        most = Math.max(most, ++together);
        runs.push({
          answer(names) {
            together--;
            answer(names);
          },
        });
      }),
  );
  const first = look(false);
  // Asked from what follows the first one: it runs after that one ended and before the waiting one starts.
  const joined = first.then(() => look(false));
  const waiting = look(false);
  runs[0]?.answer(['A']);
  await first;
  for (let i = 0; i < 5; i++) await Promise.resolve();
  expect(runs).toHaveLength(2);
  runs[1]?.answer(['B']);
  expect(await waiting).toEqual(['B']);
  expect(await joined).toEqual(['B']);
  expect(most).toBe(1);
});

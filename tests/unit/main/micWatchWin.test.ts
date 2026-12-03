import { expect, test } from 'vitest';
import { createCallWatch } from '../../../src/core/recording/callWatch.ts';
import type { Offer } from '../../../src/core/recording/prompt.ts';
import {
  MIC_POLL_MS,
  MIC_RETRY_MS,
  type MicRead,
  ownPaths,
  regClear,
  regRead,
  startWinMicWatch,
} from '../../../src/main/micWatch/win.ts';
import type { RuleDecision } from '../../../src/shared/types.ts';

const ROOT =
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\CapabilityAccessManager\\ConsentStore\\microphone';
const OWN_EXE = 'C:\\Users\\ana\\AppData\\Local\\Programs\\Anotacai\\Anotacai.exe';

function registry(apps: { path: string; stop: string }[]): string {
  const keys = apps.map(({ path, stop }) =>
    [
      `${ROOT}\\NonPackaged\\${path.replaceAll('\\', '#')}`,
      '    LastUsedTimeStart    REG_QWORD    0x1db3f2a5c6d7e80',
      `    LastUsedTimeStop    REG_QWORD    ${stop}`,
    ].join('\r\n'),
  );
  return `\r\n${[`${ROOT}\r\n    Value    REG_SZ    Allow`, ...keys].join('\r\n\r\n')}\r\n`;
}
const CALLS = 'C:\\Program Files\\Example Calls\\calls.exe';
const IN_USE = registry([{ path: CALLS, stop: '0x0' }]);
const IDLE = registry([{ path: CALLS, stop: '0x1db3f2b0a1b2c30' }]);
const OWN_ONLY = registry([{ path: OWN_EXE, stop: '0x0' }]);

/** Timers on a clock the test moves; a step runs what is due, and the promises they start, in order. */
class Clock {
  now = 0;
  #queue: { at: number; action: () => void; id: number }[] = [];
  #id = 0;
  timers = {
    set: (action: () => void, ms: number) => {
      const id = ++this.#id;
      this.#queue.push({ at: this.now + ms, action, id });
      return id;
    },
    clear: (id: unknown) => {
      this.#queue = this.#queue.filter((t) => t.id !== id);
    },
  };
  pending = () => this.#queue.map((t) => t.at - this.now);
  async advance(ms: number): Promise<void> {
    const end = this.now + ms;
    for (;;) {
      await flush();
      const next = this.#queue.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.#queue = this.#queue.filter((t) => t !== next);
      this.now = next.at;
      next.action();
    }
    this.now = end;
    await flush();
  }
}
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function setUp(answers: (MicRead | (() => MicRead))[]) {
  const clock = new Clock();
  const live: boolean[] = [];
  const said: string[] = [];
  const states: string[] = [];
  const logs: string[] = [];
  let reads = 0;
  const watch = startWinMicWatch({
    read: async () => {
      const a = answers[Math.min(reads, answers.length - 1)];
      reads++;
      return typeof a === 'function' ? a() : (a as MicRead);
    },
    timers: clock.timers,
    own: OWN_EXE,
    live: (on) => {
      live.push(on);
      said.push(on ? 'live' : 'idle');
    },
    unknown: () => said.push('unknown'),
    state: (s) => states.push(s),
    log: (line) => logs.push(line),
  });
  return { clock, live, said, states, logs, watch, reads: () => reads };
}

const ok = (stdout: string): MicRead => ({ ok: true, stdout });

test('it reads the registry at once and then every poll, one read at a time', async () => {
  const { clock, reads } = setUp([ok(IDLE)]);
  await clock.advance(0);
  expect(reads()).toBe(1);
  expect(clock.pending()).toEqual([MIC_POLL_MS]);
  await clock.advance(MIC_POLL_MS * 3);
  expect(reads()).toBe(4);
  expect(MIC_POLL_MS).toBe(2000);
});

test('a change is told once, live and then idle, and the state says it reads', async () => {
  const { clock, live, states } = setUp([ok(IDLE), ok(IN_USE), ok(IN_USE), ok(IDLE)]);
  await clock.advance(MIC_POLL_MS * 4);
  expect(live).toEqual([false, true, false]);
  expect(states).toEqual(['on']);
});

test("Anotaçaí's own use of the microphone is not a call", async () => {
  const { clock, live } = setUp([ok(OWN_ONLY)]);
  await clock.advance(MIC_POLL_MS * 2);
  expect(live).toEqual([false]);
});

test('logs name the executable, never its folder', async () => {
  const { clock, logs } = setUp([ok(IN_USE), ok(IDLE)]);
  await clock.advance(MIC_POLL_MS);
  expect(logs).toEqual(['mic-watch: in use by calls.exe', 'mic-watch: idle']);
  expect(logs.join('\n')).not.toContain('Program Files');
});

test('a registry it cannot read turns detection off after three tries, idle, and tries again slowly', async () => {
  const failed: MicRead = { ok: false, code: 'exit-1' };
  const { clock, live, states, logs, reads } = setUp([ok(IN_USE), failed, failed, failed, ok(IN_USE)]);
  await clock.advance(MIC_POLL_MS * 2);
  expect(states).toEqual(['on']);
  expect(live).toEqual([true]);
  await clock.advance(MIC_POLL_MS);
  expect(states).toEqual(['on', 'off']);
  expect(live).toEqual([true, false]);
  expect(logs).toContain('mic-watch: cannot read the registry (exit-1)');
  expect(clock.pending()).toEqual([MIC_RETRY_MS]);
  expect(reads()).toBe(4);
  await clock.advance(MIC_RETRY_MS);
  expect(states).toEqual(['on', 'off', 'on']);
  expect(live).toEqual([true, false, true]);
});

test('only three failures in a row turn it off: a good read in between starts the count again', async () => {
  const failed: MicRead = { ok: false, code: 'exit-1' };
  const { clock, states } = setUp([ok(IDLE), failed, failed, ok(IDLE), failed, failed, ok(IDLE)]);
  await clock.advance(MIC_POLL_MS * 6);
  expect(states).toEqual(['on']);
});

test('an output that is not the key counts as unreadable, and so does a read that throws', async () => {
  const { clock, states } = setUp([
    ok('ERROR: The system was unable to find the specified registry key or value.'),
    () => {
      throw new Error('spawn reg ENOENT C:\\Windows\\System32\\reg.exe');
    },
  ]);
  await clock.advance(MIC_POLL_MS * 2);
  expect(states).toEqual(['off']);
});

test('stop ends the polling, and a read that answers after it changes nothing', async () => {
  let answer: (r: MicRead) => void = () => {};
  const clock = new Clock();
  const live: boolean[] = [];
  const watch = startWinMicWatch({
    read: () => new Promise((r) => (answer = r)),
    timers: clock.timers,
    own: OWN_EXE,
    live: (on) => live.push(on),
    state: () => {},
    log: () => {},
  });
  watch.stop();
  answer(ok(IN_USE));
  await clock.advance(MIC_POLL_MS * 3);
  expect(live).toEqual([]);
  expect(clock.pending()).toEqual([]);
});

test('a read that fails after stop sets no timer', async () => {
  let fail: (e: Error) => void = () => {};
  const clock = new Clock();
  const watch = startWinMicWatch({
    read: () => new Promise((_, reject) => (fail = reject)),
    timers: clock.timers,
    own: OWN_EXE,
    live: () => {},
    state: () => {},
    log: () => {},
  });
  watch.stop();
  fail(new Error('x'));
  await clock.advance(0);
  expect(clock.pending()).toEqual([]);
});

const ASK: RuleDecision = {
  record: 'ask',
  alert: 'card',
  summary: 'ask',
  gongOnCall: false,
  uncheckedRules: [],
};

/** The watcher feeding the same ad hoc prompt as on macOS, all on one fake clock. */
function withPrompt(answers: MicRead[]) {
  const t = setUp(answers);
  const offers: { at: number; offer: Offer }[] = [];
  const call = createCallWatch({
    timers: t.clock.timers,
    now: () => t.clock.now,
    context: () => ({ ownCapture: false, recording: 'idle', decision: ASK }),
    offer: (offer) => offers.push({ at: t.clock.now, offer }),
  });
  // The setUp's live list only records; the prompt hears the same.
  const watch = startWinMicWatch({
    read: async () => answers[Math.min(Math.floor(t.clock.now / MIC_POLL_MS), answers.length - 1)] as MicRead,
    timers: t.clock.timers,
    own: OWN_EXE,
    live: (on) => call.mic(on),
    state: () => {},
    log: () => {},
  });
  t.watch.stop();
  return { ...t, offers, watch };
}

test('the call is offered once the microphone has been in use for 5 s, as on macOS', async () => {
  // In use from the second read (2 s) on.
  const { clock, offers } = withPrompt([ok(IDLE), ok(IN_USE)]);
  await clock.advance(6_999);
  expect(offers).toEqual([]);
  await clock.advance(1);
  expect(offers.map((o) => o.at)).toEqual([7_000]);
  await clock.advance(60_000);
  expect(offers).toHaveLength(1);
});

test('a microphone in use for less than 5 s is no call', async () => {
  // In use at 2 s and 4 s, idle again at 6 s.
  const { clock, offers } = withPrompt([ok(IDLE), ok(IN_USE), ok(IN_USE), ok(IDLE)]);
  await clock.advance(30_000);
  expect(offers).toEqual([]);
});

const WIN = { SystemRoot: 'D:\\Win', windir: 'D:\\Win' };
const TEMP = 'C:\\Users\\ana\\AppData\\Roaming\\Anotacai\\mic-watch.reg';

function fakeReg(answer: {
  error?: Error & { code?: unknown; killed?: boolean };
  bytes?: Buffer;
  size?: number;
}) {
  const reads: string[] = [];
  const calls: { file: string; args: readonly string[]; options: Record<string, unknown> }[] = [];
  const removed: string[] = [];
  const read = regRead({
    env: WIN,
    temp: TEMP,
    run: (file, args, options, done) => {
      calls.push({ file, args, options: options as Record<string, unknown> });
      done(answer.error ?? null, '');
    },
    size: async (path) => {
      if (path !== TEMP || !answer.bytes)
        throw Object.assign(new Error(`ENOENT ${path}`), { code: 'ENOENT' });
      return answer.size ?? answer.bytes.length;
    },
    readFile: async (path) => {
      reads.push(path);
      if (path !== TEMP || !answer.bytes)
        throw Object.assign(new Error(`ENOENT ${path}`), { code: 'ENOENT' });
      return answer.bytes;
    },
    remove: async (path) => {
      removed.push(path);
    },
  });
  return { read, calls, removed, reads };
}

test('an export over 1 MB is never read: that read failed, and its file goes', async () => {
  const text = Buffer.from(`\uFEFF[${ROOT}]\r\n`, 'utf16le');
  const big = fakeReg({ bytes: text, size: 1024 * 1024 + 1 });
  expect(await big.read()).toEqual({ ok: false, code: 'too-large' });
  expect(big.reads).toEqual([]);
  expect(big.removed).toEqual([TEMP]);
  const most = fakeReg({ bytes: text, size: 1024 * 1024 });
  expect((await most.read()).ok).toBe(true);
  expect(most.reads).toEqual([TEMP]);
});

test('the export file is removed at start, before the first read, and again at stop', async () => {
  const order: string[] = [];
  const clock = new Clock();
  const watch = startWinMicWatch({
    read: async () => {
      order.push('read');
      return ok(IDLE);
    },
    clear: async () => {
      order.push('clear');
    },
    timers: clock.timers,
    own: OWN_EXE,
    live: () => {},
    state: () => {},
    log: () => {},
  });
  await clock.advance(0);
  expect(order).toEqual(['clear', 'read']);
  watch.stop();
  await clock.advance(MIC_POLL_MS * 2);
  expect(order).toEqual(['clear', 'read', 'clear']);
});

test('a start whose removal fails still reads', async () => {
  const clock = new Clock();
  const live: boolean[] = [];
  startWinMicWatch({
    read: async () => ok(IN_USE),
    clear: async () => {
      throw new Error('EBUSY');
    },
    timers: clock.timers,
    own: OWN_EXE,
    live: (on) => live.push(on),
    state: () => {},
    log: () => {},
  });
  await clock.advance(0);
  expect(live).toEqual([true]);
});

test('the removal of the file is the one reg export writes', async () => {
  const removed: string[] = [];
  await regClear(TEMP, async (path) => {
    removed.push(path);
  })();
  expect(removed).toEqual([TEMP]);
});

test('reg exports the key to a file in app data, as a program, not through a shell, hidden, with a time limit', async () => {
  const text = `\uFEFF[${ROOT}]\r\n`;
  const { read, calls, removed } = fakeReg({ bytes: Buffer.from(text, 'utf16le') });
  expect(await read()).toEqual({ ok: true, stdout: `[${ROOT}]\r\n` });
  expect(calls).toEqual([
    {
      file: 'D:\\Win\\System32\\reg.exe',
      args: ['export', ROOT, TEMP, '/y'],
      options: { shell: false, windowsHide: true, timeout: 5000, maxBuffer: 64 * 1024, encoding: 'utf8' },
    },
  ]);
  // The file goes once read.
  expect(removed).toEqual([TEMP]);
});

test('a failed run of reg says only its code, and its file goes all the same', async () => {
  const exit = fakeReg({
    error: Object.assign(new Error('Command failed: reg.exe export ...'), { code: 1 }),
  });
  expect(await exit.read()).toEqual({ ok: false, code: 'exit-1' });
  expect(exit.removed).toEqual([TEMP]);
  const missing = fakeReg({ error: Object.assign(new Error('x'), { code: 'ENOENT' }) });
  expect(await missing.read()).toEqual({ ok: false, code: 'ENOENT' });
  const killed = fakeReg({ error: Object.assign(new Error('x'), { killed: true, signal: 'SIGTERM' }) });
  expect(await killed.read()).toEqual({ ok: false, code: 'timeout' });
  const odd = fakeReg({ error: Object.assign(new Error('x'), { code: 'C:\\secret path' }) });
  expect(await odd.read()).toEqual({ ok: false, code: 'error' });
  // reg said it worked, but there is no file.
  expect(await fakeReg({}).read()).toEqual({ ok: false, code: 'no-file' });
});

test('without the Windows folder reg is never run, and detection is off at once with its note', async () => {
  let runs = 0;
  const read = regRead({
    env: { SystemRoot: 'C:\\Windows', windir: 'C:\\Users\\ana\\fake' },
    temp: TEMP,
    run: () => {
      runs++;
    },
  });
  expect(await read()).toEqual({ ok: false, code: 'no-windows-folder', final: true });
  expect(runs).toBe(0);
  const { clock, states, live } = setUp([{ ok: false, code: 'no-windows-folder', final: true }]);
  await clock.advance(0);
  expect(states).toEqual(['off']);
  expect(live).toEqual([false]);
  expect(clock.pending()).toEqual([MIC_RETRY_MS]);
});

test("Anotaçaí's own paths are its path and its long one, which a short 8.3 name may hide", () => {
  const short = 'C:\\Users\\ANASOU~1\\AppData\\Local\\Programs\\Anotacai\\Anotacai.exe';
  const long = 'C:\\Users\\Ana Souza\\AppData\\Local\\Programs\\Anotacai\\Anotacai.exe';
  expect(ownPaths(short, (p) => (p === short ? long : p))).toEqual([short, long]);
  expect(ownPaths(long, (p) => p)).toEqual([long]);
  // A path the system cannot resolve is kept as it is.
  expect(
    ownPaths(short, () => {
      throw new Error('ENOENT');
    }),
  ).toEqual([short]);
});

test('the watcher leaves out every one of its own paths', async () => {
  const short = 'C:\\Users\\ANASOU~1\\Anotacai.exe';
  const long = 'C:\\Users\\Ana Souza\\Anotacai.exe';
  const clock = new Clock();
  const live: boolean[] = [];
  startWinMicWatch({
    read: async () => ok(registry([{ path: long, stop: '0x0' }])),
    timers: clock.timers,
    own: [short, long],
    live: (on) => live.push(on),
    state: () => {},
    log: () => {},
  });
  await clock.advance(0);
  expect(live).toEqual([false]);
});

// For the offer a registry that cannot be read is as good as an idle microphone. For stopping a recording
// because its call is over it is not: the last thing told is that it is not known, also when the microphone
// was live (a call in progress) at that moment.
test('a registry it cannot read says, last, that the microphone is not known; read again, it says what it is', async () => {
  const failed: MicRead = { ok: false, code: 'exit-1' };
  const { clock, said } = setUp([ok(IN_USE), failed, failed, failed, ok(IDLE)]);
  await clock.advance(MIC_POLL_MS * 3);
  expect(said).toEqual(['live', 'idle', 'unknown']);
  await clock.advance(MIC_RETRY_MS);
  // Idle now, which it had not said since it knew: told, so that who waits on it knows again.
  expect(said).toEqual(['live', 'idle', 'unknown', 'idle']);
});

test('while it stays unreadable the last word stays that it is not known', async () => {
  const failed: MicRead = { ok: false, code: 'exit-1' };
  const { clock, said } = setUp([ok(IN_USE), failed]);
  await clock.advance(MIC_POLL_MS * 3 + MIC_RETRY_MS * 3);
  expect(said.at(-1)).toBe('unknown');
  expect(said.filter((x) => x === 'live')).toHaveLength(1);
});

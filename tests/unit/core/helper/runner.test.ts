import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createHelperRunner, HelperError, helperEnv } from '../../../../src/core/helper/runner.ts';

const PATH = resolve('helper/bin/anotacai-helper');

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed: unknown[] = [];
  kill(signal: unknown) {
    this.killed.push(signal);
    return true;
  }
  print(...chunks: (string | Buffer)[]) {
    for (const c of chunks) this.stdout.emit('data', Buffer.from(c));
  }
}

function setup(over: { maxBytes?: number; throws?: Error } = {}) {
  const child = new FakeChild();
  const calls: unknown[][] = [];
  const run = createHelperRunner({
    path: PATH,
    env: { HOME: '/home/ana' },
    ...(over.maxBytes !== undefined && { maxBytes: over.maxBytes }),
    spawn: (...args) => {
      calls.push(args);
      if (over.throws) throw over.throws;
      return child;
    },
  }).run;
  return { child, calls, run };
}
const outcome = (p: Promise<string>) =>
  p.then(
    (text) => ({ text }),
    (e: unknown) => ({
      code: (e as HelperError).code,
      isHelperError: e instanceof HelperError,
      text: String(e),
    }),
  );

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test('starts the helper by absolute path, without a shell, with only the given environment', async () => {
  const { child, calls, run } = setup();
  const done = run(['calendar', 'status']);
  child.print('{}');
  child.emit('close', 0, null);
  expect(await done).toBe('{}');
  expect(calls).toEqual([
    [
      PATH,
      ['calendar', 'status'],
      { shell: false, windowsHide: true, env: { HOME: '/home/ana' }, stdio: ['ignore', 'pipe', 'ignore'] },
    ],
  ]);
});

test('refuses a relative path', () => {
  expect(() =>
    createHelperRunner({ path: 'anotacai-helper', env: {}, spawn: () => new FakeChild() }),
  ).toThrow(/absolute/);
});

test('a letter split over two chunks survives', async () => {
  const { child, run } = setup();
  const done = run([]);
  const bytes = Buffer.from('reunião');
  child.print(bytes.subarray(0, 6), bytes.subarray(6));
  child.emit('close', 0, null);
  expect(await done).toBe('reunião');
});

test('an answer with an exit code is still an answer: the error is in the JSON', async () => {
  const { child, run } = setup();
  const done = run([]);
  child.print('{"error":"needs-auth"}');
  child.emit('close', 3, null);
  expect(await done).toBe('{"error":"needs-auth"}');
});

test('after 15 s the helper is killed', async () => {
  const { child, run } = setup();
  const done = outcome(run([]));
  await vi.advanceTimersByTimeAsync(14_999);
  expect(child.killed).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(await done).toMatchObject({ code: 'timeout', isHelperError: true });
  expect(child.killed).toEqual(['SIGKILL']);
});

test('a finished helper leaves no timer behind', async () => {
  const { child, run } = setup();
  const done = run([]);
  child.print('{}');
  child.emit('close', 0, null);
  await done;
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(child.killed).toEqual([]);
});

test('more than the cap is refused and the helper killed', async () => {
  const { child, run } = setup({ maxBytes: 10 });
  const done = outcome(run([]));
  child.print('12345', '67890');
  expect(child.killed).toEqual([]);
  child.print('1');
  expect(await done).toMatchObject({ code: 'too-large' });
  expect(child.killed).toEqual(['SIGKILL']);
  expect(vi.getTimerCount()).toBe(0);
});

test('the cap is 20 MB', async () => {
  const { child, run } = setup();
  const done = outcome(run([]));
  child.stdout.emit('data', Buffer.alloc(20 * 1024 * 1024));
  expect(child.killed).toEqual([]);
  child.print('1');
  expect(await done).toMatchObject({ code: 'too-large' });
});

test.each(['stdout', 'stderr'] as const)('a broken %s pipe rejects and kills the helper', async (pipe) => {
  const { child, run } = setup();
  const done = outcome(run([]));
  child.print('{"version":1');
  child[pipe].emit('error', Object.assign(new Error(`read ${PATH}`), { code: 'ENOENT' }));
  const got = await done;
  expect(got).toMatchObject({ code: 'pipe', isHelperError: true });
  expect(got.text).not.toContain(PATH);
  expect(child.killed).toEqual(['SIGKILL']);
  expect(vi.getTimerCount()).toBe(0);
});

test('a pipe that breaks after the answer changes nothing', async () => {
  const { child, run } = setup();
  const done = run([]);
  child.print('{}');
  child.emit('close', 0, null);
  expect(await done).toBe('{}');
  expect(() => child.stdout.emit('error', new Error('late'))).not.toThrow();
});

test('a helper without a stderr pipe works', async () => {
  const { child, run } = setup();
  Object.assign(child, { stderr: null });
  const done = run([]);
  child.print('{}');
  child.emit('close', 0, null);
  expect(await done).toBe('{}');
});

test.each(['ENOENT', 'EACCES'])('a spawn error keeps its code %s and not the path', async (code) => {
  const { child, run } = setup();
  const done = outcome(run([]));
  child.emit('error', Object.assign(new Error(`spawn ${PATH} ${code}`), { code }));
  const got = await done;
  expect(got).toMatchObject({ code, isHelperError: true });
  expect(got.text).not.toContain(PATH);
  expect(vi.getTimerCount()).toBe(0);
});

test('a spawn that throws rejects', async () => {
  const { run } = setup({ throws: Object.assign(new Error('x'), { code: 'ENOENT' }) });
  expect(await outcome(run([]))).toMatchObject({ code: 'ENOENT', isHelperError: true });
});

test.each([
  ['a crash, even after output', '{"version":1}', null, 'SIGTRAP'],
  ['no output', '', 0, null],
])('%s rejects', async (_name, printed, exit, signal) => {
  const { child, run } = setup();
  const done = outcome(run([]));
  if (printed) child.print(printed);
  child.emit('close', exit, signal);
  expect(await done).toMatchObject({ code: 'crashed' });
});

test('the environment is the short list of names the helper needs', () => {
  expect(
    helperEnv({
      HOME: '/home/ana',
      USER: 'ana',
      LOGNAME: 'ana',
      TMPDIR: '/t',
      PATH: '/bin',
      TZ: 'UTC',
      DYLD_INSERT_LIBRARIES: 'x',
      ANTHROPIC_API_KEY: 'x',
    }),
  ).toEqual({ HOME: '/home/ana', USER: 'ana', TMPDIR: '/t' });
  expect(helperEnv({})).toEqual({});
});

test('closed, it kills every helper that runs, and starts no more', async () => {
  const children: FakeChild[] = [];
  let calls = 0;
  const runner = createHelperRunner({
    path: PATH,
    env: {},
    spawn: () => {
      calls++;
      const child = new FakeChild();
      children.push(child);
      return child;
    },
  });
  const done = runner.run(['a']);
  children[0]?.print('{}');
  children[0]?.emit('close', 0, null);
  await done;
  const results: unknown[] = [];
  for (const args of [['b'], ['c']]) void outcome(runner.run(args)).then((r) => results.push(r));
  runner.close();
  runner.close();
  await vi.advanceTimersByTimeAsync(0);
  expect(results).toEqual([
    expect.objectContaining({ code: 'closed' }),
    expect.objectContaining({ code: 'closed' }),
  ]);
  expect(children.map((c) => c.killed)).toEqual([[], ['SIGKILL'], ['SIGKILL']]);
  expect(vi.getTimerCount()).toBe(0);
  let after: unknown;
  void outcome(runner.run(['d'])).then((r) => {
    after = r;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(after).toMatchObject({ code: 'closed', isHelperError: true });
  expect(calls).toBe(3);
});

// `paste` takes its text on stdin, never as an argument, which any process on the Mac may read.
class InputChild extends FakeChild {
  stdin = Object.assign(new EventEmitter(), {
    written: [] as string[],
    ended: false,
    end(text: string) {
      this.written.push(text);
      this.ended = true;
    },
  });
}

test('with input, stdin is a pipe that gets the text and is closed; the text is never an argument', async () => {
  const child = new InputChild();
  const calls: unknown[][] = [];
  const { run } = createHelperRunner({
    path: PATH,
    env: {},
    spawn: (...args) => {
      calls.push(args);
      return child;
    },
  });
  const done = run(['paste'], 'Olá, pessoal');
  expect(calls).toEqual([
    [PATH, ['paste'], { shell: false, windowsHide: true, env: {}, stdio: ['pipe', 'pipe', 'ignore'] }],
  ]);
  expect(child.stdin.written).toEqual(['Olá, pessoal']);
  expect(child.stdin.ended).toBe(true);
  child.print('{"pasted":true}');
  child.emit('close', 0, null);
  expect(await done).toBe('{"pasted":true}');
});

test('a stdin that fails is a pipe error, and the helper is killed', async () => {
  const child = new InputChild();
  const { run } = createHelperRunner({ path: PATH, env: {}, spawn: () => child });
  const done = outcome(run(['paste'], 'texto'));
  child.stdin.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' }));
  expect(await done).toMatchObject({ code: 'pipe', isHelperError: true });
  expect(child.killed).toEqual(['SIGKILL']);
});

test('a child without a stdin to write to is a pipe error', async () => {
  const { child, run } = setup();
  const done = outcome(run(['paste'], 'texto'));
  expect(await done).toMatchObject({ code: 'pipe' });
  expect(child.killed).toEqual(['SIGKILL']);
});

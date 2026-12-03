import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import type { ServiceEvent } from '../../../src/core/stt/service.ts';

class Child extends EventEmitter {
  pid: number | undefined = 4_000_001;
  posted: unknown[] = [];
  postMessage(m: unknown): void {
    this.posted.push(m);
  }
}
const children: Child[] = [];
const fork = vi.fn((..._args: unknown[]) => {
  const c = new Child();
  children.push(c);
  return c;
});
vi.mock('electron', () => ({ utilityProcess: { fork: (...a: unknown[]) => fork(...a) } }));
const { createSttService, sttEnv } = await import('../../../src/main/services/sttService.ts');

const killed: unknown[][] = [];
beforeEach(() => {
  children.length = 0;
  killed.length = 0;
  fork.mockClear();
  vi.restoreAllMocks();
  vi.spyOn(process, 'kill').mockImplementation((...a) => {
    killed.push(a);
    return true;
  });
});

const service = (events: ServiceEvent[] = []) =>
  createSttService({
    modelsDir: '/models',
    entry: '/app/stt.js',
    emit: (e) => events.push(e),
    cuts: () => [],
    isHeld: () => false,
  });
const first = (): Child => {
  const [c] = children;
  if (!c) throw new Error('nothing was started');
  return c;
};
const turn = () => new Promise((done) => setTimeout(done, 20));

test('the process gets the models folder, no output and a small environment', () => {
  service().load('parakeet-v3');
  expect(fork).toHaveBeenCalledTimes(1);
  const [entry, args, options] = fork.mock.calls[0] as [string, string[], { env: object; stdio: string }];
  expect([entry, args, options.stdio]).toEqual(['/app/stt.js', ['/models'], 'ignore']);
  expect(options.env).toEqual(sttEnv(process.env));
  expect(first().posted).toEqual([{ type: 'load', model: 'parakeet-v3' }]);
});

test('the models folder is read at each start, so the folder the setup answered is the one loaded', () => {
  let dir = '/models';
  const s = createSttService({
    modelsDir: () => dir,
    entry: '/app/stt.js',
    emit: () => {},
    cuts: () => [],
    isHeld: () => false,
  });
  dir = '/real/models';
  s.load('parakeet-v3');
  expect((fork.mock.calls[0] as unknown[])[1]).toEqual(['/real/models']);
});

test('nothing that brings code from outside is in the environment', () => {
  expect(
    sttEnv({
      HOME: '/h',
      SystemRoot: 'C:\\W',
      NODE_OPTIONS: '--require x',
      DYLD_INSERT_LIBRARIES: 'x',
      LD_PRELOAD: 'x',
      PATH: '/b',
      ANTHROPIC_API_KEY: 'x',
    }),
  ).toEqual({ HOME: '/h', SystemRoot: 'C:\\W' });
});

test('a process that is not wanted any more is killed, also one that is not up yet', () => {
  const s = service();
  s.load('parakeet-v3');
  const c = first();
  s.unload();
  expect(killed).toEqual([[4_000_001, 'SIGKILL']]);
  s.load('parakeet-v3');
  const late = children[1] as Child;
  late.pid = undefined;
  s.unload();
  expect(killed).toHaveLength(1);
  late.pid = 4_000_002;
  late.emit('spawn');
  expect(killed[1]).toEqual([4_000_002, 'SIGKILL']);
  expect(c.posted).toHaveLength(1);
});

test('a process that has exited is not killed by its number, which may be another one by now', () => {
  const s = service();
  s.load('parakeet-v3');
  first().emit('spawn');
  first().emit('exit', 1);
  s.unload();
  expect(killed).toEqual([]);
});

test('a process that is up and wanted is left alone', () => {
  service().load('parakeet-v3');
  first().emit('spawn');
  expect(killed).toEqual([]);
});

test('the audio of a session comes from its files, whole samples only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-glue-'));
  const me = Int16Array.from({ length: 1000 }, (_, i) => i - 500);
  writeFileSync(join(dir, 'me.pcm'), Buffer.concat([Buffer.from(me.buffer), Buffer.from([7])]));
  const events: ServiceEvent[] = [];
  const s = service(events);
  s.load('parakeet-v3');
  s.catchUp({ sessionId: 's', dir });
  first().emit('message', { type: 'ready' });
  await vi.waitFor(() => expect(first().posted).toHaveLength(2));
  expect(first().posted[1]).toEqual({ type: 'audio', sessionId: 's', channel: 'me', pcm: me, offsetSec: 0 });
  first().emit('message', { type: 'progress', sessionId: 's', channel: 'me', samples: 1000 });
  await vi.waitFor(() => expect(first().posted).toHaveLength(3));
  expect(first().posted[2]).toEqual({ type: 'flush', sessionId: 's' });
  first().emit('message', { type: 'done', sessionId: 's' });
  expect(events).toEqual([
    { type: 'model', state: 'ready' },
    { type: 'done', sessionId: 's', phrases: [] },
  ]);
  s.stop();
});

test('a live file that is shorter than was said gives what it has', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-glue-'));
  writeFileSync(join(dir, 'others.pcm'), Buffer.alloc(2 * 300 + 1));
  const s = service();
  s.load('parakeet-v3');
  s.live({ sessionId: 's', dir });
  first().emit('message', { type: 'ready' });
  s.audio('s', 'others', 900);
  await vi.waitFor(() => expect(first().posted).toHaveLength(2));
  expect((first().posted[1] as { pcm: Int16Array }).pcm.length).toBe(300);
  s.stop();
});

test('a folder in place of a file is a failure with a code', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-glue-'));
  const events: ServiceEvent[] = [];
  const s = service(events);
  s.load('parakeet-v3');
  s.live({ sessionId: 's', dir });
  first().emit('message', { type: 'ready' });
  s.audio('s', 'me', 10);
  await vi.waitFor(() => expect(events).toHaveLength(2));
  expect(events[1]).toEqual({ type: 'failed', sessionId: 's', reason: 'audio', detail: 'ENOENT' });
  s.stop();
});

test('a process that exits is started again a little later', async () => {
  const s = service();
  s.load('parakeet-v3');
  first().emit('exit', 1);
  await turn();
  expect(children).toHaveLength(1);
  await vi.waitFor(() => expect(children).toHaveLength(2), { timeout: 3000 });
  s.stop();
});

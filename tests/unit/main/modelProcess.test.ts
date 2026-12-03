import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { SetupProgress } from '../../../src/core/firstRun/modelSetup.ts';

class Child extends EventEmitter {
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
const { createModelProcess } = await import('../../../src/main/services/modelProcess.ts');

// A real models folder: what the process answers is checked against the disk.
const ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'anotacai-model-process-')));
const MODELS = join(ROOT, 'models');
const ELSEWHERE = join(ROOT, 'elsewhere');
mkdirSync(join(MODELS, 'inner'), { recursive: true });
mkdirSync(ELSEWHERE);

beforeEach(() => {
  children.length = 0;
  fork.mockClear();
});

const ensure = () =>
  createModelProcess({ entry: '/app/modelWorker.js', modelsDir: MODELS, env: { HOME: '/h' } });
const child = (i = 0): Child => {
  const c = children[i];
  if (!c) throw new Error('nothing was started');
  return c;
};
const outcome = (p: Promise<string>) =>
  p.then(
    (dir) => `done ${dir}`,
    (e: { code?: string }) => `failed ${e.code}`,
  );
const turn = () => new Promise((done) => setTimeout(done, 0));

test('the download runs in a process of its own, with the models folder and only the environment given', () => {
  const port = ensure();
  void port(() => {}, new AbortController().signal);
  expect(fork).toHaveBeenCalledWith('/app/modelWorker.js', [MODELS], {
    serviceName: 'Anotacai model download',
    stdio: 'ignore',
    env: { HOME: '/h' },
  });
  expect(child().posted).toEqual([{ type: 'start', n: 1 }]);
});

test('progress and the answer of its own number reach the caller, and nothing else does', async () => {
  const port = ensure();
  const seen: SetupProgress[] = [];
  const first = outcome(port((p) => seen.push(p), new AbortController().signal));
  child().emit('message', { type: 'progress', n: 1, phase: 'download', done: 5, total: 10 });
  child().emit('message', { type: 'progress', n: 2, phase: 'download', done: 9, total: 10 });
  child().emit('message', { type: 'done', n: 2, dir: MODELS });
  child().emit('message', { type: 'progress', n: 1, phase: 'download', done: 6, total: 10, path: '/x' });
  child().emit('message', 'done');
  await turn();
  expect(seen).toEqual([{ phase: 'download', done: 5, total: 10 }]);
  child().emit('message', { type: 'done', n: 1, dir: MODELS });
  expect(await first).toBe(`done ${MODELS}`);
});

test('a failure comes with its code', async () => {
  const port = ensure();
  const first = outcome(port(() => {}, new AbortController().signal));
  child().emit('message', { type: 'failed', n: 1, code: 'checksum' });
  expect(await first).toBe('failed checksum');
});

test('a pause cancels its own number, and the answer says when its files are closed', async () => {
  const port = ensure();
  const controller = new AbortController();
  const first = outcome(port(() => {}, controller.signal));
  controller.abort();
  expect(child().posted).toEqual([
    { type: 'start', n: 1 },
    { type: 'cancel', n: 1 },
  ]);
  const second = outcome(port(() => {}, new AbortController().signal));
  expect(children).toHaveLength(1);
  expect(child().posted.at(-1)).toEqual({ type: 'start', n: 2 });
  child().emit('message', { type: 'failed', n: 1, code: 'cancelled' });
  child().emit('message', { type: 'done', n: 2, dir: MODELS });
  expect([await first, await second]).toEqual(['failed cancelled', `done ${MODELS}`]);
});

test('an aborted signal starts nothing', async () => {
  const port = ensure();
  const controller = new AbortController();
  controller.abort();
  expect(await outcome(port(() => {}, controller.signal))).toBe('failed cancelled');
  expect(fork).not.toHaveBeenCalled();
});

test('a process that ends fails what runs, and the next download starts another', async () => {
  const port = ensure();
  const first = outcome(port(() => {}, new AbortController().signal));
  child().emit('exit', 1);
  expect(await first).toBe('failed worker');
  const second = outcome(port(() => {}, new AbortController().signal));
  expect(children).toHaveLength(2);
  expect(child(1).posted).toEqual([{ type: 'start', n: 2 }]);
  // What the old one says after its end changes nothing.
  child(0).emit('message', { type: 'done', n: 2, dir: MODELS });
  child(1).emit('message', { type: 'failed', n: 2, code: 'network' });
  expect(await second).toBe('failed network');
});

test('a process that cannot start is a failure', async () => {
  fork.mockImplementationOnce(() => {
    throw new Error('EAGAIN');
  });
  const port = ensure();
  expect(await outcome(port(() => {}, new AbortController().signal))).toBe('failed worker');
});

describe('the folder the process answers', () => {
  const answered = async (dir: string) => {
    const port = ensure();
    const first = outcome(port(() => {}, new AbortController().signal));
    child().emit('message', { type: 'done', n: 1, dir });
    return first;
  };

  test('is taken when it is the models folder given to the process, or inside it', async () => {
    expect(await answered(MODELS)).toBe(`done ${MODELS}`);
    children.length = 0;
    expect(await answered(join(MODELS, 'inner'))).toBe(`done ${join(MODELS, 'inner')}`);
  });

  test('naming another folder is a failed setup, and nothing is loaded from it', async () => {
    expect(await answered(ELSEWHERE)).toBe('failed disk');
  });

  test('naming a folder that climbs out is a failed setup', async () => {
    expect(await answered(join(MODELS, '..', 'elsewhere'))).toBe('failed disk');
  });

  test('naming a link inside it that leads out is a failed setup', async (ctx) => {
    const link = join(MODELS, 'out');
    try {
      symlinkSync(ELSEWHERE, link, 'dir');
    } catch {
      ctx.skip(); // Windows without the right to make links
    }
    expect(await answered(link)).toBe('failed disk');
  });

  test('naming a folder that is not there is a failed setup', async () => {
    expect(await answered(join(ROOT, 'missing'))).toBe('failed disk');
  });
});

test('a process for the speaker models asks for that set', () => {
  const port = createModelProcess({
    entry: '/app/modelWorker.js',
    modelsDir: MODELS,
    env: {},
    set: 'speakers',
  });
  void port(() => {}, new AbortController().signal);
  expect(child().posted).toEqual([{ type: 'start', n: 1, set: 'speakers' }]);
});

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { bundleMcp } from '../../../scripts/mcp-bundle.ts';
import { createConnect } from '../../../src/main/connect.ts';

let dir: string;
let bundle: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'anotacai-connect-'));
  bundle = await bundleMcp(join(dir, 'out'));
}, 30_000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// The paths are this computer's, so the platform is too: a Windows path is no full path to the Mac's rules.
const windows = process.platform === 'win32';
const platform = windows ? 'win32' : 'darwin';
const systemRoot = process.env.SystemRoot;

function setUp(over: Partial<Parameters<typeof createConnect>[0]> = {}) {
  const copied: string[] = [];
  const connect = createConnect({
    platform,
    // Windows starts no program without SystemRoot, which is all the server gets of the environment there.
    env: { ANOTACAI_SECRET: 'x', PATH: '/bin', ...(windows && systemRoot ? { SystemRoot: systemRoot } : {}) },
    scriptPath: bundle,
    agendaPath: join(dir, 'data', '.anotacai-agenda.json'),
    notesFolder: () => join(dir, 'notes'),
    copy: (text) => copied.push(text),
    findNode: async () => ({
      node: { path: process.execPath, version: process.version },
      looked: [process.execPath],
    }),
    ...over,
  });
  return { connect, copied };
}

test('the view has the entries to paste and never what is only for the test', async () => {
  const { connect } = setUp();
  const view = await connect.handlers['settings:connect']();
  if (!view.ok) throw new Error(view.reason);
  expect(view.entries.map((e) => e.id)).toEqual(
    windows
      ? ['claude-code-powershell', 'claude-code-cmd', 'claude-code-json', 'claude-desktop']
      : ['claude-code-posix', 'claude-code-json', 'claude-desktop'],
  );
  expect(view.node).toBe(`${process.execPath} (${process.version})`);
  expect(Object.keys(view).sort()).toEqual(['entries', 'node', 'ok']);
});

test('without Node it says so and where it looked', async () => {
  const { connect } = setUp({ findNode: async () => ({ looked: ['/opt/homebrew/bin/node'] }) });
  const view = await connect.handlers['settings:connect']();
  expect(view.ok).toBe(false);
  expect(view).toMatchObject({ looked: ['/opt/homebrew/bin/node'] });
  expect(await connect.handlers['settings:connect-test']()).toEqual({
    ok: false,
    message: view.ok ? '' : view.reason,
  });
});

test('copy puts exactly the text of that entry on the clipboard, and nothing for an unknown one', async () => {
  const { connect, copied } = setUp();
  const view = await connect.handlers['settings:connect']();
  if (!view.ok) throw new Error(view.reason);
  expect(await connect.handlers['settings:connect-copy']('claude-desktop')).toBe(true);
  expect(copied).toEqual([view.entries.find((e) => e.id === 'claude-desktop')?.text]);
  // The entry of the other system is not offered here.
  for (const bad of [windows ? 'claude-code-posix' : 'claude-code-cmd', 'x', '__proto__', 7, undefined])
    expect(await connect.handlers['settings:connect-copy'](bad as never)).toBe(false);
  expect(copied.length).toBe(1);
});

test('the test button starts the bundled server once and says it answered', async () => {
  const { connect } = setUp();
  expect(await connect.handlers['settings:connect-test']()).toEqual({
    ok: true,
    message: 'The server answered with its 5 tools.',
  });
}, 10_000);

test('the server gets none of the app environment', async () => {
  const fake = join(dir, 'env.mjs');
  // Windows itself gives every program it starts a PATH (libuv copies the few names the system needs from
  // the parent), so there only the app's own names can be looked for.
  const none = windows
    ? 'process.env.ANOTACAI_SECRET === undefined'
    : 'process.env.ANOTACAI_SECRET === undefined && process.env.PATH === undefined';
  writeFileSync(fake, `process.exit(${none} ? 2 : 1);`);
  const { connect } = setUp({ scriptPath: fake });
  expect(await connect.handlers['settings:connect-test']()).toEqual({
    ok: false,
    message: 'The server refused its arguments (exit code 2).',
  });
});

test('a server that never answers is stopped at the time limit', async () => {
  const fake = join(dir, 'hang.mjs');
  writeFileSync(fake, 'setInterval(() => {}, 1000);');
  const { connect } = setUp({ scriptPath: fake, timeoutMs: 300 });
  const started = Date.now();
  expect(await connect.handlers['settings:connect-test']()).toEqual({
    ok: false,
    message: 'The server did not answer within 10 seconds.',
  });
  expect(Date.now() - started).toBeLessThan(5000);
});

/** Whether a process is still there. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pidOf = async (file: string): Promise<number> => {
  for (let i = 0; i < 100; i++) {
    try {
      return Number(readFileSync(file, 'utf8'));
    } catch {
      await new Promise((r) => setTimeout(r, 20));
    }
  }
  throw new Error('no pid');
};

test('at the time limit the server is really stopped', async () => {
  const fake = join(dir, 'hang-pid.mjs');
  const pidFile = join(dir, 'hang.pid');
  writeFileSync(
    fake,
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`,
  );
  // The fake writes its pid as it starts; on a loaded machine Node takes over a second to start, so the limit
  // leaves it the time to, then stops it.
  const { connect } = setUp({ scriptPath: fake, timeoutMs: 3000 });
  expect((await connect.handlers['settings:connect-test']()).ok).toBe(false);
  const pid = await pidOf(pidFile);
  await expect.poll(() => alive(pid), { timeout: 1000 }).toBe(false);
});

// Windows has no signal a program can ignore: the first stop ends it at once.
test.skipIf(windows)(
  'a server that ignores SIGTERM is killed 2 s later',
  async () => {
    const fake = join(dir, 'stubborn.mjs');
    const pidFile = join(dir, 'stubborn.pid');
    writeFileSync(
      fake,
      `import { writeFileSync } from 'node:fs'; process.on('SIGTERM', () => {}); writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`,
    );
    // The fake writes its pid as it starts; on a loaded machine Node takes over a second to start, so the limit
    // leaves it the time to, then stops it.
    const { connect } = setUp({ scriptPath: fake, timeoutMs: 3000 });
    expect((await connect.handlers['settings:connect-test']()).ok).toBe(false);
    const pid = await pidOf(pidFile);
    const ended = Date.now();
    expect(alive(pid)).toBe(true);
    await expect.poll(() => alive(pid), { timeout: 4000 }).toBe(false);
    expect(Date.now() - ended).toBeGreaterThan(1500);
  },
  10_000,
);

test('a Node that cannot be started is told', async () => {
  const { connect } = setUp({
    findNode: async () => ({ node: { path: join(dir, 'no-node'), version: 'v22.0.0' }, looked: [] }),
  });
  expect(await connect.handlers['settings:connect-test']()).toEqual({
    ok: false,
    message: 'Node could not be started.',
  });
});

test('two presses at once run the server once', async () => {
  const { connect } = setUp();
  const [a, b] = await Promise.all([
    connect.handlers['settings:connect-test'](),
    connect.handlers['settings:connect-test'](),
  ]);
  expect(a).toBe(b);
}, 10_000);

import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, expect, test } from 'vitest';

// scripts/ci-local.sh is the merge gate. It is run here as it is, in a repository made for the test, with
// stand-ins on the PATH for what it starts (npm, gh, gitleaks, sw_vers): each writes what it was asked.
const posix = process.platform !== 'win32';
const made: string[] = [];
function temporary(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const STAND_INS: Record<string, string> = {
  // One line per call, with what CI was for it. `npm run check` waits when the test asks, to be stopped, and
  // then ends with an error, as a tool that was stopped does: one that ended well would have bash go on.
  npm: `echo "npm $* CI=\${CI:-unset}" >> "$CALLS"
if [ "$*" = "run check" ] && [ -n "\${WAIT_AT_CHECK:-}" ]; then sleep 60; exit 1; fi
if [ "$*" = "run e2e" ]; then echo "  73 passed (3.1m)"; fi
exit 0`,
  // Says when it was asked, then what it was asked: between the two it waits when the test wants to stop it there.
  gh: `echo "asked $*" >> "$CALLS"
case "$*" in *"state=\${GH_WAIT_AT:-none} "*) sleep 2 ;; esac
echo "gh $*" >> "$CALLS"
exit "\${GH_EXIT:-0}"`,
  gitleaks: `echo "gitleaks" >> "$CALLS"`,
  sw_vers: 'echo 27.0',
};

type World = { root: string; calls: string; env: NodeJS.ProcessEnv };

function world(more: Record<string, string> = {}): World {
  const root = temporary('anotacai-ci-local-');
  const bin = temporary('anotacai-ci-local-bin-');
  for (const [name, body] of Object.entries(STAND_INS)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  mkdirSync(join(root, 'scripts'));
  copyFileSync('scripts/ci-local.sh', join(root, 'scripts', 'ci-local.sh'));
  const calls = join(bin, 'calls');
  writeFileSync(calls, '');
  // Nothing of the developer's git: no hooks, no signing, and no repository named by a hook that runs the tests.
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    CALLS: calls,
    ...more,
  };
  for (const name of Object.keys(env)) if (name === 'CI' || name.startsWith('GIT_')) delete env[name];
  env.GIT_CONFIG_GLOBAL = '/dev/null';
  env.GIT_CONFIG_NOSYSTEM = '1';
  const git = (...args: string[]) => {
    const done = spawnSync('git', args, { cwd: root, env, encoding: 'utf8' });
    expect(done.status, done.stderr).toBe(0);
  };
  git('init', '-q');
  git('add', 'scripts/ci-local.sh');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'first');
  return { root, calls, env };
}

const run = (w: World, ...args: string[]) =>
  spawnSync('bash', ['scripts/ci-local.sh', ...args], { cwd: w.root, env: w.env, encoding: 'utf8' });
const calls = (w: World) => readFileSync(w.calls, 'utf8').split('\n').filter(Boolean);
const states = (w: World) =>
  calls(w)
    .filter((line) => line.startsWith('gh '))
    .map((line) => /state=(\w+)/.exec(line)?.[1]);

test.runIf(posix)('a green run sets pending, then success, and says it passed', () => {
  const w = world();
  const done = run(w);
  expect(done.status, done.stdout + done.stderr).toBe(0);
  expect(states(w)).toEqual(['pending', 'success']);
  expect(done.stdout).toContain('ci-local: passed');
});

// playwright.config.ts forbids test.only when CI is set, and nothing else set it: one test.only left in a spec
// would have hidden every other end-to-end test behind a green status.
test.runIf(posix)('the tests run with CI set, the builds and the rest without', () => {
  const w = world();
  expect(run(w).status).toBe(0);
  expect(calls(w)).toContain('npm run e2e CI=1');
  // tests/unit/mcp/server.test.ts gives its time limits 5 s with CI and 1 s without: under this run's load the
  // 1 s was passed twice in a day (1,570 and 1,411 ms).
  expect(calls(w)).toContain('npm run check CI=1');
  // electron-builder reads CI too.
  expect(calls(w)).toContain('npm run dist:mac CI=unset');
  expect(calls(w)).toContain('npm run dist:e2e CI=unset');
  expect(calls(w)).toContain('npm ci --no-audit --no-fund CI=unset');
});

test.runIf(posix)('playwright refuses a test.only when CI is set', () => {
  const dir = temporary('anotacai-ci-only-');
  copyFileSync('playwright.config.ts', join(dir, 'playwright.config.ts'));
  mkdirSync(join(dir, 'tests', 'e2e'), { recursive: true });
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(
    join(dir, 'tests', 'e2e', 'one.spec.ts'),
    "import { test } from '@playwright/test';\ntest.only('one', () => {});\ntest('two', () => {});\n",
  );
  const cli = resolve(createRequire(import.meta.url).resolve('@playwright/test/cli'));
  const play = (ci: string | undefined) => {
    const env: NodeJS.ProcessEnv = { ...process.env, NODE_PATH: resolve('node_modules') };
    delete env.CI;
    if (ci !== undefined) env.CI = ci;
    return spawnSync(process.execPath, [cli, 'test'], { cwd: dir, env, encoding: 'utf8' });
  };
  const refused = play('1');
  expect(refused.status).not.toBe(0);
  expect(refused.stdout + refused.stderr).toMatch(/test\.only|focused/i);
  expect(play(undefined).status).toBe(0);
});

test.runIf(posix)('a status that cannot be set stops the run before anything is built', () => {
  const w = world({ GH_EXIT: '1' });
  const done = run(w);
  expect(done.status).not.toBe(0);
  expect(done.stdout).not.toContain('ci-local: passed');
  expect(calls(w).filter((line) => line.startsWith('npm '))).toEqual([]);
});

test.runIf(posix)('with --no-status nothing is told to GitHub and the run still passes', () => {
  const w = world({ GH_EXIT: '1' });
  const done = run(w, '--no-status');
  expect(done.status, done.stdout + done.stderr).toBe(0);
  expect(states(w)).toEqual([]);
});

/** The script as a group of its own, as a terminal runs it; `stop` signals the script and what it started. */
function started(w: World) {
  const child = spawn('bash', ['scripts/ci-local.sh'], { cwd: w.root, env: w.env, detached: true });
  const pid = child.pid;
  if (pid === undefined) throw new Error('the script did not start');
  running.add(pid);
  const ended = new Promise<number | null>((done) =>
    child.on('exit', (code) => {
      running.delete(pid);
      done(code);
    }),
  );
  return { ended, stop: () => process.kill(-pid, 'SIGINT') };
}
const running = new Set<number>();
afterEach(() => {
  // A test that failed half way leaves nothing running: later it would find the real npm and gh on the PATH.
  for (const pid of running) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // gone already
    }
  }
  running.clear();
});
const asked = (w: World, state: string) =>
  calls(w).some((l) => l.startsWith('asked ') && l.includes(`state=${state} `));

// How a stopped run ends: 130 from the handler of the stop, or 1 when the step that was stopped is told as failed
// before that handler runs (8 of 240 stopped runs, measured). Either way `failure` is on the commit.
const STOPPED = [1, 130];

// Before, a run that was stopped (Control+C, a closed terminal) left "pending" on the commit for good.
test.runIf(posix)('a run that is stopped leaves failure on the commit, not pending', async () => {
  const w = world({ WAIT_AT_CHECK: '1' });
  const run = started(w);
  await expect.poll(() => calls(w).includes('npm run check CI=1'), { timeout: 10_000 }).toBe(true);
  run.stop();
  expect(STOPPED).toContain(await run.ended);
  expect(states(w)).toEqual(['pending', 'failure']);
});

test.runIf(posix)(
  'a second stop, while the first is being told, does not cut the telling short',
  async () => {
    const w = world({ WAIT_AT_CHECK: '1', GH_WAIT_AT: 'failure' });
    const run = started(w);
    await expect.poll(() => calls(w).includes('npm run check CI=1'), { timeout: 10_000 }).toBe(true);
    run.stop();
    await expect.poll(() => asked(w, 'failure'), { timeout: 10_000 }).toBe(true);
    run.stop();
    expect(STOPPED).toContain(await run.ended);
    expect(states(w)).toEqual(['pending', 'failure']);
  },
);

test.runIf(posix)('a stop while a failed step is being told leaves that failure, told once', async () => {
  const w = world({ GH_WAIT_AT: 'failure' });
  const bin = (w.env.PATH ?? '').split(':')[0] ?? '';
  writeFileSync(join(bin, 'gitleaks'), '#!/bin/sh\necho "gitleaks" >> "$CALLS"\nexit 1\n');
  const run = started(w);
  await expect.poll(() => asked(w, 'failure'), { timeout: 10_000 }).toBe(true);
  run.stop();
  expect(await run.ended).toBe(1);
  expect(states(w)).toEqual(['pending', 'failure']);
  expect(calls(w).filter((l) => l.startsWith('asked ') && l.includes('state=failure '))).toHaveLength(1);
});

test.runIf(posix)('a stop while success is being told leaves success', async () => {
  const w = world({ GH_WAIT_AT: 'success' });
  const run = started(w);
  await expect.poll(() => asked(w, 'success'), { timeout: 10_000 }).toBe(true);
  run.stop();
  expect(await run.ended).toBe(0);
  expect(states(w)).toEqual(['pending', 'success']);
});

test.runIf(posix)('a step that fails sets failure once', () => {
  const w = world();
  const bin = (w.env.PATH ?? '').split(':')[0] ?? '';
  writeFileSync(join(bin, 'gitleaks'), '#!/bin/sh\necho "gitleaks" >> "$CALLS"\nexit 1\n');
  const done = run(w);
  expect(done.status).toBe(1);
  expect(states(w)).toEqual(['pending', 'failure']);
  expect(calls(w)).not.toContain('npm run dist:mac CI=unset');
});

// A warning that does not fail the run is read by nobody: the last green run had 15 of them.
test('the lint command of package.json fails on a warning', () => {
  const lint: string = JSON.parse(readFileSync('package.json', 'utf8')).scripts.lint;
  const [tool, ...args] = lint.split(' ');
  expect(tool).toBe('biome');
  const dir = temporary('anotacai-ci-lint-');
  copyFileSync('biome.json', join(dir, 'biome.json'));
  mkdirSync(join(dir, 'src'));
  const bin = resolve(createRequire(import.meta.url).resolve('@biomejs/biome/bin/biome'));
  const check = (source: string) => {
    writeFileSync(join(dir, 'src', 'a.ts'), source);
    return spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8' });
  };
  expect(check('export const a = 1;\n').status).toBe(0);
  // The comma operator is a warning of the recommended rules: before, it passed.
  const warned = check('export const a = (b: number[]) => (b.push(1), b);\n');
  expect(warned.stdout + warned.stderr).toContain('noCommaOperator');
  expect(warned.status).toBe(1);
});

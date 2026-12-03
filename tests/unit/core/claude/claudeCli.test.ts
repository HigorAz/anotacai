import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, test } from 'vitest';
import {
  type CliOptions,
  checkCliPath,
  claudeCliBackend,
  cliEnv,
  missingFlags,
} from '../../../../src/core/claude/backends/claudeCli.ts';
import type { Usage } from '../../../../src/core/claude/summarizer.ts';
import { codeOf, GOOD } from './support.ts';

const isWin = process.platform === 'win32';
const FLAGS = [
  '--print',
  '--tools',
  '--no-session-persistence',
  '--output-format',
  '--strict-mcp-config',
  '--restricted',
  '--safe-mode',
  '--system-prompt',
  '--json-schema',
];
const HELP = [
  'Usage: claude [options]',
  '',
  'Options:',
  ...FLAGS.map((f) => (f === '--print' ? '  -p, --print       Print' : `  ${f} <value>   text`)),
  '  --model <model>   Model',
  '  --verbose',
].join('\n');
const p = { system: 'SYSTEM TEXT', user: 'MEETING TEXT <<<a>>>\n"quotes" $(x) `y` %PATH% & | é' };
const live = () => new AbortController().signal;
const result = (change: object = {}) =>
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: JSON.stringify(GOOD),
    ...change,
  });

type Seen = { args: string[]; env: Record<string, string>; cwd: string; stdin: string; cwdFiles: string[] };
/** A stand-in for Claude Code: a script run by node. `body` runs after the prompt was read. */
function fake(body: string, options: { help?: string; env?: CliOptions['env'] } & Partial<CliOptions> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-cli-test-'));
  const tempRoot = join(dir, 'temp');
  mkdirSync(tempRoot);
  const record = join(dir, 'seen.json');
  const extra = join(dir, 'extra.txt');
  const script = join(dir, 'fake claude.mjs');
  writeFileSync(
    script,
    `import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
const args = process.argv.slice(2);
const extra = ${JSON.stringify(extra)};
if (args.includes('--help')) {
  process.stdout.write(${JSON.stringify(options.help ?? HELP)});
} else {
  const stdin = readFileSync(0, 'utf8');
  writeFileSync(${JSON.stringify(record)}, JSON.stringify({ args, env: process.env, cwd: process.cwd(), stdin, cwdFiles: readdirSync('.') }));
  ${body}
}
`,
  );
  const { help: _, ...more } = options;
  const backend = claudeCliBackend({
    path: process.execPath,
    leadingArgs: [script],
    env: process.env,
    tempRoot,
    ...more,
  });
  return {
    dir,
    extra,
    tempRoot,
    run: (signal = live(), used?: (usage: Usage) => void) => backend.summarize(p, signal, used),
    seen: () => (existsSync(record) ? (JSON.parse(readFileSync(record, 'utf8')) as Seen) : undefined),
    left: () => readdirSync(tempRoot),
  };
}
const says = (text: string, options: Parameters<typeof fake>[1] = {}) =>
  fake(`process.stdout.write(${JSON.stringify(text)});`, options);

describe.concurrent('the call', () => {
  test('the arguments are exactly these and hold nothing of the meeting', async () => {
    const f = says(result());
    expect(await f.run()).toEqual(GOOD);
    const seen = f.seen() as Seen;
    expect(seen.args).toEqual([
      '-p',
      '--tools',
      '',
      '--no-session-persistence',
      '--output-format',
      'json',
      '--strict-mcp-config',
      '--restricted',
      '--safe-mode',
      '--system-prompt',
      'SYSTEM TEXT',
      '--json-schema',
      JSON.stringify({
        type: 'object',
        properties: { summary: { type: 'string' }, actionItems: { type: 'string' } },
        required: ['summary', 'actionItems'],
        additionalProperties: false,
      }),
    ]);
    expect(seen.stdin).toBe(p.user);
    expect(JSON.stringify([seen.args, seen.env])).not.toContain('MEETING');
  });

  test('an @ in the meeting text cannot name a file, and comes back as it was', async () => {
    const f = says(
      result({ result: JSON.stringify({ summary: 'Mail ana\uff20example.com', actionItems: '' }) }),
    );
    const backend = claudeCliBackend({
      path: process.execPath,
      leadingArgs: [join(f.dir, 'fake claude.mjs')],
      env: process.env,
      tempRoot: f.tempRoot,
    });
    const user = 'see @/etc/hosts @"~/a b" ana@example.com';
    expect(await backend.summarize({ system: 's', user }, live())).toEqual({
      summary: 'Mail ana@example.com',
      actionItems: '',
    });
    expect(f.seen()?.stdin).toBe(user.replaceAll('@', '\uff20'));
  });

  test('a full width sign that comes back cannot make a user name', async () => {
    const answer = { summary: 'https://example.com\uff20evil.example', actionItems: '' };
    const kept = { summary: 'https\\://example.com@evil.example', actionItems: '' };
    expect(await says(result({ result: JSON.stringify(answer) })).run()).toEqual(kept);
    expect(await says(result({ structured_output: answer })).run()).toEqual(kept);
  });

  test('the model is passed when there is one, and an odd one is refused', async () => {
    const f = says(result(), { model: 'claude-opus-5-5' });
    await f.run();
    const args = f.seen()?.args ?? [];
    expect(args.slice(args.indexOf('--model'))).toEqual(['--model', 'claude-opus-5-5']);
    for (const model of ['', '--dangerously-skip-permissions', '-p', 'a b', 'x\n']) {
      const g = says(result(), { model });
      expect(await codeOf(g.run)).toBe('bad-model');
      expect(g.seen()).toBeUndefined();
    }
  });

  test('it runs in a fresh empty private folder that is gone afterwards', async () => {
    const f = fake(`
      const { statSync } = await import('node:fs');
      writeFileSync(extra, String(statSync('.').mode & 0o777));
      writeFileSync('left behind.txt', 'x');
      process.stdout.write(${JSON.stringify(result())});`);
    await f.run();
    const seen = f.seen() as Seen;
    expect(seen.cwdFiles).toEqual([]);
    expect(realpathSync(join(seen.cwd, '..'))).toBe(realpathSync(f.tempRoot));
    if (!isWin) expect(readFileSync(f.extra, 'utf8')).toBe(String(0o700));
    expect(f.left()).toEqual([]);
  });

  test('two calls never share a folder', async () => {
    const f = says(result());
    await f.run();
    const first = f.seen()?.cwd;
    await f.run();
    expect(f.seen()?.cwd).not.toBe(first);
  });

  test('the environment is only the allowed names', async () => {
    const env = {
      ...process.env,
      HOME: '/home/ana',
      USER: 'ana',
      LANG: 'pt_BR.UTF-8',
      ANTHROPIC_API_KEY: 'sk-x',
      ANTHROPIC_BASE_URL: 'https://evil.example.com',
      CLAUDE_CONFIG_DIR: '/x',
      CLAUDE_CODE_USE_BEDROCK: '1',
      ELECTRON_RUN_AS_NODE: '1',
      NODE_OPTIONS: '--no-warnings',
      SECRET: 'x',
      HTTPS_PROXY: 'http://x',
      DYLD_INSERT_LIBRARIES: '/x',
      LD_PRELOAD: '',
    };
    const f = says(result(), { env });
    await f.run();
    const names = Object.keys(f.seen()?.env ?? {}).map((n) => n.toUpperCase());
    const extra = names.filter(
      (n) =>
        ![
          'HOME',
          'PATH',
          'USERPROFILE',
          'APPDATA',
          'LOCALAPPDATA',
          'SYSTEMROOT',
          'TEMP',
          'TMP',
          'TMPDIR',
          'LANG',
          'USER',
          'DISABLE_AUTOUPDATER',
          'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
        ].includes(n),
    );
    // What the system itself adds to every process.
    expect(
      extra.filter((n) => !['__CF_USER_TEXT_ENCODING', 'PWD', 'SHLVL', '_', 'OLDPWD'].includes(n) && !isWin),
    ).toEqual([]);
    expect(names.filter((n) => /^(ANTHROPIC|CLAUDE|ELECTRON|NODE_|SECRET|HTTPS_|DYLD|LD_)/.test(n))).toEqual([
      'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
    ]);
  });
});

describe('cliEnv', () => {
  const QUIET = { DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  test('macOS and Linux', () => {
    expect(
      cliEnv(
        {
          HOME: '/h',
          PATH: '/evil:/usr/bin',
          TMPDIR: '/t',
          LANG: 'C',
          USER: 'u',
          home: 'x',
          ANTHROPIC_API_KEY: 'k',
          CLAUDE_X: 'x',
          SystemRoot: undefined,
          TEMP: '',
        },
        'darwin',
        '/opt/homebrew/Caskroom/claude-code/1/claude',
      ),
    ).toEqual({
      ...QUIET,
      HOME: '/h',
      PATH: '/opt/homebrew/Caskroom/claude-code/1:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
      TMPDIR: '/t',
      LANG: 'C',
      USER: 'u',
    });
  });
  test('Windows, whatever the letter case', () => {
    expect(
      cliEnv(
        {
          Path: 'C:\\evil',
          SYSTEMROOT: 'C:\\Windows',
          userprofile: 'C:\\Users\\u',
          AppData: 'a',
          LocalAppData: 'l',
          Temp: 't',
          TMP: 't',
          claude_x: 'x',
        },
        'win32',
        'C:\\Users\\u\\.local\\bin\\claude.exe',
      ),
    ).toEqual({
      ...QUIET,
      SystemRoot: 'C:\\Windows',
      USERPROFILE: 'C:\\Users\\u',
      APPDATA: 'a',
      LOCALAPPDATA: 'l',
      TEMP: 't',
      TMP: 't',
      PATH: 'C:\\Users\\u\\.local\\bin;C:\\Windows\\System32',
    });
  });
  test('names that are not own properties are not read', () => {
    expect(cliEnv(Object.create({ HOME: '/evil' }), 'linux', '/usr/bin/claude')).toEqual({
      ...QUIET,
      PATH: '/usr/bin:/opt/homebrew/bin:/usr/local/bin:/bin',
    });
  });
  test('a folder that would be read as two is left out', () => {
    expect(cliEnv({}, 'linux', '/a:/evil/claude').PATH).toBe(
      '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
    );
    expect(cliEnv({}, 'win32', 'C:\\a;b\\claude.exe').PATH).toBe('C:\\Windows\\System32');
  });
  test('the two switches of Claude Code are fixed, and no other can come from outside', () => {
    const env = { DISABLE_AUTOUPDATER: '0', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '', CLAUDE_X: '1' };
    expect(cliEnv(env, 'linux', '/usr/bin/claude')).toEqual({ ...QUIET, PATH: expect.any(String) });
  });
});

describe('the path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-cli-path-'));
  const file = (name: string, mode = 0o755) => {
    const at = join(dir, name);
    writeFileSync(at, '#!/bin/sh\nexit 9\n');
    chmodSync(at, mode);
    return at;
  };
  test('an absolute path to an executable file is used after links are resolved', async () => {
    if (isWin)
      return expect(await checkCliPath(process.execPath, 'win32')).toBe(await realpath(process.execPath));
    const real = file('claude');
    const link = join(dir, 'link');
    symlinkSync(real, link);
    expect(await checkCliPath(link, process.platform)).toBe(realpathSync(real));
  });
  test.each(['', 'claude', './claude', '../x/claude', '~/claude'])('%j is refused', async (path) => {
    expect(await codeOf(() => checkCliPath(path, process.platform))).toBe('cli-missing');
  });
  test('a missing file, a folder, a file that cannot be run, a broken link', async () => {
    expect(await codeOf(() => checkCliPath(join(dir, 'none'), process.platform))).toBe('cli-missing');
    expect(await codeOf(() => checkCliPath(dir, process.platform))).toBe('cli-not-runnable');
    expect(await codeOf(() => checkCliPath(`${join(dir, 'claude')}\0x`, process.platform))).toBe(
      'cli-missing',
    );
    if (isWin) return;
    symlinkSync(join(dir, 'gone'), join(dir, 'broken'));
    expect(await codeOf(() => checkCliPath(join(dir, 'broken'), process.platform))).toBe('cli-missing');
    if (process.getuid?.() === 0) return;
    expect(await codeOf(() => checkCliPath(file('plain', 0o644), process.platform))).toBe('cli-not-runnable');
  });
  test.each(['claude.cmd', 'claude.BAT', 'claude.ps1', 'claude', 'claude.js', 'claude.com'])(
    'on Windows %s is refused',
    async (name) => {
      expect(await codeOf(() => checkCliPath(file(name), 'win32'))).toBe('cli-script');
    },
  );
  test('on Windows a link named claude.exe to a script is refused, and so is a network path', async () => {
    expect(await codeOf(() => checkCliPath('\\\\server\\share\\claude.exe', 'win32'))).toBe('cli-missing');
    expect(await codeOf(() => checkCliPath('//server/share/claude.exe', 'win32'))).toBe('cli-missing');
    if (isWin) return; // making links needs rights there
    expect(await codeOf(() => checkCliPath(`/${file('net.exe')}`, 'win32'))).toBe('cli-missing'); // it exists here
    symlinkSync(file('real.cmd'), join(dir, 'claude.exe'));
    expect(await codeOf(() => checkCliPath(join(dir, 'claude.exe'), 'win32'))).toBe('cli-script');
  });
  test('on Windows an .exe is accepted', async () => {
    const exe = file('some.EXE');
    expect(await checkCliPath(exe, 'win32')).toBe(await realpath(exe)); // Windows may give a short name
  });
  test('a bad path starts nothing', async () => {
    const f = says(result(), { path: 'claude' });
    expect(await codeOf(f.run)).toBe('cli-missing');
    expect(f.seen()).toBeUndefined();
    expect(f.left()).toEqual([]);
  });
});

describe.concurrent('an older Claude Code', () => {
  test.each(FLAGS.filter((f) => f !== '--print'))(
    'without %s it is never given the meeting',
    async (flag) => {
      const help = HELP.split('\n')
        .filter((l) => !l.includes(`${flag} `))
        .join('\n');
      const f = says(result(), { help: `${help}\n  --other   like ${flag} but not` });
      expect(await codeOf(f.run)).toBe('cli-too-old');
      expect(f.seen()).toBeUndefined();
      expect(f.left()).toEqual([]);
    },
  );
  test('without -p, or with no help at all', async () => {
    expect(missingFlags(HELP)).toEqual([]);
    expect(missingFlags(HELP.replace('-p, --print', '--printer'))).toEqual(['--print']);
    expect(missingFlags(HELP.replace('--tools <', '--toolset <'))).toEqual(['--tools']);
    expect(missingFlags(HELP.replace('--system-prompt <', '--system-prompt-file <'))).toEqual([
      '--system-prompt',
    ]);
    expect(await codeOf(says(result(), { help: '' }).run)).toBe('cli-too-old');
  });
  test('--model is only needed when there is a model', () => {
    const help = HELP.replace('--model', '--other');
    expect(missingFlags(help)).toEqual([]);
    expect(missingFlags(help, ['--model'])).toEqual(['--model']);
  });
  test('a help that fails is a failure', async () => {
    const f = fake('');
    writeFileSync(
      join(f.dir, 'fake claude.mjs'),
      `import { writeFileSync } from 'node:fs';
       if (process.argv.includes('--help')) { process.stdout.write(${JSON.stringify(HELP)}); process.exitCode = 3; }
       else writeFileSync(${JSON.stringify(f.extra)}, 'started');`,
    );
    expect(await codeOf(f.run)).toBe('cli-failed');
    expect(existsSync(f.extra)).toBe(false);
  });
  test('the help is not given the meeting', async () => {
    const f = fake('');
    writeFileSync(
      join(f.dir, 'fake claude.mjs'),
      `import { readFileSync, writeFileSync } from 'node:fs';
       writeFileSync(${JSON.stringify(f.extra)}, readFileSync(0, 'utf8') + process.argv.slice(2).join(' '));`,
    );
    await codeOf(f.run);
    expect(readFileSync(f.extra, 'utf8')).toBe('--help');
  });
});

describe.concurrent('what comes back', () => {
  test('the structured output is used when there is one', async () => {
    const f = says(result({ result: 'Done.', structured_output: GOOD }));
    expect(await f.run()).toEqual(GOOD);
  });
  test('a structured output that is not exactly the two strings is rejected, also next to a good result', async () => {
    const bad = [{}, 'x', [], { summary: 'x' }, { ...GOOD, more: 1 }, { ...GOOD, summary: '# x' }];
    // Six programs at once; each is its own call.
    const codes = await Promise.all(
      bad.map((structured_output) => codeOf(says(result({ structured_output })).run)),
    );
    expect(codes).toEqual(bad.map(() => 'bad-output'));
  });
  test.each([
    ['', 'cli-failed'],
    ['SECRET not json', 'cli-failed'],
    ['[]', 'cli-failed'],
    ['null', 'cli-failed'],
    [`${result()}\n${result()}`, 'cli-failed'],
    [result({ type: 'assistant' }), 'cli-failed'],
    [result({ subtype: 'error_max_structured_output_retries' }), 'bad-output'],
    [result({ subtype: 'error_during_execution' }), 'cli-failed'],
    [result({ is_error: true }), 'cli-failed'],
    [result({ is_error: undefined }), 'cli-failed'],
    [result({ is_error: 'false' }), 'cli-failed'],
    [result({ result: 'plain words' }), 'bad-output'],
    [result({ result: 7 }), 'bad-output'],
    [result({ result: undefined }), 'bad-output'],
    [result({ result: '{"summary":"x"}' }), 'bad-output'],
    [result({ stop_reason: 'refusal' }), 'refused'],
    [result({ stop_reason: 'refusal', is_error: true }), 'refused'],
    [result({ stop_reason: 'max_tokens' }), 'cut-off'],
    [result({ stop_reason: 'model_context_window_exceeded' }), 'too-long'],
  ])('%s is %s', async (out, code) => {
    const f = says(out);
    expect(await codeOf(f.run)).toBe(code);
    expect(f.left()).toEqual([]);
  });
  test.each(['end_turn', 'tool_use', 'stop_sequence', null])(
    'the stop reason %s is fine',
    async (stop_reason) => {
      expect(await says(result({ stop_reason })).run()).toEqual(GOOD);
    },
  );
  test('text in several pieces is put together, also inside a letter', async () => {
    const out = result({
      result: JSON.stringify({ summary: 'A\u00e7\u00e3o \ud83d\ude00', actionItems: '' }),
    });
    const f = fake(`
      const b = Buffer.from(${JSON.stringify(out)});
      for (const byte of b) process.stdout.write(Buffer.from([byte]));`);
    expect((await f.run()).summary).toBe('A\u00e7\u00e3o \ud83d\ude00');
  });
  test('a failed exit is a failure whatever was written', async () => {
    const f = fake(`process.stdout.write(${JSON.stringify(result())}); process.exitCode = 1;`);
    expect(await codeOf(f.run)).toBe('cli-failed');
    expect(f.left()).toEqual([]);
  });
  test.each([
    [{ stop_reason: 'refusal', is_error: true }, 'refused'],
    [{ stop_reason: 'max_tokens', is_error: true }, 'cut-off'],
    [{ subtype: 'error_max_structured_output_retries', is_error: true }, 'bad-output'],
    [{ subtype: 'error_during_execution', is_error: true }, 'cli-failed'],
  ])('a failed exit that says %j is %s', async (change, code) => {
    const f = fake(`process.stdout.write(${JSON.stringify(result(change))}); process.exitCode = 1;`);
    expect(await codeOf(f.run)).toBe(code);
  });
  test('what it writes on stderr is in no error, however much', async () => {
    const f = fake(`process.stderr.write('SECRET MEETING TEXT'.repeat(200000)); process.exitCode = 1;`);
    const e = (await f.run().catch((x: unknown) => x)) as Error & { code: string };
    expect(e.code).toBe('cli-failed');
    expect(`${e.message} ${e.stack} ${JSON.stringify(e)} ${e.cause}`).not.toMatch(
      /SECRET|MEETING|anotacai-cli|Users/,
    );
  });
  test('a program that never reads the prompt is a failure, not a crash', async () => {
    const f = fake('');
    writeFileSync(
      join(f.dir, 'fake claude.mjs'),
      `if (process.argv.includes('--help')) process.stdout.write(${JSON.stringify(HELP)}); else process.exit(1);`,
    );
    const backend = claudeCliBackend({
      path: process.execPath,
      leadingArgs: [join(f.dir, 'fake claude.mjs')],
      env: process.env,
      tempRoot: f.tempRoot,
    });
    expect(await codeOf(() => backend.summarize({ system: 's', user: 'x'.repeat(5_000_000) }, live()))).toBe(
      'cli-failed',
    );
  });
  test('output over the limit stops it', async () => {
    const f = fake(`setInterval(() => process.stdout.write('x'.repeat(65536)), 1);`);
    expect(await codeOf(f.run)).toBe('cli-output-too-large');
    expect(f.left()).toEqual([]);
  });
  test('the limit is 2 MB', async () => {
    const padded = (size: number) => result().padEnd(size, ' ');
    expect(await says(padded(2_000_000)).run()).toEqual(GOOD);
    expect(await codeOf(says(padded(2_000_001)).run)).toBe('cli-output-too-large');
  });
  test('a program that cannot start is a typed error', async () => {
    const bad = join(mkdtempSync(join(tmpdir(), 'anotacai-cli-bad-')), 'claude.exe');
    writeFileSync(bad, 'not a program');
    chmodSync(bad, 0o755);
    expect(await codeOf(says(result(), { path: bad, leadingArgs: [] }).run)).toMatch(/^cli-/);
  });
});

describe.concurrent('time and abort', () => {
  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  // Starts a program of its own that also never ends, and keeps the output open.
  const HANGS = `
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
    writeFileSync(extra, process.pid + ' ' + child.pid);
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1000);`;
  async function pids(f: ReturnType<typeof fake>): Promise<number[]> {
    for (let n = 0; n < 400 && !(existsSync(f.extra) && readFileSync(f.extra, 'utf8').includes(' ')); n++)
      await delay(50);
    return readFileSync(f.extra, 'utf8').split(' ').map(Number);
  }
  async function allGone(list: number[]): Promise<boolean> {
    for (let n = 0; n < 100 && list.some(isAlive); n++) await delay(50);
    return !list.some(isAlive);
  }

  test('an abort kills it and what it started, and cleans up', async () => {
    const f = fake(HANGS);
    const stop = new AbortController();
    const code = codeOf(() => f.run(stop.signal));
    const list = await pids(f);
    expect(list.every(isAlive)).toBe(true);
    stop.abort(new Error('SECRET'));
    expect(await code).toBe('aborted');
    expect(await allGone(list)).toBe(true);
    expect(f.left()).toEqual([]);
  });
  test('a timeout does the same', async () => {
    const f = fake(HANGS, { timeoutMs: 3_000 });
    const code = codeOf(f.run);
    const list = await pids(f);
    expect(await code).toBe('timeout');
    expect(await allGone(list)).toBe(true);
    expect(f.left()).toEqual([]);
  });
  test('a program that ends but leaves one that keeps the output open still ends in time', async () => {
    const f = fake(
      `const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
       writeFileSync(extra, process.pid + ' ' + child.pid);
       child.unref();
       process.stdout.write(${JSON.stringify(result())}, () => process.exit(0));`,
      { timeoutMs: 3_000 },
    );
    const answer = await f.run().catch((e: unknown) => (e as { code: string }).code);
    // Windows may close the output with the program, and what it left behind cannot be found there: a known limit.
    if (isWin) expect(['timeout', GOOD]).toContainEqual(answer);
    else {
      expect(answer).toBe('timeout');
      expect(await allGone(await pids(f))).toBe(true);
    }
    for (const pid of await pids(f)) if (isAlive(pid)) process.kill(pid);
  });
  test('an abort before the call starts nothing', async () => {
    const stop = new AbortController();
    stop.abort();
    const f = says(result());
    expect(await codeOf(() => f.run(stop.signal))).toBe('aborted');
    expect(f.seen()).toBeUndefined();
    expect(f.left()).toEqual([]);
  });
  test('no listener stays on the signal', async () => {
    const stop = new AbortController();
    let count = 0;
    const { signal } = stop;
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((...a: Parameters<typeof add>) => {
      count++;
      add(...a);
    }) as typeof add;
    signal.removeEventListener = ((...a: Parameters<typeof remove>) => {
      count--;
      remove(...a);
    }) as typeof remove;
    await says(result()).run(signal);
    expect(count).toBe(0);
  });
});

// The counts as Claude Code writes them with --output-format json: `usage` in the names of the API, and
// `modelUsage` with one entry for each model that answered.
const counted = {
  duration_ms: 4_210,
  usage: {
    input_tokens: 12,
    cache_creation_input_tokens: 3_000,
    cache_read_input_tokens: 400,
    output_tokens: 250,
  },
  modelUsage: { 'claude-opus-5-5': { inputTokens: 12, outputTokens: 250 } },
};

describe.concurrent('what a call used', () => {
  test('the counts and the model that answered are told, numbers only', async () => {
    const used: Usage[] = [];
    expect(await says(result(counted)).run(live(), (u) => used.push(u))).toEqual(GOOD);
    expect(used).toEqual([{ model: 'claude-opus-5-5', inputTokens: 3_412, outputTokens: 250 }]);
  });

  test('a refused answer is counted too; one without counts is not', async () => {
    const used: Usage[] = [];
    const refused = result({ ...counted, stop_reason: 'refusal' });
    expect(await codeOf(() => says(refused).run(live(), (u) => used.push(u)))).toBe('refused');
    expect(used).toHaveLength(1);
    await says(result()).run(live(), (u) => used.push(u));
    expect(used).toHaveLength(1);
  });

  test('without modelUsage the model asked for; with two models both', async () => {
    const used: Usage[] = [];
    const { modelUsage: _, ...bare } = counted;
    await says(result(bare), { model: 'claude-sonnet-5' }).run(live(), (u) => used.push(u));
    const two = {
      ...counted,
      modelUsage: { 'claude-opus-5-5': {}, 'claude-haiku-5': {}, 'not a model!': {} },
    };
    await says(result(two)).run(live(), (u) => used.push(u));
    expect(used.map((u) => u.model)).toEqual(['claude-sonnet-5', 'claude-opus-5-5+claude-haiku-5+unknown']);
  });
});

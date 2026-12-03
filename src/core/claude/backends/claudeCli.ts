import { type ChildProcess, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import {
  acceptSummary,
  checkSummary,
  modelId,
  parseSummaryOutput,
  SUMMARY_SCHEMA,
  type SummarizerBackend,
  type Usage,
  usageOf,
} from '../summarizer.ts';
import { SummaryError } from '../summaryError.ts';

// Runs the Claude Code command the owner already has, once, with nothing of the owner's setup around it.
//
// What keeps the setup out, as documented for version 2.1.325 (https://code.claude.com/docs/en/cli-reference):
// --restricted         reads no user, project or local settings file, so no hooks, plugins or environment from them
// --safe-mode          loads no CLAUDE.md, skills, plugins, hooks, MCP servers, output styles or memory
// --strict-mcp-config  no MCP servers, as --mcp-config is not given
// --tools ""           no built-in tools
// --bare would do most of this too but does not read the sign-in of the owner's subscription. Without settings
// sources there is nothing left for --setting-sources to choose. Policy settings an administrator installed
// always apply.

export type CliOptions = {
  /** Where Claude Code is, as an absolute path. It is checked before every call. */
  path: string;
  model?: string;
  /** The environment to take the few allowed names from. */
  env: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  tempRoot?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  /** For tests, where `path` is node and this is a script. */
  leadingArgs?: string[];
};

const TIMEOUT_MS = 5 * 60_000;
const HELP_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 2_000_000;
/** How long a program that was killed may take to go away before it is no longer waited for. */
const KILL_WAIT_MS = 5_000;

const flagsFor = (system: string, model: string | undefined): string[] => [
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
  system,
  '--json-schema',
  JSON.stringify(SUMMARY_SCHEMA),
  ...(model === undefined ? [] : ['--model', model]),
];
const NEEDED = ['--print', ...flagsFor('', undefined).filter((f) => f.startsWith('--'))];

/** The options that are not in the list that `claude --help` prints. */
export function missingFlags(help: string, more: string[] = []): string[] {
  const listed = new Set<string>();
  for (const line of help.split(/\r?\n/)) {
    const names = /^ {1,8}((?:-\w, )?--[\w-]+(?:, --[\w-]+)*)(?= |$)/.exec(line)?.[1] ?? '';
    for (const name of names.split(', ')) listed.add(name);
  }
  return [...NEEDED, ...more].filter((f) => !listed.has(f));
}

/**
 * The real path of the program, or a SummaryError. On Windows only an .exe is run: a .cmd or .bat file would need
 * a shell, which reads the arguments in its own way. The owner points the setting at claude.exe instead.
 */
export async function checkCliPath(path: string, platform: NodeJS.Platform): Promise<string> {
  const isWin = platform === 'win32';
  const absolute = isWin ? win32.isAbsolute(path) && !/^[\\/]{2}/.test(path) : posix.isAbsolute(path);
  if (!absolute || path.includes('\0')) throw new SummaryError('cli-missing');
  const real = await realpath(path).catch(() => undefined);
  const found = real === undefined ? undefined : await stat(real).catch(() => undefined);
  if (real === undefined || found === undefined) throw new SummaryError('cli-missing');
  if (!found.isFile()) throw new SummaryError('cli-not-runnable');
  if (isWin) {
    if (!/\.exe$/i.test(real)) throw new SummaryError('cli-script');
    return real;
  }
  await access(real, constants.X_OK).catch(() => {
    throw new SummaryError('cli-not-runnable');
  });
  return real;
}

const ALLOWED_ENV = [
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'SystemRoot',
  'TEMP',
  'TMP',
  'TMPDIR',
  'LANG',
  'USER',
];

/** What the program gets to see of the environment: enough to find its sign-in, nothing that can steer it. */
export function cliEnv(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  file: string,
): Record<string, string> {
  const isWin = platform === 'win32';
  const fold = (name: string): string => (isWin ? name.toLowerCase() : name);
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    const allowed = ALLOWED_ENV.find((a) => fold(a) === fold(name));
    if (allowed !== undefined && value) out[allowed] = value;
  }
  const root = out.SystemRoot ?? 'C:\\Windows';
  const separator = isWin ? ';' : ':';
  const folders = isWin
    ? [win32.dirname(file), `${root}\\System32`]
    : [posix.dirname(file), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
  out.PATH = [...new Set(folders)].filter((f) => !f.includes(separator)).join(separator);
  // Documented on https://code.claude.com/docs/en/env-vars (read 2026-11-24): no update and no traffic but the call.
  out.DISABLE_AUTOUPDATER = '1';
  out.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';
  return out;
}

type Run = {
  file: string;
  args: string[];
  stdin: string;
  cwd: string;
  env: Record<string, string>;
  isWin: boolean;
  timeoutMs: number;
  maxOutputBytes: number;
  signal: AbortSignal;
};

/**
 * Ends a program and everything it started. Known limit on Windows: what outlives a program that has already ended
 * cannot be found any more and is left running. The call still ends, with the whole answer or with a timeout.
 */
function killTree(child: ChildProcess, r: Run): void {
  const { pid } = child;
  if (pid === undefined) return;
  if (r.isWin) {
    const taskkill = win32.join(r.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    const killer = spawn(taskkill, ['/PID', String(pid), '/T', '/F'], {
      env: r.env,
      stdio: 'ignore',
      windowsHide: true,
    });
    killer.on('error', () => child.kill());
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL'); // the group: the program was started as the head of its own
  } catch {
    child.kill('SIGKILL');
  }
}

/** What a program wrote, and how it ended. Its messages on stderr go nowhere. */
function run(r: Run): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let failure: SummaryError | undefined;
    let giveUp: NodeJS.Timeout | undefined;
    let done = false;

    const child = spawn(r.file, r.args, {
      cwd: r.cwd,
      env: r.env,
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      detached: !r.isWin, // its own process group, so that the whole group can be ended
    });

    const finish = (code: number | null): void => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      clearTimeout(giveUp);
      r.signal.removeEventListener('abort', onAbort);
      child.stdin.destroy();
      child.stdout.destroy();
      if (failure) reject(failure);
      else resolve({ code, output: Buffer.concat(chunks).toString('utf8') });
    };
    const stop = (code: ConstructorParameters<typeof SummaryError>[0]): void => {
      if (failure || done) return;
      failure = new SummaryError(code);
      killTree(child, r);
      giveUp = setTimeout(() => finish(null), KILL_WAIT_MS);
    };
    const onAbort = (): void => stop('aborted');

    const limit = setTimeout(() => stop('timeout'), r.timeoutMs);
    r.signal.addEventListener('abort', onAbort);
    child.on('error', () => {
      failure ??= new SummaryError('cli-not-runnable');
      finish(null);
    });
    child.on('close', finish);
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > r.maxOutputBytes) stop('cli-output-too-large');
      else chunks.push(chunk);
    });
    child.stdin.on('error', () => {}); // it ended without reading everything, which its exit code tells
    child.stdin.end(r.stdin);
  });
}

// Claude Code reads a file named with an @ in the prompt and sends it along. No tool is needed for that, so the text
// of a meeting must not be able to name one. The full width sign looks the same and means nothing to it.
const AT = '\uff20';
const hideAt = (text: string): string => text.replaceAll('@', AT);
const showAt = (text: string): string => text.replaceAll(AT, '@');

/**
 * What the call used, from the `usage` and `modelUsage` that `--output-format json` writes. The models are the
 * keys of `modelUsage`; without them, the one asked for.
 */
function usageIn(result: Record<string, unknown>, model: string | undefined): Usage | undefined {
  const u = result.usage;
  if (typeof u !== 'object' || u === null) return undefined;
  const { input_tokens, cache_creation_input_tokens, cache_read_input_tokens, output_tokens } = u as Record<
    string,
    unknown
  >;
  const byModel = result.modelUsage;
  const models =
    typeof byModel === 'object' && byModel !== null && !Array.isArray(byModel) ? Object.keys(byModel) : [];
  const usage = usageOf(
    models.length === 1 ? models[0] : (model ?? 'unknown'),
    [input_tokens, cache_creation_input_tokens, cache_read_input_tokens],
    output_tokens,
  );
  // More than one model (Claude Code may ask a small one on the side): each id that is one, joined.
  if (usage && models.length > 1) usage.model = models.map(modelId).join('+');
  return usage;
}

/** The answer in what `--output-format json` writes. */
function answerOf(
  output: string,
  model: string | undefined,
  used: ((usage: Usage) => void) | undefined,
): ReturnType<typeof checkSummary> {
  let result: Record<string, unknown>;
  try {
    result = JSON.parse(output);
  } catch {
    throw new SummaryError('cli-failed');
  }
  if (result?.type !== 'result') throw new SummaryError('cli-failed');
  const usage = usageIn(result, model);
  if (usage) used?.(usage);
  if (result.stop_reason === 'refusal') throw new SummaryError('refused');
  if (result.stop_reason === 'max_tokens') throw new SummaryError('cut-off');
  if (result.stop_reason === 'model_context_window_exceeded') throw new SummaryError('too-long');
  if (result.subtype === 'error_max_structured_output_retries') throw new SummaryError('bad-output');
  if (result.subtype !== 'success' || result.is_error !== false) throw new SummaryError('cli-failed');
  if (result.structured_output !== undefined) return checkSummary(result.structured_output);
  return typeof result.result === 'string' ? parseSummaryOutput(result.result) : { error: '' };
}

export function claudeCliBackend(o: CliOptions): SummarizerBackend {
  const { path, model, leadingArgs = [], platform = process.platform, tempRoot = tmpdir() } = o;
  return {
    async summarize(p, signal, used) {
      if (signal.aborted) throw new SummaryError('aborted');
      if (model !== undefined && !/^[A-Za-z0-9][\w.[\]-]*$/.test(model)) throw new SummaryError('bad-model');
      const file = await checkCliPath(path, platform);
      let cwd: string | undefined;
      try {
        cwd = await mkdtemp(join(tempRoot, 'anotacai-summary-')); // only the owner can open it
        const common = {
          file,
          cwd,
          env: cliEnv(o.env, platform, file),
          isWin: platform === 'win32',
          timeoutMs: o.timeoutMs ?? TIMEOUT_MS,
          maxOutputBytes: o.maxOutputBytes ?? MAX_OUTPUT_BYTES,
          signal,
        };
        if (signal.aborted) throw new SummaryError('aborted');
        // First whether it knows every option. Only then is it given the meeting.
        const help = await run({
          ...common,
          args: [...leadingArgs, '--help'],
          stdin: '',
          timeoutMs: Math.min(common.timeoutMs, HELP_TIMEOUT_MS),
        });
        if (help.code !== 0) throw new SummaryError('cli-failed');
        if (missingFlags(help.output, model === undefined ? [] : ['--model']).length > 0)
          throw new SummaryError('cli-too-old');
        if (signal.aborted) throw new SummaryError('aborted');
        const args = [...leadingArgs, ...flagsFor(p.system, model)];
        const { code, output } = await run({ ...common, args, stdin: hideAt(p.user) });
        // What it wrote says more than the exit code, which is also not 0 when Claude declined.
        const answer = answerOf(showAt(output), model, used);
        if (code !== 0) throw new SummaryError('cli-failed');
        return acceptSummary(answer);
      } catch (e) {
        throw e instanceof SummaryError ? e : new SummaryError('cli-failed');
      } finally {
        if (cwd !== undefined) {
          await rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
        }
      }
    },
  };
}

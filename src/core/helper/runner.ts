import { isAbsolute } from 'node:path';

type Pipe = { on(event: 'error', listener: (error: Error) => void): unknown };
type Input = Pipe & { end(text: string): unknown };

/** What the runner needs of a child process. `spawn` of node:child_process fits. */
export type HelperChild = {
  stdout:
    | (Pipe & {
        on(event: 'data', listener: (chunk: Buffer) => void): unknown;
      })
    | null;
  stderr: Pipe | null;
  /** Only when the run was given input. */
  stdin?: Input | null;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'close', listener: (code: number | null, signal: string | null) => void): unknown;
  kill(signal: 'SIGKILL'): unknown;
};
export type HelperSpawnOptions = {
  shell: false;
  windowsHide: true;
  env: Record<string, string>;
  /** stdin is a pipe only for a run with input. */
  stdio: ['ignore' | 'pipe', 'pipe', 'ignore'];
};
export type HelperRunnerOptions = {
  path: string;
  env: Record<string, string>;
  spawn: (path: string, args: string[], options: HelperSpawnOptions) => HelperChild;
  timeoutMs?: number; // `calendar request` waits for a person and needs more than the default
  maxBytes?: number;
};

/** Why the helper gave no answer: `timeout`, `too-large`, `crashed`, `pipe`, `closed`, or a system code such as ENOENT. No path. */
export class HelperError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`helper: ${code}`);
    this.name = 'HelperError';
    this.code = code;
  }
}

const TIMEOUT_MS = 15_000;
const MAX_BYTES = 20 * 1024 * 1024;

// Not TZ: the helper must use the time zone of the Mac. Not DYLD_*: no code from outside.
const ENV_NAMES = ['HOME', 'USER', 'TMPDIR'];

export function helperEnv(env: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    ENV_NAMES.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]])),
  );
}

/**
 * Runs the helper once per call. An exit code is no failure: the helper prints errors as JSON. `close` kills what
 * runs, and after it nothing is started. `input` goes to the helper's stdin, which is then closed: text that must
 * not be an argument (any process may read those), such as what `paste` types.
 */
export function createHelperRunner(options: HelperRunnerOptions) {
  const { path, env, spawn, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES } = options;
  if (!isAbsolute(path)) throw new Error('helper: the path must be absolute');
  const running = new Set<(code: string) => void>();
  let closed = false;
  const run = (args: string[], input?: string): Promise<string> =>
    new Promise((resolve, reject) => {
      if (closed) {
        reject(new HelperError('closed'));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let child: HelperChild;
      try {
        child = spawn(path, args, {
          shell: false,
          windowsHide: true,
          env,
          stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'],
        });
      } catch (e) {
        reject(new HelperError(codeOf(e)));
        return;
      }
      const fail = (code: string) => {
        clearTimeout(timer);
        running.delete(stop);
        reject(new HelperError(code));
      };
      const stop = (code: string) => {
        fail(code);
        child.kill('SIGKILL');
      };
      const timer = setTimeout(() => stop('timeout'), timeoutMs);
      running.add(stop);
      child.stdout?.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) stop('too-large');
        else chunks.push(chunk);
      });
      // Not the code of the error: ENOENT here would pass for a missing helper. Unheard, it would end the app.
      child.stdout?.on('error', () => stop('pipe'));
      child.stderr?.on('error', () => stop('pipe'));
      child.on('error', (e) => fail(codeOf(e)));
      if (input !== undefined) {
        if (!child.stdin) {
          stop('pipe');
          return;
        }
        child.stdin.on('error', () => stop('pipe'));
        child.stdin.end(input);
      }
      child.on('close', (_code, signal) => {
        if (signal !== null || size === 0) fail('crashed');
        else {
          clearTimeout(timer);
          running.delete(stop);
          resolve(Buffer.concat(chunks).toString('utf8'));
        }
      });
    });
  const close = () => {
    closed = true;
    for (const stop of [...running]) stop('closed');
  };
  return { run, close };
}

function codeOf(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : 'failed';
}

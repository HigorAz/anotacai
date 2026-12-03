import { type ChildProcess, spawn } from 'node:child_process';
import { join } from 'node:path';
import { app } from 'electron';
import { keyScriptArgs, keyScriptEnv, powershellPath } from '../../core/dictation/winKeys.ts';
import { createHelperRunner } from '../../core/helper/runner.ts';

// The key script of Windows in the app (resources/win/anotacai-keys.ps1): one run for a question, a process that
// stays for the dictation key, and a paste that is started when a dictation begins so that it is ready when the
// text is. Only on Windows. The text of a paste goes to the script's input and nowhere else.

const PASTE_MS = 15_000;
const MAX_ANSWER = 4096;

/** The script inside the app, or the one of the checkout. */
export function keyScriptPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'win', 'anotacai-keys.ps1')
    : join(app.getAppPath(), 'resources', 'win', 'anotacai-keys.ps1');
}

/** A paste that waits for its text. `drop` ends it with nothing typed. */
export type WaitingPaste = { send(text: string): Promise<string>; drop(): void };

export function createWinKeys(env: Record<string, string | undefined> = process.env) {
  const powershell = powershellPath(env);
  const childEnv = keyScriptEnv(env);
  const start = (args: string[], stdio: ['pipe', 'pipe', 'ignore']): ChildProcess => {
    if (powershell === undefined) throw new Error('keys: no Windows folder');
    return spawn(powershell, keyScriptArgs(keyScriptPath(), args), {
      shell: false,
      windowsHide: true,
      env: childEnv,
      stdio,
    });
  };

  return {
    /** Whether there is a PowerShell to run the script with at all. */
    available: powershell !== undefined,

    /** One run, as of the macOS helper: `input` goes to the script's input. */
    async run(args: string[], input?: string): Promise<string> {
      if (powershell === undefined) throw new Error('keys: no Windows folder');
      const runner = createHelperRunner({
        path: powershell,
        env: childEnv,
        spawn: (path, given, options) => spawn(path, keyScriptArgs(keyScriptPath(), given), options),
      });
      try {
        return await runner.run(args, input);
      } finally {
        runner.close();
      }
    },

    /** The process of `hotkey watch`, for main/hotkeyWatch. */
    watch: (args: string[]): ChildProcess => start(args, ['pipe', 'pipe', 'ignore']),

    /** Starts `paste` now; it types when it is sent the text. */
    startPaste(): WaitingPaste {
      let child: ChildProcess | undefined;
      let failed: unknown;
      try {
        child = start(['paste'], ['pipe', 'pipe', 'ignore']);
      } catch (error) {
        failed = error;
      }
      let answer = '';
      let done = false;
      const ended = new Promise<void>((resolve) => {
        if (!child) return resolve();
        child.stdout?.setEncoding('utf8');
        child.stdout?.on('data', (text: string) => {
          if (answer.length < MAX_ANSWER) answer += text;
        });
        child.on('error', () => resolve());
        child.on('close', () => resolve());
        // A script that ended must not make a write to it an error of the app.
        child.stdin?.on('error', () => {});
      });
      return {
        async send(text) {
          if (!child || done) throw failed ?? new Error('keys: no paste');
          done = true;
          const timer = setTimeout(() => child?.kill(), PASTE_MS);
          try {
            child.stdin?.end(text, 'utf8');
            await ended;
            return answer;
          } finally {
            clearTimeout(timer);
          }
        },
        drop() {
          if (done) return;
          done = true;
          // Killed before any text was sent: it has nothing to type.
          child?.kill();
        },
      };
    },
  };
}

export type WinKeys = ReturnType<typeof createWinKeys>;

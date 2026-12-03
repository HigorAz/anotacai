import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { connectPanel, findNode, type NodeFound } from '../core/claude/connectPanel.ts';
import {
  createProbe,
  PROBE_TIMEOUT_MS,
  type ProbeResult,
  probeEnded,
  probeEnv,
  probeFailedToStart,
  probeTimedOut,
} from '../core/claude/connectProbe.ts';
import type { ConnectView, Invoke } from '../shared/ipc.ts';

// The connect panel of the Claude page. Anotaçaí shows and copies the texts; it never writes a file of Claude's.

type Env = Record<string, string | undefined>;

/** What `node --version` prints, from that file by absolute path, with nothing of the app's environment. */
const versionOf = (platform: string, env: Env) => (path: string) =>
  new Promise<string>((resolve, reject) => {
    execFile(
      path,
      ['--version'],
      { env: probeEnv(platform, env), timeout: 5000, windowsHide: true, maxBuffer: 1024 },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout))),
    );
  });

/** SIGTERM, then SIGKILL after KILL_AFTER_MS for a server still there. */
const KILL_AFTER_MS = 2000;
function stop(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  const hard = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }, KILL_AFTER_MS);
  hard.unref();
  child.once('exit', () => clearTimeout(hard));
}

function runProbe(
  command: string,
  args: string[],
  env: Record<string, string>,
  ms: number,
): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const probe = createProbe();
    let settled = false;
    const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const end = (result: ProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stop(child);
      resolve(result);
    };
    const timer = setTimeout(() => end(probeTimedOut()), ms);
    child.on('error', () => end(probeFailedToStart()));
    child.on('exit', (code) => end(probeEnded(code)));
    child.stdin.on('error', () => {}); // a server that is gone; its exit tells
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      const step = probe.feed(chunk);
      if (step.send && !settled) child.stdin.write(step.send);
      if (step.done) end(step.done);
    });
    child.stdin.write(probe.start());
  });
}

export function createConnect(deps: {
  platform: NodeJS.Platform;
  env: Env;
  /** The bundled server, outside the asar. */
  scriptPath: string;
  agendaPath: string;
  /** The meetings folder in use. */
  notesFolder: () => string;
  copy: (text: string) => void;
  findNode?: () => Promise<{ node?: NodeFound; looked: string[] }>;
  timeoutMs?: number;
}) {
  const find = deps.findNode ?? (() => findNode(deps.platform, deps.env, versionOf(deps.platform, deps.env)));

  async function panel() {
    const { node, looked } = await find();
    return connectPanel({
      node,
      looked,
      scriptPath: deps.scriptPath,
      notesFolder: deps.notesFolder(),
      agendaPath: deps.agendaPath,
      platform: deps.platform,
    });
  }

  let running: Promise<ProbeResult> | undefined;
  async function test(): Promise<ProbeResult> {
    const view = await panel();
    if (!view.ok) return { ok: false, message: view.reason };
    const { command, args } = view.launch;
    return runProbe(command, args, probeEnv(deps.platform, deps.env), deps.timeoutMs ?? PROBE_TIMEOUT_MS);
  }

  const handlers: {
    [C in 'settings:connect' | 'settings:connect-copy' | 'settings:connect-test']: (
      ...args: Invoke[C]['args']
    ) => Promise<Invoke[C]['result']>;
  } = {
    async 'settings:connect'(): Promise<ConnectView> {
      const view = await panel();
      if (!view.ok) return view;
      const { launch: _, ...shown } = view;
      return shown;
    },
    async 'settings:connect-copy'(id) {
      const view = await panel();
      const entry = view.ok ? view.entries.find((e) => e.id === id) : undefined;
      if (!entry) return false;
      deps.copy(entry.text);
      return true;
    },
    'settings:connect-test'() {
      running ??= test().finally(() => {
        running = undefined;
      });
      return running;
    },
  };
  return { handlers };
}

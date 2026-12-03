import { realpath } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import { type UtilityProcess, utilityProcess } from 'electron';
import type { EnsurePort, SetupProgress } from '../../core/firstRun/modelSetup.ts';
import { parseModelEvent } from '../../core/firstRun/protocol.ts';

// ensureModel in a utility process of its own: unpacking the archive keeps a thread busy for a minute, which
// must not be the main process's. Only numbers and codes come back, each checked here before it is used.

type Pending = {
  progress: (p: SetupProgress) => void;
  done: (dir: string) => void;
  fail: (code: string) => void;
};

const failure = (code: string) => Object.assign(new Error(`model download: ${code}`), { code });

/**
 * The real path of the folder the process answered, when it is the models folder it was given or inside it. The
 * transcription loads model files from there, so anything else is a failed setup.
 */
async function within(root: string, answered: string): Promise<string | undefined> {
  try {
    const [base, found] = await Promise.all([realpath(root), realpath(answered)]);
    const rest = relative(base, found);
    return rest === '' || (!rest.startsWith('..') && !isAbsolute(rest)) ? found : undefined;
  } catch {
    return undefined;
  }
}

export function createModelProcess(options: {
  /** The bundled modelWorker.js. */
  entry: string;
  modelsDir: string;
  env: Record<string, string>;
  /** What it downloads: the speaker models alone, or the first-run setup when not given. */
  set?: 'speakers' | 'turbo';
}): EnsurePort {
  let child: UtilityProcess | undefined;
  let count = 0;
  const pending = new Map<number, Pending>();

  function start(): UtilityProcess {
    const made = utilityProcess.fork(options.entry, [options.modelsDir], {
      serviceName: 'Anotacai model download',
      stdio: 'ignore',
      env: options.env,
    });
    made.on('message', (message: unknown) => {
      if (child !== made) return;
      const event = parseModelEvent(message);
      const to = event && pending.get(event.n);
      if (!event || !to) return;
      if (event.type === 'progress') return to.progress(event);
      pending.delete(event.n);
      if (event.type === 'failed') return to.fail(event.code);
      void within(options.modelsDir, event.dir).then((dir) => (dir ? to.done(dir) : to.fail('disk')));
    });
    made.on('exit', () => {
      if (child !== made) return;
      child = undefined;
      const left = [...pending.values()];
      pending.clear();
      for (const p of left) p.fail('worker');
    });
    return made;
  }

  return (progress, signal) =>
    new Promise<string>((resolve, reject) => {
      if (signal.aborted) return reject(failure('cancelled'));
      const n = ++count;
      try {
        child ??= start();
      } catch {
        return reject(failure('worker'));
      }
      const running = child;
      pending.set(n, {
        progress: ({ phase, done, total }) => progress({ phase, done, total }),
        done: resolve,
        fail: (code) => reject(failure(code)),
      });
      // Its answer comes once the files of the download are closed.
      const cancel = () => {
        try {
          running.postMessage({ type: 'cancel', n });
        } catch {
          // A process that ended has failed it already.
        }
      };
      signal.addEventListener('abort', cancel, { once: true });
      running.postMessage({ type: 'start', n, ...(options.set && { set: options.set }) });
    });
}

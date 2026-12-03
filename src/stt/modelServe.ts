import { dirname } from 'node:path';
import type { SetupProgress } from '../core/firstRun/modelSetup.ts';
import { failureCode, type ModelEvent, parseModelRequest } from '../core/firstRun/protocol.ts';
import type { ModelId } from '../core/models/catalog.ts';

export type ModelPort = { send(event: ModelEvent): void; listen(handle: (message: unknown) => void): void };
/** Answers with the folder of the model, as ensureModel does. */
export type Ensure = (onProgress: (p: SetupProgress) => void, signal: AbortSignal) => Promise<string>;

/**
 * The model process: each start runs `ensure` (ensureModel of the default model), or `speakers` or `turbo` for a
 * start of that set (the speaker models alone, the second speech model), and answers with its number;
 * a cancel stops that one, which then answers `failed` with `cancelled` once its files are closed. What is not a
 * request is ignored.
 */
export function serveModels(port: ModelPort, ensure: Ensure, speakers?: Ensure, turbo?: Ensure): void {
  const running = new Map<number, AbortController>();
  port.listen((message) => {
    const request = parseModelRequest(message);
    if (!request) return;
    const { n } = request;
    if (request.type === 'cancel') {
      running.get(n)?.abort();
      return;
    }
    if (running.has(n)) return;
    const controller = new AbortController();
    running.set(n, controller);
    const onProgress = (p: SetupProgress) =>
      port.send({ type: 'progress', n, phase: p.phase, done: p.done, total: p.total });
    const run = request.set === 'speakers' ? speakers : request.set === 'turbo' ? turbo : ensure;
    Promise.resolve()
      .then(() => {
        if (!run) throw new Error('no such download');
        return run(onProgress, controller.signal);
      })
      .then(
        (folder) => port.send({ type: 'done', n, dir: dirname(folder) }),
        (error: unknown) => port.send({ type: 'failed', n, code: failureCode(error) }),
      )
      .finally(() => running.delete(n));
  });
}

type EnsureModel = (
  id: ModelId,
  dir: string,
  onProgress: (p: SetupProgress) => void,
  options: { signal: AbortSignal },
) => Promise<string>;

/**
 * What the setup downloads: first the small models the transcription also needs (the speech detector), then the
 * model. One bar covers the downloads of all of them; checking and unpacking show the model's own.
 */
export function ensureSetup(
  ensureModel: EnsureModel,
  dir: string,
  quiet: ModelId[],
  shown: ModelId,
  bytesOf: (id: ModelId) => number,
): Ensure {
  const total = [...quiet, shown].reduce((sum, id) => sum + bytesOf(id), 0);
  return async (onProgress, signal) => {
    let before = 0;
    const downloads = (p: SetupProgress) => onProgress({ phase: 'download', done: before + p.done, total });
    for (const id of quiet) {
      await ensureModel(id, dir, (p) => p.phase === 'download' && downloads(p), { signal });
      before += bytesOf(id);
    }
    return ensureModel(shown, dir, (p) => (p.phase === 'download' ? downloads(p) : onProgress(p)), {
      signal,
    });
  };
}

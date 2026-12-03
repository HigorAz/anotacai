import { parentPort } from 'node:worker_threads';

// How a transcription process speaks to its parent: under Electron's utility process, and in tests under a
// worker thread or a child process.

export type Port = { send(event: unknown): void; listen(handle: (message: unknown) => void): void };
type UtilityPort = {
  postMessage(message: unknown): void;
  on(event: 'message', handle: (e: { data: unknown }) => void): void;
};

export function findPort(): Port | undefined {
  const utility = (process as { parentPort?: UtilityPort }).parentPort;
  if (utility) {
    return {
      send: (e) => utility.postMessage(e),
      listen: (h) => utility.on('message', ({ data }) => h(data)),
    };
  }
  const thread = parentPort;
  if (thread) return { send: (e) => thread.postMessage(e), listen: (h) => void thread.on('message', h) };
  if (process.send) {
    return { send: (e) => void process.send?.(e), listen: (h) => void process.on('message', h) };
  }
  return undefined;
}

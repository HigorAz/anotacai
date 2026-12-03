import { spawnSync } from 'node:child_process';

/**
 * Ends the app at once, as a force quit does. On Windows the pid Playwright gives is not the app's: the app is a
 * child of that process (measured 2026-11-29: ending that pid alone left the app and all its processes
 * running, and the relaunch then quit as a second instance). So there the whole tree under the pid is ended.
 */
export function forceQuit(pid: number): void {
  if (process.platform === 'win32') spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)]);
  else process.kill(pid, 'SIGKILL');
}

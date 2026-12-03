import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { app } from 'electron';
import { createHelperRunner, helperEnv } from '../../core/helper/runner.ts';

/** The Swift helper inside the app, or the one `npm run build:helper` made. Only exists on macOS. */
export function helperPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'helper', 'anotacai-helper')
    : join(app.getAppPath(), 'helper', 'bin', 'anotacai-helper');
}

/** Runs the bundled helper. `calendar request` waits for the owner, so give it a longer timeout. */
export function createHelper(timeoutMs?: number) {
  return createHelperRunner({
    path: helperPath(),
    env: helperEnv(process.env),
    spawn: (path, args, options) => spawn(path, args, options),
    ...(timeoutMs !== undefined && { timeoutMs }),
  });
}

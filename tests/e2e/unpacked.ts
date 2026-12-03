import { createRequire } from 'node:module';
import { join } from 'node:path';

/** ANOTACAI_E2E_UNPACKED=1: the test build electron-vite makes in out-e2e, run by the Electron of node_modules. */
export const UNPACKED = process.env.ANOTACAI_E2E_UNPACKED === '1';

/**
 * What to start: the packed test build at `executablePath`, or with ANOTACAI_E2E_UNPACKED=1 the unpacked one.
 * The unpacked one is the way on a Windows PC with Smart App Control on, which blocks a packed build as a
 * program nobody signed (measured 2026-11-29: "Process failed to launch" from the third build on) and lets the
 * Electron of node_modules start.
 */
export function orUnpacked(executablePath: string): { executablePath: string; args?: string[] } {
  if (!UNPACKED) return { executablePath };
  return {
    executablePath: createRequire(import.meta.url)('electron') as unknown as string,
    args: [join(process.cwd(), 'out-e2e/main/index.js')],
  };
}

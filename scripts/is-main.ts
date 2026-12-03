import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// True when the module is the command being run. Both sides are resolved, so a linked path still counts;
// comparing them unresolved made the guard exit 0 without checking anything.
export function isMain(moduleUrl: string): boolean {
  const started = process.argv[1];
  return (
    started !== undefined && realpathSync.native(started) === realpathSync.native(fileURLToPath(moduleUrl))
  );
}

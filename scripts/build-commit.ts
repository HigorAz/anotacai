import { execSync } from 'node:child_process';

/** Only what ends up in the app counts: electron-vite writes a temporary config file in the root while it builds. */
export const SHIPPED =
  'src helper package.json package-lock.json electron-builder.yml electron.vite.config.ts';

/**
 * The commit the app shows (Settings, About, and the menu). It is how a build is proven by content, so the
 * build and the install script both take it from here.
 */
export function buildCommit(cwd?: string): string {
  try {
    const opts = { cwd, stdio: ['ignore', 'pipe', 'ignore'] as ['ignore', 'pipe', 'ignore'] };
    const head = execSync('git rev-parse HEAD', opts).toString().trim();
    const dirty = execSync(`git status --porcelain -- ${SHIPPED}`, opts).toString().trim() !== '';
    return dirty ? `${head}-dirty` : head;
  } catch {
    return 'uncommitted';
  }
}

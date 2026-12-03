import { posix, win32 } from 'node:path';

// Where Claude Code is when the owner has not said. An app started from the menu bar gets a minimal PATH, so the
// command is looked for where its installers put it, once, and the path found is stored in the settings.

/** The places to look, most likely first. Only from a home folder that is an absolute path. */
export function CLI_CANDIDATES(platform: string, env: Record<string, string | undefined>): string[] {
  if (platform === 'win32') {
    const profile = env.USERPROFILE;
    return profile && win32.isAbsolute(profile) ? [win32.join(profile, '.local', 'bin', 'claude.exe')] : [];
  }
  const home = env.HOME;
  const mine =
    home && posix.isAbsolute(home)
      ? [posix.join(home, '.local', 'bin', 'claude'), posix.join(home, '.claude', 'local', 'claude')]
      : [];
  return [...mine, '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
}

/**
 * The first place whose check passes (checkCliPath: a file that can be run), as that place: an installer moves it
 * to each new version, so the real path of one version would go stale. Undefined when there is none.
 */
export async function findClaudeCli(
  platform: string,
  env: Record<string, string | undefined>,
  check: (path: string) => Promise<string>,
): Promise<string | undefined> {
  for (const path of CLI_CANDIDATES(platform, env)) {
    const found = await check(path).catch(() => undefined);
    if (found !== undefined) return path;
  }
  return undefined;
}

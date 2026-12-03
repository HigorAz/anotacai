import { describe, expect, test } from 'vitest';
import { CLI_CANDIDATES, findClaudeCli } from '../../../../src/core/claude/cliPath.ts';

describe('where Claude Code is', () => {
  test('on macOS the places its installers use, in order, from the home folder', () => {
    expect(CLI_CANDIDATES('darwin', { HOME: '/Users/ana' })).toEqual([
      '/Users/ana/.local/bin/claude',
      '/Users/ana/.claude/local/claude',
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
    ]);
  });

  test('on Windows only an .exe, from the profile folder', () => {
    expect(CLI_CANDIDATES('win32', { USERPROFILE: 'C:\\Users\\ana' })).toEqual([
      'C:\\Users\\ana\\.local\\bin\\claude.exe',
    ]);
  });

  test('a home that is not absolute is not looked in', () => {
    expect(CLI_CANDIDATES('darwin', { HOME: 'ana' })).toEqual([
      '/opt/homebrew/bin/claude',
      '/usr/local/bin/claude',
    ]);
    expect(CLI_CANDIDATES('win32', {})).toEqual([]);
  });

  test('the first place the check accepts, as that place: not the real path of one version', async () => {
    const seen: string[] = [];
    const found = await findClaudeCli('darwin', { HOME: '/Users/ana' }, async (path) => {
      seen.push(path);
      if (path !== '/opt/homebrew/bin/claude') throw new Error('missing');
      return '/opt/homebrew/Cellar/claude/1/bin/claude';
    });
    expect(found).toBe('/opt/homebrew/bin/claude');
    expect(seen).toHaveLength(3);
    expect(
      await findClaudeCli('darwin', { HOME: '/Users/ana' }, async () => Promise.reject(new Error('x'))),
    ).toBeUndefined();
  });
});

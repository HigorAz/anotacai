import { expect, test } from 'vitest';
import { keyScriptArgs, keyScriptEnv, powershellPath } from '../../../../src/core/dictation/winKeys.ts';

// How the key script of Windows is started: by Windows' own PowerShell, from the Windows folder.

const WINDOWS = { SystemRoot: 'C:\\Windows', windir: 'C:\\Windows' };

test('PowerShell is the one under the Windows folder the system names, never one from PATH', () => {
  expect(powershellPath({ ...WINDOWS, PATH: 'C:\\somewhere' })).toBe(
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  );
  expect(powershellPath({ SystemRoot: 'D:\\WINNT\\', windir: 'd:\\winnt' })).toBe(
    'D:\\WINNT\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  );
});

test.each([
  ['no Windows folder', {}],
  ['two that differ', { SystemRoot: 'C:\\Windows', windir: 'C:\\Other' }],
  ['one that climbs', { SystemRoot: 'C:\\Windows\\..\\x', windir: 'C:\\Windows\\..\\x' }],
  ['one that is no path on a drive', { SystemRoot: 'Windows', windir: 'Windows' }],
])('with %s nothing is run', (_, env) => {
  expect(powershellPath(env)).toBeUndefined();
});

test('the script is a file, what is asked comes after it, and no profile or prompt is involved', () => {
  const args = keyScriptArgs('C:\\app\\win\\anotacai-keys.ps1', ['hotkey', 'watch', '68', '3']);
  expect(args).toEqual([
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-STA',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    'C:\\app\\win\\anotacai-keys.ps1',
    'hotkey',
    'watch',
    '68',
    '3',
  ]);
  // Never a command given as text, and never the text of a paste.
  expect(args.join(' ')).not.toMatch(/-Command|-EncodedCommand/i);
  expect(keyScriptArgs('s.ps1', ['paste'])).toHaveLength(9);
});

test('the script gets what PowerShell needs to start, a PATH of Windows alone, and nothing else of the app', () => {
  const env = keyScriptEnv({
    ...WINDOWS,
    TEMP: 'C:\\Temp',
    USERPROFILE: 'C:\\Users\\ana',
    PATH: 'C:\\tools;C:\\Windows',
    ANOTACAI_GOOGLE_CLIENT_SECRET: 'x',
    NODE_OPTIONS: '--inspect',
    PSModulePath: 'C:\\mine',
  });
  expect(env).toEqual({
    ...WINDOWS,
    TEMP: 'C:\\Temp',
    USERPROFILE: 'C:\\Users\\ana',
    PATH: 'C:\\Windows\\System32;C:\\Windows',
  });
  expect(keyScriptEnv({})).toEqual({});
});

import { win32 } from 'node:path';
import { regPath } from '../recording/micRegistry.ts';

// How the key script of Windows (resources/win/anotacai-keys.ps1) is started: by Windows' own PowerShell, found
// from the Windows folder and never from PATH, with the script as a file and what it is asked as arguments. The
// text of a paste is never among them: it goes to the script's input.

/**
 * Windows PowerShell, under the Windows folder the system itself names (as reg.exe is found, micRegistry.ts).
 * Undefined when that folder cannot be told: then nothing is run.
 */
export function powershellPath(env: Record<string, string | undefined>): string | undefined {
  const reg = regPath(env);
  if (reg === undefined) return undefined;
  return win32.join(win32.dirname(reg), 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * The arguments of one run. No profile of the owner is read, nothing is asked on a console, and the clipboard
 * gets the single-threaded apartment it needs. `Bypass` is for this one process: the script is the app's own
 * file, and the owner's policy for scripts of others stays as it is.
 */
export function keyScriptArgs(script: string, args: readonly string[]): string[] {
  return [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-STA',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    script,
    ...args,
  ];
}

// What PowerShell needs to start and to find its own parts. Nothing else of the app's environment goes along.
const ENV_NAMES = [
  'SystemRoot',
  'windir',
  'SystemDrive',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'LOCALAPPDATA',
  'APPDATA',
  'ProgramData',
  'ProgramFiles',
  'USERNAME',
  'USERDOMAIN',
  'COMPUTERNAME',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
  'PATHEXT',
];

export function keyScriptEnv(env: Record<string, string | undefined>): Record<string, string> {
  const kept = Object.fromEntries(
    ENV_NAMES.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]])),
  );
  const root = env.SystemRoot;
  // Its own folders only: what PowerShell loads by name must come from Windows.
  return root === undefined ? kept : { ...kept, PATH: `${win32.join(root, 'System32')};${root}` };
}

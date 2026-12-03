import { BRAND_SLUG } from '../../shared/brand.ts';
// The text the owner pastes into Claude. Anotaçaí shows it and never writes it to a file of Claude.

export type ConnectInput = {
  /** The Node program, 22 or newer. */
  nodePath: string;
  /** The bundled server. */
  scriptPath: string;
  notesFolder: string;
  /** The agenda file in the data folder of the app. */
  agendaPath: string;
  platform: NodeJS.Platform;
};
export type ConnectCommand = { shell: 'posix' | 'powershell' | 'cmd'; command: string };
export type ConnectConfig =
  | {
      ok: true;
      /** For claude_desktop_config.json. */
      claudeDesktop: string;
      /** One line to run, for each shell that can be given exactly these paths. */
      claudeCode: ConnectCommand[];
    }
  | { ok: false; reason: string };

const NAME = BRAND_SLUG;

/** Control characters, line breaks of any kind, halves of a pair, and what makes text run the other way. */
const HIDDEN = /[\p{Cc}\p{Cs}\u2028\u2029\p{Bidi_Control}]/u;
/** Claude replaces this in some of its files. */
const VARIABLE = '${';

const isMacPath = (text: string): boolean => text.startsWith('/');
/** A drive or a share, without characters Windows has no names with. No device path. */
const isWindowsPath = (text: string): boolean =>
  /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/.?][^\\/]*[\\/]+[^\\/])/.test(text) && !/[<>"|?*:]/.test(text.slice(2));

function problem(text: unknown, windows: boolean): string | undefined {
  if (typeof text !== 'string' || text === '') return 'is missing';
  if (HIDDEN.test(text)) return 'has a character that cannot be shown';
  if (!(windows ? isWindowsPath(text) : isMacPath(text))) return 'must be a full path';
  if (text.split(windows ? /[\\/]/ : '/').some((part) => part === '.' || part === '..')) {
    return 'must be a full path without . and ..';
  }
  if (text.includes(VARIABLE)) return `has ${VARIABLE} in it, which Claude would replace`;
  return undefined;
}

/**
 * Without separators at the end. On Windows one there can escape the quote that PowerShell 5.1 puts around a word
 * with a space. Only the root of a drive keeps its own: it has no space, so nothing is put around it.
 */
function trimEnd(folder: string, windows: boolean): string {
  if (!windows) return folder.replace(/\/+$/, '') || '/';
  const trimmed = folder.replace(/[\\/]+$/, '');
  return /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}\\` : trimmed;
}

/** Whether a file is in a folder, as a system that does not tell capital letters apart sees it. */
function isInside(file: string, folder: string, windows: boolean): boolean {
  const parts = (text: string): string[] =>
    text
      .normalize('NFC')
      .toLowerCase()
      .split(windows ? /[\\/]+/ : /\/+/)
      .filter((part) => part !== '');
  const inner = parts(file);
  return parts(folder).every((part, i) => part === inner[i]);
}

const posixWord = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;
/** PowerShell takes typographic quotes for plain ones. */
const powershellWord = (text: string): string => `'${text.replace(/['\u2018-\u201b]/g, '$&$&')}'`;
/** Nothing is special between double quotes but %names%, see below. A path has no double quote. */
const cmdWord = (text: string): string => `"${text.replace(/\\+$/, '$&$&')}"`;

const ADD = `claude mcp add --transport stdio --scope user ${NAME}`;

export function connectConfig(input: ConnectInput): ConnectConfig {
  const { platform } = input;
  if (platform !== 'darwin' && platform !== 'win32') {
    return { ok: false, reason: 'Anotaçaí runs on macOS and Windows only.' };
  }
  const windows = platform === 'win32';
  for (const [what, text] of [
    ['path of Node', input.nodePath],
    ['path of the server', input.scriptPath],
    ['notes folder', input.notesFolder],
    ['agenda file', input.agendaPath],
  ] as const) {
    const why = problem(text, windows);
    if (why !== undefined) return { ok: false, reason: `The ${what} ${why}.` };
    if (what !== 'notes folder' && (windows ? /[\\/]$/ : /\/$/).test(text)) {
      return { ok: false, reason: `The ${what} must be a file.` };
    }
  }
  const { nodePath, scriptPath, agendaPath } = input;
  const folder = trimEnd(input.notesFolder, windows);
  if (isInside(agendaPath, folder, windows)) {
    return { ok: false, reason: 'The agenda file must not be in the notes folder.' };
  }
  const line = [nodePath, scriptPath, folder, '--agenda', agendaPath];
  const [command, ...args] = line;
  // What comes after `--` is not for claude itself.
  const words = (quote: (text: string) => string): string => line.map(quote).join(' ');
  const commands: ConnectCommand[] = [];
  if (!windows) commands.push({ shell: 'posix', command: `${ADD} -- ${words(posixWord)}` });
  else {
    // Quoted, because PowerShell takes a plain `--` away when claude is a script.
    commands.push({
      shell: 'powershell',
      command: `${ADD} ${powershellWord('--')} ${words(powershellWord)}`,
    });
    // cmd replaces %names% between quotes too, and has no way to stop it on a line that is typed.
    if (!line.some((p) => p.includes('%'))) {
      commands.push({ shell: 'cmd', command: `${ADD} ${cmdWord('--')} ${words(cmdWord)}` });
    }
  }
  return {
    ok: true,
    claudeDesktop: JSON.stringify({ mcpServers: { [NAME]: { command, args } } }, null, 2),
    claudeCode: commands,
  };
}

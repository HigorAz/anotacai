import { posix, win32 } from 'node:path';
import { type ConnectCommand, connectConfig } from './connectConfig.ts';

// What the Claude page shows to connect Claude to the Anotaçaí server. The installed app cannot run as Node (its
// fuses), so Claude starts the bundled server with a Node of its own, found here by absolute path.

export const NODE_MIN_MAJOR = 22;

export type NodeFound = { path: string; version: string };
export type ConnectPanelInput = {
  /** The Node that answered with NODE_MIN_MAJOR or newer, if one did. */
  node: NodeFound | undefined;
  /** The places looked at, in order. */
  looked: string[];
  scriptPath: string;
  notesFolder: string;
  agendaPath: string;
  platform: NodeJS.Platform;
};
export const CONNECT_ENTRY_IDS = [
  'claude-code-posix',
  'claude-code-powershell',
  'claude-code-cmd',
  'claude-code-json',
  'claude-desktop',
] as const;
export type ConnectEntryId = (typeof CONNECT_ENTRY_IDS)[number];
/** `hint`: a line shown under the text. */
export type ConnectEntry = { id: ConnectEntryId; label: string; text: string; hint?: string };
export type ConnectPanelView =
  | {
      ok: true;
      /** Which Node, as shown. */
      node: string;
      entries: ConnectEntry[];
      /** Something to do before copying anything. */
      warning?: string;
      /** What Claude runs, for the test button. Never shown. */
      launch: { command: string; args: string[] };
    }
  | { ok: false; reason: string; looked: string[] };

const SHELL_ENTRY: Record<ConnectCommand['shell'], { id: ConnectEntryId; label: string }> = {
  posix: { id: 'claude-code-posix', label: 'Claude Code, in a terminal' },
  powershell: { id: 'claude-code-powershell', label: 'Claude Code, in PowerShell' },
  cmd: { id: 'claude-code-cmd', label: 'Claude Code, in Command Prompt' },
};

export const TRANSLOCATED =
  'Anotaçaí is running from a temporary copy that macOS made. Move Anotaçaí to Applications, open it from there, then copy the text again.';
export const NOT_TO_COMMIT = 'It holds paths of this computer: do not commit it to a shared repository.';

export const NO_NODE =
  'Claude starts the Anotaçaí server with Node 22 or newer, and none was found. Install Node from nodejs.org, then press Look again.';

/**
 * Where installers put Node, most likely first. Not the version folders of nvm and the like: they go stale with
 * each new version. Only from folders that are absolute paths.
 */
export function NODE_CANDIDATES(platform: string, env: Record<string, string | undefined>): string[] {
  if (platform === 'win32') {
    const found: string[] = [];
    const { ProgramFiles: programs, USERPROFILE: profile } = env;
    if (programs && win32.isAbsolute(programs)) found.push(win32.join(programs, 'nodejs', 'node.exe'));
    if (profile && win32.isAbsolute(profile))
      found.push(win32.join(profile, 'scoop', 'apps', 'nodejs', 'current', 'node.exe'));
    return found;
  }
  const home = env.HOME;
  const mine = home && posix.isAbsolute(home) ? [posix.join(home, '.volta', 'bin', 'node')] : [];
  return ['/opt/homebrew/bin/node', '/usr/local/bin/node', ...mine];
}

/** The major version in what `node --version` prints, or undefined for anything else. */
export function nodeMajor(text: string): number | undefined {
  const m = /^v(\d{1,4})\.\d{1,6}\.\d{1,6}\r?\n?$/.exec(text);
  return m ? Number(m[1]) : undefined;
}

/**
 * The first place whose `node --version` says NODE_MIN_MAJOR or newer, kept as that place: an installer replaces
 * what is behind it with each version. `looked`: the places asked, up to that one.
 */
export async function findNode(
  platform: string,
  env: Record<string, string | undefined>,
  version: (path: string) => Promise<string>,
): Promise<{ node?: NodeFound; looked: string[] }> {
  const looked: string[] = [];
  for (const path of NODE_CANDIDATES(platform, env)) {
    looked.push(path);
    const text = await version(path).catch(() => '');
    const major = nodeMajor(text);
    if (major !== undefined && major >= NODE_MIN_MAJOR)
      return { node: { path, version: text.trim() }, looked };
  }
  return { looked };
}

export function connectPanel(input: ConnectPanelInput): ConnectPanelView {
  const { node, looked } = input;
  if (!node) return { ok: false, reason: NO_NODE, looked };
  const config = connectConfig({
    nodePath: node.path,
    scriptPath: input.scriptPath,
    notesFolder: input.notesFolder,
    agendaPath: input.agendaPath,
    platform: input.platform,
  });
  if (!config.ok) return { ok: false, reason: config.reason, looked };
  const desktop = JSON.parse(config.claudeDesktop) as {
    mcpServers: { anotacai: { command: string; args: string[] } };
  };
  const { command, args } = desktop.mcpServers.anotacai;
  const codeJson = JSON.stringify({ mcpServers: { anotacai: { type: 'stdio', command, args } } }, null, 2);
  return {
    ok: true,
    node: `${node.path} (${node.version})`,
    entries: [
      ...config.claudeCode.map((c) => ({ ...SHELL_ENTRY[c.shell], text: c.command })),
      {
        id: 'claude-code-json',
        label: 'Claude Code, as JSON (a project .mcp.json)',
        text: codeJson,
        hint: NOT_TO_COMMIT,
      },
      {
        id: 'claude-desktop',
        label: 'Claude Desktop (claude_desktop_config.json)',
        text: config.claudeDesktop,
      },
    ],
    launch: { command, args },
    // A quarantined app opened from Downloads runs from a random folder that is gone at the next start.
    ...(input.platform === 'darwin' &&
      input.scriptPath.includes('/AppTranslocation/') && { warning: TRANSLOCATED }),
  };
}

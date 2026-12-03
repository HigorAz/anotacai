import { expect, test } from 'vitest';
import {
  type ConnectPanelInput,
  connectPanel,
  findNode,
  NODE_CANDIDATES,
  nodeMajor,
} from '../../../../src/core/claude/connectPanel.ts';

const MAC: ConnectPanelInput = {
  node: { path: '/opt/homebrew/bin/node', version: 'v22.13.1' },
  looked: ['/opt/homebrew/bin/node'],
  scriptPath: '/Applications/Anotacai.app/Contents/Resources/mcp/anotacai-mcp.mjs',
  notesFolder: '/Users/ana/notes/meetings',
  agendaPath: '/Users/ana/Library/Application Support/Anotacai/.anotacai-agenda.json',
  platform: 'darwin',
};
const WIN: ConnectPanelInput = {
  node: { path: 'C:\\Program Files\\nodejs\\node.exe', version: 'v24.1.0' },
  looked: ['C:\\Program Files\\nodejs\\node.exe'],
  scriptPath: 'C:\\Users\\ana\\Anotacai 1\\resources\\mcp\\anotacai-mcp.mjs',
  notesFolder: "\\\\server\\share\\Ana's notes\\meetings",
  agendaPath: 'C:\\Users\\ana\\AppData\\Roaming\\Anotacai\\.anotacai-agenda.json',
  platform: 'win32',
};

function shown(input: ConnectPanelInput) {
  const view = connectPanel(input);
  if (!view.ok) throw new Error(view.reason);
  const text = (id: string) => view.entries.find((e) => e.id === id)?.text;
  return { view, text };
}

test('macOS: the claude mcp add command, its JSON and the JSON of Claude Desktop, one entry each', () => {
  const { view, text } = shown(MAC);
  expect(view.entries.map((e) => e.id)).toEqual(['claude-code-posix', 'claude-code-json', 'claude-desktop']);
  expect(text('claude-code-posix')).toBe(
    "claude mcp add --transport stdio --scope user anotacai -- '/opt/homebrew/bin/node' " +
      "'/Applications/Anotacai.app/Contents/Resources/mcp/anotacai-mcp.mjs' '/Users/ana/notes/meetings' " +
      "'--agenda' '/Users/ana/Library/Application Support/Anotacai/.anotacai-agenda.json'",
  );
  expect(JSON.parse(text('claude-desktop') ?? '')).toEqual({
    mcpServers: {
      anotacai: {
        command: '/opt/homebrew/bin/node',
        args: [MAC.scriptPath, MAC.notesFolder, '--agenda', MAC.agendaPath],
      },
    },
  });
  expect(JSON.parse(text('claude-code-json') ?? '')).toEqual({
    mcpServers: {
      anotacai: {
        type: 'stdio',
        command: '/opt/homebrew/bin/node',
        args: [MAC.scriptPath, MAC.notesFolder, '--agenda', MAC.agendaPath],
      },
    },
  });
  expect(view.launch).toEqual({
    command: '/opt/homebrew/bin/node',
    args: [MAC.scriptPath, MAC.notesFolder, '--agenda', MAC.agendaPath],
  });
  expect(view.node).toBe('/opt/homebrew/bin/node (v22.13.1)');
});

test('Windows: PowerShell and cmd lines as the app builds them, and the two JSON texts', () => {
  const { view } = shown({ ...WIN, notesFolder: 'C:\\Users\\ana\\Anotacai\\meetings' });
  expect(view.entries.map((e) => e.id)).toEqual([
    'claude-code-powershell',
    'claude-code-cmd',
    'claude-code-json',
    'claude-desktop',
  ]);
  expect(view.entries.map((e) => e.label)).toEqual([
    'Claude Code, in PowerShell',
    'Claude Code, in Command Prompt',
    'Claude Code, as JSON (a project .mcp.json)',
    'Claude Desktop (claude_desktop_config.json)',
  ]);
});

test('the copied configs are valid JSON with every path kept exactly: spaces, quotes, backslashes, a share', () => {
  const nasty: ConnectPanelInput[] = [
    WIN,
    { ...WIN, scriptPath: '\\\\nas\\apps\\Anotacai\\resources\\mcp\\anotacai-mcp.mjs' },
    { ...WIN, notesFolder: 'D:\\a b\\c\u2019d\\meetings' },
    {
      ...MAC,
      notesFolder: '/Users/ana/My "notes"\\ x/meetings',
      scriptPath: "/Applications/Ana's Anotacai.app/Contents/Resources/mcp/anotacai-mcp.mjs",
    },
  ];
  for (const input of nasty) {
    const { text } = shown(input);
    const args = [input.scriptPath, input.notesFolder.replace(/[\\/]+$/, ''), '--agenda', input.agendaPath];
    for (const id of ['claude-desktop', 'claude-code-json']) {
      const parsed = JSON.parse(text(id) ?? '');
      expect(parsed.mcpServers.anotacai.command).toBe(input.node?.path);
      expect(parsed.mcpServers.anotacai.args).toEqual(args);
    }
  }
});

test('without Node 22 or newer nothing to paste is shown, only the rule and where Anotaçaí looked', () => {
  const view = connectPanel({
    ...MAC,
    node: undefined,
    looked: ['/opt/homebrew/bin/node', '/usr/local/bin/node'],
  });
  expect(view).toEqual({
    ok: false,
    reason:
      'Claude starts the Anotaçaí server with Node 22 or newer, and none was found. Install Node from nodejs.org, then press Look again.',
    looked: ['/opt/homebrew/bin/node', '/usr/local/bin/node'],
  });
});

test('a path connectConfig refuses is told as it is, with nothing to paste', () => {
  const view = connectPanel({ ...MAC, notesFolder: 'notes' });
  expect(view).toEqual({ ok: false, reason: 'The notes folder must be a full path.', looked: MAC.looked });
});

test('the places Node is looked for, from absolute home folders only', () => {
  expect(NODE_CANDIDATES('darwin', { HOME: '/Users/ana' })).toEqual([
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    '/Users/ana/.volta/bin/node',
  ]);
  expect(NODE_CANDIDATES('darwin', { HOME: 'relative' })).toEqual([
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
  ]);
  expect(
    NODE_CANDIDATES('win32', { ProgramFiles: 'C:\\Program Files', USERPROFILE: 'C:\\Users\\ana' }),
  ).toEqual([
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Users\\ana\\scoop\\apps\\nodejs\\current\\node.exe',
  ]);
  expect(NODE_CANDIDATES('win32', { ProgramFiles: 'x', USERPROFILE: '' })).toEqual([]);
});

test('nodeMajor reads what node --version prints, and nothing else', () => {
  expect(nodeMajor('v22.13.1\n')).toBe(22);
  expect(nodeMajor('v24.0.0\r\n')).toBe(24);
  for (const bad of ['22.1.0', 'v22', 'v22.1', 'hello v22.1.0', 'v22.1.0 extra', '', 'vx.1.2']) {
    expect(nodeMajor(bad)).toBeUndefined();
  }
});

test('findNode takes the first place that answers with 22 or newer, and says where it looked', async () => {
  const answers: Record<string, string> = {
    '/opt/homebrew/bin/node': 'v20.11.0',
    '/usr/local/bin/node': 'v22.0.0',
    '/Users/ana/.volta/bin/node': 'v26.1.0',
  };
  const asked: string[] = [];
  const version = async (path: string) => {
    asked.push(path);
    const v = answers[path];
    if (v === undefined) throw new Error('none');
    return v;
  };
  expect(await findNode('darwin', { HOME: '/Users/ana' }, version)).toEqual({
    node: { path: '/usr/local/bin/node', version: 'v22.0.0' },
    looked: ['/opt/homebrew/bin/node', '/usr/local/bin/node'],
  });
  expect(asked).toEqual(['/opt/homebrew/bin/node', '/usr/local/bin/node']);
  const none = await findNode('darwin', { HOME: '/x' }, async () => 'v21.9.9');
  expect(none).toEqual({ looked: ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/x/.volta/bin/node'] });
  const failing = await findNode('darwin', {}, async () => {
    throw new Error('ENOENT');
  });
  expect(failing.node).toBeUndefined();
});

test('macOS: an app run from a translocated copy is warned to be moved to Applications first', () => {
  const moved = connectPanel({
    ...MAC,
    scriptPath:
      '/private/var/folders/xy/T/AppTranslocation/0A1B/d/Anotacai.app/Contents/Resources/mcp/anotacai-mcp.mjs',
  });
  if (!moved.ok) throw new Error(moved.reason);
  expect(moved.warning).toBe(
    'Anotaçaí is running from a temporary copy that macOS made. Move Anotaçaí to Applications, open it from there, then copy the text again.',
  );
  const { view } = shown(MAC);
  expect(view.warning).toBeUndefined();
  const win = connectPanel({ ...WIN, scriptPath: 'C:/Users/ana/AppTranslocation/x/anotacai-mcp.mjs' });
  expect(win.ok && win.warning).toBeUndefined();
});

test('the project .mcp.json entry says it holds paths of this computer and should not be committed', () => {
  const { view } = shown(MAC);
  expect(view.entries.find((e) => e.id === 'claude-code-json')?.hint).toBe(
    'It holds paths of this computer: do not commit it to a shared repository.',
  );
  expect(view.entries.filter((e) => e.hint !== undefined).map((e) => e.id)).toEqual(['claude-code-json']);
});

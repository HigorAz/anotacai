import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { NO_ACCOUNTS } from '../../../src/core/calendar/accounts.ts';
import { connectPanel } from '../../../src/core/claude/connectPanel.ts';
import { defaultSettings } from '../../../src/core/settings/schema.ts';
import { ConnectPanel } from '../../../src/renderer/settings/ConnectPanel.tsx';
import { SettingsPage } from '../../../src/renderer/settings/SettingsPage.tsx';
import type { ConnectView } from '../../../src/shared/ipc.ts';

const ACTIONS = { copy: async () => true, test: async () => ({ ok: true, message: '' }), look: () => {} };

function viewOf(platform: NodeJS.Platform): ConnectView {
  const win = platform === 'win32';
  const made = connectPanel({
    node: {
      path: win ? 'C:\\Program Files\\nodejs\\node.exe' : '/opt/homebrew/bin/node',
      version: 'v22.13.1',
    },
    looked: [],
    scriptPath: win
      ? 'C:\\Users\\ana\\Anotacai\\resources\\mcp\\anotacai-mcp.mjs'
      : '/Applications/Anotacai.app/Contents/Resources/mcp/anotacai-mcp.mjs',
    notesFolder: win ? 'C:\\Users\\ana\\Anotacai\\meetings' : '/Users/ana/notes/meetings',
    agendaPath: win
      ? 'C:\\Users\\ana\\AppData\\Roaming\\Anotacai\\a.json'
      : '/Users/ana/Library/Anotacai/a.json',
    platform,
  });
  if (!made.ok) throw new Error(made.reason);
  const { launch: _, ...shown } = made;
  return shown;
}

const html = (view: ConnectView | undefined) =>
  renderToStaticMarkup(<ConnectPanel view={view} actions={ACTIONS} />);

test('macOS: each text to paste with its own copy button, the Node in use, and that Anotaçaí edits nothing', () => {
  const shown = html(viewOf('darwin'));
  expect(shown).toContain('<h3>Connect Claude to your meetings</h3>');
  expect(shown).toContain('Claude Code, in a terminal');
  expect(shown).toContain('Claude Code, as JSON (a project .mcp.json)');
  expect(shown).toContain('Claude Desktop (claude_desktop_config.json)');
  expect(shown.match(/>Copy<\/button>/g)?.length).toBe(3);
  expect(shown).toContain(
    'claude mcp add --transport stdio --scope user anotacai -- &#x27;/opt/homebrew/bin/node&#x27;',
  );
  expect(shown).toContain('&quot;command&quot;: &quot;/opt/homebrew/bin/node&quot;');
  expect(shown).toContain('Node in use: <code>/opt/homebrew/bin/node (v22.13.1)</code>');
  expect(shown).toContain('Anotaçaí never changes the settings of Claude Code or Claude Desktop');
  expect(shown).toContain('Node 22 or newer');
  expect(shown).toContain('>Test the server</button>');
  expect(shown).toContain('>Look again</button>');
});

test('Windows: PowerShell and Command Prompt, as the app builds them', () => {
  const shown = html(viewOf('win32'));
  expect(shown).toContain('Claude Code, in PowerShell');
  expect(shown).toContain('Claude Code, in Command Prompt');
  expect(shown).not.toContain('in a terminal');
  expect(shown.match(/>Copy<\/button>/g)?.length).toBe(4);
  // Backslashes as JSON writes them.
  expect(shown).toContain('C:\\\\Program Files\\\\nodejs\\\\node.exe');
});

test('without Node: the reason and where Anotaçaí looked, nothing to copy and nothing to test', () => {
  const shown = html({
    ok: false,
    reason: 'No Node here.',
    looked: ['/opt/homebrew/bin/node', '/usr/local/bin/node'],
  });
  expect(shown).toContain('No Node here.');
  expect(shown).toContain(
    '<li><code>/opt/homebrew/bin/node</code></li><li><code>/usr/local/bin/node</code></li>',
  );
  expect(shown).not.toContain('>Copy</button>');
  expect(shown).not.toContain('Test the server');
  expect(shown).toContain('>Look again</button>');
});

test('a path from the system is text, never markup', () => {
  const shown = html({ ok: false, reason: 'r', looked: ['/x/<img src=x>'] });
  expect(shown).not.toContain('<img');
});

test('the Claude page has the panel', () => {
  const shown = renderToStaticMarkup(
    <SettingsPage
      page="claude"
      settings={defaultSettings()}
      calendar={{
        agenda: { current: [], next: [], today: [], tomorrow: [], stale: false },
        providers: [],
        actions: { allow: false, accounts: NO_ACCOUNTS },
      }}
      info={undefined}
      folders={undefined}
      claude={undefined}
      connect={viewOf('darwin')}
      problems={[]}
      hotkeyProblems={[]}
      onPage={() => {}}
      actions={{
        set: () => {},
        saveFeed: async () => ({ problems: [] }),
        preview: async () => ({ matches: [], unsure: [] }),
        list: async () => ({ settings: defaultSettings(), problems: [], revision: 'r' }),
        removeFeed: () => {},
        allow: () => {},
        refresh: () => {},
        claude: {
          saveKey: async () => ({ keySet: false, cliFound: false }),
          removeKey: () => {},
          findCli: () => {},
          chooseCli: () => {},
        },
        connect: ACTIONS,
      }}
    />,
  );
  expect(shown).toContain('Connect Claude to your meetings');
});

test('the panel says to copy again when Node or Anotaçaí moves, and shows a warning and a hint', () => {
  const view = viewOf('darwin');
  if (!view.ok) throw new Error('not ok');
  const shown = html({ ...view, warning: 'Move it first.' });
  expect(shown).toContain(
    'If Node or Anotaçaí moves, or Node is upgraded to another place, copy the text again.',
  );
  expect(shown).toContain('<p class="problem" role="alert">Move it first.</p>');
  expect(shown).toContain('do not commit it to a shared repository.');
});

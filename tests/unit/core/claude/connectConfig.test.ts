import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { expect, test } from 'vitest';
import { type ConnectInput, connectConfig } from '../../../../src/core/claude/connectConfig.ts';
import { pick, randomFrom } from './nasty.ts';

const MAC: ConnectInput = {
  nodePath: '/opt/homebrew/bin/node',
  scriptPath: '/Applications/Anotacai.app/Contents/Resources/mcp/anotacai-mcp.mjs',
  notesFolder: '/Users/ana/notes/meetings',
  agendaPath: '/Users/ana/Library/Application Support/Anotacai/agenda.json',
  platform: 'darwin',
};
const WIN: ConnectInput = {
  nodePath: 'C:\\Program Files\\nodejs\\node.exe',
  scriptPath: 'C:\\Users\\ana\\Anotacai\\resources\\mcp\\anotacai-mcp.mjs',
  notesFolder: 'C:\\Users\\ana\\Anotacai\\meetings',
  agendaPath: 'C:\\Users\\ana\\AppData\\Roaming\\Anotacai\\agenda.json',
  platform: 'win32',
};
function made(input: ConnectInput) {
  const config = connectConfig(input);
  if (!config.ok) throw new Error(config.reason);
  const command = (shell: string) => config.claudeCode.find((c) => c.shell === shell)?.command;
  return { config, command, desktop: JSON.parse(config.claudeDesktop) };
}
const pathsOf = (i: ConnectInput): string[] => [
  i.nodePath,
  i.scriptPath,
  i.notesFolder,
  '--agenda',
  i.agendaPath,
];

test('the exact text on macOS', () => {
  const { config } = made(MAC);
  expect(config.claudeDesktop).toBe(`{
  "mcpServers": {
    "anotacai": {
      "command": "/opt/homebrew/bin/node",
      "args": [
        "/Applications/Anotacai.app/Contents/Resources/mcp/anotacai-mcp.mjs",
        "/Users/ana/notes/meetings",
        "--agenda",
        "/Users/ana/Library/Application Support/Anotacai/agenda.json"
      ]
    }
  }
}`);
  expect(config.claudeCode).toEqual([
    {
      shell: 'posix',
      command:
        "claude mcp add --transport stdio --scope user anotacai -- '/opt/homebrew/bin/node' '/Applications/Anotacai.app/Contents/Resources/mcp/anotacai-mcp.mjs' '/Users/ana/notes/meetings' '--agenda' '/Users/ana/Library/Application Support/Anotacai/agenda.json'",
    },
  ]);
});

test('the exact text on Windows', () => {
  const { config, desktop } = made(WIN);
  expect(desktop).toEqual({
    mcpServers: { anotacai: { command: WIN.nodePath, args: pathsOf(WIN).slice(1) } },
  });
  expect(config.claudeCode).toEqual([
    {
      shell: 'powershell',
      command:
        "claude mcp add --transport stdio --scope user anotacai '--' 'C:\\Program Files\\nodejs\\node.exe' 'C:\\Users\\ana\\Anotacai\\resources\\mcp\\anotacai-mcp.mjs' 'C:\\Users\\ana\\Anotacai\\meetings' '--agenda' 'C:\\Users\\ana\\AppData\\Roaming\\Anotacai\\agenda.json'",
    },
    {
      shell: 'cmd',
      command:
        'claude mcp add --transport stdio --scope user anotacai "--" "C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\ana\\Anotacai\\resources\\mcp\\anotacai-mcp.mjs" "C:\\Users\\ana\\Anotacai\\meetings" "--agenda" "C:\\Users\\ana\\AppData\\Roaming\\Anotacai\\agenda.json"',
    },
  ]);
});

const NASTY_POSIX = [
  ' ',
  '  ',
  "'",
  "''",
  '"',
  '\\',
  '\\\\',
  '$HOME',
  '$(id)',
  '`id`',
  '!',
  '!!',
  '*',
  '?',
  '~',
  '#',
  '&',
  ';',
  '|',
  '<',
  '>',
  '(',
  ')',
  '{a,b}',
  '[x]',
  '%',
  '^',
  '=',
  '-',
  '--',
  'ação',
  '日本',
  '😀',
  'é'.normalize('NFD'),
  'a',
  'B',
];
const shells = ['/bin/sh', '/bin/bash', '/bin/zsh', '/bin/dash'].filter((s) => existsSync(s));

test.skipIf(shells.length === 0)('a shell gives claude exactly these paths', () => {
  const random = randomFrom(7);
  const part = () =>
    Array.from({ length: 1 + Math.floor(random() * 6) }, () => pick(random, NASTY_POSIX))
      .join('')
      .replaceAll('/', '');
  const inputs = Array.from(
    { length: 400 },
    (): ConnectInput => ({
      nodePath: `/${part()}/node`,
      scriptPath: `/a/${part()}.mjs`,
      notesFolder: `/${part()}x`,
      agendaPath: `/b/${part()}y`,
      platform: 'darwin',
    }),
  ).filter((i) => connectConfig(i).ok);
  expect(inputs.length).toBeGreaterThan(350);
  for (const shell of shells) {
    const script = `claude() { printf '%s\\0' "$@"; printf '\\n\\0'; }\n${inputs.map((i) => made(i).command('posix')).join('\n')}\n`;
    const { stdout, status } = spawnSync(shell, ['-c', script], { encoding: 'utf8', env: {} });
    expect(status).toBe(0);
    const runs = stdout
      .split('\n\0')
      .slice(0, -1)
      .map((run) => run.split('\0').slice(0, -1));
    expect(runs).toEqual(
      inputs.map((i) => [
        'mcp',
        'add',
        '--transport',
        'stdio',
        '--scope',
        'user',
        'anotacai',
        '--',
        ...pathsOf(i),
      ]),
    );
  }
});

/** The rules of Windows PowerShell for a word in single quotes. */
function powershellWords(line: string): string[] {
  const words: string[] = [];
  const quote = /['\u2018\u2019\u201a\u201b]/;
  for (let at = 0; at < line.length; ) {
    if (line[at] === ' ') {
      at++;
      continue;
    }
    let word = '';
    if (quote.test(line[at] ?? '')) {
      for (at++; ; at++) {
        if (at >= line.length) throw new Error('not closed');
        if (!quote.test(line[at] ?? '')) word += line[at];
        else if (quote.test(line[at + 1] ?? ''))
          word += line[++at]; // the second one is taken
        else break;
      }
      at++;
      if (at < line.length && line[at] !== ' ') throw new Error('goes on after the quote');
    } else while (at < line.length && line[at] !== ' ') word += line[at++];
    words.push(word);
  }
  return words;
}
/** How a program on Windows splits its command line. */
function programWords(line: string): string[] {
  const words: string[] = [];
  let word = '';
  let inQuotes = false;
  let any = false;
  for (let at = 0; at < line.length; at++) {
    const slashes = /^\\*/.exec(line.slice(at))?.[0].length ?? 0;
    const after = line[at + slashes];
    if (slashes > 0) {
      word += '\\'.repeat(after === '"' ? Math.floor(slashes / 2) : slashes);
      any = true;
      at += slashes - 1;
      if (after === '"' && slashes % 2 === 1) {
        word += '"';
        at++;
      }
    } else if (line[at] === '"') {
      inQuotes = !inQuotes;
      any = true;
    } else if (line[at] === ' ' && !inQuotes) {
      if (any) words.push(word);
      word = '';
      any = false;
    } else {
      word += line[at];
      any = true;
    }
  }
  if (any) words.push(word);
  return words;
}

const NASTY_WIN = [
  ' ',
  '  ',
  "'",
  "''",
  '\u2019',
  '\u2018',
  '\u201b',
  '$env:X',
  '$(id)',
  '`',
  '!',
  '~',
  '#',
  '&',
  ';',
  '(',
  ')',
  '{a}',
  '[x]',
  '^',
  '=',
  '-',
  '--',
  '@x',
  ',',
  'ação',
  '日本',
  '😀',
  'a',
  'B',
  '\\',
  '%',
  '%PATH%',
];

test('the words on Windows are exactly these paths, by the rules of its shells', () => {
  const random = randomFrom(8);
  const part = () =>
    Array.from({ length: 1 + Math.floor(random() * 6) }, () => pick(random, NASTY_WIN))
      .join('')
      .replace(/\\+/g, '\\')
      .replace(/^\\|\\$/g, '');
  let withCmd = 0;
  let done = 0;
  for (let i = 0; i < 2000; i++) {
    const input: ConnectInput = {
      nodePath: `C:\\${part()}x\\node.exe`,
      scriptPath: `D:\\${part()}.mjs`,
      notesFolder: `c:\\${part()}x`,
      agendaPath: `e:\\${part()}y`,
      platform: 'win32',
    };
    if (!connectConfig(input).ok) continue;
    done++;
    const { command, desktop } = made(input);
    const words = [
      'claude',
      'mcp',
      'add',
      '--transport',
      'stdio',
      '--scope',
      'user',
      'anotacai',
      '--',
      ...pathsOf(input),
    ];
    expect(powershellWords(command('powershell') ?? '')).toEqual(words);
    expect(desktop.mcpServers.anotacai).toEqual({
      command: input.nodePath,
      args: pathsOf(input).slice(1),
    });
    const cmd = command('cmd');
    // Between quotes, cmd only replaces %names%, and nothing there can stop it.
    expect(cmd === undefined).toBe(pathsOf(input).some((p) => p.includes('%')));
    if (cmd !== undefined) {
      withCmd++;
      expect(programWords(cmd)).toEqual(words);
    }
  }
  expect(done).toBeGreaterThan(1200);
  expect(withCmd).toBeGreaterThan(300);
});

test('JSON reads back as these paths', () => {
  for (const part of NASTY_POSIX) {
    const input = { ...MAC, notesFolder: `/Users/ana/${part}x`, scriptPath: `/a/${part}.mjs` };
    expect(made(input).desktop.mcpServers.anotacai).toEqual({
      command: input.nodePath,
      args: pathsOf(input).slice(1),
    });
  }
});

test('a separator at the end of the folder is left out, but not that of a root', () => {
  const folder = (input: ConnectInput) => made(input).desktop.mcpServers.anotacai.args[1];
  expect(folder({ ...MAC, notesFolder: '/Users/ana/notes//' })).toBe('/Users/ana/notes');
  expect(folder({ ...MAC, notesFolder: '/a\\' })).toBe('/a\\');
  expect(folder({ ...WIN, notesFolder: 'C:\\notes\\' })).toBe('C:\\notes');
  expect(folder({ ...WIN, notesFolder: 'C:\\my notes/' })).toBe('C:\\my notes');
  const root = { ...WIN, notesFolder: 'D:\\' };
  expect(folder(root)).toBe('D:\\');
  expect(programWords(made(root).command('cmd') ?? '').at(-3)).toBe('D:\\');
  expect(
    programWords(made({ ...WIN, notesFolder: '\\\\server\\my share\\notes' }).command('cmd') ?? '').at(-3),
  ).toBe('\\\\server\\my share\\notes');
});

const KEYS = ['nodePath', 'scriptPath', 'notesFolder', 'agendaPath'] as const;
const BAD_BOTH = ['', ' ', 'node', './node', '../node', '~/node', 'file:///a', '\0', 'a\0b'];
const BAD_MAC = [
  'C:\\node.exe',
  '\\\\server\\share\\x',
  '/a\nb',
  '/a\rb',
  '/a\tb',
  '/a\0b',
  '/a\u001bb',
  '/a\u007fb',
  '/a\u0085b',
  '/a\u2028b',
  '/a\u2029b',
  '/a\u202eb',
  '/a\u2066b',
  '/a\ud800',
  '/a\u0024{HOME}',
  ' /a',
  '/a/../b',
  '/a/./b',
];
const BAD_WIN = [
  '/usr/bin/node',
  '\\node.exe',
  'C:node.exe',
  'C:',
  'C:\\a"b',
  'C:\\a|b',
  'C:\\a<b',
  'C:\\a>b',
  'C:\\a?b',
  'C:\\a*b',
  'C:\\a:b',
  '\\\\?\\C:\\a',
  '\\\\.\\C:\\a',
  '\\\\server',
  '\\\\server\\',
  'C:\\a\nb',
  'C:\\a\u202eb',
  'C:\\a\u0024{X}',
  'C:\\a\\..\\b',
  'C:/a/./b',
];

test.each(KEYS)('%s that is relative, has a control character or means something else is refused', (key) => {
  for (const [good, bad] of [
    [MAC, BAD_MAC],
    [WIN, BAD_WIN],
  ] as const) {
    for (const path of [...BAD_BOTH, ...bad]) {
      const config = connectConfig({ ...good, [key]: path });
      expect([good.platform, path, config.ok]).toEqual([good.platform, path, false]);
      if (!config.ok && path.trim() !== '') expect(config.reason).not.toContain(path);
    }
  }
});

test.each([5, null, undefined, {}, ['/a']])('a path that is not text is refused: %j', (path) => {
  expect(connectConfig({ ...MAC, nodePath: path as never }).ok).toBe(false);
});

test.each(['linux', 'freebsd', 'toString'])(
  'a system Anotaçaí does not run on is refused: %s',
  (platform) => {
    expect(connectConfig({ ...MAC, platform: platform as NodeJS.Platform }).ok).toBe(false);
  },
);

test('no word on Windows ends with a backslash that could escape a quote', () => {
  // PowerShell 5.1 puts a word with a space between quotes as it is: a backslash at its end escapes the quote.
  for (const notesFolder of [
    '\\\\server\\my share\\',
    '\\\\server\\my share\\\\',
    '//server/my share/',
    '\\\\server\\my share\\notes\\',
    'C:\\my notes\\\\',
  ]) {
    const { command, desktop } = made({ ...WIN, notesFolder });
    const folder = desktop.mcpServers.anotacai.args[1];
    expect([notesFolder, folder]).toEqual([notesFolder, notesFolder.replace(/[\\/]+$/, '')]);
    expect(command('powershell')).not.toMatch(/ [^']*\\'(?: |$)/);
  }
  expect(made({ ...WIN, notesFolder: 'D:\\' }).desktop.mcpServers.anotacai.args[1]).toBe('D:\\'); // has no space
});

test.each(['nodePath', 'scriptPath', 'agendaPath'] as const)(
  '%s that ends with a separator is no file',
  (key) => {
    for (const [input, path] of [
      [MAC, '/a b/'],
      [WIN, 'C:\\a b\\'],
      [WIN, 'C:\\a b/'],
      [WIN, '\\\\server\\my share\\'],
    ] as const) {
      expect(connectConfig({ ...input, [key]: path }).ok).toBe(false);
    }
  },
);

test('an agenda in the notes folder is refused', () => {
  const bad = (input: ConnectInput, notesFolder: string, agendaPath: string) => {
    const config = connectConfig({ ...input, notesFolder, agendaPath });
    expect([agendaPath, config.ok ? '' : config.reason]).toEqual([
      agendaPath,
      'The agenda file must not be in the notes folder.',
    ]);
  };
  bad(MAC, '/a/notes', '/a/notes/agenda.json');
  bad(MAC, '/a/notes/', '/A/Notes/sub//agenda.json');
  bad(MAC, '/a/notes', '/a/notes');
  bad(MAC, '/', '/a/agenda.json');
  bad(WIN, 'C:\\notes', 'c:/NOTES/agenda.json');
  bad(WIN, 'C:\\', 'C:\\agenda.json');
  expect(connectConfig({ ...MAC, notesFolder: '/a/notes', agendaPath: '/a/notes 2/agenda.json' }).ok).toBe(
    true,
  );
  expect(connectConfig({ ...WIN, notesFolder: 'C:\\notes', agendaPath: 'D:\\notes\\agenda.json' }).ok).toBe(
    true,
  );
});

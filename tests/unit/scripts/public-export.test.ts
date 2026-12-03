import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import {
  gitleaksHits,
  handleFromRemote,
  isInside,
  parseCatFileBatch,
  piiHits,
  repoFromRemote,
  safePath,
  scanNames,
  scanText,
  selectPaths,
} from '../../../scripts/lib/exportChecks.ts';
import { exportTree } from '../../../scripts/public-export.ts';

// Every planted value is put together when the test runs, never written whole here: this file is in the shared
// copy too, and the copy's own check (and the secret scan of the history) must not find it.
const AT = '@';
const SLASH = '/';
const home = (name: string) => [SLASH, 'Users', SLASH, name, SLASH, 'notes'].join('');
const tool = ['In', 'tune'].join('');
const mail = (domain: string) => `someone${AT}${domain}`;
const HANDLE = 'octo-owner';
const paths = new Set(['README.md', 'docs/a.md']);
const rules = (file: string, text: string, handle?: string, repo?: string) =>
  scanText(file, text, { handle, repo, paths }).hits.map((h) => `${h.line}:${h.rule}`);

test('a home folder with a real user name is a hit; the tests’ made-up people and placeholders are not', () => {
  expect(rules('src/a.ts', `const p = '${home('jdoe')}';`)).toEqual(['1:home-path']);
  expect(rules('src/a.ts', ['C:', 'Users', 'jdoe', 'x'].join('\\'))).toEqual(['1:home-path']);
  // Any case, and with the slashes escaped as JSON writes them.
  expect(rules('src/a.ts', home('jdoe').toLowerCase())).toEqual(['1:home-path']);
  expect(rules('src/a.json', home('jdoe').replaceAll('/', '\\/'))).toEqual(['1:home-path']);
  expect(rules('src/a.swift', `/o=Example${SLASH}users${SLASH}ana${AT}example.com/`)).toEqual([]);
  for (const name of ['ana', 'Ana', 'you', '<name>', '$USER', 'someone'])
    expect(rules('src/a.ts', home(name)), name).toEqual([]);
});

test('the names of tools that manage computers are hits, in any case and however the words are joined', () => {
  expect(rules('docs/a.md', `x\nThe ${tool} profile`)).toEqual(['2:management-tool']);
  expect(rules('docs/a.md', `${['m', 'dm'].join('')} and ${['man', 'aged Mac'].join('')}`)).toEqual([
    '1:management-tool',
    '1:management-tool',
  ]);
  const managed = ['man', 'aged'].join('');
  for (const joined of [`${managed}-Mac`, `${managed}Mac`, `${managed}_laptop`, `de${'vice'}-management`])
    expect(rules('docs/a.md', `the ${joined} here`), joined).toEqual(['1:management-tool']);
  expect(rules('docs/a.md', 'a manager of the device')).toEqual([]);
});

test('a mail address is a hit unless it is a reserved or made-up name', () => {
  expect(rules('src/a.ts', mail('plantedcorp.com'))).toEqual(['1:mail']);
  expect(rules('src/a.ts', `mailto:${mail('plantedcorp.com')}`)).toEqual(['1:mail']);
  // Reserved names pass anywhere.
  for (const domain of ['example.com', 'mail.example.org', 'other.example', 'a.test', 'x.invalid'])
    expect(rules('src/a.ts', mail(domain)), domain).toEqual([]);
  // The made-up companies of the tests pass in tests only, and only as the very domain listed.
  expect(rules('tests/unit/a.test.ts', mail('acme.com'))).toEqual([]);
  expect(rules('src/a.ts', mail('acme.com'))).toEqual(['1:mail']);
  for (const domain of ['vendor.realfirm.com', 'sub.acme.com', 'acme.realfirm.com'])
    expect(rules('tests/unit/a.test.ts', mail(domain)), domain).toEqual(['1:mail']);
  // An address written with the dots IDNA reads as full stops is still one.
  expect(rules('src/a.ts', `someone${AT}plantedcorp。com`)).toEqual(['1:mail']);
  // Also when the source writes the dot as an escape.
  expect(rules('src/a.ts', `someone${AT}plantedcorp${'\\'}u3002com`)).toEqual(['1:mail']);
  expect(rules('tests/a.test.ts', `ana${AT}mail.eu${'\\'}u3002example${'\\'}u3002com`)).toEqual([]);
  // Not addresses: a JSON key and the user part of a URL.
  expect(rules('src/a.ts', `'${AT}odata.nextLink'`)).toEqual([]);
  expect(rules('src/a.ts', `https://user:pw${AT}plantedcorp.com/x`)).toEqual([]);
  // The lock lists the maintainers of public packages.
  expect(rules('package-lock.json', mail('plantedcorp.com'))).toEqual([]);
});

test('a test may use a made-up address at a real service, as listed and only that one', () => {
  // The tests need real services' domains (shared mail services, Google's own event ids), so the domain alone
  // can never pass: a real person's address there would go with it.
  const gmail = (local: string) => `${local}${AT}gmail.com`;
  expect(rules('tests/unit/a.test.ts', `['${gmail('ana')}', '${gmail('bruno')}']`)).toEqual([]);
  expect(rules('tests/unit/a.test.ts', `iCalUID: 'abc123${AT}google.com:2026-11-24'`)).toEqual([]);
  expect(rules('tests/unit/a.test.ts', `"carla${AT}yahoo.co.uk"`)).toEqual([]);
  expect(rules('tests/unit/a.test.ts', `'ANA${AT}GMAIL.COM'`)).toEqual([]);
  // Another person at the same service is a hit, and so is the listed one outside the tests.
  expect(rules('tests/unit/a.test.ts', gmail('joana.silva'))).toEqual(['1:mail']);
  expect(rules('tests/unit/a.test.ts', `xana${AT}gmail.com`)).toEqual(['1:mail']);
  expect(rules('src/a.ts', gmail('ana'))).toEqual(['1:mail']);
  // A name the pattern reads only the end of is not the listed one: what stands before it belongs to the name.
  for (const name of ['team!ana', 'x#ana', 'x/ana', 'jõana', 'x\u{1d167}ana', `${'n'.repeat(70)}ana`])
    expect(rules('tests/unit/a.test.ts', `'${gmail(name)}'`), name).toEqual(['1:mail']);
  // Made-up companies the tests wrote since, also by the address only.
  for (const [name, domain] of [
    ['ana', 'other.com.br'],
    ['bruno', 'example.co.uk'],
    ['ana', 'other.co.uk'],
    ['davi', 'example.com.evil.org'],
    ['davi', 'evil-example.com'],
  ] as const) {
    expect(rules('tests/unit/a.test.ts', `'${name}${AT}${domain}'`), domain).toEqual([]);
    expect(rules('tests/unit/a.test.ts', mail(domain)), domain).toEqual(['1:mail']);
  }
});

test('a made-up company the tests wrote since passes as a domain, in tests only', () => {
  expect(rules('tests/unit/a.test.ts', mail('b.co'))).toEqual([]);
  expect(rules('src/a.ts', mail('b.co'))).toEqual(['1:mail']);
});

test('the owner’s handle is a hit, except where it must stand, which is a notice for the owner', () => {
  expect(rules('src/a.ts', `by ${HANDLE.toUpperCase()} here`, HANDLE)).toEqual(['1:handle']);
  // Joined by a hyphen it still names the owner; inside a longer word it does not.
  expect(rules('src/a.ts', `${HANDLE}-mbp`, HANDLE)).toEqual(['1:handle']);
  expect(rules('src/a.ts', `${HANDLE}s and x${HANDLE}`, HANDLE)).toEqual([]);
  const found = scanText('package.json', `{\n  "repository": "github:${HANDLE}/app"\n}`, {
    handle: HANDLE,
    paths,
  });
  expect(found.hits).toEqual([]);
  expect(found.notices).toEqual([{ file: 'package.json', line: 2, rule: 'handle' }]);
  expect(scanText('LICENSE', `Copyright ${HANDLE}`, { handle: HANDLE, paths }).notices).toHaveLength(1);
  expect(rules('package.json', `  "description": "by ${HANDLE}"`, HANDLE)).toEqual(['1:handle']);
});

test('the repository’s own address may name the handle, and nothing else that looks like it may', () => {
  const own = (text: string) => rules('README.md', text, HANDLE, 'app');
  const clone = `git clone https://github.com/${HANDLE}/app.git`;
  expect(scanText('README.md', clone, { handle: HANDLE, repo: 'app', paths })).toEqual({
    hits: [],
    notices: [],
  });
  expect(own(`see github.com/${HANDLE}/app/issues, or https://github.com/${HANDLE}/APP#readme.`)).toEqual([]);
  expect(own(`(https://github.com/${HANDLE}/app) and "github.com/${HANDLE}/app"`)).toEqual([]);
  // Another repository of the same owner, a name that only starts like this one, a file that is no clone.
  expect(own(`https://github.com/${HANDLE}/other`)).toEqual(['1:handle']);
  expect(own(`https://github.com/${HANDLE}/app-private`)).toEqual(['1:handle']);
  expect(own(`https://github.com/${HANDLE}/apple`)).toEqual(['1:handle']);
  expect(own(`https://github.com/${HANDLE}/app.wiki`)).toEqual(['1:handle']);
  // The profile itself, another host, a host that only ends like it, and the handle beside the address.
  expect(own(`https://github.com/${HANDLE}`)).toEqual(['1:handle']);
  expect(own(`https://github.com/${HANDLE}/`)).toEqual(['1:handle']);
  expect(own(`https://gitlab.com/${HANDLE}/app`)).toEqual(['1:handle']);
  expect(own(`https://notgithub.com.evil.io/${HANDLE}/app`)).toEqual(['1:handle']);
  expect(own(`https://evilgithub.com/${HANDLE}/app`)).toEqual(['1:handle']);
  expect(own(`https://x.github.com/${HANDLE}/app`)).toEqual(['1:handle']);
  expect(own(`https://my_github.com/${HANDLE}/app`)).toEqual(['1:handle']);
  expect(own(`github.com/${HANDLE}/app by ${HANDLE}`)).toEqual(['1:handle']);
  // A user name or a password before the host: no plain address, and nothing to let through.
  expect(own(`https://someone:hunter2hunter2@github.com/${HANDLE}/app.git`)).toEqual(['1:handle']);
  // Without the repository's name nothing is let through, and in package.json the place is still a notice.
  expect(rules('README.md', clone, HANDLE)).toEqual(['1:handle']);
  const other = scanText('package.json', `  "bugs": "https://github.com/${HANDLE}/other/issues"`, {
    handle: HANDLE,
    repo: 'app',
    paths,
  });
  expect(other).toEqual({ hits: [], notices: [{ file: 'package.json', line: 1, rule: 'handle' }] });
});

test('the repository’s name is read from a remote in each form', () => {
  for (const url of [
    `https://github.com/${HANDLE}/app.git`,
    `https://github.com/${HANDLE}/app`,
    `git${AT}github.com:${HANDLE}/app.git`,
    `ssh://git${AT}github.com/${HANDLE}/app.git\n`,
  ])
    expect(repoFromRemote(url), url).toBe('app');
  for (const url of [
    '/srv/git/app.git',
    '../app',
    `https://github.com/${HANDLE}`,
    `https://github.com/${HANDLE}/..`,
  ])
    expect(repoFromRemote(url), url).toBeUndefined();
});

test('a Markdown link to a file the copy does not have is a hit', () => {
  expect(
    rules('README.md', '[spec](docs/superpowers/specs/x.md) [a](docs/a.md) [d](docs/) [w](https://x.org)'),
  ).toEqual(['1:link-left-out']);
  expect(rules('docs/a.md', '[up](../README.md#install)')).toEqual([]);
  // Only Markdown is read for links.
  expect(rules('src/a.ts', '[spec](docs/superpowers/x.md)')).toEqual([]);
});

test('a link written inside code is shown, not followed, so it is no hit; the other rules still read code', () => {
  expect(rules('docs/a.md', 'a line `[00:13:10] ![shot](images/<id>/1.png)` in the notes')).toEqual([]);
  expect(rules('docs/a.md', 'two ``a `[x](gone.md)` b`` and `[y](gone.md)`')).toEqual([]);
  // Outside the code on the same line, and after an unclosed backtick, a link is still read.
  expect(rules('docs/a.md', '`code` then [x](gone.md)')).toEqual(['1:link-left-out']);
  expect(rules('docs/a.md', 'a ` alone [x](gone.md)')).toEqual(['1:link-left-out']);
  // An address or a home folder in code is still one.
  expect(rules('docs/a.md', `\`${mail('plantedcorp.com')}\``)).toEqual(['1:mail']);
  expect(rules('docs/a.md', `\`${home('jdoe')}\``)).toEqual(['1:home-path']);
});

test('a hit says where and which rule, never the text', () => {
  const found = scanText('src/a.ts', `${home('jdoe')} ${mail('plantedcorp.com')}`, { paths });
  expect(JSON.stringify(found)).not.toMatch(/jdoe|someone|plantedcorp/);
});

test('the copy leaves out the private docs and what .gitignore ignores', () => {
  const picked = selectPaths(
    [
      'README.md',
      'docs/superpowers/plans/p.md',
      'docs/decisions.md',
      'docs/manual-checks.md',
      // The log by another name: a copy, a year of its own, a folder, another case.
      'docs/decisions.md.bak',
      'docs/decisions-2027.md',
      'docs/decisions/2027.md',
      'docs/Manual-Checks-windows.md',
      'docs/a.md',
      'docs/design.md',
      'x.wav',
    ],
    new Set(['x.wav']),
  );
  expect(picked).toEqual({
    kept: ['README.md', 'docs/a.md', 'docs/design.md'],
    leftOut: [
      'docs/superpowers/plans/p.md',
      'docs/decisions.md',
      'docs/manual-checks.md',
      'docs/decisions.md.bak',
      'docs/decisions-2027.md',
      'docs/decisions/2027.md',
      'docs/Manual-Checks-windows.md',
    ],
    ignored: ['x.wav'],
  });
});

test('gitleaks and the fixture guard give hits of the same kind, without the secret', () => {
  const report = JSON.stringify([
    {
      RuleID: 'aws-access-token',
      File: '/t/out/src/a.ts',
      StartLine: 3,
      Secret: 'REDACTED',
      Match: 'REDACTED',
    },
  ]);
  expect(gitleaksHits(report, '/t/out')).toEqual([
    { file: 'src/a.ts', line: 3, rule: 'gitleaks:aws-access-token' },
  ]);
  expect(gitleaksHits('', '/t/out')).toEqual([]);
  expect(piiHits([{ file: 'graph/a.json', line: 2, kind: 'email' }])).toEqual([
    { file: 'tests/fixtures/graph/a.json', line: 2, rule: 'pii:email' },
  ]);
});

test('the handle is read from a remote in each form; a local one gives none', () => {
  for (const url of [
    `https://github.com/${HANDLE}/app.git\n`,
    `https://token${AT}github.com/${HANDLE}/app`,
    `git${AT}github.com:${HANDLE}/app.git`,
    `git${AT}work-alias:${HANDLE}/app.git`,
    `ssh://git${AT}ssh.github.com:443/${HANDLE}/app.git`,
    `https://git.example.com/${HANDLE}/app.git`,
  ])
    expect(handleFromRemote(url), url).toBe(HANDLE);
  for (const url of ['/srv/git/app.git', '../app', 'file:///srv/git/app.git', 'C:/git/app'])
    expect(handleFromRemote(url), url).toBeUndefined();
  expect(isInside('/a/b/c', '/a/b')).toBe(true);
  expect(isInside('/a/bc', '/a/b')).toBe(false);
});

test('a line of 200,000 characters is read in a moment', () => {
  const started = performance.now();
  rules('src/a.ts', 'a'.repeat(200_000));
  rules('src/a.ts', `a${AT}${'b'.repeat(200_000)}`);
  rules('src/a.ts', `${'a.'.repeat(100_000)}`);
  // Bounded, the three lines take well under a second on an idle Mac and a few seconds on a loaded one; the
  // unbounded pattern did not end in 25 minutes. The limit is between the two, with room for the load.
  expect(performance.now() - started).toBeLessThan(20_000);
}, 60_000);

test('a long Markdown line of link openings is read in a moment', () => {
  const started = performance.now();
  rules('docs/a.md', ']('.repeat(150_000));
  rules('docs/a.md', '](x'.repeat(100_000));
  rules('docs/a.md', `[a](${'('.repeat(300_000)}`);
  // The link pattern once read on to the end of the line from every opening: 200,000 characters of `](` took
  // 12 to 25 s, and this line is half as long again. Read from each opening to the next `]`, it takes moments.
  expect(performance.now() - started).toBeLessThan(20_000);
  // What it still finds: a link that goes nowhere, also beside the openings.
  expect(rules('docs/a.md', `${']('.repeat(1000)} [x](gone.md)`)).toEqual(['1:link-left-out']);
}, 120_000);

test('the names of the files are checked too, without being repeated', () => {
  const hits = scanNames(['README.md', `notes/${mail('plantedcorp.com')}.md`, `docs/${tool}.md`], {
    handle: HANDLE,
    paths,
  });
  expect(hits.map((h) => h.rule).sort()).toEqual(['mail:name', 'management-tool:name']);
  expect(JSON.stringify(hits)).not.toMatch(/someone|plantedcorp|tune/i);
  expect(scanNames(['README.md', 'docs/a.md'], { handle: HANDLE, paths })).toEqual([]);
});

test('a path that would leave the target or land in a .git folder is refused', () => {
  expect(safePath('src/a.ts')).toBe(true);
  for (const path of ['../x', 'a/../../x', '/etc/x', '.git/config', 'a/.GIT/hooks/x', 'a//b', 'C:/x', 'a\\b'])
    expect(safePath(path), path).toBe(false);
});

test('the blobs of git cat-file are read in order, and a missing one is an error', () => {
  const sha = (c: string) => c.repeat(40);
  const out = Buffer.from(`${sha('a')} blob 3\nabc\n${sha('b')} blob 0\n\n`);
  const read = parseCatFileBatch(out);
  expect(read.get(sha('a'))?.toString()).toBe('abc');
  expect(read.get(sha('b'))?.toString()).toBe('');
  expect(() => parseCatFileBatch(Buffer.from(`${sha('c')} missing\n${sha('a')} blob 3\nabc\n`))).toThrow(
    /not a blob/,
  );
  expect(() => parseCatFileBatch(Buffer.from(`${sha('a')} blob 9\nabc\n`))).toThrow(/cut short/);
});

// The whole run, on a repository made for the test.
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
function temporary(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}
// Each run starts git and gitleaks a few times: room for a loaded machine.
const SLOW = 120_000;
const hasGitleaks = spawnSync('gitleaks', ['version']).status === 0;
// A stand-in that reports nothing, for a machine without gitleaks (the Windows runner).
function noLeaks(): string {
  const bin = temporary('anotacai-export-bin-');
  const script = join(bin, 'gitleaks.mjs');
  writeFileSync(
    script,
    "import { writeFileSync } from 'node:fs';\nconst a = process.argv;\nwriteFileSync(a[a.indexOf('--report-path') + 1], '[]');\n",
  );
  return script;
}

const gitIn = (dir: string, ...args: string[]) => {
  const r = spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_DIR: undefined, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  expect(r.status, r.stderr).toBe(0);
};

function repo(files: Record<string, string>, force: string[] = [], origin = true): string {
  const dir = temporary('anotacai-export-repo-');
  const git = (...args: string[]) => gitIn(dir, ...args);
  git('init', '-q');
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), body);
    if (path.endsWith('.sh')) chmodSync(join(dir, path), 0o755);
  }
  git('add', '.');
  if (force.length > 0) git('add', '-f', ...force);
  git('-c', 'user.name=Test', '-c', `user.email=test${AT}example.com`, 'commit', '-q', '-m', 'x');
  if (origin) git('remote', 'add', 'origin', `https://github.com/${HANDLE}/app.git`);
  return dir;
}

const CLEAN = {
  'README.md': '# App\n\nSee [the notes](docs/notes.md).\n',
  'docs/notes.md': 'Plain notes.\n',
  'docs/superpowers/plans/plan.md': 'A plan of this repository only.\n',
  '.gitignore': '*.wav\n',
  'scripts/run.sh': '#!/bin/sh\necho ok\n',
};

// Without the real gitleaks the stand-in is started with node.
const leaks = () => (hasGitleaks ? {} : { gitleaks: process.execPath, gitleaksArgs: [noLeaks()] });

function run(files: Record<string, string>, force: string[] = [], before?: (source: string) => void) {
  const source = repo(files, force);
  before?.(source);
  const target = join(temporary('anotacai-export-out-'), 'tree');
  return { source, target, result: exportTree(source, target, leaks()) };
}

test(
  'the copy has what git tracks, without docs/superpowers/ and ignored files, and a clean one passes',
  () => {
    // A change that is not committed stays behind: the copy is HEAD.
    const { target, result } = run({ ...CLEAN, 'kept.wav': 'audio' }, ['kept.wav'], (source) =>
      writeFileSync(join(source, 'README.md'), 'changed, not committed\n'),
    );
    expect(result.hits).toEqual([]);
    expect(result.leftOut).toEqual(['docs/superpowers/plans/plan.md']);
    expect(result.ignored).toEqual(['kept.wav']);
    expect(existsSync(join(target, 'docs', 'superpowers'))).toBe(false);
    expect(existsSync(join(target, 'kept.wav'))).toBe(false);
    expect(readFileSync(join(target, 'README.md'), 'utf8')).toBe(CLEAN['README.md']);
    expect(existsSync(join(target, '.git'))).toBe(false);
    if (process.platform !== 'win32')
      expect(statSync(join(target, 'scripts', 'run.sh')).mode & 0o111).not.toBe(0);
  },
  SLOW,
);

test.each([
  ['home-path', { 'src/a.ts': `const p = '${home('jdoe')}';\n` }],
  ['management-tool', { 'docs/notes.md': `The ${tool} profile.\n` }],
  ['home-path:name', { [`docs${home('jdoe')}.md`]: 'x\n' }],
  ['mail', { 'src/a.ts': `// ${mail('plantedcorp.com')}\n` }],
  ['handle', { 'src/a.ts': `// ${HANDLE}\n` }],
  ['link-left-out', { 'README.md': '[plan](docs/superpowers/plans/plan.md)\n' }],
  ['pii:email', { 'tests/fixtures/graph/a.json': `{\n  "address": "${mail('plantedcorp.com')}"\n}\n` }],
])(
  'a planted %s hit fails the copy',
  (rule, planted) => {
    const { result } = run({ ...CLEAN, ...planted });
    expect(result.hits.map((h) => h.rule)).toContain(rule);
  },
  SLOW,
);

test.skipIf(!hasGitleaks)(
  'a planted secret fails the copy through gitleaks, which never shows it',
  () => {
    // An access key id in the shape of AWS's, made up and put together here.
    const key = ['AKIA', 'QYLPMN5HHHFPZAM2'].join('');
    const { result } = run({ ...CLEAN, 'src/config.ts': `export const awsAccessKeyId = '${key}';\n` });
    expect(result.hits.filter((h) => h.rule.startsWith('gitleaks:'))).toEqual([
      { file: 'src/config.ts', line: 1, rule: 'gitleaks:aws-access-token' },
    ]);
    expect(JSON.stringify(result)).not.toContain(key);
  },
  SLOW,
);

test(
  'git is pointed at the repository named, whatever GIT_DIR says',
  () => {
    const other = repo({ 'README.md': 'another repository\n' });
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = join(other, '.git');
    try {
      const { target } = run(CLEAN);
      expect(readFileSync(join(target, 'README.md'), 'utf8')).toBe(CLEAN['README.md']);
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
  },
  SLOW,
);

test(
  'without a handle from the remote or given, the run stops before writing',
  () => {
    const source = repo(CLEAN, [], false);
    const target = join(temporary('anotacai-export-out-'), 'tree');
    expect(() => exportTree(source, target, leaks())).toThrow(/handle could not be read/);
    expect(existsSync(target)).toBe(false);
    expect(exportTree(source, target, { ...leaks(), handle: HANDLE }).hits).toEqual([]);
  },
  SLOW,
);

test(
  'from a worktree, the main checkout and every other worktree are refused as targets',
  () => {
    const main = repo(CLEAN);
    const here = join(temporary('anotacai-export-wt-'), 'here');
    const other = join(temporary('anotacai-export-wt-'), 'other');
    gitIn(main, 'worktree', 'add', '-q', '-b', 'here', here);
    gitIn(main, 'worktree', 'add', '-q', '-b', 'other', other);
    for (const target of [join(main, 'shared'), join(main, '.git', 'x'), join(other, 'shared'), here])
      expect(() => exportTree(here, target, leaks()), target).toThrow(/inside the repository/);
    expect(existsSync(join(main, 'shared'))).toBe(false);
  },
  SLOW,
);

test('a target inside the repository, or one that is not empty, is refused before anything is written', () => {
  const source = repo(CLEAN);
  expect(() => exportTree(source, join(source, 'out'))).toThrow(/inside the repository/);
  const full = temporary('anotacai-export-full-');
  writeFileSync(join(full, 'x'), '');
  expect(() => exportTree(source, full)).toThrow(/not empty/);
  expect(existsSync(join(source, 'out'))).toBe(false);
});

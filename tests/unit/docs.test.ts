import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';

// The pages people read first. They point at files that exist, and they carry no address, host or secret of
// anyone: names in examples are example.com ones. The sheet of manual checks is held to the same rules where it
// is there: a shared copy of the repository leaves it out (scripts/lib/exportChecks.ts).
const MANUAL_CHECKS = 'docs/manual-checks.md';
const PAGES = [
  'README.md',
  'docs/install.md',
  'docs/getting-started.md',
  'docs/pt-BR/instalar.md',
  'docs/pt-BR/primeiros-passos.md',
  'docs/guide.md',
  'docs/building.md',
  'docs/architecture.md',
  'docs/releasing.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
];
const DOCS = [...PAGES, MANUAL_CHECKS].filter((doc) => existsSync(doc));
const read = (path: string) => readFileSync(path, 'utf8');

/**
 * Hosts a doc may name: the sign-in redirect, a meeting app's test page, the repository's own home, the code of
 * conduct it follows, and nothing of a person or a company.
 */
const HOSTS = new Set(['localhost', 'zoom.us', 'example.com', 'github.com']);

test('a page that offers the downloads links to both files of the release workflow, each under its own name', () => {
  const workflow = read('.github/workflows/release.yml');
  const given = [...new Set([...workflow.matchAll(/release\/(Anotacai-[\w.-]+)/g)].map((m) => m[1] ?? ''))];
  expect(given.sort()).toEqual(['Anotacai-Setup-win-x64.exe', 'Anotacai-mac-arm64.dmg']);
  // The address is the repository's own, as package.json has it, and no other shape of link gives a file.
  const home = (JSON.parse(read('package.json')) as { repository: { url: string } }).repository.url
    .replace(/^git\+/, '')
    .replace(/\.git$/, '');
  for (const doc of DOCS) {
    const text = read(doc);
    const links = [...text.matchAll(/\[([^\]]*)\]\(([^)\s]*\/releases\/[^)\s]*download[^)\s]*)\)/g)];
    expect(text.match(/releases\/(?:latest\/)?download\/[\w.-]/g)?.length ?? 0, doc).toBe(links.length);
    for (const [, label = '', address = ''] of links) {
      const name = address.slice(`${home}/releases/latest/download/`.length);
      expect(address, `${doc}: ${label}`).toBe(`${home}/releases/latest/download/${name}`);
      expect(given, `${doc}: ${name}`).toContain(name);
      // What the words promise is what the link gives.
      const mac = /mac|\.dmg/i.test(label);
      const win = /windows|\.exe/i.test(label);
      expect(mac !== win, `${doc}: "${label}" names one system`).toBe(true);
      expect(name.endsWith(mac ? '.dmg' : '.exe'), `${doc}: "${label}" -> ${name}`).toBe(true);
    }
    const offered = [...new Set(links.map((m) => (m[2] ?? '').split('/').pop()))].sort();
    if (['README.md', 'docs/install.md', 'docs/pt-BR/instalar.md'].includes(doc))
      expect(offered, doc).toEqual(given);
  }
});

test('the guides in Portuguese are reached from the ones in English, and lead back', () => {
  expect(read('README.md')).toContain('(docs/pt-BR/instalar.md)');
  expect(read('README.md')).toContain('(docs/pt-BR/primeiros-passos.md)');
  expect(read('docs/install.md')).toContain('(pt-BR/instalar.md)');
  expect(read('docs/getting-started.md')).toContain('(pt-BR/primeiros-passos.md)');
  expect(read('docs/pt-BR/instalar.md')).toContain('(../install.md)');
  expect(read('docs/pt-BR/primeiros-passos.md')).toContain('(../getting-started.md)');
});

test('every page a reader starts from is there', () => {
  for (const page of PAGES) expect(existsSync(page), page).toBe(true);
});

test.each(DOCS)('%s links only to files that exist', (doc) => {
  const links = [...read(doc).matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1] ?? '');
  const local = links.filter((link) => !/^[a-z][a-z0-9+.-]*:/i.test(link) && !link.startsWith('#'));
  expect(local.length).toBeGreaterThan(doc === 'README.md' ? 3 : 0);
  // A page under docs/ that forgot the way up would point into docs/ itself.
  for (const link of local) {
    const path = join(dirname(doc), decodeURIComponent(link.split('#')[0] ?? ''));
    expect(existsSync(path), `${doc} -> ${link}`).toBe(true);
  }
});

test.each(DOCS)('%s names no address and no host but the allowed ones', (doc) => {
  const text = read(doc);
  for (const m of text.matchAll(/[\p{L}\p{N}._%+-]+@([\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+)/gu))
    expect(m[1], `${doc}: an address`).toMatch(/(?:^|\.)example\.(?:com|org|net)$/);
  for (const m of text.matchAll(/\b(?:https?:\/\/|www\.)([a-z0-9][a-z0-9.-]*)/gi)) {
    const host = (m[1] ?? '').toLowerCase().replace(/^www\./, '');
    expect(HOSTS.has(host) || [...HOSTS].some((h) => host.endsWith(`.${h}`)), `${doc}: ${host}`).toBe(true);
  }
});

test.each(DOCS)('%s has no dashes the owner does not write', (doc) => {
  expect(read(doc)).not.toMatch(/[–—]/);
});

test('the guide names the exact permission texts the app asks with', () => {
  const config = read('electron-builder.yml');
  const readme = read('docs/guide.md');
  for (const key of [
    'NSMicrophoneUsageDescription',
    'NSAudioCaptureUsageDescription',
    'NSCalendarsFullAccessUsageDescription',
  ]) {
    const text = new RegExp(`${key}: "([^"]+)"`).exec(config)?.[1];
    expect(text, key).toBeDefined();
    expect(readme).toContain(text);
  }
});

test('the building page gives the install command and where the identity name goes', () => {
  const readme = read('docs/building.md');
  expect(readme).toContain('npm run install:mac');
  expect(readme).toContain('ANOTACAI_SIGN_IDENTITY');
  expect(readme).toContain('~/.config/anotacai/signing-identity');
});

test('the README says how to get a first build, and sends on to the pages that say the rest', () => {
  const readme = read('README.md');
  for (const text of [
    'npm ci',
    'npm run dist:mac',
    'docs/building.md',
    'docs/guide.md',
    'SECURITY.md',
    'LICENSE',
  ])
    expect(readme).toContain(text);
  // Short enough to be read: the manual is docs/guide.md.
  expect(readme.split('\n').length).toBeLessThan(200);
});

test.skipIf(!existsSync(MANUAL_CHECKS))(
  'the manual checks cover every phase on macOS, with Windows kept for later',
  () => {
    const checks = read(MANUAL_CHECKS);
    for (const heading of [
      '## Install (macOS',
      '## End of phase 1 (macOS',
      '## End of phase 2 (macOS',
      '## End of phase 3 (macOS',
      '## End of phase 4 (macOS',
      '## End of phase 5 (macOS',
      '## Windows check 1',
      '## Windows check 2',
    ])
      expect(checks).toContain(heading);
    expect(checks.indexOf('## Windows check 1')).toBeGreaterThan(checks.indexOf('## End of phase 5 (macOS'));
    // Every row says what to do, what to expect, and its result: pass or fail with a date and a commit, or not
    // checked. Never blank, and never a row cut short (one had lost its end, and with it its place in the table).
    const rows = checks.split('\n').filter((line) => /^\| [0-9A-Z][0-9A-Za-z.]* \|/.test(line));
    expect(rows.length).toBeGreaterThan(200);
    for (const row of rows) {
      // A pipe inside a cell is written with a backslash before it: that one does not end the cell.
      const cells = row.split(/(?<!\\)\|/).map((cell) => cell.trim());
      expect(cells.at(-1), row).toBe('');
      expect(cells.filter((cell) => cell !== '').length, row).toBe(4);
      expect(cells.at(-2), row).toMatch(/^(not checked|(pass|fail) \d{4}-\d{2}-\d{2} [0-9a-f]{7,40}( .*)?)$/);
    }
  },
);

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';

const made: string[] = [];
function temporary(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const scripts: Record<string, string> = JSON.parse(readFileSync('package.json', 'utf8')).scripts;

// The lines of one top-level block of electron-builder.yml.
function block(name: string): string {
  const config = readFileSync('electron-builder.yml', 'utf8');
  return new RegExp(`^${name}:\\n((?: .*\\n|\\n)*)`, 'm').exec(config)?.[1] ?? '';
}

test('the helper is an extra resource on macOS only', () => {
  expect(block('mac')).toMatch(
    /^ {2}extraResources:\n {4}- from: helper\/bin\/anotacai-helper\n {6}to: helper\/anotacai-helper$/m,
  );
  const config = readFileSync('electron-builder.yml', 'utf8');
  expect(config.match(/helper/g)).toHaveLength(block('mac').match(/helper/g)?.length ?? 0);
});

test('the macOS build makes the helper first, the Windows build and the checks never need Swift', () => {
  expect(scripts['dist:mac']).toMatch(/^npm run build:helper && /);
  expect(scripts['build:helper']).toContain('swift build -c release');
  for (const name of ['build', 'check', 'dist:win', 'e2e', 'test', 'typecheck'])
    expect(scripts[name], name).not.toMatch(/swift|helper/);
});

test('the helper carries its own identifier and says why it reads the calendar', () => {
  const plist = readFileSync('helper/Info.plist', 'utf8').replace(/>\s+</g, '><');
  expect(plist).toContain('<key>CFBundleIdentifier</key><string>app.anotacai.helper</string>');
  expect(plist).toContain(
    '<key>NSCalendarsFullAccessUsageDescription</key><string>Anotaçaí reads your calendar to show your next meeting.</string>',
  );
});

// Runs the real build:helper script with a stand-in for swift that writes what it was told to.
function buildHelper(root: string, swift: string) {
  const bin = temporary('anotacai-swift-');
  writeFileSync(join(bin, 'swift'), `#!/bin/sh\n${swift}\n`);
  chmodSync(join(bin, 'swift'), 0o755);
  return spawnSync('/bin/sh', ['-c', scripts['build:helper'] ?? 'exit 99'], {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: `${bin}:/usr/bin:/bin` },
  });
}
const project = () => {
  const root = temporary('anotacai-helper-');
  mkdirSync(join(root, 'helper'));
  return root;
};
const MAKES = `echo "$@" > args
mkdir -p helper/.build/release
printf '#!/bin/sh\\necho new\\n' > helper/.build/release/anotacai-helper
chmod 755 helper/.build/release/anotacai-helper`;
const posix = process.platform !== 'win32';

test.runIf(posix)('build:helper puts an executable copy in helper/bin', () => {
  const root = project();
  expect(buildHelper(root, MAKES).status).toBe(0);
  const copy = join(root, 'helper', 'bin', 'anotacai-helper');
  expect(spawnSync(copy, { encoding: 'utf8' }).stdout).toBe('new\n');
  expect(readdirSync(join(root, 'helper', 'bin'))).toEqual(['anotacai-helper']);
  expect(readFileSync(join(root, 'args'), 'utf8')).toBe('build -c release --package-path helper\n');
});

// macOS kills a program whose file was overwritten in place, so the old one is replaced, not rewritten.
test.runIf(posix)('build:helper replaces an older copy with a new file', () => {
  const root = project();
  const copy = join(root, 'helper', 'bin', 'anotacai-helper');
  mkdirSync(join(root, 'helper', 'bin'));
  writeFileSync(copy, 'old');
  linkSync(copy, join(root, 'old-helper')); // keeps the old file, so its number is not used again
  expect(buildHelper(root, MAKES).status).toBe(0);
  expect(statSync(copy).ino).not.toBe(statSync(join(root, 'old-helper')).ino);
  expect(readFileSync(join(root, 'old-helper'), 'utf8')).toBe('old');
});

test.runIf(posix)('build:helper fails when swift fails and copies nothing', () => {
  const root = project();
  expect(buildHelper(root, `${MAKES}\nexit 7`).status).not.toBe(0);
  expect(existsSync(join(root, 'helper', 'bin'))).toBe(false);
});

// The hook electron-builder runs before it packs anything.
const hook: (context: unknown) => Promise<void> = createRequire(import.meta.url)(
  resolve(/^beforePack: (\S+)$/m.exec(readFileSync('electron-builder.yml', 'utf8'))?.[1] ?? 'none'),
);
const pack = (projectDir: string, electronPlatformName: string) =>
  hook({
    electronPlatformName,
    packager: { projectDir, platformSpecificBuildOptions: { identity: 'Anotacai Test' } },
  });

test('a macOS build without the helper stops before it packs', async () => {
  await expect(pack(project(), 'darwin')).rejects.toThrow(/npm run build:helper/);
});

test('a folder in the place of the helper is not a helper', async () => {
  const root = project();
  mkdirSync(join(root, 'helper', 'bin', 'anotacai-helper'), { recursive: true });
  await expect(pack(root, 'darwin')).rejects.toThrow(/npm run build:helper/);
});

test('a macOS build with the helper goes on', async () => {
  const root = project();
  mkdirSync(join(root, 'helper', 'bin'));
  writeFileSync(join(root, 'helper', 'bin', 'anotacai-helper'), 'x');
  await expect(pack(root, 'darwin')).resolves.toBeUndefined();
});

test.each(['win32', 'linux'])('a %s build needs no helper', async (platform) => {
  await expect(pack(project(), platform)).resolves.toBeUndefined();
});

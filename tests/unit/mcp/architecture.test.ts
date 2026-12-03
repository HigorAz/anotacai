import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'vitest';

const ROOT = resolve('src/mcp');
const ALLOWED = [
  /^\.\.?\//,
  /^node:(?:fs\/promises|timers\/promises|path|crypto|stream)$/,
  /^minisearch$/,
  /^zod$/,
  /^@modelcontextprotocol\/server(?:\/stdio)?$/,
];
const FROM = /\bfrom\s+'([^']+)'|\bimport\s+'([^']+)'|\bimport\(\s*'([^']+)'/g;
/** Comments are not code. */
const code = (file: string): string =>
  readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
const importsOf = (file: string): string[] =>
  [...code(file).matchAll(FROM)].map((m) => m[1] ?? m[2] ?? m[3] ?? '');

const own = readdirSync(ROOT).map((name) => join(ROOT, name));
/** Every source file the server can reach. */
function reached(): Set<string> {
  const seen = new Set<string>();
  const open = [...own];
  for (let file = open.pop(); file !== undefined; file = open.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const name of importsOf(file)) if (name.startsWith('.')) open.push(resolve(dirname(file), name));
  }
  return seen;
}

test('the server imports only what it needs', () => {
  expect(own.length).toBeGreaterThan(4);
  for (const file of own) {
    for (const name of importsOf(file))
      expect([file, name, ALLOWED.some((a) => a.test(name))]).toEqual([file, name, true]);
    expect(code(file)).not.toMatch(/\brequire\(|getBuiltinModule|\bfetch\(|WebSocket/);
  }
});

test('nothing it reaches is electron, a process, the network or the rest of the app', () => {
  const files = [...reached()];
  expect(files.some((f) => f.replaceAll('\\', '/').endsWith('src/core/meetingFile/index.ts'))).toBe(true);
  for (const file of files) {
    expect(file.replaceAll('\\', '/')).toMatch(/\/src\/(?:mcp|core|shared)\//);
    for (const name of importsOf(file)) {
      expect(name).not.toMatch(
        /electron|^node:(?:child_process|cluster|worker_threads|net|tls|http|https|http2|dgram|dns|inspector|vm|module)$/,
      );
    }
  }
});

test('its own files take nothing from the file system that writes', () => {
  for (const file of own) {
    const taken = [...code(file).matchAll(/import\s+\{([^}]*)\}\s+from\s+'node:fs(?:\/promises)?'/g)].flatMap(
      (m) =>
        (m[1] ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s !== ''),
    );
    for (const name of taken) expect(['lstat', 'readdir']).toContain(name.replace(/^type .*/, 'lstat'));
    expect(code(file)).not.toMatch(/from 'node:fs'|\* as \w+ from 'node:fs/);
  }
});

test('of the images, it takes only the checked reader: nothing that writes, removes or builds a path of its own', () => {
  const taken = own.flatMap((file) =>
    [
      ...code(file).matchAll(/import\s+\{([^}]*)\}\s+from\s+'[./]*core\/meetingFile\/imageFiles\.ts'/g),
    ].flatMap((m) =>
      (m[1] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== ''),
    ),
  );
  expect(taken).toEqual(['readImageFile']);
});

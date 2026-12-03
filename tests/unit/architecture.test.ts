import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { expect, test } from 'vitest';

// Packages that src/core and src/shared may import. Add a package here when a task brings it in.
const ALLOWED_PACKAGES = new Set<string>(['commonmark', 'node-ical', 'yaml', 'zod']);
const ALLOWED_BUILTIN = /^node:(?!module$|process$)[a-z/_]+$/;

const GAP = String.raw`(?:\s|/\*[\s\S]*?\*/|//[^\n]*\n)*`;
const SPECIFIER = new RegExp(
  String.raw`\b(?:from${GAP}|(?:import|require)${GAP}\(?${GAP})(['"\x60])((?:(?!\1)[^\n])*)\1`,
  'g',
);
// Anything that reaches a module without a plain literal specifier next to it.
const INDIRECT = new RegExp(
  String.raw`\b(?:createRequire|getBuiltinModule)\b|\b(?:import|require)${GAP}\(${GAP}(?!['"\x60\s/])`,
);
const ELECTRON_LITERAL = /(['"`])electron(?:\/[^'"`\n]*)?\1/;

function allowed(root: string, file: string, specifier: string): boolean {
  if (specifier.includes('\\') || specifier.includes('${')) return false;
  if (!specifier.startsWith('.')) return ALLOWED_PACKAGES.has(specifier) || ALLOWED_BUILTIN.test(specifier);
  const target = relative(root, resolve(dirname(file), specifier)).split(sep);
  return target[0] === 'core' || target[0] === 'shared';
}

function offenders(root: string): string[] {
  return ['core', 'shared'].flatMap((layer) =>
    readdirSync(join(root, layer), { recursive: true, withFileTypes: true })
      .filter((e) => !e.isDirectory() && e.name !== '.gitkeep')
      .filter((e) => {
        if (!e.isFile()) return true; // a link could point anywhere
        const file = join(e.parentPath, e.name);
        const text = readFileSync(file, 'utf8');
        return (
          ELECTRON_LITERAL.test(text) ||
          INDIRECT.test(text) ||
          [...text.matchAll(SPECIFIER)].some((m) => !allowed(root, file, m[2] ?? ''))
        );
      })
      .map((e) => e.name),
  );
}

function tree(file: string, text: string): string {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-arch-'));
  for (const d of ['core/calendar', 'shared', 'main']) mkdirSync(join(root, d), { recursive: true });
  writeFileSync(join(root, file), text);
  return root;
}

test('core never imports electron', () => {
  expect(offenders('src')).toEqual([]);
});

test.each([
  `import { app } from 'electron';`,
  `import 'electron';`,
  `import'electron'`,
  `import{app}from'electron';`,
  `import /* x */ 'electron';`,
  `const e = await import("electron/main");`,
  'const e = await import(`electron`);',
  `const e = await import('elec' + 'tron');`,
  `const e = await import(name);`,
  `const e = require('electron');`,
  `import { createRequire } from 'node:module';\ncreateRequire(import.meta.url)('electron');`,
  `import * as m from 'node:module';`,
  `process.getBuiltinModule('module');`,
  `export * from '../main/index.ts';`,
  `export { tray } from '../../main/index.ts';`,
  `import '../../src/main/index.ts';`,
  `import '/abs/main.ts';`,
  `import 'file:///abs/main.ts';`,
  `import '#main';`,
  `import '@/main/index.ts';`,
  `import menubar from 'menubar';`,
  `import '\\x65lectron';`,
  `/// <reference types="electron" />`,
])('the scan catches %s', (line) => {
  expect(offenders(tree('core/bad.ts', line))).toEqual(['bad.ts']);
});

test.each([
  'core/bad.mts',
  'core/bad.cts',
  'core/bad.tsx',
  'core/bad.js',
  'core/calendar/bad.mjs',
  'shared/bad.cjs',
])('the scan reads %s', (file) => {
  expect(offenders(tree(file, `import 'electron';`))).toHaveLength(1);
});

test.each([
  `import type { Person } from '../../shared/types.ts';`,
  `import { links } from './links.ts';`,
  `import { createHash } from 'node:crypto';`,
  `const parts = Array.from('abc'); const here = import.meta.url;`,
])('the scan accepts %s', (line) => {
  expect(offenders(tree('core/calendar/good.ts', line))).toEqual([]);
});

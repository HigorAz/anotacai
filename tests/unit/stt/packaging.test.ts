import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

type Entry = {
  version: string;
  os?: string[];
  cpu?: string[];
  optional?: boolean;
  hasInstallScript?: boolean;
  integrity?: string;
};
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as { packages: Record<string, Entry> };
const sherpa = Object.entries(lock.packages).filter(([name]) => name.startsWith('node_modules/sherpa-onnx-'));

test('the speech library is one exact version for every system, and runs nothing when it is installed', () => {
  expect(JSON.parse(readFileSync('package.json', 'utf8')).dependencies['sherpa-onnx-node']).toBe('2.0.3');
  expect(sherpa.map(([name]) => name.slice(13))).toEqual(
    expect.arrayContaining(['sherpa-onnx-node', 'sherpa-onnx-darwin-arm64', 'sherpa-onnx-win-x64']),
  );
  for (const [name, entry] of sherpa) {
    expect([name, entry.version, entry.hasInstallScript ?? false]).toEqual([name, '2.0.3', false]);
    expect(entry.integrity).toMatch(/^sha512-/);
  }
});

test('only the files of the own system are installed', () => {
  const platforms = sherpa.filter(([name]) => !name.endsWith('/sherpa-onnx-node'));
  for (const [name, entry] of platforms) {
    expect([name, entry.optional, entry.os?.length, entry.cpu?.length]).toEqual([name, true, 1, 1]);
  }
});

test('the library is outside the archive, where the system can load it, and the process has its own file', () => {
  const builder = parse(readFileSync('electron-builder.yml', 'utf8'));
  expect(builder.asarUnpack).toEqual([
    '**/*.node',
    '**/node_modules/sherpa-onnx-darwin-*/**',
    '**/node_modules/sherpa-onnx-win-*/**',
    '**/node_modules/sherpa-onnx-linux-*/**',
  ]);
  expect(readFileSync('electron.vite.config.ts', 'utf8')).toContain("stt: 'src/stt/worker.ts'");
  expect(readFileSync('src/main/services/sttService.ts', 'utf8')).toContain("'stt.js'");
});

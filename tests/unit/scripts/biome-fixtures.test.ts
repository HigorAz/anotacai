import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

// Scrubbed JSON keeps short arrays on several lines, which is not how biome formats them.
const FIXTURE = '{\n  "daysOfWeek": [\n    "monday"\n  ]\n}\n';

function biome(path: string) {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-biome-'));
  copyFileSync('biome.json', join(dir, 'biome.json'));
  mkdirSync(join(dir, 'tests', 'fixtures', 'graph'), { recursive: true });
  writeFileSync(join(dir, 'tests', 'ok.ts'), 'export const a = 1;\n');
  writeFileSync(join(dir, path), FIXTURE);
  const bin = createRequire(import.meta.url).resolve('@biomejs/biome/bin/biome');
  return spawnSync(process.execPath, [resolve(bin), 'check', '.'], { cwd: dir, encoding: 'utf8' });
}

test('biome leaves fixtures alone and still checks the rest', () => {
  expect(biome('tests/fixtures/graph/a.json').status).toBe(0);
  expect(biome('tests/a.json').status).toBe(1);
});

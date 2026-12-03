import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { parse } from 'yaml';
import { bundleMcp, MCP_BUNDLE_DIR, MCP_BUNDLE_FILE } from '../../../scripts/mcp-bundle.ts';
import { createProbe } from '../../../src/core/claude/connectProbe.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

test('the server ships beside the app, outside the asar, at resources/mcp/anotacai-mcp.mjs', () => {
  const yml = parse(readFileSync('electron-builder.yml', 'utf8'));
  expect(MCP_BUNDLE_DIR).toBe('out-mcp');
  expect(MCP_BUNDLE_FILE).toBe('anotacai-mcp.mjs');
  expect(yml.extraResources).toEqual([{ from: 'out-mcp/anotacai-mcp.mjs', to: 'mcp/anotacai-mcp.mjs' }]);
  // What goes into the asar: out/** only, never the server's own folder.
  expect(yml.files).toEqual(['out/**', 'package.json']);
  expect(readFileSync('.gitignore', 'utf8').split('\n')).toContain('out-mcp/');
});

test('electron-vite build makes the bundle, for the app and for the test build alike', () => {
  const config = readFileSync('electron.vite.config.ts', 'utf8');
  expect(config).toMatch(/import \{ bundleMcp, MCP_BUNDLE_DIR \} from '\.\/scripts\/mcp-bundle\.ts';/);
  expect(config).toMatch(/closeBundle[\s\S]*bundleMcp\(MCP_BUNDLE_DIR\)/);
});

test('the bundle is one file that Node runs alone and that answers the probe', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-mcp-bundle-'));
  made.push(dir);
  const file = await bundleMcp(join(dir, 'out'));
  expect(file.endsWith('anotacai-mcp.mjs')).toBe(true);
  const text = readFileSync(file, 'utf8');
  // Only Node's own modules are left to import.
  const imports = [...text.matchAll(/^import .* from ['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  expect(imports.length).toBeGreaterThan(0);
  for (const name of imports) expect(name).toMatch(/^node:/);
  const notes = join(dir, 'notes');
  const child = spawn(process.execPath, [file, notes, '--agenda', join(dir, 'agenda.json')], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: {},
  });
  const probe = createProbe();
  const done = new Promise<unknown>((resolve) => {
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      const step = probe.feed(chunk);
      if (step.send) child.stdin.write(step.send);
      if (step.done) resolve(step.done);
    });
  });
  child.stdin.write(probe.start());
  expect(await done).toEqual({ ok: true, message: 'The server answered with its 5 tools.' });
  child.kill();
}, 60_000);

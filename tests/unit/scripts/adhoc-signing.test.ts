import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

// Looks up a signing identity the way electron-builder does, with every child process refused.
function lookUp(identity: string, useHook: boolean, extra: Record<string, string> = {}) {
  const code = `
    Object.assign(process.env = { ...process.env }, ${JSON.stringify(extra)});
    const cp = require('node:child_process');
    for (const f of ['exec', 'execFile', 'spawn']) cp[f] = (cmd) => { require('node:fs').writeSync(1, 'started ' + cmd + '\\n'); process.exit(9); };
    const { findIdentity } = require('app-builder-lib/out/codeSign/macCodeSign.js');
    (async () => {
      const packager = { platformSpecificBuildOptions: { identity: ${JSON.stringify(identity)} } };
      if (${useHook}) await require('./scripts/adhoc-signing.cjs')({ packager });
      console.log('found ' + (await findIdentity('Developer ID Application', ${JSON.stringify(identity)}, process.env.CSC_KEYCHAIN || null)));
    })();`;
  const env = { ...process.env };
  delete env.CSC_LINK;
  delete env.CSC_KEYCHAIN;
  // Each look-up starts a program of its own, which loads electron-builder: they run side by side.
  return new Promise<{ stdout: string; stderr: string; status: number | null }>((done, fail) => {
    const child = spawn(process.execPath, ['-e', code], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let [stdout, stderr] = ['', ''];
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', fail);
    child.on('close', (status) => done({ stdout, stderr, status }));
  });
}

test.concurrent('without the hook electron-builder asks the keychain for an identity named "-"', async () => {
  expect((await lookUp('-', false)).stdout).toBe('started /usr/bin/security\n');
});

test.concurrent('with the hook an ad hoc build never reaches the keychain', async () => {
  expect((await lookUp('-', true)).stdout).toBe('found null\n');
});

// A keychain from the environment is searched whatever the hook answered, so the hook has to refuse it.
test.concurrent.each([
  ['CSC_KEYCHAIN', 'some.keychain'],
  ['CSC_KEYCHAIN', ''],
  ['CSC_LINK', 'some.p12'],
  ['CSC_LINK', ''],
])('the hook refuses an ad hoc build with %s set to "%s"', async (name, value) => {
  const run = await lookUp('-', true, { [name]: value });
  expect(run.stdout).toBe('');
  expect(run.stderr).toContain(`adhoc-signing: unset ${name}`);
  expect(run.status).not.toBe(0);
});

test.concurrent('the hook leaves a named identity alone', async () => {
  expect((await lookUp('Anotacai Test', true)).stdout).toBe('started /usr/bin/security\n');
});

test('the build uses the hook, ad hoc', () => {
  const config = readFileSync('electron-builder.yml', 'utf8');
  expect(config).toMatch(/^beforePack: \.\/scripts\/adhoc-signing\.cjs$/m);
  expect(config).toMatch(/^ {2}identity: "-"$/m);
});

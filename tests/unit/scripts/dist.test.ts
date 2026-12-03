import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { distPlan } from '../../../scripts/dist.ts';

test.each(['mac', 'win'])('a clean build for %s never sees the test switch', (target) => {
  const env = { PATH: '/bin', ANOTACAI_BUILD_E2E: '1', Anotacai_Build_E2E: '1' };
  const plan = distPlan(target, env, 'win32');
  expect(plan.env).toEqual({ PATH: '/bin' });
  expect(plan.builder.join(' ')).not.toMatch(/e2e/);
});

test.each([
  ['darwin', '--mac'],
  ['win32', '--win'],
])('the test build on %s has the switch, its own folder and its own identity', (platform, flag) => {
  const plan = distPlan('e2e', { PATH: '/bin' }, platform);
  expect(plan.env).toEqual({ PATH: '/bin', ANOTACAI_BUILD_E2E: '1' });
  expect(plan.builder).toEqual([flag, 'dir', '--config', 'scripts/e2e-builder.cjs', '--publish', 'never']);
});

test('the test build packages only its own code, and a bare build never does', () => {
  const e2e = createRequire(import.meta.url)('../../../scripts/e2e-builder.cjs');
  const clean = parse(readFileSync('electron-builder.yml', 'utf8'));
  expect(e2e).toEqual({
    ...clean,
    electronFuses: { ...clean.electronFuses, enableNodeCliInspectArguments: true },
    appId: 'app.anotacai.desktop.e2e',
    directories: { output: 'dist-e2e' },
    files: ['out-e2e/**', 'package.json'],
    extraMetadata: { main: 'out-e2e/main/index.js' },
  });
  expect(clean.files).toEqual(['out/**', 'package.json']);
  expect(clean.directories).toEqual({ output: 'dist' });
});

test('the app that ships cannot be started as Node, with NODE_OPTIONS or a debugger, nor from loose files', () => {
  const clean = parse(readFileSync('electron-builder.yml', 'utf8'));
  expect(clean.electronFuses).toEqual({
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    resetAdHocDarwinSignature: true,
  });
});

test('the test build differs from it in the inspect arguments only, which Playwright needs', () => {
  const e2e = createRequire(import.meta.url)('../../../scripts/e2e-builder.cjs');
  const clean = parse(readFileSync('electron-builder.yml', 'utf8'));
  const { enableNodeCliInspectArguments, ...rest } = e2e.electronFuses;
  expect(enableNodeCliInspectArguments).toBe(true);
  const { enableNodeCliInspectArguments: off, ...shipped } = clean.electronFuses;
  expect(off).toBe(false);
  expect(rest).toEqual(shipped);
});

test('anything else is refused', () => {
  expect(() => distPlan('', {}, 'darwin')).toThrow('usage');
});

test('the macOS app carries the commit it shows in its Info.plist, for the install to read back', () => {
  const plan = distPlan('mac', { PATH: '/bin' }, 'darwin', 'abc123');
  expect(plan.builder).toEqual([
    '--mac',
    'dir',
    '--publish',
    'never',
    '--config.mac.extendInfo.AnotacaiCommit=abc123',
  ]);
  expect(distPlan('win', { PATH: '/bin' }, 'win32', 'abc123').builder.join(' ')).not.toContain(
    'AnotacaiCommit',
  );
});

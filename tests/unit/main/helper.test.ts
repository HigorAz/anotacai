import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, expect, test, vi } from 'vitest';
import { helperPath } from '../../../src/main/services/helper.ts';

const ROOT = resolve('repo');
const RESOURCES = resolve('Anotacai.app', 'Contents', 'Resources');
const app = vi.hoisted(() => ({ isPackaged: false, getAppPath: (): string => '' }));
vi.mock('electron', () => ({ app }));

beforeEach(() => {
  app.getAppPath = () => ROOT;
  Object.defineProperty(process, 'resourcesPath', { value: RESOURCES, configurable: true });
});

test('during development the helper is the one npm run build:helper made', () => {
  app.isPackaged = false;
  expect(helperPath()).toBe(join(ROOT, 'helper', 'bin', 'anotacai-helper'));
});

test('in the app the helper is in the resources', () => {
  app.isPackaged = true;
  expect(helperPath()).toBe(join(RESOURCES, 'helper', 'anotacai-helper'));
});

test('both are where electron-builder takes it from and puts it', () => {
  const config = readFileSync('electron-builder.yml', 'utf8');
  const entry = /- from: (\S+)\n\s+to: (\S+)/.exec(config);
  app.isPackaged = false;
  expect(helperPath()).toBe(join(ROOT, ...(entry?.[1] ?? '').split('/')));
  app.isPackaged = true;
  expect(helperPath()).toBe(join(RESOURCES, ...(entry?.[2] ?? '').split('/')));
});

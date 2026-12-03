import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { e2eConfirm, e2eTrash } from '../../../src/main/e2e.ts';

// The test build deletes through stand-ins: a Trash that is a folder of its own data folder, and a confirmation the
// test answers, so no test puts anything into the owner's Trash or shows a system dialog. In the app that ships they
// cannot be reached: app.ts names them only behind `__E2E__`, which the build sets to false and the bundler then
// drops (electron.vite.config.ts).

afterEach(() => {
  delete (globalThis as { anotacaiConfirm?: unknown }).anotacaiConfirm;
  delete (globalThis as { anotacaiConfirmed?: unknown }).anotacaiConfirmed;
});

test('the test Trash moves an item into the trash folder of the test build, keeping its name', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-trash-'));
  mkdirSync(join(dir, 'meetings'));
  writeFileSync(join(dir, 'meetings', 'a call.md'), 'x');
  await e2eTrash(dir)(join(dir, 'meetings', 'a call.md'));
  expect(readdirSync(join(dir, 'meetings'))).toEqual([]);
  expect(readdirSync(join(dir, 'trash'))).toEqual(['1-a call.md']);
  expect(readFileSync(join(dir, 'trash', '1-a call.md'), 'utf8')).toBe('x');
});

test('the test confirmation is Cancel unless the test said delete, and keeps each question', async () => {
  const facts = { id: '20261128-101500-a1b2c3', title: 'Call', startedAt: '2026-11-28T10:15:00-03:00' };
  expect(await e2eConfirm(facts, 'live')).toBe(false);
  Object.assign(globalThis, { anotacaiConfirm: 'yes' });
  expect(await e2eConfirm(facts, 'live')).toBe(false);
  Object.assign(globalThis, { anotacaiConfirm: 'delete' });
  expect(await e2eConfirm(facts, 'live')).toBe(true);
  expect((globalThis as { anotacaiConfirmed?: unknown[] }).anotacaiConfirmed).toHaveLength(3);
});

const MAIN = 'src/main';
const sources = readdirSync(MAIN, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith('.ts'))
  .map((e) => {
    const path = join(e.parentPath, e.name);
    return { path, text: readFileSync(path, 'utf8') };
  });
const where = (pattern: RegExp) => sources.filter((s) => pattern.test(s.text)).map((s) => s.path);

test('the shipped app cannot reach them: they are named only behind __E2E__', () => {
  expect(where(/\be2eTrash\b/).toSorted()).toEqual([join(MAIN, 'app.ts'), join(MAIN, 'e2e.ts')]);
  expect(where(/\be2eConfirm\b/).toSorted()).toEqual([join(MAIN, 'app.ts'), join(MAIN, 'e2e.ts')]);
  const app = sources.find((s) => s.path === join(MAIN, 'app.ts'))?.text ?? '';
  const uses = [...app.matchAll(/^.*\be2e(Trash|Confirm)\b.*$/gm)].map((m) => m[0].trim());
  expect(uses).toEqual([
    'e2eConfirm,',
    'e2eTrash,',
    'confirm: __E2E__ ? e2eConfirm : confirmDelete,',
    'trash: __E2E__ ? e2eTrash(dir) : (path) => shell.trashItem(path),',
  ]);
  expect(where(/anotacaiConfirm/)).toEqual([join(MAIN, 'e2e.ts')]);
});

test('the real Trash is reached in one place, and nothing in the app erases a meeting file', () => {
  expect(where(/\btrashItem\b/)).toEqual([join(MAIN, 'app.ts')]);
});

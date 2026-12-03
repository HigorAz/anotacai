import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { e2eClipboard } from '../../../src/main/e2e.ts';

// The test build pastes images through a clipboard of its own, so no test reads or writes the owner's. In the app
// that ships it cannot be reached: app.ts names it only behind `__E2E__`, which the build sets to false and the
// bundler then drops (electron.vite.config.ts).

afterEach(() => {
  delete (globalThis as { anotacaiClipboard?: unknown }).anotacaiClipboard;
});

test('the stand-in holds what the test put there, and nothing else', async () => {
  const board = e2eClipboard();
  expect(await board.hasText()).toBe(false);
  expect(await board.imageBytes(100)).toBeUndefined();
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  Object.assign(globalThis, { anotacaiClipboard: { png: png.toString('base64') } });
  expect(await board.hasText()).toBe(false);
  expect(await board.imageBytes(100)).toEqual(png);
  expect(await board.imageBytes(3)).toBe('too-large');
  Object.assign(globalThis, { anotacaiClipboard: { text: 'a1\tb1', png: png.toString('base64') } });
  expect(await board.hasText()).toBe(true);
});

const MAIN = 'src/main';
const sources = readdirSync(MAIN, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile() && e.name.endsWith('.ts'))
  .map((e) => {
    const path = join(e.parentPath, e.name);
    return { path, text: readFileSync(path, 'utf8') };
  });
const where = (pattern: RegExp) => sources.filter((s) => pattern.test(s.text)).map((s) => s.path);

test('the shipped app cannot reach it: it is named only behind __E2E__', () => {
  expect(where(/\be2eClipboard\b/).toSorted()).toEqual([join(MAIN, 'app.ts'), join(MAIN, 'e2e.ts')]);
  const app = sources.find((s) => s.path === join(MAIN, 'app.ts'))?.text ?? '';
  const uses = [...app.matchAll(/^.*\be2eClipboard\b.*$/gm)].map((m) => m[0].trim());
  expect(uses).toEqual(['e2eClipboard,', 'clipboard: __E2E__ ? e2eClipboard : systemClipboard,']);
  expect(where(/anotacaiClipboard/)).toEqual([join(MAIN, 'e2e.ts')]);
});

test('the clipboard is read in one place only: the one a paste into the live notes asks', () => {
  expect(where(/clipboard\.(read|has|readText|readImage|availableFormats)\b/)).toEqual([
    join(MAIN, 'clipboardImage.ts'),
  ]);
  expect(where(/\bsystemClipboard\b/).toSorted()).toEqual([
    join(MAIN, 'app.ts'),
    join(MAIN, 'clipboardImage.ts'),
  ]);
});

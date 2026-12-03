import { expect, test } from 'vitest';
import { isAppPage } from '../../../../src/core/settings/pageUrl.ts';

const ROOT = 'file:///Applications/Anotacai.app/Contents/Resources/app.asar/out/renderer';

test.each([`${ROOT}/popover/index.html`, `${ROOT}/popover/index.html?x=1#y`])('%s is ours', (url) => {
  expect(isAppPage(url, ROOT)).toBe(true);
});

test.each([
  'https://evil.example/popover/index.html',
  'http://localhost/',
  `${ROOT}-evil/index.html`,
  `${ROOT}/../secret.html`,
  `${ROOT}/%2e%2e/secret.html`,
  'file://server/Applications/Anotacai.app/Contents/Resources/app.asar/out/renderer/a.html',
  'file:///etc/passwd',
  // Same path and no host, but not a file.
  `other:${ROOT.slice('file:'.length)}/popover/index.html`,
  `${ROOT}%2fpopover/index.html`,
  `${ROOT}/popover%2Findex.html`,
  `${ROOT}/..%2f..%2fsecret.html`,
  `${ROOT}/..%5c..%5csecret.html`,
  `${ROOT}/popover%5Cindex.html`,
  `${ROOT}/%zz.html`,
  'about:blank',
  'data:text/html,x',
  '',
])('%s is not ours', (url) => {
  expect(isAppPage(url, ROOT)).toBe(false);
});

const WINDOWS = 'file:///C:/Users/ana/AppData/Local/Anotacai/resources/app.asar/out/renderer';

test.each([
  `${WINDOWS}/popover/index.html`,
  `${WINDOWS.replace('C:', 'c:')}/popover/index.html`,
  `${WINDOWS.replace('C:', 'C%3A')}/popover/index.html`,
  `${WINDOWS.replace('C:', 'c%3a')}/popover/index.html`,
  `${WINDOWS.replace('Anotacai', '%41notacai')}/popover/index.html`,
])('on Windows %s is ours', (url) => {
  expect(isAppPage(url, WINDOWS)).toBe(true);
  expect(isAppPage(url, WINDOWS.replace('C:', 'c:'))).toBe(true);
});

test.each([
  `${WINDOWS.replace('C:', 'D:')}/popover/index.html`,
  `${WINDOWS.replace('renderer', 'Renderer')}/popover/index.html`,
  `${WINDOWS}/..%5C..%5Csecret.html`,
])('on Windows %s is not ours', (url) => {
  expect(isAppPage(url, WINDOWS)).toBe(false);
});

test('a folder name with a space or an accent has one form', () => {
  const root = 'file:///Users/ana/My%20Apps/Sal%C3%A1rio/renderer';
  expect(isAppPage('file:///Users/ana/My Apps/Salário/renderer/index.html', root)).toBe(true);
});

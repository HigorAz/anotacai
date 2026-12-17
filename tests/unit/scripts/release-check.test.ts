import { expect, test } from 'vitest';
import { notes, refProblem } from '../../../scripts/release-check.ts';

// What the release workflow asks before it builds (is this the tag of this version, on main?) and what it
// writes on the draft release (this version's part of the changelog, and where the install guide is).

const CHANGELOG = [
  '# Changelog',
  '',
  'What changed for someone who uses the app. Newest first.',
  '',
  '## Unreleased',
  '',
  '- Something not out yet.',
  '',
  '## 0.2.0 (2026-12-17)',
  '',
  'The first version with a download.',
  '',
  '- A download for macOS.',
  '- An installer for Windows.',
  '',
  '## 0.1.0 (2026-12-03)',
  '',
  '- The next meeting in the menu bar.',
  '',
].join('\n');

const tag = (over: Partial<Parameters<typeof refProblem>[0]> = {}) => ({
  type: 'tag',
  name: 'v0.2.0',
  version: '0.2.0',
  onMain: true,
  changelog: CHANGELOG,
  ...over,
});

test('a tag that is the version, on a commit of main, is a release', () => {
  expect(refProblem(tag())).toBeUndefined();
});

test.each([
  ['another version', { name: 'v0.3.0' }],
  ['the version without its v', { name: '0.2.0' }],
  ['a longer name that starts with the version', { name: 'v0.2.0-rc.1' }],
])('a tag with %s is refused, and the answer names both', (_, over) => {
  const problem = refProblem(tag(over));
  expect(problem).toContain(over.name);
  expect(problem).toContain('0.2.0');
});

test('a tag on a commit that is not on main is refused: only what was merged is given out', () => {
  expect(refProblem(tag({ onMain: false }))).toMatch(/main/);
});

test('a tag for a version the changelog says nothing about is refused before anything is built', () => {
  expect(refProblem(tag({ name: 'v0.3.0', version: '0.3.0' }))).toMatch(/CHANGELOG\.md/);
});

test('a rehearsal does not need its part of the changelog yet', () => {
  expect(
    refProblem({ type: 'branch', name: 'main', version: '0.3.0', onMain: true, changelog: CHANGELOG }),
  ).toBeUndefined();
});

test('a run started by hand is a rehearsal, from main only', () => {
  const branch = (name: string, onMain: boolean) =>
    refProblem({ type: 'branch', name, version: '0.2.0', onMain, changelog: CHANGELOG });
  expect(branch('main', true)).toBeUndefined();
  expect(branch('some-branch', false)).toMatch(/main/);
  // A branch that happens to be at a commit of main is still not main.
  expect(branch('v0.2.0', true)).toMatch(/main/);
});

const repo = 'https://github.com/example/anotacai';

test('the notes are this version’s part of the changelog, and nothing of its neighbours', () => {
  const text = notes(CHANGELOG, '0.2.0', repo);
  expect(text).toContain('The first version with a download.');
  expect(text).toContain('- An installer for Windows.');
  expect(text).not.toContain('Something not out yet');
  expect(text).not.toContain('menu bar');
  expect(text).not.toMatch(/^## 0\.2\.0/m);
});

test('the notes send people to the install guide as it was at this version, and say what the files are', () => {
  const text = notes(CHANGELOG, '0.2.0', repo);
  expect(text).toContain(`${repo}/blob/v0.2.0/docs/install.md`);
  for (const file of ['Anotacai-mac-arm64.dmg', 'Anotacai-Setup-win-x64.exe', 'SHA256SUMS.txt'])
    expect(text).toContain(file);
});

test('a version of which the changelog says nothing is not released', () => {
  expect(() => notes(CHANGELOG, '0.3.0', repo)).toThrow(/CHANGELOG\.md/);
  // 0.2 is not 0.2.0, and 10.2.0 is not 0.2.0.
  expect(() => notes(CHANGELOG, '0.2', repo)).toThrow();
  expect(() => notes(CHANGELOG.replace('## 0.2.0', '## 10.2.0'), '0.2.0', repo)).toThrow();
});

test('a part with a heading and nothing under it is not released either', () => {
  expect(() => notes(CHANGELOG.replace(/The first version[\s\S]*?Windows\.\n/, ''), '0.2.0', repo)).toThrow(
    /CHANGELOG\.md/,
  );
});

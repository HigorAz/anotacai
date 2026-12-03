import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeCreateLeftovers, reservedNames } from '../../../../src/core/meetingFile/leftovers.ts';

const front = { id: 'x', title: 'Planejamento', start: '2026-11-24T15:00:00-03:00', source: 'adhoc' };

test('only plain names of files never made count as reserved', () => {
  const base = mkdtempSync(join(tmpdir(), 'anotacai-left-'));
  const session = (name: string, saved: unknown) => {
    const dir = join(base, name);
    mkdirSync(dir);
    writeFileSync(join(dir, 'front.json'), typeof saved === 'string' ? saved : JSON.stringify(saved));
    return dir;
  };
  const dirs = [
    session('a', { front, made: false, reserved: '2026-11-24 1500 Planejamento.md' }),
    session('b', { front, made: true, reserved: 'made.md' }),
    session('c', { front, made: false, reserved: '../outside.md' }),
    session('d', { front, made: false, reserved: 'sub/inner.md' }),
    session('e', { front, made: false, reserved: '.hidden.md' }),
    session('f', { front, made: false }),
    session('g', '{ broken'),
    join(base, 'none'),
  ];
  expect(reservedNames(dirs)).toEqual(['2026-11-24 1500 Planejamento.md']);
});

test('the empty reserved file and the copies Anotaçaí names go; anything else stays', () => {
  const folder = mkdtempSync(join(tmpdir(), 'anotacai-left-'));
  const put = (name: string, text: string) => writeFileSync(join(folder, name), text);
  put('reserved.md', '');
  put('reserved but filled.md', 'the owner wrote here');
  put('empty of the owner.md', '');
  put('.anotacai-0b6f2c1e-1111-4222-8333-944445555666.tmp', '---\nid: x\n---\n');
  put('.anotacai-notes.tmp', 'not ours');
  mkdirSync(join(folder, 'folder.md'));
  expect(
    removeCreateLeftovers(folder, ['reserved.md', 'reserved but filled.md', 'folder.md', 'gone.md']),
  ).toBe(2);
  expect(existsSync(join(folder, 'reserved.md'))).toBe(false);
  expect(existsSync(join(folder, '.anotacai-0b6f2c1e-1111-4222-8333-944445555666.tmp'))).toBe(false);
  for (const kept of ['reserved but filled.md', 'empty of the owner.md', '.anotacai-notes.tmp', 'folder.md'])
    expect(existsSync(join(folder, kept))).toBe(true);
  expect(removeCreateLeftovers(join(folder, 'missing'), ['a.md'])).toBe(0);
});

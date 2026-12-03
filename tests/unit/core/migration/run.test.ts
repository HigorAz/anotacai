import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { STATE_FILE } from '../../../../src/core/migration/dataFolder.ts';
import { BACKUP_FOLDER, bringNotesOver, notesNotice } from '../../../../src/core/migration/run.ts';

const OLD = readFileSync(join(import.meta.dirname, 'written-at-b768029', 'meeting.md'), 'utf8');
const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function world(state?: string) {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-bring-'));
  made.push(root);
  const dir = join(root, 'data');
  const folders = { meetings: join(root, 'meetings'), daily: join(root, 'daily') };
  for (const path of [dir, folders.meetings, folders.daily]) mkdirSync(path);
  if (state !== undefined) writeFileSync(join(dir, STATE_FILE), state);
  const note = join(folders.meetings, 'a.md');
  writeFileSync(note, OLD);
  return { dir, folders, note, state: () => readFileSync(join(dir, STATE_FILE), 'utf8') };
}
const PENDING = '{"from":"Resenha","notes":"pending"}\n';

test.each([
  ['no state file: an install that never had the earlier name', undefined],
  ['a state file that says done', '{"from":"Resenha","notes":"done"}\n'],
  ['a state file that is not ours', '{"notes":"pending"}'],
])('%s: the notes are not looked at', async (_, state) => {
  const w = world(state);
  const never = () => {
    throw new Error('the settings are not read');
  };
  expect(await bringNotesOver(w.dir, never)).toBeUndefined();
  expect(readFileSync(w.note, 'utf8')).toBe(OLD);
  expect(existsSync(join(w.dir, BACKUP_FOLDER))).toBe(false);
});

test('pending: the notes are rewritten, the originals kept in the data folder, and the state says done', async () => {
  const w = world(PENDING);
  const result = await bringNotesOver(w.dir, () => w.folders);
  expect(result).toEqual({ changed: [w.note], failed: [], missing: [] });
  expect(readFileSync(w.note, 'utf8')).toContain('<!-- anotacai:summary -->');
  expect(readFileSync(w.note, 'utf8')).not.toContain('resenha:');
  expect(readFileSync(join(w.dir, BACKUP_FOLDER, 'meetings', 'a.md'), 'utf8')).toBe(OLD);
  expect(w.state()).toBe('{"from":"Resenha","notes":"done"}\n');
  expect(notesNotice(result)).toBeUndefined();
  // The next start has nothing to do.
  expect(await bringNotesOver(w.dir, () => w.folders)).toBeUndefined();
});

test('with a folder missing the state stays pending, without a notice, and the next start finishes it', async () => {
  const w = world(PENDING);
  rmSync(w.folders.daily, { recursive: true });
  const first = await bringNotesOver(w.dir, () => w.folders);
  expect(first).toEqual({ changed: [w.note], failed: [], missing: [w.folders.daily] });
  expect(w.state()).toBe(PENDING);
  expect(notesNotice(first)).toBeUndefined();
  mkdirSync(w.folders.daily);
  expect(await bringNotesOver(w.dir, () => w.folders)).toEqual({ changed: [], failed: [], missing: [] });
  expect(w.state()).toBe('{"from":"Resenha","notes":"done"}\n');
});

test('a note that fails keeps the state pending and is told to the owner', async () => {
  const w = world(PENDING);
  const result = await bringNotesOver(w.dir, () => w.folders, {
    readFile: async () => {
      throw Object.assign(new Error('EIO'), { code: 'EIO' });
    },
  });
  expect(result).toEqual({ changed: [], failed: [w.note], missing: [] });
  expect(w.state()).toBe(PENDING);
  expect(readFileSync(w.note, 'utf8')).toBe(OLD);
  expect(notesNotice(result)).toBe(
    'One note still carries the markers of Resenha, the earlier name of this app, so Anotaçaí cannot update it yet. It tries again at its next start.',
  );
  expect(notesNotice({ changed: [], failed: ['a', 'b'], missing: [] })).toBe(
    '2 notes still carry the markers of Resenha, the earlier name of this app, so Anotaçaí cannot update them yet. It tries again at its next start.',
  );
});

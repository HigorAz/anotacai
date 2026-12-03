import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { MATCH, parseVoices } from '../../../src/core/transcript/voiceMemory.ts';
import { createAppVoiceMemory, VOICES_DIR } from '../../../src/main/services/voiceMemory.ts';
import { fakeCipher } from '../core/transcript/voiceCipher.ts';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function appData(): string {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-voices-'));
  made.push(dir);
  return dir;
}
const listed = (dir: string): string[] => {
  try {
    return readdirSync(join(dir, VOICES_DIR));
  } catch {
    return [];
  }
};
const fileOf = (dir: string) => join(dir, VOICES_DIR, 'voices.json');

// A print as the embedding model gives one: many numbers, not of unit length.
const print = (seed: number, size = 192): number[] =>
  Array.from({ length: size }, (_, i) => Math.sin(seed * 7.3 + i * 0.37) * 3);

async function memoryIn(dir: string, on: () => boolean, cipher = fakeCipher(), logs: string[] = []) {
  const memory = createAppVoiceMemory({ appData: dir, on, cipher, log: (code) => logs.push(code) });
  memory.look(); // as the Speakers page asks when it opens, which reads the file
  await memory.settled();
  return memory;
}

test('voice memory writes nothing when the switch is off', async () => {
  const dir = appData();
  const memory = await memoryIn(dir, () => false);
  await memory.remember('Lia Moraes', print(1));
  expect(memory.suggest([{ speaker: 'S1', print: print(1) }])).toEqual({});
  expect(memory.count()).toBe(0);
  expect(readdirSync(dir)).toEqual([]);
});

test('delete-all removes every stored voice print', async () => {
  const dir = appData();
  let on = true;
  const memory = await memoryIn(dir, () => on);
  await memory.remember('Lia Moraes', print(1));
  await memory.remember('Teo Arantes', print(2));
  expect(memory.count()).toBe(2);
  expect(listed(dir).length).toBeGreaterThan(0);
  memory.deleteAll();
  expect(listed(dir)).toEqual([]);
  expect(memory.count()).toBe(0);
  expect(memory.suggest([{ speaker: 'S1', print: print(1) }])).toEqual({});
  // Also while the switch is off: delete-all is never refused.
  await memory.remember('Lia Moraes', print(1));
  on = false;
  memory.deleteAll();
  expect(listed(dir)).toEqual([]);
});

test('a remembered voice is suggested for the label that sounds like it, in a later run', async () => {
  const dir = appData();
  const cipher = fakeCipher();
  await (await memoryIn(dir, () => true, cipher)).remember('Lia Moraes', print(1));
  const later = await memoryIn(dir, () => true, cipher);
  expect(
    later.suggest([
      { speaker: 'S1', print: print(5) },
      { speaker: 'S2', print: print(1).map((v) => v * 0.5 + 0.01) },
    ]),
  ).toEqual({ S2: 'Lia Moraes' });
});

test('the voices file and its folder are the owner alone, and the file is encrypted', async () => {
  const dir = appData();
  await (await memoryIn(dir, () => true)).remember('Lia Moraes', print(1));
  expect(listed(dir)).toEqual(['voices.json']); // nothing left of the write beside it
  const bytes = readFileSync(fileOf(dir)).toString('latin1');
  for (const part of ['Lia', 'version', 'print', 'heard']) expect(bytes).not.toContain(part);
  if (process.platform === 'win32') return; // modes mean nothing there
  expect(statSync(join(dir, VOICES_DIR)).mode & 0o777).toBe(0o700);
  expect(statSync(fileOf(dir)).mode & 0o777).toBe(0o600);
});

// As the app wrote it before it was encrypted, and as tests/e2e/speakers.spec.ts writes it.
function oldFile(dir: string, voices: object[]): string {
  mkdirSync(join(dir, VOICES_DIR), { mode: 0o700 });
  const text = JSON.stringify({ version: 1, voices });
  writeFileSync(fileOf(dir), text, { mode: 0o600 });
  return text;
}

test('an old clear file is read once at the start and replaced by its encrypted copy', async () => {
  const dir = appData();
  const old = [{ name: 'Lia Moraes', print: print(1), heard: 3 }];
  oldFile(dir, old);
  const cipher = fakeCipher();
  const logs: string[] = [];
  const memory = await memoryIn(dir, () => true, cipher, logs);
  expect(logs).toEqual(['voices: encrypted']);
  expect(listed(dir)).toEqual(['voices.json']);
  const bytes = readFileSync(fileOf(dir));
  expect(bytes.toString('latin1')).not.toContain('Lia');
  expect(parseVoices((await cipher.decrypt(bytes)).text)).toEqual(old);
  expect(memory.kept()).toBe(1);
  // Once: the next start only reads it.
  const again: string[] = [];
  await memoryIn(dir, () => true, cipher, again);
  expect(again).toEqual([]);
  expect(readFileSync(fileOf(dir))).toEqual(bytes);
});

test('a file that cannot be decrypted is kept: not deleted, not replaced by the next voice', async () => {
  const dir = appData();
  mkdirSync(join(dir, VOICES_DIR), { mode: 0o700 });
  const other = await fakeCipher({ key: 0x11 }).encrypt(JSON.stringify({ version: 1, voices: [] }));
  writeFileSync(fileOf(dir), other, { mode: 0o600 });
  const logs: string[] = [];
  const memory = await memoryIn(dir, () => true, fakeCipher(), logs);
  expect(memory.suggest([{ speaker: 'S1', print: print(1) }])).toEqual({});
  await memory.remember('Teo Arantes', print(2));
  expect(readFileSync(fileOf(dir))).toEqual(Buffer.from(other));
  expect(memory.kept()).toBe(0);
  expect(logs).toEqual(['voices: not read (not decrypted)', 'voices: not read (not decrypted)']);
});

test('without encryption an old clear file is read and left as it is, and nothing new is written', async () => {
  const dir = appData();
  const text = oldFile(dir, [{ name: 'Lia Moraes', print: print(1), heard: 1 }]);
  const memory = await memoryIn(dir, () => true, fakeCipher({ available: () => false }));
  expect(memory.kept()).toBe(1);
  await memory.remember('Teo Arantes', print(2));
  expect(readFileSync(fileOf(dir), 'utf8')).toBe(text);
  const empty = appData();
  await (await memoryIn(empty, () => true, fakeCipher({ available: () => false }))).remember(
    'Teo Arantes',
    print(2),
  );
  expect(readdirSync(empty)).toEqual([]);
});

test('MATCH is a cosine a stranger does not reach', () => {
  expect(MATCH).toBeGreaterThan(0.3);
  expect(MATCH).toBeLessThan(1);
});

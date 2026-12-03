import { closeSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { MODELS } from '../../../src/core/models/catalog.ts';
import { modelsInstalled } from '../../../src/main/services/sttModel.ts';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A models folder whose files have these sizes and nothing in them (sparse: they take no room). */
function folder(models: Record<string, Record<string, number>>): string {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-models-'));
  made.push(dir);
  for (const [id, files] of Object.entries(models)) {
    mkdirSync(join(dir, id));
    for (const [name, bytes] of Object.entries(files)) {
      const fd = openSync(join(dir, id, name), 'w');
      ftruncateSync(fd, bytes);
      closeSync(fd);
    }
  }
  return dir;
}

// The files of Parakeet TDT 0.6b v3 as Anotaçaí installed them until 2026-11-28 (the catalogue of that day),
// and of Parakeet Ultra as its archive unpacks (read from the download on 2026-11-28). Only the encoder differs
// in size, by 51 bytes.
const V3 = {
  'encoder.int8.onnx': 652_282_294,
  'decoder.int8.onnx': 11_845_274,
  'joiner.int8.onnx': 6_355_277,
  'tokens.txt': 93_939,
};
const ULTRA = { ...V3, 'encoder.int8.onnx': 652_282_345 };
const VAD = { 'silero_vad.onnx': MODELS.vad.bytes };

// NTFS does not make these files sparse: there the three tests would write 2 GB, so they run where files are.
const sparse = process.platform !== 'win32';

test.skipIf(!sparse)(
  'an install that holds the earlier speech model is not taken as set up, so the setup is offered',
  () => {
    expect(modelsInstalled(folder({ 'parakeet-v3': V3, vad: VAD }))).toBe(false);
  },
);

test.skipIf(!sparse)('the speech model of the catalogue, with the speech detector, is set up', () => {
  expect(modelsInstalled(folder({ 'parakeet-v3': ULTRA, vad: VAD }))).toBe(true);
});

test.skipIf(!sparse)('a file that is missing or cut short is not set up', () => {
  const { 'tokens.txt': _gone, ...withoutTokens } = ULTRA;
  expect(modelsInstalled(folder({ 'parakeet-v3': withoutTokens, vad: VAD }))).toBe(false);
  expect(
    modelsInstalled(folder({ 'parakeet-v3': { ...ULTRA, 'joiner.int8.onnx': 6_355_276 }, vad: VAD })),
  ).toBe(false);
  expect(modelsInstalled(folder({ 'parakeet-v3': ULTRA }))).toBe(false);
});

test('the earlier model differs from the catalogue in the size of a file, which is what tells them apart', () => {
  const now = Object.fromEntries(MODELS['parakeet-v3'].files.map((f) => [f.name, f.bytes]));
  expect(now).toEqual(ULTRA);
  expect(now).not.toEqual(V3);
});

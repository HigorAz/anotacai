import { mkdtempSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { pcmToWav } from '../../../src/core/recording/wav.ts';
import { readWav, readWhole } from '../../../src/stt/wavFile.ts';
import { seeded } from './speech.ts';

const folder = mkdtempSync(join(tmpdir(), 'anotacai-wav-'));
let n = 0;
const file = (bytes: Buffer | string): string => {
  const path = join(folder, `${n++}.wav`);
  writeFileSync(path, bytes);
  return path;
};
const random = seeded(1);
const samples = Int16Array.from({ length: 50_001 }, () => Math.floor(random() * 65536) - 32768);
const data = Buffer.from(samples.buffer);

type Head = { tag?: number; channels?: number; rate?: number; bits?: number };
const chunk = (id: string, body: Buffer, length = body.length) => {
  const head = Buffer.alloc(8);
  head.write(id, 'latin1');
  head.writeUInt32LE(length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]);
};
const fmt = ({ tag = 1, channels = 1, rate = 16_000, bits = 16 }: Head = {}) => {
  const b = Buffer.alloc(16);
  b.writeUInt16LE(tag, 0);
  b.writeUInt16LE(channels, 2);
  b.writeUInt32LE(rate, 4);
  b.writeUInt32LE((rate * channels * bits) / 8, 8);
  b.writeUInt16LE((channels * bits) / 8, 12);
  b.writeUInt16LE(bits, 14);
  return chunk('fmt ', b);
};
const riff = (...chunks: Buffer[]) => {
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write('RIFF', 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WAVE', 8, 'latin1');
  return Buffer.concat([head, body]);
};
async function all(path: string, piece?: number): Promise<{ sizes: number[]; pcm: number[] }> {
  const sizes: number[] = [];
  const pcm: number[] = [];
  for await (const p of readWav(path, piece)) {
    sizes.push(p.length);
    for (const v of p) pcm.push(v);
  }
  return { sizes, pcm };
}

test('the WAV that the recording writes is read back, in pieces', async () => {
  const pcmPath = file(data);
  const wavPath = join(folder, 'own.wav');
  pcmToWav(pcmPath, wavPath, 16_000);
  const { sizes, pcm } = await all(wavPath, 20_000);
  expect(sizes).toEqual([20_000, 20_000, 10_001]);
  expect(pcm).toEqual(Array.from(samples));
  expect(Array.from(await readWhole(wavPath, 50_001))).toEqual(Array.from(samples, (v) => v / 32768));
});

test('chunks that are something else are passed over, also of an odd length', async () => {
  const path = file(
    riff(chunk('LIST', Buffer.from('abc')), fmt(), chunk('FLLR', Buffer.alloc(4044)), chunk('data', data)),
  );
  expect((await all(path)).pcm).toEqual(Array.from(samples));
});

test('the pieces are no longer than a message may be', async () => {
  const path = file(riff(fmt(), chunk('data', Buffer.alloc(2 * 400_000))));
  expect((await all(path)).sizes).toEqual([160_000, 160_000, 80_000]);
  expect((await readWhole(path, 400_000)).length).toBe(400_000);
});

test.each([
  ['0xffffffff', 0xffffffff],
  ['more than there is', data.length + 999],
])('a length of %s is the rest of the file', async (_name, length) => {
  expect((await all(file(riff(fmt(), chunk('data', data, length))))).pcm).toHaveLength(samples.length);
});

test('half a sample at the end is left out', async () => {
  const path = file(riff(fmt(), chunk('data', data)));
  truncateSync(path, 44 + 101);
  expect((await all(path)).pcm).toEqual(Array.from(samples.slice(0, 50)));
  expect((await readWhole(path, 100)).length).toBe(50);
});

test('the longer form of the header is accepted', async () => {
  expect((await all(file(riff(fmt({ tag: 0xfffe }), chunk('data', data))))).pcm).toHaveLength(samples.length);
});

describe('refused', () => {
  test.each([
    ['an empty file', Buffer.alloc(0)],
    ['a short file', Buffer.from('RIFF')],
    ['text', Buffer.from('isto não é áudio, é texto')],
    ['another RIFF', Buffer.from('RIFF\0\0\0\0AVI LIST')],
    [
      'another sign with the right form',
      Buffer.concat([Buffer.from('RIFX'), riff(fmt(), chunk('data', data)).subarray(4)]),
    ],
    ['two channels', riff(fmt({ channels: 2 }), chunk('data', data))],
    ['another rate', riff(fmt({ rate: 48_000 }), chunk('data', data))],
    ['24 bits', riff(fmt({ bits: 24 }), chunk('data', data))],
    ['floats', riff(fmt({ tag: 3 }), chunk('data', data))],
    ['samples before the header', riff(chunk('data', data), fmt())],
    ['no samples', riff(fmt())],
    ['a header without room', riff(chunk('fmt ', Buffer.alloc(8)), chunk('data', data))],
    [
      'a header that says little',
      riff(chunk('fmt ', Buffer.from(fmt().subarray(8)), 8), chunk('data', data)),
    ],
    [
      'endless small chunks',
      riff(...Array(200).fill(chunk('junk', Buffer.alloc(0))), fmt(), chunk('data', data)),
    ],
  ])('%s', async (_name, bytes) => {
    const path = file(bytes);
    await expect(all(path)).rejects.toThrow('not a 16 kHz mono 16-bit WAV file');
    await expect(readWhole(path, 1e6)).rejects.toThrow('not a 16 kHz mono 16-bit WAV file');
  });

  test('a file that is not there', async () => {
    await expect(all(join(folder, 'none.wav'))).rejects.toThrow('ENOENT');
  });

  test('more than fits in memory', async () => {
    await expect(readWhole(file(riff(fmt(), chunk('data', data))), 50_000)).rejects.toThrow('too long');
  });
});

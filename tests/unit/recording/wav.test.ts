import {
  existsSync,
  linkSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { DiskFullError, type DiskIo, DiskWriteError, realDisk } from '../../../src/core/recording/disk.ts';
import { pcmToWav, wavHeader } from '../../../src/core/recording/wav.ts';
import { ramp, tempRoot } from './helpers.ts';

function pcm(samples: Int16Array, extra = 0) {
  const root = tempRoot();
  const path = join(root, 'me.pcm');
  writeFileSync(path, Buffer.concat([Buffer.from(samples.buffer), Buffer.alloc(extra)]));
  return { root, path, wav: join(root, 'me.wav') };
}

test('pcmToWav output has a correct header and length', () => {
  const samples = ramp(100_000); // several copy blocks
  const f = pcm(samples);
  pcmToWav(f.path, f.wav, 16_000);
  const w = readFileSync(f.wav);
  const data = samples.length * 2;
  expect(w.length).toBe(44 + data);
  expect(w.toString('latin1', 0, 4)).toBe('RIFF');
  expect(w.readUInt32LE(4)).toBe(36 + data);
  expect(w.toString('latin1', 8, 16)).toBe('WAVEfmt ');
  expect(w.readUInt32LE(16)).toBe(16); // fmt size
  expect(w.readUInt16LE(20)).toBe(1); // PCM
  expect(w.readUInt16LE(22)).toBe(1); // mono
  expect(w.readUInt32LE(24)).toBe(16_000);
  expect(w.readUInt32LE(28)).toBe(32_000); // bytes per second
  expect(w.readUInt16LE(32)).toBe(2); // block
  expect(w.readUInt16LE(34)).toBe(16); // bits
  expect(w.toString('latin1', 36, 40)).toBe('data');
  expect(w.readUInt32LE(40)).toBe(data);
  expect(w.subarray(44).equals(Buffer.from(samples.buffer))).toBe(true);
  expect(readdirSync(f.root).sort()).toEqual(['me.pcm', 'me.wav']);
});

test('half a sample at the end is left out', () => {
  const f = pcm(ramp(10), 1);
  pcmToWav(f.path, f.wav, 48_000);
  const w = readFileSync(f.wav);
  expect(w.length).toBe(64);
  expect(w.readUInt32LE(40)).toBe(20);
  expect(w.readUInt32LE(28)).toBe(96_000);
});

test('a sample count limits what is copied, and never asks for more than there is', () => {
  const f = pcm(ramp(10));
  pcmToWav(f.path, f.wav, 16_000, 4);
  expect(
    readFileSync(f.wav)
      .subarray(44)
      .equals(Buffer.from(ramp(4).buffer)),
  ).toBe(true);
  pcmToWav(f.path, f.wav, 16_000, 50);
  expect(readFileSync(f.wav).length).toBe(64);
});

test('an empty recording gives a valid empty file', () => {
  const f = pcm(new Int16Array(0));
  pcmToWav(f.path, f.wav, 16_000);
  expect(readFileSync(f.wav).length).toBe(44);
});

test('the audio itself is never the target, and bad numbers are refused', () => {
  const f = pcm(ramp(10));
  expect(() => pcmToWav(f.path, f.path, 16_000)).toThrow(DiskWriteError);
  if (existsSync(join(f.root, 'ME.PCM')))
    expect(() => pcmToWav(f.path, join(f.root, 'ME.PCM'), 16_000)).toThrow(DiskWriteError);
  const alias = join(f.root, 'me.wav.tmp');
  linkSync(f.path, alias);
  expect(() => pcmToWav(f.path, f.wav, 16_000)).toThrow(DiskWriteError);
  unlinkSync(alias);
  for (const rate of [0, -1, 1.5, Number.NaN])
    expect(() => pcmToWav(f.path, f.wav, rate)).toThrow(RangeError);
  for (const n of [-1, 1.5]) expect(() => pcmToWav(f.path, f.wav, 16_000, n)).toThrow(RangeError);
  expect(readFileSync(f.path).length).toBe(20);
  expect(existsSync(f.wav)).toBe(false);
});

test('a failed conversion leaves no partial file', () => {
  const f = pcm(ramp(10));
  expect(() => pcmToWav(join(f.root, 'missing.pcm'), f.wav, 16_000)).toThrow();
  expect(readdirSync(f.root)).toEqual(['me.pcm']);
});

test('a full disk during conversion is a DiskFullError, keeps the samples and any earlier WAV', () => {
  const f = pcm(ramp(10));
  pcmToWav(f.path, f.wav, 16_000, 4);
  let calls = 0;
  const write: DiskIo['write'] = (fd, bytes, offset, length, position) => {
    if (calls++ > 0) throw Object.assign(new Error('ENOSPC: simulated'), { code: 'ENOSPC' });
    return realDisk.write(fd, bytes, offset, length, position);
  };
  expect(() => pcmToWav(f.path, f.wav, 16_000, 10, { ...realDisk, write })).toThrow(DiskFullError);
  expect(readdirSync(f.root).sort()).toEqual(['me.pcm', 'me.wav']);
  expect(readFileSync(f.path).length).toBe(20);
  expect(readFileSync(f.wav).length).toBe(52);
});

test('a recording over the 4 GB a WAV file can hold is refused, up to it is not', () => {
  const most = 0xffffffff - 37; // the size field counts 36 more bytes, and samples are two bytes
  expect(wavHeader(most, 16_000).readUInt32LE(4)).toBe(36 + most);
  let error: unknown;
  try {
    wavHeader(most + 2, 16_000);
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(DiskWriteError);
  expect((error as DiskWriteError).code).toBe('ERR_TOO_LONG');
});

test.skipIf(process.platform === 'win32')('only the owner can read the WAV file', () => {
  const f = pcm(ramp(10));
  pcmToWav(f.path, f.wav, 16_000);
  expect(statSync(f.wav).mode & 0o777).toBe(0o600);
});

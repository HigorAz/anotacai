import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { wavHeader } from '../../../src/core/recording/wav.ts';
import {
  AFCONVERT,
  afconvert,
  type ConvertSpawn,
  videoFirst,
} from '../../../src/main/services/videoImport.ts';
import { tempRoot } from '../recording/helpers.ts';

const RATE = 16_000;

/** A 16 kHz mono 16-bit WAV of these samples, as afconvert writes one. */
function wav(path: string, samples: Int16Array): void {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  writeFileSync(path, Buffer.concat([wavHeader(data.length, RATE), data]));
}

const ramp = (n: number) => Int16Array.from({ length: n }, (_, i) => (i % 2000) - 1000);

function world(platform: string, converted = ramp(25 * RATE)) {
  const base = tempRoot();
  const staging = join(base, 'importing');
  mkdirSync(staging, { recursive: true });
  const calls: { chromium: string[]; convert: [string, string][] } = { chromium: [], convert: [] };
  let n = 0;
  const decode = videoFirst({
    platform,
    staging,
    newName: () => `video-${++n}`,
    decode: async (path, piece, length) => {
      calls.chromium.push(path);
      length?.(10);
      piece(new Int16Array(10));
    },
    convert: async (input, output) => {
      calls.convert.push([input, output]);
      wav(output, converted);
    },
  });
  const run = async (
    path: string,
    more: { piece?: (pcm: Int16Array) => void; length?: (n: number) => void } = {},
  ) => {
    const pieces: number[] = [];
    const lengths: number[] = [];
    const order: string[] = [];
    await decode(
      path,
      (pcm) => {
        order.push('piece');
        pieces.push(pcm.length);
        more.piece?.(pcm);
      },
      (samples) => {
        order.push('length');
        lengths.push(samples);
        more.length?.(samples);
      },
    );
    return { pieces, lengths, order };
  };
  return { base, staging, calls, run, decode };
}

describe('a video file is converted on macOS before it is read', () => {
  test('on macOS a video goes through afconvert into the staging folder, and the wav is read in pieces, its length first', async () => {
    const w = world('darwin');
    const got = await w.run('/Users/ana/Movies/Talk.MOV');
    expect(w.calls.convert).toEqual([['/Users/ana/Movies/Talk.MOV', join(w.staging, 'video-1.wav')]]);
    expect(w.calls.chromium).toEqual([]);
    expect(got.lengths).toEqual([25 * RATE]);
    expect(got.order[0]).toBe('length');
    // Pieces of at most a message of the transcription (10 s), never the whole file at once.
    expect(got.pieces.reduce((a, b) => a + b, 0)).toBe(25 * RATE);
    expect(got.pieces).toEqual([10 * RATE, 10 * RATE, 5 * RATE]);
    expect(readdirSync(w.staging)).toEqual([]);
  });

  test('audio files, and videos on other systems, go to Chromium as before', async () => {
    const mac = world('darwin');
    await mac.run('/Users/ana/Music/call.m4a');
    expect(mac.calls).toEqual({ chromium: ['/Users/ana/Music/call.m4a'], convert: [] });
    const windows = world('win32');
    await windows.run('C:\\Users\\ana\\Videos\\talk.mp4');
    expect(windows.calls).toEqual({ chromium: ['C:\\Users\\ana\\Videos\\talk.mp4'], convert: [] });
  });

  test('what the length or a piece throws (an import too long) reaches the caller as it was, and the wav goes', async () => {
    class TooLong extends Error {}
    const w = world('darwin');
    await expect(
      w.run('/Users/ana/Movies/long.mp4', {
        length: () => {
          throw new TooLong();
        },
      }),
    ).rejects.toBeInstanceOf(TooLong);
    expect(readdirSync(w.staging)).toEqual([]);
    let seen = 0;
    await expect(
      w.run('/Users/ana/Movies/long.mp4', {
        piece: () => {
          if (++seen === 2) throw new TooLong();
        },
      }),
    ).rejects.toBeInstanceOf(TooLong);
    expect(readdirSync(w.staging)).toEqual([]);
  });

  test('a conversion that fails is a decode failure and leaves nothing in the staging folder', async () => {
    const base = tempRoot();
    const staging = join(base, 'importing');
    const decode = videoFirst({
      platform: 'darwin',
      staging,
      newName: () => 'video-1',
      decode: async () => {
        throw new Error('not here');
      },
      convert: async (_input, output) => {
        writeFileSync(output, 'half a file');
        throw new Error('afconvert 1');
      },
    });
    const pieces: number[] = [];
    await expect(decode('/Users/ana/Movies/broken.mp4', (p) => pieces.push(p.length))).rejects.toThrow();
    expect(pieces).toEqual([]);
    expect(readdirSync(staging)).toEqual([]);
  });

  test('a converted file that is not a 16 kHz mono wav is a decode failure', async () => {
    const base = tempRoot();
    const staging = join(base, 'importing');
    const decode = videoFirst({
      platform: 'darwin',
      staging,
      newName: () => 'video-1',
      decode: async () => {},
      convert: async (_input, output) => writeFileSync(output, Buffer.alloc(100)),
    });
    await expect(decode('/Users/ana/Movies/odd.mp4', () => {})).rejects.toThrow();
    expect(readdirSync(staging)).toEqual([]);
  });
});

/** A child that ends with this code after `ms`, or never. */
function child(code: number | null, ms = 0) {
  const c = new EventEmitter() as EventEmitter & { kill(signal: string): boolean; killed: string[] };
  c.killed = [];
  c.kill = (signal) => {
    c.killed.push(signal);
    setTimeout(() => c.emit('close', null, signal), 0);
    return true;
  };
  if (code !== null) setTimeout(() => c.emit('close', code, null), ms);
  return c;
}

describe('afconvert', () => {
  test('runs the system afconvert by its full path, with no shell and no environment, to a 16 kHz mono 16-bit wav', async () => {
    const seen: Parameters<ConvertSpawn>[] = [];
    const convert = afconvert({
      spawn: (...args) => {
        seen.push(args);
        return child(0);
      },
    });
    await convert('/Users/ana/Movies/Talk.mov', '/tmp/x/video-1.wav');
    expect(AFCONVERT).toBe('/usr/bin/afconvert');
    expect(seen).toEqual([
      [
        '/usr/bin/afconvert',
        ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', '/Users/ana/Movies/Talk.mov', '/tmp/x/video-1.wav'],
        { shell: false, env: {}, stdio: 'ignore' },
      ],
    ]);
  });

  test('a path that is not absolute is never handed to it (it could read as an option)', async () => {
    const seen: unknown[] = [];
    const convert = afconvert({
      spawn: (...a) => {
        seen.push(a);
        return child(0);
      },
    });
    await expect(convert('-d', '/tmp/x/out.wav')).rejects.toThrow();
    await expect(convert('Movies/a.mp4', '/tmp/x/out.wav')).rejects.toThrow();
    await expect(convert('/Users/ana/a.mp4', 'out.wav')).rejects.toThrow();
    expect(seen).toEqual([]);
  });

  test('a failure, a crash or a start that fails rejects', async () => {
    await expect(afconvert({ spawn: () => child(1) })('/a.mp4', '/b.wav')).rejects.toThrow();
    const failing = () => {
      const c = child(null);
      setTimeout(() => c.emit('error', new Error('ENOENT')), 0);
      return c;
    };
    await expect(afconvert({ spawn: failing })('/a.mp4', '/b.wav')).rejects.toThrow();
  });

  test('one that takes too long is killed and rejects', async () => {
    const c = child(null);
    await expect(afconvert({ spawn: () => c, timeoutMs: 20 })('/a.mp4', '/b.wav')).rejects.toThrow();
    expect(c.killed).toEqual(['SIGKILL']);
  });
});

test.skipIf(process.platform !== 'darwin')(
  'a real mp4 made by this Mac is converted by the real afconvert and read whole at 16 kHz',
  async () => {
    const base = tempRoot();
    const tone = join(base, 'tone.wav');
    const movie = join(base, 'tone.mp4');
    // Two seconds of 440 Hz at 16 kHz, made into AAC in an mp4 by the system's own encoder.
    wav(
      tone,
      Int16Array.from({ length: 2 * RATE }, (_, i) =>
        Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / RATE)),
      ),
    );
    const made = spawnSync('/usr/bin/afconvert', ['-f', 'mp4f', '-d', 'aac', tone, movie]);
    expect(made.status).toBe(0);
    const staging = join(base, 'importing');
    const decode = videoFirst({
      platform: 'darwin',
      staging,
      newName: () => 'video-1',
      decode: async () => {
        throw new Error('Chromium is not asked');
      },
      convert: afconvert(),
    });
    const pieces: Int16Array[] = [];
    let length = 0;
    await decode(
      movie,
      (pcm) => pieces.push(pcm.slice()),
      (n) => {
        length = n;
      },
    );
    const total = pieces.reduce((a, p) => a + p.length, 0);
    expect(total).toBe(length);
    // AAC adds a little silence at the start; the length is the tone's, give or take one frame.
    expect(Math.abs(total - 2 * RATE)).toBeLessThan(2048);
    let energy = 0;
    for (const p of pieces) for (const v of p) energy += v * v;
    expect(Math.sqrt(energy / total)).toBeGreaterThan(3000);
    expect(existsSync(staging) ? readdirSync(staging) : []).toEqual([]);
  },
);

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, test } from '@playwright/test';
import { forceQuit } from './forceQuit.ts';

// Crash recovery and import in the test build. With ANOTACAI_E2E_UNPACKED=1 it is the one electron-vite makes in
// out-e2e (ANOTACAI_BUILD_E2E=1 electron-vite build), run by the Electron of node_modules; otherwise the packed one
// of `npm run dist:e2e`. The capture page plays 440 Hz as the microphone and 1000 Hz as the system audio, and the
// fake recognizer of the test build names each tone. No real microphone; every file here is made by the test.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const UNPACKED = process.env.ANOTACAI_E2E_UNPACKED === '1';

type Hook = {
  anotacaiRecording?: {
    control: { start(eventId?: string): Promise<{ ok: boolean; code?: string }> };
    service: { status(): { state: string } };
    importFile(path: string): Promise<{ ok: boolean; sessionId?: string; message?: string }>;
    test: { decodeWindows(): Electron.BrowserWindow[] };
  };
};

async function launch(dir: string): Promise<ElectronApplication> {
  const events = join(dir, 'events.json');
  if (!existsSync(events)) writeFileSync(events, '[]');
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: events,
    ANOTACAI_E2E_FAKE_STT: '1',
  };
  if (UNPACKED)
    return _electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as unknown as string,
      args: [join(process.cwd(), 'out-e2e/main/index.js')],
      env: env as Record<string, string>,
    });
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
  return _electron.launch({ executablePath, env: env as Record<string, string> });
}

const ready = (app: ElectronApplication) =>
  expect.poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined)).toBe(true);

// The default meetings folder of the test build, as the app makes it on each system.
const meetingsOf = (dir: string) =>
  join(dir, 'home', ...(process.platform === 'win32' ? ['Anotacai'] : ['notes']), 'meetings');

function meetingFiles(dir: string): string[] {
  const folder = meetingsOf(dir);
  return existsSync(folder) ? readdirSync(folder).filter((n) => n.endsWith('.md')) : [];
}

const manifestOf = (dir: string, id: string) =>
  JSON.parse(readFileSync(join(dir, 'sessions', id, 'session.json'), 'utf8'));

/** A mono 16-bit WAV at `rate` of a tone. */
function wav(seconds: number, hz: number, rate = 44_100): Buffer {
  const n = Math.round(seconds * rate);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++)
    data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 12_000), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'latin1');
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8, 'latin1');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'latin1');
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// What the test waits for is state on disk or in the app, polled. Under load (the local CI runs beside other work)
// that takes longer; quiet it is about 3 s in all.
const LOADED = { timeout: 30_000 };
const bytesOf = (path: string) => (existsSync(path) ? readFileSync(path).length : 0);

test('a force quit during a recording ends in a complete meeting file after the relaunch', async () => {
  test.setTimeout(150_000);
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-recover-'));
  const first = await launch(dir);
  const pid = first.process().pid;
  try {
    await expect
      .poll(() => first.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined), LOADED)
      .toBe(true);
    expect(await first.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect
      .poll(
        () => first.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().state),
        LOADED,
      )
      .toBe('recording');
    // The file is made at the start; both channels have a second and a half of their tones before the kill.
    await expect.poll(() => meetingFiles(dir), LOADED).toHaveLength(1);
    const session = () => join(dir, 'sessions', readdirSync(join(dir, 'sessions'))[0] ?? '');
    await expect
      .poll(
        () => Math.min(bytesOf(join(session(), 'me.pcm')), bytesOf(join(session(), 'others.pcm'))),
        LOADED,
      )
      .toBeGreaterThan(16_000 * 2 * 1.5);
  } finally {
    if (pid !== undefined) forceQuit(pid);
  }
  await expect
    .poll(() => {
      try {
        process.kill(pid ?? 0, 0);
        return 'running';
      } catch {
        return 'gone';
      }
    }, LOADED)
    .toBe('gone');
  const [id] = readdirSync(join(dir, 'sessions'));
  expect(manifestOf(dir, id ?? '')).toMatchObject({ finished: false, transcribed: false });

  const second = await launch(dir);
  try {
    await expect
      .poll(() => manifestOf(dir, id ?? ''), LOADED)
      .toMatchObject({
        finished: true,
        transcribed: true,
        source: 'adhoc',
      });
    // Complete: the keys of the end are written, both channels are in the transcript.
    const fileText = () => {
      const [name, ...more] = meetingFiles(dir);
      return more.length > 0 ? 'more than one file' : readFileSync(join(meetingsOf(dir), name ?? ''), 'utf8');
    };
    const complete = [
      new RegExp(`^id: ${id}$`, 'm'),
      /^languages: \[.+\]$/m,
      /^speakers: \[(Me, (Others|Speaker 1)|(Others|Speaker 1), Me)\]$/m, // either may speak first: the tones start together
      /^\[\d{2}:\d{2}:\d{2}\] Me: bom dia, vamos começar a reunião agora( |$)/m,
      /^\[\d{2}:\d{2}:\d{2}\] (Others|Speaker 1): good morning, we can start the meeting now( |$)/m,
    ];
    await expect
      .poll(() => {
        const text = fileText();
        return complete.filter((r) => !r.test(text)).map(String);
      }, LOADED)
      .toEqual([]);
    expect(meetingFiles(dir)).toHaveLength(1);
    // The lock markers of the killed process are gone.
    expect(readdirSync(join(dir, 'sessions', id ?? '')).filter((n) => n.includes('.lock'))).toEqual([]);
  } finally {
    await second.close();
  }
});

test('a small wav is imported into a meeting file with source import, decoded in a hidden window', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-import-'));
  const file = join(dir, 'Conversa com Ana Souza.wav');
  writeFileSync(file, wav(2, 1000));
  const app = await launch(dir);
  try {
    await ready(app);
    const result = await app.evaluate(
      (_e, path) => (globalThis as Hook).anotacaiRecording?.importFile(path),
      file,
    );
    expect(result).toMatchObject({ ok: true });
    const id = result?.sessionId ?? '';
    // At 16 kHz, one channel, as long as the file.
    const others = readFileSync(join(dir, 'sessions', id, 'others.pcm'));
    expect(Math.abs(others.length / 2 - 32_000)).toBeLessThan(200);
    expect(existsSync(join(dir, 'sessions', id, 'me.pcm'))).toBe(false);
    await expect.poll(() => manifestOf(dir, id).transcribed, { timeout: 8000 }).toBe(true);
    const [name] = meetingFiles(dir);
    const text = readFileSync(join(meetingsOf(dir), name ?? ''), 'utf8');
    expect(text).toMatch(/^source: import$/m);
    expect(text).toMatch(/^title: Conversa com Ana Souza$/m);
    expect(text.slice(text.indexOf('<!-- anotacai:transcript -->'))).toMatch(
      /^\[\d{2}:\d{2}:\d{2}\] (Others|Speaker 1): good morning, we can start the meeting now( |$)/m,
    );
    // The window is gone once it decoded the file.
    expect(
      await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.decodeWindows().length),
    ).toBe(0);
  } finally {
    await app.close();
  }
});

test('a corrupt file and a file of another kind are refused with a clear sentence, and nothing is kept', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-import-'));
  const broken = join(dir, 'broken.mp3');
  writeFileSync(broken, Buffer.from('this is no audio at all, only text that says so'.repeat(20)));
  const text = join(dir, 'notes.txt');
  writeFileSync(text, 'notes');
  const app = await launch(dir);
  try {
    await ready(app);
    const refused = (path: string) =>
      app.evaluate((_e, p) => (globalThis as Hook).anotacaiRecording?.importFile(p), path);
    expect(await refused(broken)).toEqual({
      ok: false,
      message: 'This file could not be read as audio. Nothing was imported.',
    });
    expect(await refused(text)).toEqual({
      ok: false,
      message:
        'Anotaçaí imports audio (wav, mp3, m4a, aac, ogg, opus, flac, webm) and video (mp4, mov, m4v) files. ' +
        'This file is none of those.',
    });
    expect(existsSync(join(dir, 'sessions')) ? readdirSync(join(dir, 'sessions')) : []).toEqual([]);
    expect(
      await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.decodeWindows().length),
    ).toBe(0);
  } finally {
    await app.close();
  }
});

// ---- Small files of every format, made here: by hand (wav, flac, mp3), by Chromium's encoders (webm and m4a from
// MediaRecorder, aac and opus from WebCodecs, packed here as ADTS and Ogg). Each holds a 1000 Hz tone but the mp3,
// whose frames are silent.

/** FLAC with one verbatim subframe per block: 16 kHz mono 16-bit. */
function flac(seconds: number, hz: number): Buffer {
  const rate = 16_000;
  const n = Math.round(seconds * rate);
  const samples = Int16Array.from({ length: n }, (_, i) =>
    Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 12_000),
  );
  const crc8 = (b: Buffer) => {
    let c = 0;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff;
    }
    return c;
  };
  const crc16 = (b: Buffer) => {
    let c = 0;
    for (const x of b) {
      c ^= x << 8;
      for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff;
    }
    return c;
  };
  const info = Buffer.alloc(34);
  info.writeUInt16BE(4096, 0);
  info.writeUInt16BE(4096, 2);
  // 20 bits of rate, 3 of channels less one, 5 of bits less one, 36 of samples (fewer than 2^32 here).
  const packed = (BigInt(rate) << 44n) | (0n << 41n) | (15n << 36n) | BigInt(n);
  info.writeBigUInt64BE(packed, 10);
  const frames: Buffer[] = [];
  for (let f = 0, at = 0; at < n; f++, at += 4096) {
    const size = Math.min(4096, n - at);
    if (f > 127) throw new Error('a longer file needs longer frame numbers');
    const head = Buffer.from([0xff, 0xf8, 0x75, 0x08, f, (size - 1) >> 8, (size - 1) & 0xff]);
    const body = Buffer.alloc(1 + size * 2);
    body[0] = 0x02; // verbatim
    for (let i = 0; i < size; i++) body.writeInt16BE(samples[at + i] ?? 0, 1 + i * 2);
    const frame = Buffer.concat([head, Buffer.from([crc8(head)]), body]);
    const foot = Buffer.alloc(2);
    foot.writeUInt16BE(crc16(frame));
    frames.push(frame, foot);
  }
  return Buffer.concat([Buffer.from('fLaC', 'latin1'), Buffer.from([0x80, 0, 0, 34]), info, ...frames]);
}

/** MPEG-1 layer III frames of silence, 128 kbit/s, 44.1 kHz, mono. */
function mp3(frames: number): Buffer {
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0xc0]);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

/** Opus packets in Ogg pages, one packet per page. */
function oggOpus(packets: Uint8Array[], durations: number[]): Buffer {
  const table = Array.from({ length: 256 }, (_, i) => {
    let c = i << 24;
    for (let k = 0; k < 8; k++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0;
    for (const x of b) c = ((c << 8) ^ (table[((c >>> 24) ^ x) & 0xff] ?? 0)) >>> 0;
    return c;
  };
  let seq = 0;
  const page = (data: Uint8Array, flags: number, granule: bigint) => {
    const lacing: number[] = [];
    let left = data.length;
    while (left >= 255) {
      lacing.push(255);
      left -= 255;
    }
    lacing.push(left);
    const h = Buffer.alloc(27 + lacing.length);
    h.write('OggS', 0, 'latin1');
    h[5] = flags;
    h.writeBigUInt64LE(granule, 6);
    h.writeUInt32LE(0x5e5e5e5e, 14);
    h.writeUInt32LE(seq++, 18);
    h[26] = lacing.length;
    h.set(lacing, 27);
    const p = Buffer.concat([h, Buffer.from(data)]);
    p.writeUInt32LE(crc(p), 22);
    return p;
  };
  const head = Buffer.alloc(19);
  head.write('OpusHead', 0, 'latin1');
  head[8] = 1;
  head[9] = 1;
  head.writeUInt16LE(312, 10);
  head.writeUInt32LE(48_000, 12);
  const tags = Buffer.concat([
    Buffer.from('OpusTags', 'latin1'),
    Buffer.from([4, 0, 0, 0]),
    Buffer.from('test'),
    Buffer.alloc(4),
  ]);
  const pages = [page(head, 0x02, 0n), page(tags, 0, 0n)];
  let granule = 312n;
  packets.forEach((p, i) => {
    granule += BigInt(durations[i] ?? 960);
    pages.push(page(p, i === packets.length - 1 ? 0x04 : 0, granule));
  });
  return Buffer.concat(pages);
}

/** What Chromium's own encoders make of a 1000 Hz tone, in a page of the test's own. */
async function encoded(app: ElectronApplication, dir: string) {
  const page = join(dir, 'encoders.html');
  writeFileSync(page, '<!doctype html><title>encoders</title>');
  return app.evaluate(async ({ BrowserWindow }, file) => {
    const w = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, autoplayPolicy: 'no-user-gesture-required' },
    });
    await w.loadFile(file);
    const made = await w.webContents.executeJavaScript(`(async () => {
      const bytes = async (blob) => Array.from(new Uint8Array(await blob.arrayBuffer()));
      const record = async (type) => {
        const ctx = new AudioContext({ sampleRate: 48000 });
        const osc = new OscillatorNode(ctx, { frequency: 1000 });
        const gain = new GainNode(ctx, { gain: 0.4 });
        const out = ctx.createMediaStreamDestination();
        osc.connect(gain).connect(out);
        osc.start();
        // The clock of a context stands at 0 until the sound device has started, which took over 1.5 s for
        // the first one on a Windows PC (measured 2026-11-29): a recording made meanwhile is a header with no
        // sound in it.
        for (let i = 0; i < 500 && ctx.currentTime === 0; i++) await new Promise((r) => setTimeout(r, 20));
        const rec = new MediaRecorder(out.stream, { mimeType: type });
        const parts = [];
        rec.ondataavailable = (e) => parts.push(e.data);
        const stopped = new Promise((r) => (rec.onstop = r));
        rec.start();
        await new Promise((r) => setTimeout(r, 1500));
        rec.stop();
        await stopped;
        await ctx.close();
        return bytes(new Blob(parts));
      };
      const encode = async (config) => {
        const chunks = [];
        const enc = new AudioEncoder({ output: (c) => { const b = new Uint8Array(c.byteLength); c.copyTo(b); chunks.push({ b: Array.from(b), d: c.duration }); }, error: () => {} });
        enc.configure(config);
        const rate = 48000, step = 960;
        for (let at = 0; at < rate * 1.5; at += step) {
          const data = Float32Array.from({ length: step }, (_, i) => Math.sin(2 * Math.PI * 1000 * (at + i) / rate) * 0.4);
          enc.encode(new AudioData({ format: 'f32-planar', sampleRate: rate, numberOfFrames: step, numberOfChannels: 1, timestamp: at * 1e6 / rate, data }));
        }
        await enc.flush();
        enc.close();
        return chunks;
      };
      // One recording after the other: made at the same time on a Windows PC, the mp4 held 0.9 s of the 1.5 s
      // (measured 2026-11-29), and by itself the whole of it, to the limit below.
      const webm = await record('audio/webm;codecs=opus');
      const m4a = await record('audio/mp4;codecs=mp4a.40.2');
      const [aac, opus] = await Promise.all([
        encode({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 1, bitrate: 96000, aac: { format: 'adts' } }),
        encode({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 64000 }),
      ]);
      return { webm, m4a, aac, opus };
    })()`);
    w.destroy();
    return made as {
      webm: number[];
      m4a: number[];
      aac: { b: number[]; d: number }[];
      opus: { b: number[]; d: number }[];
    };
  }, page);
}

test('a file of each format is imported at 16 kHz mono, and the sound of a video too', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-formats-'));
  const app = await launch(dir);
  try {
    await ready(app);
    const made = await encoded(app, dir);
    const opusPackets = made.opus.map((c) => Uint8Array.from(c.b));
    const opusDurations = made.opus.map((c) => Math.round((c.d * 48_000) / 1e6));
    const files: Record<string, { bytes: Buffer; seconds: number; tone: boolean }> = {
      wav: { bytes: wav(1.5, 1000), seconds: 1.5, tone: true },
      flac: { bytes: flac(1.5, 1000), seconds: 1.5, tone: true },
      mp3: { bytes: mp3(57), seconds: (57 * 1152) / 44_100, tone: false },
      webm: { bytes: Buffer.from(made.webm), seconds: 1.5, tone: true },
      m4a: { bytes: Buffer.from(made.m4a), seconds: 1.5, tone: true },
      aac: { bytes: Buffer.concat(made.aac.map((c) => Buffer.from(c.b))), seconds: 1.5, tone: true },
      ogg: { bytes: oggOpus(opusPackets, opusDurations), seconds: 1.5, tone: true },
      opus: { bytes: oggOpus(opusPackets, opusDurations), seconds: 1.5, tone: true },
    };
    if (process.platform === 'darwin') {
      // An mp4 made by the Mac's own encoder: the import makes it a WAV with the real afconvert first.
      const source = join(dir, 'source.wav');
      const movie = join(dir, 'made.mp4');
      writeFileSync(source, wav(1.5, 1000));
      expect(spawnSync('/usr/bin/afconvert', ['-f', 'mp4f', '-d', 'aac', source, movie]).status).toBe(0);
      files.mp4 = { bytes: readFileSync(movie), seconds: 1.5, tone: true };
    }
    for (const [format, { bytes, seconds, tone }] of Object.entries(files)) {
      const path = join(dir, `tone.${format}`);
      writeFileSync(path, bytes);
      const result = await app.evaluate(
        (_e, p) => (globalThis as Hook).anotacaiRecording?.importFile(p),
        path,
      );
      expect({ format, ok: result?.ok }).toEqual({ format, ok: true });
      const others = readFileSync(join(dir, 'sessions', result?.sessionId ?? '', 'others.pcm'));
      const got = others.length / 2 / 16_000;
      // Lossy formats carry their encoder's delay and a recording's start and end.
      expect({ format, near: Math.abs(got - seconds) < 0.35 }).toEqual({ format, near: true });
      const pcm = new Int16Array(others.buffer, others.byteOffset, others.length / 2);
      const middle = pcm.subarray(Math.floor(pcm.length * 0.3), Math.floor(pcm.length * 0.7));
      let crossings = 0;
      for (let i = 1; i < middle.length; i++)
        if ((middle[i - 1] ?? 0) < 0 && (middle[i] ?? 0) >= 0) crossings++;
      const hz = crossings / (middle.length / 16_000);
      expect({ format, hz: tone ? Math.round(hz / 50) * 50 : 0 }).toEqual({ format, hz: tone ? 1000 : 0 });
    }
    await expect.poll(() => meetingFiles(dir).length, { timeout: 8000 }).toBe(Object.keys(files).length);
    // The WAV a video was made into is gone with the rest of the staging.
    expect(existsSync(join(dir, 'importing')) ? readdirSync(join(dir, 'importing')) : []).toEqual([]);
    for (const name of meetingFiles(dir))
      expect(readFileSync(join(meetingsOf(dir), name), 'utf8')).toMatch(/^source: import$/m);
  } finally {
    await app.close();
  }
});

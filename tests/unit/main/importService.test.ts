import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { piecesTo } from '../../../src/core/recording/decodeProtocol.ts';
import {
  IMPORT_FORMATS,
  importablePath,
  importFacts,
  importLimit,
  importRefusal,
  isLocalPath,
  isVideo,
  toMono16,
} from '../../../src/core/recording/importAudio.ts';
import { readManifest } from '../../../src/core/recording/manifest.ts';
import { realDisk } from '../../../src/core/recording/pcmSink.ts';
import { scanSessions } from '../../../src/core/recording/sessionDir.ts';
import {
  createImports,
  IMPORT_MESSAGES,
  type ImportDeps,
  MAX_IMPORT_SECONDS,
  tooLargeMessage,
} from '../../../src/main/services/importService.ts';
import { ONE_FILE, takeDrop } from '../../../src/shared/drop.ts';
import { tempRoot } from '../recording/helpers.ts';
import { audio, seeded } from '../stt/speech.ts';
import { folders, launchApp, meetingFileOf, transcriptOf } from './pipeline.ts';

const SOUND = audio(seeded(3), [
  { speech: true, samples: 12_000 },
  { speech: false, samples: 10_000 },
  { speech: true, samples: 9000 },
  { speech: false, samples: 12_000 },
]);

// A decode that hands its samples on in pieces of a second, as the decode window does.
const inPieces =
  (decode: (path: string) => Promise<Int16Array>) =>
  async (path: string, piece: (pcm: Int16Array) => void) => {
    const pcm = await decode(path);
    for (let at = 0; at < pcm.length; at += 16_000) piece(pcm.slice(at, at + 16_000));
  };

function world(
  decode: (path: string) => Promise<Int16Array> = async () => SOUND,
  more: { maxSeconds?: number; streamed?: ImportDeps['decode']; platform?: string } = {},
) {
  const base = tempRoot();
  const { root, meetings } = folders(base);
  const finished: { id: string; dir: string }[] = [];
  const l = launchApp(root, meetings, { finished: ({ id, dir }) => void finished.push({ id, dir }) });
  l.stt.load('parakeet-v3');
  const decoded: string[] = [];
  let n = 0;
  const imports = createImports({
    root,
    staging: join(base, 'importing'),
    decode: (path, piece, length) => {
      decoded.push(path);
      return (more.streamed ?? inPieces(decode))(path, piece, length);
    },
    ...(more.maxSeconds !== undefined && { maxSeconds: more.maxSeconds }),
    ...(more.platform !== undefined && { platform: more.platform }),
    decide: () => ({ record: 'ask', alert: 'card', summary: 'ask', gongOnCall: false, uncheckedRules: [] }),
    catchUp: (r) => l.app.catchUp(r),
    newSessionId: () => `20261124-170000-i${++n}`,
    timeZone: 'America/Sao_Paulo',
    log: () => {},
  });
  const file = (name: string, bytes = 100) => {
    const path = join(base, name);
    writeFileSync(path, Buffer.alloc(bytes, 1));
    // Ended at 15:00:03 local time, after the 2.7 s it holds.
    const end = Date.parse('2026-11-24T15:00:03-03:00') / 1000;
    utimesSync(path, end, end);
    return path;
  };
  return { base, root, meetings, imports, file, decoded, l, finished };
}

describe('the import of an audio file', () => {
  test('import creates a meeting file with source import', async () => {
    const w = world();
    const result = await w.imports.importFile(w.file('Conversa com Ana Souza.m4a'));
    expect(result).toEqual({ ok: true, sessionId: '20261124-170000-i1' });
    const dir = join(w.root, '20261124-170000-i1');
    expect(readManifest(dir, realDisk)).toMatchObject({
      sessionId: '20261124-170000-i1',
      title: 'Conversa com Ana Souza',
      source: 'import',
      startedAt: '2026-11-24T15:00:00-03:00',
      finished: true,
    });
    // One channel: everyone in the file is heard as Others.
    expect(existsSync(join(dir, 'me.pcm'))).toBe(false);
    expect(statSync(join(dir, 'others.pcm')).size).toBe(SOUND.length * 2);
    const text = await meetingFileOf(dir, w.meetings);
    expect(text).toMatch(/^source: import$/m);
    // Where the times of its Transcript count from: the start of the file's sound, as the session has it.
    expect(text).toMatch(/^recording_start: 2026-11-24T15:00:00-03:00$/m);
    expect(text).toMatch(/^title: Conversa com Ana Souza$/m);
    expect(text).toMatch(/^summary: pending$/m);
    // Its phrases follow each other with no pause: one paragraph, at the first second of the file.
    expect(transcriptOf(text)).toMatch(/^\[00:00:00\] Others: w\S+ n\d+(?: w\S+ n\d+)+$/m);
    expect(transcriptOf(text)).not.toMatch(/Me:/);
    // The summaries hear of it like any finished meeting, and read source: import in its file (they then ask).
    expect(w.finished).toEqual([{ id: '20261124-170000-i1', dir }]);
    expect(readdirSync(join(w.base, 'importing'))).toEqual([]);
  });

  test('every format Chromium decodes is taken, by its extension in any case; anything else is refused', async () => {
    expect(IMPORT_FORMATS).toEqual([
      'wav',
      'mp3',
      'm4a',
      'aac',
      'ogg',
      'opus',
      'flac',
      'webm',
      'mp4',
      'mov',
      'm4v',
    ]);
    for (const f of IMPORT_FORMATS) {
      expect(importRefusal(`a.${f}`)).toBeUndefined();
      expect(importRefusal(`A.${f.toUpperCase()}`)).toBeUndefined();
    }
    const w = world();
    for (const name of [
      'notes.txt',
      'video.mkv',
      'clip.avi',
      'noextension',
      'wav',
      'a.wav.zip',
      '.m4a',
      '.mp4',
    ]) {
      expect(await w.imports.importFile(w.file(name))).toEqual({
        ok: false,
        message: IMPORT_MESSAGES.format,
      });
    }
    expect(IMPORT_MESSAGES.format).toBe(
      'Anotaçaí imports audio (wav, mp3, m4a, aac, ogg, opus, flac, webm) and video (mp4, mov, m4v) files. ' +
        'This file is none of those.',
    );
    expect(w.decoded).toEqual([]);
    expect(readdirSync(w.root)).toEqual([]);
  });

  test('a video is one of mp4, mov and m4v, by its extension in any case', () => {
    for (const name of ['a.mp4', 'B.MOV', 'c.m4v', 'a.b.Mp4']) expect(isVideo(name), name).toBe(true);
    for (const name of ['a.m4a', 'a.wav', 'a.webm', 'mp4', '.mov', 'a.mp4.zip'])
      expect(isVideo(name), name).toBe(false);
  });

  test('a file may be this large: audio 2 GB; a video 20 GB on macOS, which converts it first, and 500 MB elsewhere', () => {
    const GB = 1024 ** 3;
    const MB = 1024 ** 2;
    expect(importLimit('a.wav', 'darwin')).toBe(2 * GB);
    expect(importLimit('a.m4a', 'win32')).toBe(2 * GB);
    expect(importLimit('a.mp4', 'darwin')).toBe(20 * GB);
    expect(importLimit('a.MOV', 'darwin')).toBe(20 * GB);
    expect(importLimit('a.mp4', 'win32')).toBe(500 * MB);
    expect(importLimit('a.m4v', 'linux')).toBe(500 * MB);
    expect(tooLargeMessage(2 * GB)).toBe(
      'This file is larger than 2 GB, too large to import. Nothing was imported.',
    );
    expect(tooLargeMessage(500 * MB)).toBe(
      'This file is larger than 500 MB, too large to import. Nothing was imported.',
    );
    expect(IMPORT_MESSAGES.tooLarge).toBe(tooLargeMessage(2 * GB));
  });

  test('a file over its limit is refused before any of it is read, with its limit in the sentence', async () => {
    const MB = 1024 ** 2;
    const big = (w: ReturnType<typeof world>, name: string, bytes: number) => {
      const path = w.file(name, 1);
      truncateSync(path, bytes); // sparse: as large as that, without the disk
      return path;
    };
    const windows = world(undefined, { platform: 'win32' });
    expect(await windows.imports.importFile(big(windows, 'film.mp4', 500 * MB + 1))).toEqual({
      ok: false,
      message: tooLargeMessage(500 * MB),
    });
    expect(windows.decoded).toEqual([]);
    expect(readdirSync(windows.root)).toEqual([]);
    // Exactly the limit is taken.
    expect(await windows.imports.importFile(big(windows, 'short.mp4', 500 * MB))).toMatchObject({ ok: true });
    // The same video on macOS is taken: it is converted before it is decoded.
    const mac = world(undefined, { platform: 'darwin' });
    expect(await mac.imports.importFile(big(mac, 'film.mp4', 500 * MB + 1))).toMatchObject({ ok: true });
    expect(mac.decoded).toHaveLength(1);
  });

  test('a corrupt file is refused with a clear sentence and leaves nothing behind', async () => {
    const w = world(async () => {
      throw new Error('EncodingError: Unable to decode audio data');
    });
    expect(await w.imports.importFile(w.file('broken.mp3'))).toEqual({
      ok: false,
      message: IMPORT_MESSAGES.unreadable,
    });
    expect(IMPORT_MESSAGES.unreadable).toBe('This file could not be read as audio. Nothing was imported.');
    expect(readdirSync(w.root)).toEqual([]);
    expect(existsSync(join(w.base, 'importing')) ? readdirSync(join(w.base, 'importing')) : []).toEqual([]);
  });

  test('a file without sound, a folder and a missing file are refused', async () => {
    const empty = world(async () => new Int16Array());
    expect(await empty.imports.importFile(empty.file('quiet.wav'))).toEqual({
      ok: false,
      message: IMPORT_MESSAGES.empty,
    });
    const w = world();
    mkdirSync(join(w.base, 'folder.wav'));
    expect(await w.imports.importFile(join(w.base, 'folder.wav'))).toEqual({
      ok: false,
      message: IMPORT_MESSAGES.unreadable,
    });
    expect(await w.imports.importFile(join(w.base, 'gone.wav'))).toEqual({
      ok: false,
      message: IMPORT_MESSAGES.unreadable,
    });
    expect(w.decoded).toEqual([]);
  });

  test('an import cut off by a crash is never a session: its folder waits outside the sessions and goes at launch', async () => {
    let release = () => {};
    const w = world(
      () =>
        new Promise<Int16Array>((resolve) => {
          release = () => resolve(SOUND);
        }),
    );
    const pending = w.imports.importFile(w.file('later.ogg'));
    await new Promise((r) => setTimeout(r, 10));
    release();
    await pending;
    // What a crash in the middle of saving leaves: a folder in the staging area.
    mkdirSync(join(w.base, 'importing', '20261124-170000-x9'), { recursive: true });
    writeFileSync(join(w.base, 'importing', '20261124-170000-x9', 'others.pcm'), Buffer.alloc(100));
    expect(scanSessions(w.root).sessions.map((s) => s.sessionId)).toEqual(['20261124-170000-i1']);
    w.imports.clearStaging();
    expect(readdirSync(join(w.base, 'importing'))).toEqual([]);
  });

  test('the samples go to the disk as they come, never held whole in the main process', async () => {
    const sizes: number[] = [];
    let staged = '';
    const w = world(undefined, {
      streamed: async (_path, piece) => {
        for (let i = 0; i < 3; i++) {
          piece(SOUND.slice(i * 10_000, (i + 1) * 10_000));
          const base = join(staged, 'importing');
          const [raw] = readdirSync(base).filter((n) => n.endsWith('.pcm'));
          sizes.push(statSync(join(base, raw ?? '')).size);
        }
      },
    });
    staged = w.base;
    expect(await w.imports.importFile(w.file('pieces.webm'))).toMatchObject({ ok: true });
    expect(sizes).toEqual([20_000, 40_000, 60_000]);
    expect(statSync(join(w.root, '20261124-170000-i1', 'others.pcm')).size).toBe(60_000);
  });

  test('a 6 h 1 min WAV at 8 kHz is refused as too long from its length, before any of it is saved', async () => {
    // As long as such a file is, without its disk: a header and then nothing, a sparse file.
    const frames = 8000 * (6 * 3600 + 60);
    const head = Buffer.alloc(44);
    head.write('RIFF', 0, 'latin1');
    head.writeUInt32LE(36 + frames * 2, 4);
    head.write('WAVEfmt ', 8, 'latin1');
    head.writeUInt32LE(16, 16);
    head.writeUInt16LE(1, 20);
    head.writeUInt16LE(1, 22);
    head.writeUInt32LE(8000, 24);
    head.writeUInt32LE(16_000, 28);
    head.writeUInt16LE(2, 32);
    head.writeUInt16LE(16, 34);
    head.write('data', 36, 'latin1');
    head.writeUInt32LE(frames * 2, 40);
    const pieces: number[] = [];
    // The decode window's way: the length at 16 kHz first, the pieces after, through the same handler.
    const w = world(undefined, {
      streamed: async (path, piece, length) => {
        const h = readFileSync(path).subarray(0, 44);
        const at16 = (h.readUInt32LE(40) / 2) * (16_000 / h.readUInt32LE(24));
        const handler = piecesTo((pcm) => {
          pieces.push(pcm.length);
          piece(pcm);
        }, length);
        if (handler.add({ type: 'length', id: 1, samples: at16 }) === 'failed') throw handler.error();
        handler.add({ type: 'pcm', id: 1, pcm: new Int16Array(10).buffer });
      },
    });
    const path = join(w.base, 'long.wav');
    writeFileSync(path, head);
    truncateSync(path, 44 + frames * 2);
    expect(await w.imports.importFile(path)).toEqual({ ok: false, message: IMPORT_MESSAGES.tooLong });
    expect(pieces).toEqual([]);
    expect(readdirSync(join(w.base, 'importing'))).toEqual([]);
  });

  test('an import longer than 6 hours is refused with a plain sentence and leaves nothing', async () => {
    expect(MAX_IMPORT_SECONDS).toBe(6 * 3600);
    const w = world(undefined, { maxSeconds: 2 });
    expect(await w.imports.importFile(w.file('long.flac'))).toEqual({
      ok: false,
      message: IMPORT_MESSAGES.tooLong,
    });
    expect(IMPORT_MESSAGES.tooLong).toBe(
      'This file is longer than 6 hours, too long to import. Nothing was imported.',
    );
    expect(readdirSync(w.root)).toEqual([]);
    expect(readdirSync(join(w.base, 'importing'))).toEqual([]);
    // Exactly the limit is taken.
    const exact = world(async () => new Int16Array(32_000).fill(100), { maxSeconds: 2 });
    expect(await exact.imports.importFile(exact.file('two.wav'))).toMatchObject({ ok: true });
  });

  test('a never-record answer for a meeting outside the calendar refuses the import', async () => {
    const w = world();
    const imports = createImports({
      root: w.root,
      staging: join(w.base, 'importing'),
      decode: inPieces(async () => SOUND),
      decide: () => ({
        record: 'never',
        alert: 'card',
        summary: 'ask',
        gongOnCall: false,
        uncheckedRules: [],
      }),
      catchUp: () => [],
      newSessionId: () => 'x',
      log: () => {},
    });
    expect(await imports.importFile(w.file('a.wav'))).toEqual({ ok: false, message: IMPORT_MESSAGES.never });
    expect(readdirSync(w.root)).toEqual([]);
  });
});

describe('what an import is made of', () => {
  test('channels are mixed to one and kept in 16 bits, loud ones clipped', () => {
    const left = Float32Array.from([0, 0.5, 1, -1, 2]);
    const right = Float32Array.from([0, -0.5, 1, -1, 2]);
    expect([...toMono16([left, right])]).toEqual([0, 0, 32767, -32768, 32767]);
    expect([...toMono16([Float32Array.from([0.25, -0.25])])]).toEqual([8192, -8192]);
    expect([...toMono16([])]).toEqual([]);
  });

  test('the title is the file name without its extension; the start is the file time less its length', () => {
    const end = Date.parse('2026-11-24T18:01:00Z');
    expect(importFacts('Weekly sync.flac', end, 16_000 * 60, 'America/Sao_Paulo')).toEqual({
      title: 'Weekly sync',
      startedAt: '2026-11-24T15:00:00-03:00',
    });
    expect(importFacts('a.b.mp3', end, 0, 'UTC')).toEqual({
      title: 'a.b',
      startedAt: '2026-11-24T18:01:00+00:00',
    });
    expect(importFacts(`${'x'.repeat(300)}.wav`, end, 0, 'UTC').title).toHaveLength(200);
    expect(importFacts('   .wav', end, 0, 'UTC').title).toBe('Imported audio');
  });
});

describe('a file dropped on the popover', () => {
  test('is taken only from a path on this computer, on each system; a network share or a relative path is not', () => {
    expect(isLocalPath('/Users/ana/Music/Weekly sync.m4a', 'darwin')).toBe(true);
    expect(isLocalPath('C:\\Users\\ana\\Music\\call.wav', 'win32')).toBe(true);
    for (const [path, platform] of [
      ['\\\\server\\share\\call.wav', 'win32'],
      ['//server/share/call.wav', 'win32'],
      ['\\\\?\\UNC\\server\\share\\call.wav', 'win32'],
      ['Music/call.wav', 'darwin'],
      ['C:\\Users\\ana\\call.wav', 'darwin'],
      ['', 'darwin'],
    ] as const)
      expect({ path, local: isLocalPath(path, platform) }).toEqual({ path, local: false });
  });

  test('one file goes to the import by its path; several, or none, do not, and several are told to use the menu', () => {
    const sent: string[] = [];
    const pathOf = (f: { name: string }) => `/Users/ana/Music/${f.name}`;
    expect(takeDrop([{ name: 'call.m4a' }], pathOf, (p) => sent.push(p))).toBeUndefined();
    expect(sent).toEqual(['/Users/ana/Music/call.m4a']);
    expect(takeDrop([{ name: 'a.wav' }, { name: 'b.wav' }], pathOf, (p) => sent.push(p))).toBe(ONE_FILE);
    expect(takeDrop([], pathOf, (p) => sent.push(p))).toBeUndefined();
    // A file the system gives no path for (text dragged from a page) is nothing to import.
    expect(
      takeDrop(
        [{ name: 'x' }],
        () => '',
        (p) => sent.push(p),
      ),
    ).toBeUndefined();
    expect(sent).toEqual(['/Users/ana/Music/call.m4a']);
    expect(ONE_FILE).toBe('Drop one file at a time. Import audio or video... in the menu takes several.');
  });
});

describe('a path the popover sends', () => {
  test('is taken only for an existing regular file of a known format, outside the app data and the notes folders', () => {
    const base = realpathSync.native(tempRoot());
    const data = join(base, 'Application Support', 'Anotacai');
    const meetings = join(base, 'notes', 'meetings');
    const daily = join(base, 'notes', 'daily');
    for (const d of [data, meetings, daily, join(base, 'Music')]) mkdirSync(d, { recursive: true });
    const put = (path: string) => {
      writeFileSync(path, 'x');
      return path;
    };
    const ok = put(join(base, 'Music', 'call.m4a'));
    const notIn = [data, meetings, daily];
    // The paths are this computer's, so the platform is too.
    const onWindows = process.platform === 'win32';
    const take = (path: string) => importablePath(path, { platform: onWindows ? 'win32' : 'darwin', notIn });
    expect(take(ok)).toBe(true);
    // Windows lets only an administrator (or Developer Mode) make a link to a file; a junction to a folder
    // needs neither. Without the link its name is a missing file, refused all the same.
    if (!onWindows) symlinkSync(ok, join(base, 'Music', 'link.m4a'));
    symlinkSync(data, join(base, 'Music', 'data-link'), 'junction'); // an ordinary link on macOS
    const refused = {
      relative: 'Music/call.m4a',
      missing: join(base, 'Music', 'gone.m4a'),
      folder: (() => {
        mkdirSync(join(base, 'Music', 'folder.wav'));
        return join(base, 'Music', 'folder.wav');
      })(),
      link: join(base, 'Music', 'link.m4a'),
      format: put(join(base, 'Music', 'notes.txt')),
      noExtension: put(join(base, 'Music', 'call')),
      appData: put(join(data, 'sessions.wav')),
      meetings: put(join(meetings, 'x.wav')),
      daily: put(join(daily, 'x.wav')),
      throughALink: put(join(data, 'inside.wav')).replace(data, join(base, 'Music', 'data-link')),
      upAndIn: join(base, 'Music', '..', 'notes', 'meetings', 'x.wav'),
      otherCase: join(base, 'notes', 'MEETINGS', 'x.wav'),
      empty: '',
    };
    for (const [why, path] of Object.entries(refused))
      expect({ why, taken: take(path) }).toEqual({ why, taken: false });
    expect(importablePath('\\\\server\\share\\call.wav', { platform: 'win32', notIn: [] })).toBe(false);
  });
});

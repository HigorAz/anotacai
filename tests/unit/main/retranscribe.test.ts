import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { CHANNEL_FILES, readManifest } from '../../../src/core/recording/manifest.ts';
import { PcmSink, realDisk } from '../../../src/core/recording/pcmSink.ts';
import { createSessionDir, holdSession, markSession } from '../../../src/core/recording/sessionDir.ts';
import { Engine } from '../../../src/core/stt/engine.ts';
import { JOURNAL, Journal, readJournal } from '../../../src/core/stt/journal.ts';
import type { WorkerRequest } from '../../../src/core/stt/protocol.ts';
import { type ServiceEvent, SttService } from '../../../src/core/stt/service.ts';
import {
  createRetranscribe,
  REDO,
  RETRANSCRIBE_FAILED,
  RETRANSCRIBE_NO_AUDIO,
  RETRANSCRIBE_NOTHING,
  retranscribable,
} from '../../../src/main/services/retranscribeService.ts';
import type { Channel } from '../../../src/shared/types.ts';
import { meta, tempRoot } from '../recording/helpers.ts';
import { audio, fakeModel, heard, seeded } from '../stt/speech.ts';
import { folders, launchApp, meetingFileOf, transcriptOf } from './pipeline.ts';

const random = seeded(5);
const SOUND: Record<Channel, Int16Array> = {
  me: audio(random, [
    { speech: true, samples: 14_000 },
    { speech: false, samples: 12_000 },
  ]),
  others: audio(random, [
    { speech: false, samples: 9000 },
    { speech: true, samples: 15_000 },
    { speech: false, samples: 9000 },
  ]),
};
const SESSION = meta({ sessionId: '20261124-150000-r1', source: 'adhoc', eventId: undefined });

/** A meeting recorded, stopped and caught up, as the app leaves it: its file in the folder, its audio kept. */
async function transcribed() {
  const { root, meetings } = folders(tempRoot());
  const dir = createSessionDir(root, SESSION);
  for (const c of ['me', 'others'] as const) {
    const sink = new PcmSink(join(dir, CHANNEL_FILES[c]));
    sink.append(SOUND[c]);
    sink.close();
  }
  markSession(dir, { finished: true });
  const l = launchApp(root, meetings);
  l.app.catchUp(root);
  l.stt.load('parakeet-v3');
  const text = await meetingFileOf(dir, meetings);
  const file = join(meetings, readdirSync(meetings)[0] ?? '');
  return { root, meetings, dir, l, text, file };
}

/** The transcription of a re-transcribe: its own service, whose model hears the same audio otherwise. */
function sttFactory(made: string[], recognize = (s: Float32Array) => `again ${heard(s)}`) {
  return (model: string, emit: (e: ServiceEvent) => void) => {
    made.push(model);
    return new SttService({
      spawn(handlers) {
        let alive = true;
        const engine = new Engine({
          load: async () => fakeModel(recognize),
          readWav: async function* () {},
          diarize: async () => [],
          emit: (e) => setImmediate(() => alive && handlers.message(e)),
        });
        return {
          post: (m: WorkerRequest) => setImmediate(() => alive && engine.handle(m)),
          kill: () => {
            alive = false;
          },
        };
      },
      audio: {
        length: async (dir, c) => Math.floor((await stat(join(dir, CHANNEL_FILES[c]))).size / 2),
        read: async (dir, c, from, count) => {
          const f = await open(join(dir, CHANNEL_FILES[c]), 'r');
          try {
            const bytes = new Uint8Array(count * 2);
            const { bytesRead } = await f.read(bytes, 0, bytes.length, from * 2);
            return new Int16Array(bytes.buffer, 0, Math.floor(bytesRead / 2));
          } finally {
            await f.close();
          }
        },
      },
      journal: (dir) => new Journal(join(dir, REDO)),
      cuts: () => [],
      isHeld: () => false,
      emit,
      after: (ms, then) => {
        const t = setTimeout(then, ms);
        return () => clearTimeout(t);
      },
    });
  };
}

// What is not the transcript. languages and speakers are keys that describe it, so they follow it.
const outside = (text: string) =>
  text.replace(transcriptOf(text), '').replace(/^(languages|speakers): .*$/gm, '$1: (of the transcript)');

describe('re-transcribe', () => {
  test('re-transcribe replaces only Transcript', async () => {
    const w = await transcribed();
    // The owner's notes, a summary and a key of the owner's own.
    const edited = w.text
      .replace('## My notes\n', '## My notes\n\nAna Souza will send the numbers.\n')
      .replace('<!-- anotacai:summary -->\n', '<!-- anotacai:summary -->\nThe plan was agreed.\n')
      .replace(/^source: adhoc$/m, 'source: adhoc\ntags: [planning]');
    writeFileSync(w.file, edited);
    const made: string[] = [];
    const notices: string[] = [];
    const redo = createRetranscribe({
      createStt: sttFactory(made),
      model: () => 'whisper-turbo',
      finish: (id, dir, phrases) => w.l.files.finish(id, dir, phrases),
      notify: (t) => notices.push(t),
      changed: () => {},
      log: () => {},
    });
    expect(redo.start(SESSION.sessionId, w.dir)).toBe('started');
    expect(redo.running()).toEqual([SESSION.sessionId]);
    await expect.poll(() => redo.running(), { timeout: 8000 }).toEqual([]);
    const after = readFileSync(w.file, 'utf8');
    expect(made).toEqual(['whisper-turbo']);
    expect(outside(after)).toBe(outside(edited));
    expect(after).toMatch(/^languages: \[en\]$/m); // "again" is English
    expect(after).toMatch(/^speakers: \[Me, Others\]$/m);
    expect(transcriptOf(after)).not.toBe(transcriptOf(edited));
    expect(transcriptOf(after)).toMatch(/\] Me: again w\S+ n\d+$/m);
    expect(transcriptOf(after)).toMatch(/\] Others: again w\S+ n\d+$/m);
    // The new journal took the old one's place; nothing of the work is left.
    expect(readJournal(w.dir).every((p) => p.text.startsWith('again '))).toBe(true);
    expect(existsSync(join(w.dir, REDO))).toBe(false);
    expect(readManifest(w.dir, realDisk)?.transcribed).toBe(true);
    expect(notices).toEqual([]);
  });

  test('when the file cannot be written, the meeting and its journal stay as they were and the owner is told', async () => {
    const w = await transcribed();
    const before = readFileSync(join(w.dir, JOURNAL), 'utf8');
    const notices: string[] = [];
    const redo = createRetranscribe({
      createStt: sttFactory([]),
      model: () => 'parakeet-v3',
      finish: async () => false,
      notify: (t) => notices.push(t),
      changed: () => {},
      log: () => {},
    });
    redo.start(SESSION.sessionId, w.dir);
    await expect.poll(() => redo.running(), { timeout: 8000 }).toEqual([]);
    expect(readFileSync(join(w.dir, JOURNAL), 'utf8')).toBe(before);
    expect(readFileSync(w.file, 'utf8')).toBe(w.text);
    expect(existsSync(join(w.dir, REDO))).toBe(false);
    expect(notices).toEqual([RETRANSCRIBE_FAILED]);
    expect(RETRANSCRIBE_FAILED).not.toContain(SESSION.title);
  });

  test('with its audio gone a meeting is not transcribed again, and its transcript stays', async () => {
    const w = await transcribed();
    for (const f of Object.values(CHANNEL_FILES)) rmSync(join(w.dir, f));
    const notices: string[] = [];
    const made: string[] = [];
    const redo = createRetranscribe({
      createStt: sttFactory(made),
      model: () => 'parakeet-v3',
      finish: (id, dir, phrases) => w.l.files.finish(id, dir, phrases),
      notify: (t) => notices.push(t),
      changed: () => {},
      log: () => {},
    });
    expect(redo.start(SESSION.sessionId, w.dir)).toBe('failed');
    expect(redo.running()).toEqual([]);
    expect(made).toEqual([]);
    expect(notices).toEqual([RETRANSCRIBE_NO_AUDIO]);
    expect(readFileSync(w.file, 'utf8')).toBe(w.text);
    expect(existsSync(join(w.dir, REDO))).toBe(false);
  });

  test('a redo that hears nothing where the transcript had phrases is not written', async () => {
    const w = await transcribed();
    const before = readFileSync(join(w.dir, JOURNAL), 'utf8');
    const notices: string[] = [];
    const redo = createRetranscribe({
      createStt: sttFactory([], () => ''),
      model: () => 'parakeet-v3',
      finish: (id, dir, phrases) => w.l.files.finish(id, dir, phrases),
      notify: (t) => notices.push(t),
      changed: () => {},
      log: () => {},
    });
    expect(redo.start(SESSION.sessionId, w.dir)).toBe('started');
    await expect.poll(() => redo.running(), { timeout: 8000 }).toEqual([]);
    expect(notices).toEqual([RETRANSCRIBE_NOTHING]);
    expect(readFileSync(w.file, 'utf8')).toBe(w.text);
    expect(readFileSync(join(w.dir, JOURNAL), 'utf8')).toBe(before);
  });

  test('one at a time; what a crash left of one is removed at launch', async () => {
    const w = await transcribed();
    const redo = createRetranscribe({
      createStt: sttFactory([]),
      model: () => 'parakeet-v3',
      finish: (id, dir, phrases) => w.l.files.finish(id, dir, phrases),
      notify: () => {},
      changed: () => {},
      log: () => {},
    });
    expect(redo.start(SESSION.sessionId, w.dir)).toBe('started');
    expect(redo.start(SESSION.sessionId, w.dir)).toBe('busy');
    await expect.poll(() => redo.running(), { timeout: 8000 }).toEqual([]);
    mkdirSync(join(w.dir, REDO));
    writeFileSync(join(w.dir, REDO, JOURNAL), '{"channel":"me"');
    redo.clearLeftovers(w.root);
    expect(existsSync(join(w.dir, REDO))).toBe(false);
  });

  test('a crash in the middle of the swap never brings the old journal back once the new one is whole', async () => {
    const w = await transcribed();
    const redo = createRetranscribe({
      createStt: sttFactory([]),
      model: () => 'parakeet-v3',
      finish: async () => true,
      notify: () => {},
      changed: () => {},
      log: () => {},
    });
    const NEW = '{"channel":"me","start":0,"end":1,"text":"again"}\n';
    // The old journal was moved aside, the new one not yet in place.
    mkdirSync(join(w.dir, REDO));
    renameSync(join(w.dir, JOURNAL), join(w.dir, REDO, 'previous.jsonl'));
    writeFileSync(join(w.dir, REDO, JOURNAL), NEW);
    redo.clearLeftovers(w.root);
    expect(readFileSync(join(w.dir, JOURNAL), 'utf8')).toBe(NEW);
    expect(existsSync(join(w.dir, REDO))).toBe(false);
    // The new one in place, the old one still aside: the new one stays.
    mkdirSync(join(w.dir, REDO));
    writeFileSync(join(w.dir, REDO, 'previous.jsonl'), 'old');
    redo.clearLeftovers(w.root);
    expect(readFileSync(join(w.dir, JOURNAL), 'utf8')).toBe(NEW);
    // Only the old one aside, and none in place: it is put back.
    rmSync(join(w.dir, JOURNAL));
    mkdirSync(join(w.dir, REDO));
    writeFileSync(join(w.dir, REDO, 'previous.jsonl'), 'old');
    redo.clearLeftovers(w.root);
    expect(readFileSync(join(w.dir, JOURNAL), 'utf8')).toBe('old');
  });

  test('only meetings that are transcribed, kept and still have their audio are offered, newest first', async () => {
    const { root } = folders(tempRoot());
    const make = (id: string, startedAt: string, audioToo = true) => {
      const dir = createSessionDir(root, meta({ sessionId: id, startedAt, title: `Meeting ${id}` }));
      if (audioToo) writeFileSync(join(dir, 'others.pcm'), Buffer.alloc(64));
      markSession(dir, { finished: true, transcribed: true });
      return dir;
    };
    const older = make('a', '2026-11-20T10:00:00-03:00');
    const newer = make('b', '2026-11-22T10:00:00-03:00');
    make('noaudio', '2026-11-23T10:00:00-03:00', false);
    holdSession(make('held', '2026-11-24T10:00:00-03:00'));
    const untranscribed = createSessionDir(root, meta({ sessionId: 'u' }));
    writeFileSync(join(untranscribed, 'me.pcm'), Buffer.alloc(64));
    markSession(untranscribed, { finished: true });
    const empty = make('emptyaudio', '2026-11-21T10:00:00-03:00', false);
    writeFileSync(join(empty, 'me.pcm'), Buffer.alloc(0));
    expect(retranscribable(root)).toEqual([
      { sessionId: 'b', dir: newer, title: 'Meeting b', startedAt: '2026-11-22T10:00:00-03:00' },
      { sessionId: 'a', dir: older, title: 'Meeting a', startedAt: '2026-11-20T10:00:00-03:00' },
    ]);
    rmSync(join(older, 'others.pcm'));
    expect(retranscribable(root).map((m) => m.sessionId)).toEqual(['b']);
  });
});

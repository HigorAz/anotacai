import { describe, expect, test } from 'vitest';
import { PARTIAL } from '../../../src/core/stt/engine.ts';
import { LIMITS, parseEvent, type WorkerEvent, type WorkerRequest } from '../../../src/core/stt/protocol.ts';
import type { Phrase } from '../../../src/shared/types.ts';
import {
  audio,
  audioMessage,
  drained,
  engineWith,
  FakeDetector,
  fakeModel,
  heard,
  seeded,
} from './speech.ts';

const R = 16_000;
const speech = (sec: number) => ({ speech: true, samples: Math.round(sec * R) });
const silence = (sec: number) => ({ speech: false, samples: Math.round(sec * R) });
const LOAD = { type: 'load', model: 'parakeet-v3' } as const;

const phrasesOf = (events: WorkerEvent[], channel?: string): Phrase[] =>
  events.flatMap((e) =>
    e.type === 'phrase' && (!channel || e.phrase.channel === channel) ? [e.phrase] : [],
  );
const kinds = (events: WorkerEvent[]) =>
  events.map((e) =>
    e.type === 'error' ? `error ${e.message}${e.sessionId ? ` ${e.sessionId}` : ''}` : e.type,
  );

/** A recognizer that answers when it is told to. */
function held() {
  const waiting: ((text: string) => void)[] = [];
  const model = fakeModel(() => new Promise<string>((done) => waiting.push(done)));
  return { model, waiting };
}

describe('phrases', () => {
  test('emits phrases in time order per channel', async () => {
    const { events, send } = engineWith();
    const random = seeded(1);
    const parts = Array.from({ length: 12 }, (_, i) => (i % 2 ? silence(1) : speech(1 + random())));
    const me = audio(random, parts);
    const others = audio(random, [silence(0.8), ...parts]);
    send(LOAD);
    for (let at = 0; at < others.length; at += R) {
      if (at < me.length) send(audioMessage('s', 'me', me.slice(at, at + R), at));
      send(audioMessage('s', 'others', others.slice(at, at + R), at));
    }
    send({ type: 'flush', sessionId: 's' });
    await drained();
    for (const channel of ['me', 'others']) {
      const phrases = phrasesOf(events, channel);
      expect(phrases).toHaveLength(6);
      phrases.forEach((p, i) => {
        expect(p.start).toBeGreaterThanOrEqual(phrases[i - 1]?.end ?? 0);
        expect(p.end).toBeGreaterThan(p.start);
      });
    }
    expect(kinds(events).at(-1)).toBe('done');
    expect(kinds(events).filter((k) => k.startsWith('error'))).toEqual([]);
  });

  test('a slow first phrase does not let the next one go by', async () => {
    const { model, waiting } = held();
    const { events, send } = engineWith({ load: async () => model });
    const pcm = audio(seeded(2), [speech(1), silence(1), speech(1), silence(1)]);
    send(LOAD, audioMessage('s', 'me', pcm, 0), { type: 'flush', sessionId: 's' });
    await drained();
    expect(waiting).toHaveLength(1); // one at a time
    waiting[0]?.('primeira');
    await drained();
    waiting[1]?.('segunda');
    await drained();
    expect(phrasesOf(events).map((p) => p.text)).toEqual(['primeira', 'segunda']);
    expect(kinds(events)).toEqual(['ready', 'phrase', 'phrase', 'progress', 'done']);
  });

  test('flush emits the open phrase', async () => {
    const { events, send } = engineWith();
    const pcm = audio(seeded(3), [silence(1), speech(2)]);
    send(LOAD, audioMessage('s', 'me', pcm, 0), audioMessage('s', 'others', pcm, 0));
    await drained();
    expect(phrasesOf(events)).toEqual([]);
    send({ type: 'flush', sessionId: 's' });
    await drained();
    expect(phrasesOf(events).map((p) => [p.channel, p.end])).toEqual([
      ['me', 3],
      ['others', 3],
    ]);
    expect(kinds(events).at(-1)).toBe('done');
  });

  test('a cut ends the open phrase of its channel only', async () => {
    const { events, send } = engineWith();
    const pcm = audio(seeded(4), [silence(1), speech(2)]);
    send(LOAD, audioMessage('s', 'me', pcm, 0), audioMessage('s', 'others', pcm, 0));
    send({ type: 'cut', sessionId: 's', channel: 'me' }, audioMessage('s', 'me', pcm, pcm.length));
    await drained();
    expect(phrasesOf(events).map((p) => [p.channel, p.end])).toEqual([['me', 3]]);
    expect(kinds(events).at(-1)).toBe('progress');
  });

  test('a cut of what is not there does nothing', async () => {
    const { events, send } = engineWith();
    send(LOAD, { type: 'cut', sessionId: 's', channel: 'me' });
    await drained();
    expect(kinds(events)).toEqual(['ready']);
  });

  test('the recognizer hears the samples of the phrase, between -1 and 1', async () => {
    const got: Float32Array[] = [];
    const model = fakeModel((s) => {
      got.push(s);
      return 'a';
    });
    const { send } = engineWith({ load: async () => model });
    const pcm = new Int16Array(R).fill(-32768);
    send(LOAD, audioMessage('s', 'me', pcm, 0), { type: 'flush', sessionId: 's' });
    await drained();
    expect(got).toHaveLength(1);
    expect(got[0]?.length).toBe(R);
    expect(new Set(got[0])).toEqual(new Set([-1]));
  });

  test('a phrase has the start of each of its words when the recognizer tells the times of its tokens', async () => {
    const model = fakeModel(() => ({
      text: ' Bom  dia,\n pessoal. ',
      tokens: [' Bom', '  di', 'a', ',', '\n pes', 'so', 'al', '. '],
      times: [0.16, 0.4, 0.48, 0.56, 0.8, 0.96, 1.04, 1.2],
    }));
    const { events, send } = engineWith({ load: async () => model });
    send(LOAD, audioMessage('s', 'others', new Int16Array(2 * R).fill(9000), 0), {
      type: 'flush',
      sessionId: 's',
    });
    await drained();
    expect(phrasesOf(events)).toEqual([
      { channel: 'others', start: 0, end: 2, text: 'Bom dia, pessoal.', lang: 'pt', words: [0.16, 0.4, 0.8] },
    ]);
  });

  test.each([
    ['says no times', { text: 'Bom dia, pessoal.' }],
    [
      'tells times that do not fit the words',
      { text: 'Bom dia, pessoal.', tokens: [' Bom', ' dia'], times: [0.1, 0.2] },
    ],
    [
      'tells a time after the end of the phrase',
      { text: 'Bom dia, pessoal.', tokens: [' Bom', ' dia,', ' pessoal.'], times: [0.1, 0.2, 2.5] },
    ],
  ])('a recognizer that %s gives the phrase without word times', async (_name, heardNow) => {
    const { events, send } = engineWith({ load: async () => fakeModel(() => heardNow) });
    send(LOAD, audioMessage('s', 'others', new Int16Array(2 * R).fill(9000), 0), {
      type: 'flush',
      sessionId: 's',
    });
    await drained();
    expect(phrasesOf(events)).toEqual([
      { channel: 'others', start: 0, end: 2, text: 'Bom dia, pessoal.', lang: 'pt' },
    ]);
  });

  test('a phrase has its language when it is clear, one line of text, and no more than the limit', async () => {
    const texts = [
      '  a gente vai\n para a reunião ',
      'the meeting is on Monday',
      'ok',
      'x'.repeat(LIMITS.text + 5),
      '\n \t',
    ];
    const model = fakeModel(() => texts.shift() ?? '');
    const { events, send } = engineWith({ load: async () => model });
    const pcm = audio(
      seeded(5),
      Array.from({ length: 10 }, (_, i) => (i % 2 ? silence(1) : speech(1))),
    );
    send(LOAD, audioMessage('s', 'me', pcm, 0), { type: 'flush', sessionId: 's' });
    await drained();
    expect(phrasesOf(events).map((p) => [p.text.slice(0, 40), p.text.length, p.lang])).toEqual([
      ['a gente vai para a reunião', 26, 'pt'],
      ['the meeting is on Monday', 24, 'en'],
      ['ok', 2, undefined],
      ['x'.repeat(40), LIMITS.text, undefined],
    ]);
    expect(phrasesOf(events)[2]).not.toHaveProperty('lang');
  });

  test('silence says how far it is and nothing else', async () => {
    const { events, send } = engineWith();
    send(LOAD);
    for (let i = 0; i < 60; i++) send(audioMessage('s', 'others', new Int16Array(R), i * R));
    await drained();
    send({ type: 'flush', sessionId: 's' });
    await drained();
    expect(kinds(events).slice(1, -1)).toEqual(Array(60).fill('progress'));
    expect(events.at(-2)).toEqual({ type: 'progress', sessionId: 's', channel: 'others', samples: 60 * R });
  });

  test('a session may begin anywhere', async () => {
    const { events, send } = engineWith();
    send(LOAD, audioMessage('s', 'me', audio(seeded(6), [speech(2)]), 777 * R), {
      type: 'flush',
      sessionId: 's',
    });
    await drained();
    expect(phrasesOf(events)).toMatchObject([{ start: 777, end: 779 }]);
  });
});

describe('refusals', () => {
  test('a malformed message is rejected, not crashed on', async () => {
    const { engine, events, send } = engineWith();
    engine.handle({ type: 'audio', sessionId: 's', channel: 'me' });
    engine.handle(undefined);
    engine.handle({ type: 'flush', sessionId: '../x' });
    send(LOAD, audioMessage('s', 'me', audio(seeded(1), [speech(1)]), 0), { type: 'flush', sessionId: 's' });
    await drained();
    expect(kinds(events)).toEqual([
      'error malformed s',
      'error malformed',
      'error malformed',
      'ready',
      'progress',
      'phrase',
      'done',
    ]);
  });

  test('audio before a model is an answer', async () => {
    const { events, send } = engineWith();
    send(audioMessage('s', 'me', new Int16Array(R), 0));
    await drained();
    expect(kinds(events)).toEqual(['error not-loaded s']);
  });

  test.each([
    ['again', 0],
    ['before', R - 1],
    ['after a hole', R + 1],
  ])('audio %s is refused and ends the session', async (_name, from) => {
    const { events, send } = engineWith();
    send(
      LOAD,
      audioMessage('s', 'me', new Int16Array(R), 0),
      audioMessage('s', 'me', new Int16Array(R), from),
    );
    send(audioMessage('t', 'me', new Int16Array(R), 0));
    await drained();
    expect(kinds(events)).toEqual(['ready', 'progress', 'error out-of-order s', 'progress']);
  });

  test('sessions do not mix', async () => {
    const { events, send } = engineWith();
    send(
      LOAD,
      audioMessage('s', 'me', audio(seeded(1), [speech(2)]), 0),
      audioMessage('t', 'me', new Int16Array(R), 0),
    );
    send({ type: 'flush', sessionId: 't' }, { type: 'flush', sessionId: 'nobody' });
    await drained();
    expect(kinds(events)).toEqual(['ready', 'progress', 'progress', 'done', 'done']);
    expect(events.slice(-2)).toMatchObject([{ sessionId: 't' }, { sessionId: 'nobody' }]);
  });

  test('after its flush a session takes no more until it is done, and then begins anew', async () => {
    const { events, send } = engineWith();
    send(LOAD, audioMessage('s', 'me', new Int16Array(R), 0), { type: 'flush', sessionId: 's' });
    send(audioMessage('s', 'me', new Int16Array(R), R));
    await drained();
    expect(kinds(events)).toEqual(['error out-of-order s', 'ready', 'progress', 'done']);
    send(audioMessage('s', 'me', new Int16Array(R), 5 * R));
    await drained();
    expect(events.at(-1)).toMatchObject({ type: 'progress', samples: 6 * R });
  });

  test('no more than a minute of audio waits', async () => {
    const { model, waiting } = held();
    const { engine, events, send } = engineWith({ load: async () => model });
    send(LOAD);
    const loud = audio(seeded(7), [speech(10)]);
    for (let i = 0; i < 6; i++) send(audioMessage('s', 'me', loud, i * loud.length));
    expect(engine.queued).toBe(LIMITS.queuedSamples);
    send(audioMessage('s', 'me', new Int16Array(1), 6 * loud.length));
    expect(kinds(events)).toEqual(['error busy s']);
    for (let i = 0; i < 20; i++) {
      for (const w of waiting.splice(0)) w('a');
      await drained();
    }
    expect(engine.queued).toBe(0);
  });

  test('no more than a thousand requests wait', () => {
    const { events, send } = engineWith({ load: () => new Promise(() => {}) });
    send(LOAD);
    for (let i = 0; i < LIMITS.queuedRequests + 5; i++) send({ type: 'cut', sessionId: 's', channel: 'me' });
    expect(kinds(events)).toEqual(Array(5).fill('error busy s'));
  });

  test('no more than eight sessions at once', async () => {
    const { events, send } = engineWith();
    send(LOAD);
    for (let i = 0; i <= LIMITS.sessions; i++) send(audioMessage(`s${i}`, 'me', new Int16Array(R), 0));
    await drained();
    expect(kinds(events).filter((k) => k.startsWith('error'))).toEqual([
      `error too-many-sessions s${LIMITS.sessions}`,
    ]);
    send({ type: 'flush', sessionId: 's0' });
    await drained();
    send(audioMessage('late', 'me', new Int16Array(R), 0));
    await drained();
    expect(events.at(-1)).toMatchObject({ type: 'progress', sessionId: 'late' });
  });

  test('a recognizer that fails ends the session and not the process', async () => {
    let calls = 0;
    const model = fakeModel((s) => {
      if (++calls === 1) throw new Error('the text of a meeting');
      return heard(s);
    });
    const { events, send } = engineWith({ load: async () => model });
    const pcm = audio(seeded(8), [speech(1), silence(1)]);
    send(
      LOAD,
      audioMessage('s', 'me', pcm, 0),
      audioMessage('s', 'me', pcm, pcm.length),
      audioMessage('t', 'me', pcm, 0),
    );
    await drained();
    expect(kinds(events)).toEqual(['ready', 'error decode-failed s', 'phrase', 'progress']);
    expect(events.slice(2)).toMatchObject([{ sessionId: 't' }, { sessionId: 't' }]);
    expect(JSON.stringify(events)).not.toContain('the text of a meeting');
  });
});

describe('the model', () => {
  test('is loaded once however often it is asked for', async () => {
    let loads = 0;
    const { events, send } = engineWith({
      load: async () => {
        loads++;
        return fakeModel();
      },
    });
    send(LOAD, LOAD);
    await drained();
    send(LOAD);
    await drained();
    expect(loads).toBe(1);
    expect(kinds(events)).toEqual(['ready', 'ready', 'ready']);
  });

  test('is freed on unload, after which nothing of the sessions goes on', async () => {
    const model = fakeModel();
    const { events, send } = engineWith({ load: async () => model });
    const pcm = audio(seeded(9), [speech(2)]);
    send(LOAD, audioMessage('s', 'me', pcm, 0));
    await drained();
    expect(model.freed).toBe(false);
    send({ type: 'unload' }, { type: 'flush', sessionId: 's' });
    await drained();
    expect(model.freed).toBe(true);
    expect(kinds(events)).toEqual(['ready', 'progress', 'done']);
    send(audioMessage('s', 'me', pcm, 0));
    await drained();
    expect(kinds(events).at(-1)).toBe('error not-loaded s');
  });

  test('is not freed under a phrase that is being heard', async () => {
    const { model, waiting } = held();
    const { events, send } = engineWith({ load: async () => model });
    send(LOAD, audioMessage('s', 'me', audio(seeded(1), [speech(1), silence(1)]), 0));
    await drained();
    send({ type: 'unload' });
    await drained();
    expect(model.freed).toBe(false);
    waiting[0]?.('tarde demais');
    await drained();
    expect(model.freed).toBe(true);
    expect(kinds(events)).toEqual(['ready']);
  });

  test('that cannot be loaded is an answer, and can be tried again', async () => {
    let bad = true;
    const { events, send } = engineWith({
      load: async () => {
        if (bad) throw new Error('/Users/ana/models/x.onnx is missing');
        return fakeModel();
      },
    });
    send(LOAD);
    await drained();
    bad = false;
    send(LOAD);
    await drained();
    expect(kinds(events)).toEqual(['error load-failed', 'ready']);
  });

  test('gives way to another one, and sessions that had it are told', async () => {
    const first = fakeModel();
    const models = [first, fakeModel()];
    const names: string[] = [];
    const { events, send } = engineWith({
      load: async (name) => {
        names.push(name);
        return models.shift() ?? fakeModel();
      },
    });
    send(LOAD, audioMessage('s', 'me', audio(seeded(1), [speech(1)]), 0));
    send({ type: 'load', model: 'whisper-turbo' });
    await drained();
    expect(names).toEqual(['parakeet-v3', 'whisper-turbo']);
    expect(first.freed).toBe(true);
    expect(kinds(events)).toEqual(['ready', 'progress', 'error not-loaded s', 'ready']);
  });

  test('each channel has a detector of its own', async () => {
    const made: FakeDetector[] = [];
    const model = {
      ...fakeModel(),
      detector: () => {
        const d = new FakeDetector();
        made.push(d);
        return d;
      },
    };
    const { send } = engineWith({ load: async () => model });
    send(
      LOAD,
      audioMessage('s', 'me', new Int16Array(R), 0),
      audioMessage('s', 'others', new Int16Array(R), 0),
    );
    send(audioMessage('s', 'me', new Int16Array(R), R), audioMessage('t', 'me', new Int16Array(R), 0));
    await drained();
    expect(made).toHaveLength(3);
  });
});

describe('drop', () => {
  test('ends what waits and what is being heard, and nothing of it goes out', async () => {
    const { model, waiting } = held();
    const { engine, events, send } = engineWith({ load: async () => model });
    const pcm = audio(seeded(1), [speech(1), silence(1), speech(1), silence(1)]);
    send(LOAD, audioMessage('s', 'me', pcm, 0), audioMessage('s', 'me', pcm, pcm.length));
    await drained();
    send({ type: 'drop', sessionId: 's' });
    await drained();
    expect(kinds(events)).toEqual(['ready']);
    waiting[0]?.('não deve sair');
    await drained();
    expect(waiting).toHaveLength(1);
    expect(kinds(events)).toEqual(['ready', 'dropped']);
    expect(engine.queued).toBe(0);
  });

  test('leaves the others and the model alone', async () => {
    const model = fakeModel();
    const { events, send } = engineWith({ load: async () => model });
    const pcm = audio(seeded(1), [speech(1), silence(1)]);
    send(
      LOAD,
      audioMessage('t', 'me', pcm, 0),
      { type: 'drop', sessionId: 's' },
      audioMessage('t', 'me', pcm, pcm.length),
    );
    await drained();
    expect(kinds(events)).toEqual(['ready', 'phrase', 'progress', 'dropped', 'phrase', 'progress']);
    expect(model.freed).toBe(false);
  });

  test('a session that was dropped can begin anew, also while the old one is still being heard', async () => {
    const { model, waiting } = held();
    const { events, send } = engineWith({ load: async () => model });
    const pcm = audio(seeded(1), [speech(1), silence(1)]);
    send(LOAD, audioMessage('s', 'me', pcm, 0));
    await drained();
    send({ type: 'drop', sessionId: 's' }, audioMessage('s', 'me', pcm, 3 * R));
    waiting[0]?.('velha');
    await drained();
    waiting[1]?.('nova');
    await drained();
    expect(phrasesOf(events).map((p) => p.text)).toEqual(['nova']);
    expect(kinds(events)).toEqual(['ready', 'dropped', 'phrase', 'progress']);
  });

  test('a failure in what was dropped is nobody’s', async () => {
    let fail = (_e: Error) => {};
    const model = fakeModel(() => new Promise<string>((_done, no) => (fail = no)));
    const { events, send } = engineWith({ load: async () => model });
    send(LOAD, audioMessage('s', 'me', audio(seeded(1), [speech(1), silence(1)]), 0));
    await drained();
    send({ type: 'drop', sessionId: 's' });
    fail(new Error('x'));
    await drained();
    expect(kinds(events)).toEqual(['ready', 'dropped']);
  });
});

describe('files', () => {
  const FILE = process.platform === 'win32' ? 'C:\\r\\a.wav' : '/r/a.wav';
  const pieces = (pcm: Int16Array, n = R) =>
    async function* () {
      for (let at = 0; at < pcm.length; at += n) yield pcm.slice(at, at + n);
    };

  test('a file gives the same phrases as its audio in messages, then done', async () => {
    const pcm = audio(seeded(11), [silence(1), speech(2), silence(1), speech(30), silence(1), speech(1)]);
    const live = engineWith();
    live.send(LOAD);
    for (let at = 0; at < pcm.length; at += R)
      live.send(audioMessage('s', 'others', pcm.slice(at, at + R), at));
    live.send({ type: 'flush', sessionId: 's' });
    await drained();
    const file = engineWith({ readWav: pieces(pcm, 5 * R) });
    file.send(LOAD, { type: 'transcribe-file', sessionId: 's', channel: 'others', wavPath: FILE });
    await drained();
    expect(phrasesOf(file.events).length).toBeGreaterThan(3);
    expect(phrasesOf(file.events)).toEqual(phrasesOf(live.events));
    expect(kinds(file.events).at(-1)).toBe('done');
  });

  test('a file that is not one is an answer', async () => {
    const { events, send } = engineWith({
      readWav: async function* () {
        yield new Int16Array(R);
        throw new Error('not a WAV file: /Users/ana/x.wav');
      },
    });
    send(LOAD, { type: 'transcribe-file', sessionId: 's', channel: 'me', wavPath: FILE });
    await drained();
    expect(kinds(events)).toEqual(['ready', 'progress', 'error file-refused s']);
  });

  test('a recognizer that fails in a file says so', async () => {
    const model = fakeModel(() => Promise.reject(new Error('x')));
    const { events, send } = engineWith({
      load: async () => model,
      readWav: pieces(audio(seeded(1), [speech(1), silence(1)])),
    });
    send(LOAD, { type: 'transcribe-file', sessionId: 's', channel: 'me', wavPath: FILE });
    await drained();
    expect(kinds(events).at(-1)).toBe('error decode-failed s');
  });

  test('a file can be dropped in the middle', async () => {
    let read = 0;
    const { model, waiting } = held();
    const { events, send } = engineWith({
      load: async () => model,
      readWav: async function* () {
        for (; read < 100; read++) yield audio(seeded(read), [speech(1), silence(1)]);
      },
    });
    send(LOAD, { type: 'transcribe-file', sessionId: 's', channel: 'me', wavPath: FILE });
    await drained();
    send({ type: 'drop', sessionId: 's' });
    waiting[0]?.('a');
    await drained();
    expect(read).toBeLessThan(3);
    expect(kinds(events).filter((k) => k !== 'progress')).toEqual(['ready', 'dropped']);
  });

  test('voices come as they are, without a model', async () => {
    const turns = [{ start: 0, end: 1.5, speaker: 'S1' }];
    const paths: string[] = [];
    const { events, send } = engineWith({
      diarize: async (path) => {
        paths.push(path);
        return turns;
      },
    });
    send({ type: 'diarize', sessionId: 's', wavPath: FILE });
    await drained();
    expect(events).toEqual([{ type: 'diarization', sessionId: 's', turns }]);
    expect(paths).toEqual([FILE]);
  });

  test('a split that fails is an answer', async () => {
    const { events, send } = engineWith({ diarize: () => Promise.reject(new Error('x')) });
    send({ type: 'diarize', sessionId: 's', wavPath: FILE });
    await drained();
    expect(kinds(events)).toEqual(['error diarize-failed s']);
  });

  test('a split leaves the audio of its session alone, and is no session of its own', async () => {
    const { events, send } = engineWith();
    const pcm = audio(seeded(1), [speech(1)]);
    send(LOAD, audioMessage('s', 'me', pcm, 0), { type: 'diarize', sessionId: 's', wavPath: FILE });
    send({ type: 'flush', sessionId: 's' });
    for (let i = 0; i < 2 * LIMITS.sessions; i++) {
      send({ type: 'diarize', sessionId: `d${i}`, wavPath: FILE });
      await drained();
    }
    expect(phrasesOf(events)).toHaveLength(1);
    expect(kinds(events).filter((k) => k === 'diarization')).toHaveLength(1 + 2 * LIMITS.sessions);
  });

  test('audio that waits behind a split of its own session is not lost', async () => {
    const { events, send } = engineWith();
    const pcm = audio(seeded(1), [speech(1)]);
    send(LOAD, { type: 'diarize', sessionId: 's', wavPath: FILE });
    send(audioMessage('s', 'me', pcm, 0), { type: 'flush', sessionId: 's' });
    await drained();
    expect(kinds(events)).toEqual(['ready', 'diarization', 'progress', 'phrase', 'done']);
  });

  test('what was dropped while it waited is not even begun', async () => {
    const begun: string[] = [];
    const { model, waiting } = held();
    const { events, send } = engineWith({
      load: async () => model,
      diarize: async (path) => {
        begun.push(path);
        return [];
      },
    });
    send(LOAD, audioMessage('t', 'me', audio(seeded(1), [speech(1), silence(1)]), 0));
    send({ type: 'diarize', sessionId: 's', wavPath: FILE }, { type: 'drop', sessionId: 's' });
    waiting[0]?.('a');
    await drained();
    waiting[0]?.('a');
    await drained();
    expect(begun).toEqual([]);
    expect(kinds(events)).toEqual(['ready', 'phrase', 'progress', 'dropped']);
  });

  test('a split that was dropped says nothing', async () => {
    let answer = () => {};
    const { events, send } = engineWith({ diarize: () => new Promise((done) => (answer = () => done([]))) });
    send({ type: 'diarize', sessionId: 's', wavPath: FILE });
    await drained();
    send({ type: 'drop', sessionId: 's' });
    answer();
    await drained();
    expect(kinds(events)).toEqual(['dropped']);
  });
});

// A dictation asks for what the phrase that is open says so far (partials); a meeting never does.
describe('partials', () => {
  const STEP = 1600; // a tenth of a second, as the capture sends it
  const live = (pcm: Int16Array, at: number): WorkerRequest => ({
    type: 'audio',
    sessionId: 'd',
    channel: 'me',
    pcm: pcm.slice(at, at + STEP),
    offsetSec: at / R,
    partials: true,
  });
  const partialsOf = (events: WorkerEvent[]) =>
    events.flatMap((e) => (e.type === 'partial' ? [{ start: e.start, text: e.text }] : []));
  /** Each tenth of a second is dealt with before the next one comes, as when someone speaks. */
  async function spoken(pcm: Int16Array, send: (...m: WorkerRequest[]) => void, flag = true) {
    for (let at = 0; at < pcm.length; at += STEP) {
      send(flag ? live(pcm, at) : audioMessage('d', 'me', pcm.slice(at, at + STEP), at));
      await drained();
    }
  }

  test('while a phrase is open its text so far comes every now and then, then the phrase itself', async () => {
    const { events, send } = engineWith();
    const pcm = audio(seeded(21), [speech(3), silence(1.5)]);
    send(LOAD);
    await spoken(pcm, send);
    const partials = partialsOf(events);
    // 3 s of speech, the first after PARTIAL.least and then one each PARTIAL.step of new audio.
    expect(partials.length).toBeGreaterThanOrEqual(5);
    expect(partials.length).toBeLessThanOrEqual(8);
    const phrase = phrasesOf(events)[0];
    expect(phrasesOf(events)).toHaveLength(1);
    expect(new Set(partials.map((p) => p.start))).toEqual(new Set([phrase?.start]));
    // Each one is of more audio than the one before (the fake text says how many samples it heard).
    const lengths = partials.map((p) => Number(p.text.split(' n')[1]));
    expect(lengths[0]).toBeGreaterThanOrEqual(PARTIAL.least);
    lengths.forEach((n, i) => {
      if (i > 0) expect(n - (lengths[i - 1] ?? 0)).toBeGreaterThanOrEqual(PARTIAL.step);
    });
    // None after its phrase: the phrase is the last word on it.
    const order = kinds(events).filter((k) => k === 'partial' || k === 'phrase');
    expect(order.lastIndexOf('partial')).toBeLessThan(order.indexOf('phrase'));
  });

  test('the phrases are the same with and without them', async () => {
    const pcm = audio(seeded(22), [speech(2), silence(1), speech(1.5), silence(1)]);
    const withThem = engineWith();
    withThem.send(LOAD);
    await spoken(pcm, withThem.send);
    withThem.send({ type: 'flush', sessionId: 'd' });
    await drained();
    const without = engineWith();
    without.send(LOAD);
    await spoken(pcm, without.send, false);
    without.send({ type: 'flush', sessionId: 'd' });
    await drained();
    expect(partialsOf(without.events)).toEqual([]);
    expect(partialsOf(withThem.events).length).toBeGreaterThan(3);
    expect(phrasesOf(withThem.events)).toEqual(phrasesOf(without.events));
    expect(phrasesOf(withThem.events)).toHaveLength(2);
    expect(kinds(withThem.events).at(-1)).toBe('done');
  });

  test('never while something waits: audio that came all at once gets its phrases first', async () => {
    const { model, waiting } = held();
    const { events, send } = engineWith({ load: async () => model });
    const pcm = audio(seeded(23), [speech(2), silence(1), speech(2)]);
    send(LOAD);
    for (let at = 0; at < pcm.length; at += STEP) send(live(pcm, at));
    send({ type: 'flush', sessionId: 'd' });
    for (let i = 0; i < 10; i++) {
      await drained();
      waiting.shift()?.(`texto ${i}`);
    }
    await drained();
    expect(partialsOf(events)).toEqual([]);
    expect(phrasesOf(events).map((p) => p.text)).toEqual(['texto 0', 'texto 1']);
  });

  test('a slow model is asked less often: not before twice the time the last one took has been spoken', async () => {
    let clock = 0;
    const model = fakeModel((samples) => {
      clock += 600; // each decode takes 0.6 s
      return heard(samples);
    });
    const { events, send } = engineWith({ load: async () => model, now: () => clock });
    const pcm = audio(seeded(24), [speech(5)]);
    send(LOAD);
    await spoken(pcm, send);
    const lengths = partialsOf(events).map((p) => Number(p.text.split(' n')[1]));
    expect(lengths.length).toBeGreaterThanOrEqual(3);
    lengths.forEach((n, i) => {
      if (i > 0) expect(n - (lengths[i - 1] ?? 0)).toBeGreaterThanOrEqual(1.2 * R);
    });
  });

  test('a session given up while its partial is being made says nothing of it', async () => {
    const { model, waiting } = held();
    const { events, send } = engineWith({ load: async () => model });
    const pcm = audio(seeded(25), [speech(1.5)]);
    send(LOAD);
    for (let at = 0; at < pcm.length; at += STEP) {
      send(live(pcm, at));
      await drained();
      if (waiting.length > 0) break;
    }
    expect(waiting).toHaveLength(1);
    send({ type: 'drop', sessionId: 'd' });
    waiting[0]?.('nunca dito');
    await drained();
    expect(partialsOf(events)).toEqual([]);
    expect(kinds(events)).toContain('dropped');
  });

  test('a partial that fails ends nothing: the phrase still comes', async () => {
    let calls = 0;
    const model = fakeModel((samples) => {
      if (++calls === 1) throw new Error('decode');
      return heard(samples);
    });
    const { events, send } = engineWith({ load: async () => model });
    const pcm = audio(seeded(26), [speech(1), silence(1.5)]);
    send(LOAD);
    await spoken(pcm, send);
    expect(kinds(events).filter((k) => k.startsWith('error'))).toEqual([]);
    expect(phrasesOf(events)).toHaveLength(1);
  });

  test('an end that comes while a partial is being made waits for it, then makes the phrase and is done', async () => {
    const { model, waiting } = held();
    const { events, send } = engineWith({ load: async () => model });
    const pcm = audio(seeded(27), [speech(1.5)]);
    send(LOAD);
    for (let at = 0; at < pcm.length; at += STEP) {
      send(live(pcm, at));
      await drained();
      if (waiting.length > 0) break;
    }
    expect(waiting).toHaveLength(1);
    send({ type: 'flush', sessionId: 'd' });
    waiting.shift()?.('parcial');
    await drained();
    waiting.shift()?.('a frase toda');
    await drained();
    // The end was already asked for when the partial was ready: it says nothing, the phrase does.
    expect(partialsOf(events)).toEqual([]);
    expect(phrasesOf(events).map((p) => p.text)).toEqual(['a frase toda']);
    expect(kinds(events).at(-1)).toBe('done');
  });

  test('a phrase cut at its longest gives way to the next one, whose partials start anew', async () => {
    const { events, send } = engineWith();
    const pcm = audio(seeded(28), [speech(LIMITS.phraseSec + 3)]);
    send(LOAD);
    await spoken(pcm, send);
    const phrase = phrasesOf(events)[0];
    expect(phrasesOf(events)).toHaveLength(1);
    const after = partialsOf(events).filter((p) => p.start >= (phrase?.end ?? 0));
    expect(after.length).toBeGreaterThanOrEqual(2);
    expect(Number(after[0]?.text.split(' n')[1])).toBeLessThan(2 * R);
  });
});

// With the phrases, this is what says for how long nobody has spoken: a phrase that is still being spoken has
// not come out yet, and what came since the last one must not be taken for silence.
test('progress says that someone is speaking while a phrase is open at that place, and says nothing of it otherwise', async () => {
  const { events, send } = engineWith();
  const pcm = audio(seeded(21), [silence(2), speech(3), silence(3)]);
  send(LOAD);
  for (let at = 0; at < pcm.length; at += R) send(audioMessage('s', 'me', pcm.slice(at, at + R), at));
  await drained();
  const progress = events.flatMap((e) => (e.type === 'progress' ? [e] : []));
  expect(progress.map((e) => e.samples)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => n * R));
  expect(progress.map((e) => e.speaking === true)).toEqual([
    false,
    false,
    true,
    true,
    true,
    false,
    false,
    false,
  ]);
  // Left out, not false: the message is as it was for who does not ask.
  expect(progress.filter((e) => 'speaking' in e)).toHaveLength(3);
});

describe('voice prints of the pieces of a phrase', () => {
  /** A print that says how many samples the piece had, so a test sees which piece it was made of. */
  const sized = async (samples: Float32Array) => [samples.length / R, 1];
  const asked = (pcm: Int16Array, from = 0) => ({
    ...audioMessage('s', 'others', pcm, from),
    prints: true as const,
  });
  const printsOf = (events: WorkerEvent[]) => events.flatMap((e) => (e.type === 'phrase' ? [e.prints] : []));
  const loud = (sec: number) => new Int16Array(Math.round(sec * R)).fill(9000);

  test('a phrase of audio that asked for them carries a print of each piece, by where the piece is in it', async () => {
    const { events, send } = engineWith({ print: sized });
    send(LOAD, asked(loud(9)), { type: 'flush', sessionId: 's' });
    await drained();
    expect(printsOf(events)).toEqual([
      [
        { from: 0, to: 3, print: [3, 1] },
        { from: 3, to: 6, print: [3, 1] },
        { from: 6, to: 9, print: [3, 1] },
      ],
    ]);
    // The phrase itself is what the journal keeps: nothing of a voice is in it.
    expect(phrasesOf(events)[0]).not.toHaveProperty('prints');
  });

  test('audio that did not ask has none, and neither has a process that cannot make them', async () => {
    const plain = engineWith({ print: sized });
    plain.send(LOAD, audioMessage('s', 'others', loud(4), 0), { type: 'flush', sessionId: 's' });
    await drained();
    expect(printsOf(plain.events)).toEqual([undefined]);
    const without = engineWith();
    without.send(LOAD, asked(loud(4)), { type: 'flush', sessionId: 's' });
    await drained();
    expect(printsOf(without.events)).toEqual([undefined]);
    expect(kinds(without.events)).toEqual(['ready', 'progress', 'phrase', 'done']);
  });

  test('the ask is remembered for the channel, so a phrase that a cut or the end closes has its prints too', async () => {
    const { events, send } = engineWith({ print: sized });
    send(LOAD, asked(loud(4)), { type: 'cut', sessionId: 's', channel: 'others' });
    send(asked(loud(5), 4 * R), { type: 'flush', sessionId: 's' });
    await drained();
    expect(printsOf(events).map((p) => p?.length)).toEqual([1, 2]);
    // And it is the channel's own: the microphone of the same session was not asked for.
    const both = engineWith({ print: sized });
    both.send(LOAD, asked(loud(4)), audioMessage('s', 'me', loud(4), 0), { type: 'flush', sessionId: 's' });
    await drained();
    expect(
      both.events.flatMap((e) => (e.type === 'phrase' ? [[e.phrase.channel, e.prints?.length]] : [])),
    ).toEqual([
      ['me', undefined],
      ['others', 1],
    ]);
  });

  test('audio that stops asking stops the prints from the next phrase on', async () => {
    const { events, send } = engineWith({ print: sized });
    send(LOAD, asked(loud(4)), { type: 'cut', sessionId: 's', channel: 'others' });
    send(audioMessage('s', 'others', loud(4), 4 * R), { type: 'flush', sessionId: 's' });
    await drained();
    expect(printsOf(events).map((p) => p?.length)).toEqual([1, undefined]);
  });

  test.each([
    ['throws', async () => Promise.reject(new Error('no'))],
    ['gives nothing', async () => undefined],
    ['gives a number that is none', async () => [1, Number.NaN]],
    ['gives no numbers', async () => []],
    ['gives something that is no list', async () => 'print' as unknown as number[]],
    ['gives more numbers than a print may have', async () => new Array(LIMITS.printSize + 1).fill(0.5)],
    // A list with places that hold nothing: a message with it would not be one the app takes.
    ['gives a list with holes', async () => new Array<number>(8)],
  ])('a print that %s is left out, and the phrase comes all the same', async (_name, print) => {
    const { events, send } = engineWith({ print });
    send(LOAD, asked(loud(4)), { type: 'flush', sessionId: 's' });
    await drained();
    expect(kinds(events)).toEqual(['ready', 'progress', 'phrase', 'done']);
    expect(printsOf(events)).toEqual([undefined]);
  });

  test('one piece without a print does not take the others away', async () => {
    let n = 0;
    const { events, send } = engineWith({ print: async (s) => (n++ === 1 ? undefined : [s.length / R, 1]) });
    send(LOAD, asked(loud(9)), { type: 'flush', sessionId: 's' });
    await drained();
    expect(printsOf(events)[0]).toEqual([
      { from: 0, to: 3, print: [3, 1] },
      { from: 6, to: 9, print: [3, 1] },
    ]);
  });

  test('every phrase the engine sends with prints is one the app takes', async () => {
    const { events, send } = engineWith({ print: sized });
    send(LOAD, asked(loud(9.37)), { type: 'flush', sessionId: 's' });
    await drained();
    for (const e of events) expect(parseEvent(structuredClone(e))).toEqual(e);
  });
});

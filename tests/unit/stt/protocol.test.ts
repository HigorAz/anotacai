import { describe, expect, test } from 'vitest';
import { PIECES } from '../../../src/core/stt/pieces.ts';
import {
  LIMITS,
  parseEvent,
  parsePhrase,
  parseRequest,
  RATE,
  sessionOf,
  toSamples,
  validWords,
} from '../../../src/core/stt/protocol.ts';
import { engineWith, seeded } from './speech.ts';

const root = process.platform === 'win32' ? 'C:\\r\\' : '/r/';
const pcm = (n = 10) => new Int16Array(n).fill(1);
const audio = (over: object = {}) => ({
  type: 'audio',
  sessionId: 's1',
  channel: 'me',
  pcm: pcm(),
  offsetSec: 0,
  ...over,
});
const phraseEvent = (over: object = {}) => ({
  type: 'phrase',
  sessionId: 's1',
  phrase: { channel: 'me', start: 1, end: 2, text: 'Olá.', ...over },
});

describe('requests', () => {
  test.each([
    { type: 'load', model: 'parakeet-v3' },
    { type: 'load', model: 'whisper-turbo' },
    audio(),
    audio({ pcm: pcm(LIMITS.audioSamples), offsetSec: LIMITS.hours * 3600 }),
    { type: 'flush', sessionId: '20261124-150000-a1' },
    { type: 'transcribe-file', sessionId: 's', channel: 'others', wavPath: `${root}a b.wav` },
    { type: 'diarize', sessionId: 's', wavPath: `${root}a.wav` },
    { type: 'unload' },
    { type: 'cut', sessionId: 's', channel: 'me' },
    { type: 'drop', sessionId: 's' },
  ])('%j is accepted as it is', (message) => {
    expect(parseRequest(message)).toEqual(message);
  });

  test.each([
    ['nothing', undefined],
    ['null', null],
    ['text', 'load'],
    ['a list', []],
    ['no type', {}],
    ['another type', { type: 'exit' }],
    ['another model', { type: 'load', model: '../x' }],
    ['no model', { type: 'load' }],
    ['more than a request', { type: 'unload', extra: 1 }],
    ['a session with a separator', { type: 'flush', sessionId: '../a' }],
    ['a session with a dot', { type: 'flush', sessionId: 'a.b' }],
    ['an empty session', { type: 'flush', sessionId: '' }],
    ['a session that ends in a line feed', { type: 'flush', sessionId: 'a\n' }],
    ['a long session', { type: 'flush', sessionId: 'a'.repeat(101) }],
    ['a session that starts with a dash', { type: 'flush', sessionId: '-a' }],
    ['another channel', audio({ channel: 'both' })],
    ['no samples', audio({ pcm: pcm(0) })],
    ['too many samples', audio({ pcm: pcm(LIMITS.audioSamples + 1) })],
    ['a list for samples', audio({ pcm: [1, 2, 3] })],
    ['other samples', audio({ pcm: new Float32Array(4) })],
    ['unsigned samples', audio({ pcm: new Uint16Array(4) })],
    ['an object that says it is samples', audio({ pcm: { [Symbol.toStringTag]: 'Int16Array', length: 4 } })],
    ['an offset below zero', audio({ offsetSec: -1 })],
    ['an offset that is no number', audio({ offsetSec: Number.NaN })],
    ['an offset as text', audio({ offsetSec: '0' })],
    ['an endless offset', audio({ offsetSec: Number.POSITIVE_INFINITY })],
    ['an offset after a day', audio({ offsetSec: LIMITS.hours * 3600 + 1 })],
    ['an offset between two samples', audio({ offsetSec: 1.00001 })],
    ['a relative path', { type: 'diarize', sessionId: 's', wavPath: 'a.wav' }],
    ['a path with a null', { type: 'diarize', sessionId: 's', wavPath: `${root}a\0.wav` }],
    ['a network path', { type: 'diarize', sessionId: 's', wavPath: '\\\\server\\a.wav' }],
    [
      'a network path with slashes',
      { type: 'transcribe-file', sessionId: 's', channel: 'me', wavPath: '//server/a.wav' },
    ],
    ['a long path', { type: 'diarize', sessionId: 's', wavPath: root + 'a'.repeat(LIMITS.path) }],
  ])('%s is refused', (_name, message) => {
    expect(parseRequest(message)).toBeUndefined();
  });

  test('what throws when it is read is refused', () => {
    const trap = new Proxy(
      {},
      {
        get: () => {
          throw new Error('no');
        },
      },
    );
    const getter = Object.defineProperty({}, 'type', {
      enumerable: true,
      get: () => {
        throw new Error('no');
      },
    });
    for (const message of [trap, getter]) {
      expect(parseRequest(message)).toBeUndefined();
      expect(parseEvent(message)).toBeUndefined();
      expect(sessionOf(message)).toBeUndefined();
    }
  });

  test('samples that were transferred away are refused', () => {
    const samples = pcm();
    structuredClone(samples, { transfer: [samples.buffer] });
    expect(parseRequest(audio({ pcm: samples }))).toBeUndefined();
  });

  test('samples from another realm are samples', async () => {
    const { runInNewContext } = await import('node:vm');
    const foreign = runInNewContext('new Int16Array([1, 2, 3])');
    expect(foreign instanceof Int16Array).toBe(false);
    expect(parseRequest(audio({ pcm: foreign }))).toBeDefined();
  });
});

describe('events', () => {
  test.each([
    { type: 'ready' },
    phraseEvent(),
    phraseEvent({ lang: 'pt' }),
    phraseEvent({ text: 'Olá a todos.', words: [0, 0.32, 0.64] }),
    phraseEvent({ text: 'Olá.', words: [1] }),
    { ...phraseEvent({ channel: 'others' }), prints: [{ from: 0, to: 1, print: [0.5, -0.25] }] },
    { ...phraseEvent({ channel: 'others' }), prints: [] },
    { type: 'diarization', sessionId: 's', turns: [{ start: 0, end: 1.25, speaker: 'S1' }] },
    { type: 'done', sessionId: 's' },
    { type: 'error', message: 'load-failed' },
    { type: 'error', sessionId: 's', message: 'busy' },
    { type: 'progress', sessionId: 's', channel: 'others', samples: 5 },
    { type: 'progress', sessionId: 's', channel: 'me', samples: 5, speaking: true },
    { type: 'dropped', sessionId: 's' },
  ])('%j is accepted as it is', (message) => {
    expect(parseEvent(message)).toEqual(message);
  });

  test.each([
    ['another type', { type: 'spawn' }],
    ['no text', phraseEvent({ text: '' })],
    ['much text', phraseEvent({ text: 'a'.repeat(LIMITS.text + 1) })],
    ['an end before the start', phraseEvent({ end: 0.5 })],
    ['an end at the start', phraseEvent({ end: 1 })],
    ['a phrase over the cap', phraseEvent({ end: 1 + LIMITS.phraseSec + 1 / RATE })],
    ['a start between two samples', phraseEvent({ start: 1.00001 })],
    ['an echo mark', phraseEvent({ echo: true })],
    ['a speaker', phraseEvent({ speaker: 'Ana Souza' })],
    ['another language', phraseEvent({ lang: 'xx' })],
    [
      'a print inside the phrase, where the journal would keep it',
      phraseEvent({ prints: [{ from: 0, to: 1, print: [1] }] }),
    ],
    [
      'a print with no numbers',
      { ...phraseEvent({ channel: 'others' }), prints: [{ from: 0, to: 1, print: [] }] },
    ],
    [
      'a print with a number that is none',
      { ...phraseEvent({ channel: 'others' }), prints: [{ from: 0, to: 1, print: [Number.NaN] }] },
    ],
    [
      'a print with a number without end',
      { ...phraseEvent({ channel: 'others' }), prints: [{ from: 0, to: 1, print: [1 / 0] }] },
    ],
    [
      'a print longer than a print may be',
      {
        ...phraseEvent({ channel: 'others' }),
        prints: [{ from: 0, to: 1, print: new Array(LIMITS.printSize + 1).fill(0.1) }],
      },
    ],
    [
      'more prints than a phrase has pieces',
      {
        ...phraseEvent({ channel: 'others' }),
        prints: new Array(PIECES.most + 1).fill({ from: 0, to: 1, print: [1] }),
      },
    ],
    [
      'a piece that ends after its phrase does',
      { ...phraseEvent({ channel: 'others' }), prints: [{ from: 0, to: 1.5, print: [1] }] },
    ],
    [
      'prints of a phrase of the microphone',
      { ...phraseEvent({ channel: 'me' }), prints: [{ from: 0, to: 1, print: [1] }] },
    ],
    [
      'a piece that ends before it begins',
      { ...phraseEvent({ channel: 'others' }), prints: [{ from: 1, to: 0.5, print: [1] }] },
    ],
    [
      'a piece past the longest phrase',
      { ...phraseEvent({ channel: 'others' }), prints: [{ from: 0, to: LIMITS.phraseSec + 1, print: [1] }] },
    ],
    [
      'a piece with something else in it',
      { ...phraseEvent({ channel: 'others' }), prints: [{ from: 0, to: 1, print: [1], text: 'x' }] },
    ],
    ['fewer word times than words', phraseEvent({ text: 'Olá a todos.', words: [0, 0.32] })],
    ['more word times than words', phraseEvent({ text: 'Olá.', words: [0, 0.32] })],
    ['no word times at all', phraseEvent({ text: 'Olá.', words: [] })],
    ['a word before the one before it', phraseEvent({ text: 'Olá a todos.', words: [0, 0.64, 0.32] })],
    ['a word before the start of the phrase', phraseEvent({ text: 'Olá.', words: [-0.1] })],
    ['a word after the end of the phrase', phraseEvent({ text: 'Olá.', words: [1.001] })],
    ['a word time that is no number', phraseEvent({ text: 'Olá.', words: ['0'] })],
    [
      'a turn that ends before it starts',
      { type: 'diarization', sessionId: 's', turns: [{ start: 2, end: 1, speaker: 'S1' }] },
    ],
    ['a long message', { type: 'error', message: 'x'.repeat(LIMITS.message + 1) }],
    ['a place that is no whole number', { type: 'progress', sessionId: 's', channel: 'me', samples: 1.5 }],
    ['a place below zero', { type: 'progress', sessionId: 's', channel: 'me', samples: -1 }],
    // Speaking is said or left out: a false, or a word, is no message of the process.
    [
      'speaking said as false',
      { type: 'progress', sessionId: 's', channel: 'me', samples: 5, speaking: false },
    ],
    [
      'speaking said as a word',
      { type: 'progress', sessionId: 's', channel: 'me', samples: 5, speaking: 'yes' },
    ],
  ])('%s is refused', (_name, message) => {
    expect(parseEvent(message)).toBeUndefined();
  });

  test.each([
    ['one frame long', 0, 512 / RATE, 'x'.repeat(LIMITS.text), true],
    ['shorter than one frame', 0, 511 / RATE, 'a', false],
    ['one sample long', 1, 1 + 1 / RATE, 'a', false],
    ['with 200 characters in a moment', 0, 1, 'x'.repeat(200), true],
    ['with 201 characters in a second', 0, 1, 'x'.repeat(201), false],
    ['with 50 characters a second', 0, 20, 'x'.repeat(1000), true],
    ['with more than 50 characters a second', 0, 20, 'x'.repeat(1001), false],
  ])('a phrase %s is %s', (_name, start, end, text, ok) => {
    expect(parsePhrase({ channel: 'me', start, end, text }) !== undefined).toBe(ok);
  });

  test('the line of a phrase keeps the start of each of its words', () => {
    const line = {
      channel: 'others',
      start: 1,
      end: 3,
      text: 'Good morning, all.',
      words: [0.08, 0.4, 1.12],
    };
    expect(parsePhrase(line)).toEqual(line);
  });

  test.each([
    ['one for each word, none falling, none past the end', 'a b c', [0, 0.5, 0.5], 1, true],
    ['the last one at the very end', 'a b', [0, 1], 1, true],
    ['one missing', 'a b c', [0, 0.5], 1, false],
    ['one too many', 'a b', [0, 0.5, 0.6], 1, false],
    ['one falling', 'a b c', [0, 0.5, 0.4], 1, false],
    ['one past the end', 'a b', [0, 1.01], 1, false],
    ['one below zero', 'a b', [-0.01, 0.5], 1, false],
    ['one that is no number', 'a b', [0, Number.NaN], 1, false],
  ])('word times with %s: %j for %j', (_name, text, words, seconds, ok) => {
    expect(validWords(text, words, seconds)).toBe(ok);
  });

  test('a phrase of exactly the cap is a phrase', () => {
    expect(parsePhrase({ channel: 'me', start: 1, end: 1 + LIMITS.phraseSec, text: 'a' })).toBeDefined();
  });
});

test('every sample of a day has a time of its own that survives JSON', () => {
  const random = seeded(1);
  for (let i = 0; i < 20_000; i++) {
    const n = Math.floor(random() * LIMITS.hours * 3600 * RATE);
    expect(toSamples(JSON.parse(JSON.stringify(n / RATE)))).toBe(n);
    expect(parseRequest(audio({ offsetSec: n / RATE }))).toBeDefined();
  }
});

// Anything but a whole request is answered by an error, and the process goes on.
test('10,000 hostile messages change nothing and break nothing', async () => {
  const random = seeded(20261125);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  const odd = [
    undefined,
    null,
    0,
    -1,
    1e308,
    Number.NaN,
    '',
    'a',
    '../x',
    '\0',
    [],
    {},
    [[]],
    true,
    new Date(0),
    10n,
    new Int16Array(0),
    new Int16Array(1),
    new Float32Array(2),
    new ArrayBuffer(8),
    () => {},
    Symbol('s'),
    's1',
    'me',
    0.5,
  ];
  const types = [
    'load',
    'audio',
    'flush',
    'transcribe-file',
    'diarize',
    'unload',
    'cut',
    'drop',
    'ready',
    '__proto__',
  ];
  const keys = [
    'type',
    'model',
    'sessionId',
    'channel',
    'pcm',
    'offsetSec',
    'wavPath',
    '__proto__',
    'constructor',
    'x',
  ];
  const { engine, events } = engineWith();
  let accepted = 0;
  for (let i = 0; i < 10_000; i++) {
    const message: Record<string, unknown> = { type: pick(types) };
    for (let k = Math.floor(random() * 6); k > 0; k--) message[pick(keys)] = pick(odd);
    const whole = random() < 0.1 ? pick(odd) : message;
    const before = events.length;
    const known = parseRequest(whole) !== undefined;
    if (known) accepted++;
    expect(() => engine.handle(whole)).not.toThrow();
    if (!known) expect(events.slice(before)).toMatchObject([{ type: 'error', message: 'malformed' }]);
    await Promise.resolve();
  }
  expect(accepted).toBeGreaterThan(0);
  expect(accepted).toBeLessThan(2000);
  for (const e of events) expect(parseEvent(e)).toEqual(e); // what goes out is always a whole event
});

describe('what an open phrase says so far (a dictation only)', () => {
  test('audio may ask for it, with true and nothing else', () => {
    expect(parseRequest(audio({ partials: true }))).toEqual(audio({ partials: true }));
    expect(parseRequest(audio({ partials: false }))).toBeUndefined();
    expect(parseRequest(audio({ partials: 'yes' }))).toBeUndefined();
  });

  test('a partial is a session, a channel, where its phrase began and its text', () => {
    const partial = { type: 'partial', sessionId: 's1', channel: 'me', start: 1.5, text: 'Bom dia pess' };
    expect(parseEvent(partial)).toEqual(partial);
  });

  test.each([
    ['no text', { text: '' }],
    ['text that is not text', { text: 7 }],
    ['more text than a phrase may have', { text: 'a'.repeat(LIMITS.phraseSec * LIMITS.textPerSec + 1) }],
    ['a start off the sample grid', { start: 0.00001 }],
    ['a start below zero', { start: -1 }],
    ['another channel', { channel: 'them' }],
    ['no session', { sessionId: undefined }],
    ['something more', { end: 2 }],
  ])('a partial with %s is dropped', (_what, over) => {
    const partial = { type: 'partial', sessionId: 's1', channel: 'me', start: 1.5, text: 'Bom dia', ...over };
    expect(parseEvent(partial)).toBeUndefined();
  });
});

describe('voice prints of the pieces of a phrase', () => {
  const audio = { type: 'audio', sessionId: 's', channel: 'others', pcm: new Int16Array(16), offsetSec: 0 };
  test('audio may ask for them, and only with a plain yes', () => {
    expect(parseRequest({ ...audio, prints: true })).toEqual({ ...audio, prints: true });
    expect(parseRequest({ ...audio, prints: false })).toBeUndefined();
    expect(parseRequest({ ...audio, prints: 'yes' })).toBeUndefined();
  });
});

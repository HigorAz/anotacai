import { describe, expect, test } from 'vitest';
import { LIMITS, parseEvent } from '../../../src/core/stt/protocol.ts';
import { printAudio } from '../../../src/core/stt/voices.ts';
import { World } from './serviceWorld.ts';
import { drained, engineWith } from './speech.ts';

// The voice prints of a diarization: one per label, from the embedding model, for voice memory. They only go
// from the transcription process to the app, beside the turns, and only for the diarize that was asked for.

const FILE = '/sessions/s/others.wav';
const turns = [
  { start: 0, end: 2, speaker: 'S1' },
  { start: 2, end: 3, speaker: 'S2' },
];
const prints = [
  { speaker: 'S1', print: [0.5, 0.25] },
  { speaker: 'S2', print: [0.1, 0.9] },
];

describe('the process', () => {
  test('sends the prints of the voices right before their turns', async () => {
    const seen: unknown[][] = [];
    const { events, send } = engineWith({
      diarize: async () => turns,
      voices: async (path, given) => {
        seen.push([path, given]);
        return prints;
      },
    });
    send({ type: 'diarize', sessionId: 's', wavPath: FILE, voices: true });
    await drained();
    expect(events).toEqual([
      { type: 'voices', sessionId: 's', voices: prints },
      { type: 'diarization', sessionId: 's', turns },
    ]);
    expect(seen).toEqual([[FILE, turns]]);
  });

  test('turns without prints when the prints fail', async () => {
    const { events, send } = engineWith({
      diarize: async () => turns,
      voices: () => Promise.reject(new Error('x')),
    });
    send({ type: 'diarize', sessionId: 's', wavPath: FILE, voices: true });
    await drained();
    expect(events).toEqual([{ type: 'diarization', sessionId: 's', turns }]);
  });

  test('no prints for no turns', async () => {
    let asked = 0;
    const { events, send } = engineWith({
      diarize: async () => [],
      voices: async () => {
        asked++;
        return prints;
      },
    });
    send({ type: 'diarize', sessionId: 's', wavPath: FILE });
    await drained();
    expect(asked).toBe(0);
    expect(events).toEqual([{ type: 'diarization', sessionId: 's', turns: [] }]);
  });
});

test('no prints are made unless they are asked for', async () => {
  let asked = 0;
  const { events, send } = engineWith({
    diarize: async () => turns,
    voices: async () => {
      asked++;
      return prints;
    },
  });
  send({ type: 'diarize', sessionId: 's', wavPath: FILE });
  await drained();
  expect(asked).toBe(0);
  expect(events).toEqual([{ type: 'diarization', sessionId: 's', turns }]);
});

test('a diarization of more voices than a message takes is refused', () => {
  const many = Array.from({ length: LIMITS.voices + 1 }, (_, i) => ({
    start: i,
    end: i + 0.5,
    speaker: `S${i + 1}`,
  }));
  expect(parseEvent({ type: 'diarization', sessionId: 's', turns: many })).toBeUndefined();
  expect(parseEvent({ type: 'diarization', sessionId: 's', turns: many.slice(1) })).toBeDefined();
});

describe('the message', () => {
  const voices = (v: unknown) => parseEvent({ type: 'voices', sessionId: 's', voices: v });
  test('takes prints of finite numbers, of a bounded size', () => {
    expect(voices(prints)).toEqual({ type: 'voices', sessionId: 's', voices: prints });
    expect(voices([{ speaker: 'S1', print: [Number.NaN] }])).toBeUndefined();
    expect(voices([{ speaker: 'S1', print: [] }])).toBeUndefined();
    expect(voices([{ speaker: 'S1', print: new Array(LIMITS.printSize + 1).fill(0) }])).toBeUndefined();
    expect(voices([{ speaker: '', print: [1] }])).toBeUndefined();
    const many = Array.from({ length: LIMITS.voices + 1 }, (_, i) => ({ speaker: `S${i}`, print: [1] }));
    expect(voices(many)).toBeUndefined();
    expect(voices([{ speaker: 'S1', print: [1], name: 'x' }])).toBeUndefined();
  });
});

describe('the service', () => {
  const place = (id: string) => ({ sessionId: id, dir: `/sessions/${id}` });

  test('tells the prints with the turns of the same diarization', async () => {
    const w = new World();
    w.beforeRequest = (p, m) => {
      if (m.type === 'diarize') p.emit({ type: 'voices', sessionId: m.sessionId, voices: prints });
      return true;
    };
    w.service.load('parakeet-v3');
    w.service.diarize(place('s'), '/a.wav', 1, true);
    await w.run(10_000);
    expect(w.ofType('diarization')).toEqual([
      { type: 'diarization', sessionId: 's', turns: [{ start: 0, end: 1, speaker: 'S1' }], voices: prints },
    ]);
    expect(w.processes.flatMap((p) => p.got).filter((m) => m.type === 'diarize')).toEqual([
      { type: 'diarize', sessionId: 's', wavPath: '/a.wav', voices: true },
    ]);
  });

  test('prints nobody asked for are not taken for a later diarization', async () => {
    const w = new World();
    w.service.load('parakeet-v3');
    await w.run(1000);
    w.last.emit({ type: 'voices', sessionId: 's', voices: prints });
    await w.run(100);
    w.service.diarize(place('s'), '/a.wav', 1);
    await w.run(10_000);
    expect(w.ofType('diarization')).toEqual([
      { type: 'diarization', sessionId: 's', turns: [{ start: 0, end: 1, speaker: 'S1' }] },
    ]);
  });

  test('prints of a process that died are not told with the turns of the next one', async () => {
    const w = new World();
    let first = true;
    w.beforeRequest = (p, m) => {
      if (m.type !== 'diarize' || !first) return true;
      first = false;
      p.emit({ type: 'voices', sessionId: m.sessionId, voices: prints });
      w.at(w.now + 50, () => p.die()); // once the prints are in
      return false;
    };
    w.service.load('parakeet-v3');
    w.service.diarize(place('s'), '/a.wav', 1);
    await w.run(10_000);
    expect(w.processes.length).toBeGreaterThan(1);
    expect(w.ofType('diarization')).toEqual([
      { type: 'diarization', sessionId: 's', turns: [{ start: 0, end: 1, speaker: 'S1' }] },
    ]);
  });
});

describe('the audio of a print', () => {
  const R = 16_000;
  // Each sample says the second it is in, so what was taken can be read back.
  const samples = Float32Array.from({ length: 200 * R }, (_, i) => Math.floor(i / R));
  const seconds = (a: Float32Array | undefined) => [...new Set(a ?? [])];

  test('is the voice own turns, the longest first, and nobody else', () => {
    const out = printAudio(
      samples,
      [
        { start: 0, end: 2, speaker: 'S1' },
        { start: 2, end: 5, speaker: 'S2' },
        { start: 10, end: 13, speaker: 'S1' },
      ],
      'S1',
    );
    expect(out?.length).toBe(5 * R);
    expect(seconds(out)).toEqual([10, 11, 12, 0, 1]);
  });

  test('stops at a minute and needs a second', () => {
    expect(printAudio(samples, [{ start: 0, end: 150, speaker: 'S1' }], 'S1')?.length).toBe(60 * R);
    expect(printAudio(samples, [{ start: 0, end: 0.9, speaker: 'S1' }], 'S1')).toBeUndefined();
    expect(printAudio(samples, [{ start: 199.5, end: 260, speaker: 'S1' }], 'S1')).toBeUndefined();
  });
});

import { describe, expect, test } from 'vitest';
import {
  LIVE,
  LiveVoices,
  type Piece,
  parseLiveNames,
  parseLiveTurns,
  sameShare,
  shownTurns,
  voiceLabels,
} from '../../../../src/core/transcript/liveVoices.ts';

// Voice prints of made-up voices: each voice has its own direction, and a print of it leans a little to one side.
const DIM = 8;
const voice = (which: number, lean = 0, towards = (which + 1) % DIM): number[] => {
  const print = new Array<number>(DIM).fill(0);
  print[which] = 1;
  print[towards] = lean;
  return print;
};
const piece = (start: number, end: number, print: number[]): Piece => ({ start, end, print });
const A = 0;
const B = 1;
const C = 2;

describe('grouping the prints as they come', () => {
  test('pieces of one voice are one voice, and another voice opens a second', () => {
    const live = new LiveVoices();
    expect(live.add([piece(0, 3, voice(A)), piece(3, 6, voice(A, 0.3))])).toEqual([
      { start: 0, end: 3, voice: 1 },
      { start: 3, end: 6, voice: 1 },
    ]);
    expect(live.add([piece(6, 9, voice(B)), piece(9, 12, voice(A, 0.2))])).toEqual([
      { start: 6, end: 9, voice: 2 },
      { start: 9, end: 12, voice: 1 },
    ]);
    expect(live.count).toBe(2);
  });

  test('how alike two prints must be is the measured value, and a piece that long may open a voice', () => {
    expect(LIVE.same).toBe(0.4);
    expect(LIVE.newVoiceSec).toBe(2);
    const live = new LiveVoices();
    live.add([piece(0, 3, voice(A))]);
    // Just alike enough (0.45) and just not (0.35), by the angle between the prints.
    const at = (cos: number) => [cos, Math.sqrt(1 - cos * cos), 0, 0, 0, 0, 0, 0];
    expect(live.add([piece(3, 6, at(0.45))])[0]?.voice).toBe(1);
    const other = new LiveVoices();
    other.add([piece(0, 3, voice(A))]);
    expect(other.add([piece(3, 6, at(0.35))])[0]?.voice).toBe(2);
  });

  test('a short piece that is like no voice opens none: it goes with the voice it is most like', () => {
    const live = new LiveVoices();
    live.add([piece(0, 3, voice(A)), piece(3, 6, voice(B))]);
    // 1 s of something that is a little like A, right after B spoke: A, not the voice just heard.
    expect(live.add([piece(6, 7, voice(C, 0.2, A))])).toEqual([{ start: 6, end: 7, voice: 1 }]);
    expect(live.add([piece(7, 8, voice(C, 0.2, B))])).toEqual([{ start: 7, end: 8, voice: 2 }]);
    expect(live.count).toBe(2);
  });

  test('a short piece that is like a voice is that voice', () => {
    const live = new LiveVoices();
    live.add([piece(0, 3, voice(A)), piece(3, 6, voice(B))]);
    expect(live.add([piece(6, 7, voice(A, 0.2))])).toEqual([{ start: 6, end: 7, voice: 1 }]);
  });

  test('a short piece does not move what a voice sounds like', () => {
    const live = new LiveVoices();
    live.add([piece(0, 3, voice(A))]);
    // Many short pieces that are only just A and lean hard towards B: they are taken for A, and A stays A.
    for (let i = 0; i < 50; i++) live.add([piece(3 + i, 4 + i, [0.5, 0.86, 0, 0, 0, 0, 0, 0])]);
    expect(live.add([piece(60, 63, voice(B))])[0]?.voice).toBe(2);
  });

  test('before any voice was heard, a short piece opens the first', () => {
    const live = new LiveVoices();
    expect(live.add([piece(0, 1, voice(A))])).toEqual([{ start: 0, end: 1, voice: 1 }]);
  });

  test.each([
    ['numbers that are none', [Number.NaN, 1, 0, 0, 0, 0, 0, 0]],
    ['nothing but zeros', [0, 0, 0, 0, 0, 0, 0, 0]],
    ['no numbers', []],
    ['another length than the prints before', [1, 0]],
  ])('a print of %s is passed over', (_name, print) => {
    const live = new LiveVoices();
    live.add([piece(0, 3, voice(A))]);
    expect(live.add([piece(3, 6, print)])).toEqual([]);
    expect(live.add([piece(6, 9, voice(A))])).toEqual([{ start: 6, end: 9, voice: 1 }]);
  });

  test('no more voices are opened than the most a recording may have: the rest go with the one most alike', () => {
    const live = new LiveVoices();
    const many = Array.from({ length: LIVE.most + 5 }, (_, i) => {
      const print = new Array<number>(64).fill(0);
      print[i] = 1;
      return piece(i * 3, i * 3 + 3, print);
    });
    const turns = live.add(many);
    expect(live.count).toBe(LIVE.most);
    expect(turns).toHaveLength(LIVE.most + 5);
    expect(Math.max(...turns.map((t) => t.voice))).toBe(LIVE.most);
  });
});

describe('what each voice sounds like, for voice memory to know it by', () => {
  test('each voice has the direction of its long pieces and how long it was heard in all', () => {
    const live = new LiveVoices();
    live.add([
      piece(0, 3, voice(A)),
      piece(3, 6, voice(A, 0.4)),
      piece(6, 9, voice(B)),
      piece(9, 10, voice(A, 0.2)),
    ]);
    const [a, b] = live.heardVoices();
    expect([a?.voice, a?.seconds, b?.voice, b?.seconds]).toEqual([1, 7, 2, 3]);
    // Of length one, and leaning the way its long pieces leaned: the short piece moved nothing.
    expect(Math.hypot(...(a?.print ?? []))).toBeCloseTo(1, 10);
    expect(a?.print[1]).toBeGreaterThan(0.15);
    expect(a?.print[1]).toBeLessThan(0.25);
    expect(b?.print).toEqual(voice(B));
  });

  test('what is given out is a copy: changing it changes no voice', () => {
    const live = new LiveVoices();
    live.add([piece(0, 3, voice(A))]);
    const [given] = live.heardVoices();
    given?.print.fill(9);
    expect(live.heardVoices()[0]?.print).toEqual(voice(A));
    expect(live.add([piece(3, 6, voice(A))])).toEqual([{ start: 3, end: 6, voice: 1 }]);
  });
});

describe('the voices that are shown', () => {
  const t = (start: number, end: number, v: number) => ({ start, end, voice: v });

  test('a voice is shown once it has spoken for five seconds, and numbers go by who reached that first', () => {
    expect(LIVE.shownSec).toBe(5);
    // Voice 1 speaks 3 s, voice 2 speaks 6 s, then voice 1 again: voice 2 reached five seconds first.
    const turns = [t(0, 3, 1), t(3, 9, 2), t(9, 12, 1)];
    expect(shownTurns(turns)).toEqual([
      { start: 0, end: 3, speaker: 'S2' },
      { start: 3, end: 9, speaker: 'S1' },
      { start: 9, end: 12, speaker: 'S2' },
    ]);
  });

  test('the number a voice has does not change as the recording goes on', () => {
    // Three voices that take turns of three seconds: each reaches five seconds in its second turn, the third
    // voice before the second one does.
    const turns = [t(0, 3, 1), t(3, 6, 2), t(6, 9, 3), t(9, 12, 1), t(12, 15, 3), t(15, 18, 2), t(18, 30, 1)];
    expect([...voiceLabels(turns)]).toEqual([
      [1, 'S1'],
      [3, 'S2'],
      [2, 'S3'],
    ]);
    // As the turns come, a voice that has a number keeps it: every shorter list has the start of the whole one.
    const whole = [...voiceLabels(turns)];
    const sizes: number[] = [];
    for (let n = 0; n <= turns.length; n++) {
      const so = [...voiceLabels(turns.slice(0, n))];
      expect(so).toEqual(whole.slice(0, so.length));
      sizes.push(so.length);
    }
    expect(sizes).toEqual([0, 0, 0, 0, 1, 2, 3, 3]);
    // And the turns are labelled by it.
    expect(shownTurns(turns).map((s) => s.speaker)).toEqual(['S1', 'S3', 'S2', 'S1', 'S2', 'S3', 'S1']);
  });

  test('until a voice has five seconds, what it said is shown with the voice before it, or the next', () => {
    // Voice 3 is heard for 2 s between two turns of voice 1, and voice 4 for 1 s before anyone else.
    const turns = [t(0, 1, 4), t(1, 8, 1), t(8, 10, 3), t(10, 16, 1), t(16, 24, 2)];
    expect(shownTurns(turns)).toEqual([
      { start: 0, end: 16, speaker: 'S1' },
      { start: 16, end: 24, speaker: 'S2' },
    ]);
  });

  test('with no voice at five seconds yet, nothing is shown', () => {
    expect(shownTurns([t(0, 2, 1), t(2, 4, 2)])).toEqual([]);
    expect(shownTurns([])).toEqual([]);
  });

  test('turns of one voice that follow each other with no pause are one turn, and a pause keeps them apart', () => {
    const turns = [t(0, 3, 1), t(3, 6, 1), t(6.4, 9, 1), t(20, 23, 1)];
    expect(shownTurns(turns)).toEqual([
      { start: 0, end: 9, speaker: 'S1' },
      { start: 20, end: 23, speaker: 'S1' },
    ]);
  });

  test('turns come by time, whatever order they were given in', () => {
    expect(shownTurns([t(6, 12, 2), t(0, 6, 1)])).toEqual([
      { start: 0, end: 6, speaker: 'S1' },
      { start: 6, end: 12, speaker: 'S2' },
    ]);
  });
});

describe('how far the live voices and the split after the meeting agree', () => {
  const turn = (start: number, end: number, speaker: string) => ({ start, end, speaker });

  test('each live voice is the final voice it is mostly, and the share is the time on that one', () => {
    const live = [turn(0, 10, 'S1'), turn(10, 20, 'S2')];
    expect(sameShare(live, [turn(0, 10, 'S2'), turn(10, 20, 'S1')])).toBe(1); // other numbers, the same voices
    expect(sameShare(live, [turn(0, 12, 'S1'), turn(12, 20, 'S2')])).toBe(0.9);
    // One final voice for both: only one of the two live voices can be it.
    expect(sameShare(live, [turn(0, 20, 'S1')])).toBe(0.5);
    expect(sameShare([turn(0, 20, 'S1')], [turn(0, 12, 'S1'), turn(12, 20, 'S2')])).toBe(0.6);
  });

  test('time only one of them has a voice for does not count, and with none in common there is no share', () => {
    expect(sameShare([turn(0, 10, 'S1')], [turn(5, 30, 'S1')])).toBe(1);
    expect(sameShare([turn(0, 10, 'S1')], [turn(20, 30, 'S1')])).toBeUndefined();
    expect(sameShare([], [turn(0, 1, 'S1')])).toBeUndefined();
  });

  test('a long meeting is compared: thousands of turns that follow each other', () => {
    const many = Array.from({ length: 6000 }, (_, i) => turn(i * 3, i * 3 + 3, i % 2 ? 'S2' : 'S1'));
    const began = performance.now();
    expect(sameShare(many, many)).toBe(1);
    expect(performance.now() - began).toBeLessThan(2000);
  });

  test('one turn as long as the recording beside thousands of short ones is given up on in a moment', () => {
    // Every short turn of the first would be held against every turn of the second that the long one let in,
    // though almost none of them share time.
    const first = [
      turn(0, 90_000, 'S1'),
      ...Array.from({ length: 40_000 }, (_, i) => turn(i * 2, i * 2 + 0.01, 'S2')),
    ];
    const second = Array.from({ length: 40_000 }, (_, i) =>
      turn(i * 2 + 1, i * 2 + 1.01, i % 2 ? 'S2' : 'S1'),
    );
    const began = performance.now();
    sameShare(first, second);
    expect(performance.now() - began).toBeLessThan(1500);
  });

  test('turns that all lie on each other are too many pairs to compare in a moment, and are not compared', () => {
    const heap = Array.from({ length: 4000 }, () => turn(0, 100, 'S1'));
    expect(sameShare(heap, heap)).toBeUndefined();
  });
});

describe('the live turns as they are kept in a session folder', () => {
  test('one turn a line: when a voice spoke and which, and nothing else is read', () => {
    const text = [
      '{"start":3,"end":6,"voice":1}',
      '{"start":6,"end":9.5,"voice":2}',
      '',
      '{"start":9.5,"end":12,"voice":1}',
    ].join('\n');
    expect(parseLiveTurns(`${text}\n`)).toEqual([
      { start: 3, end: 6, voice: 1 },
      { start: 6, end: 9.5, voice: 2 },
      { start: 9.5, end: 12, voice: 1 },
    ]);
    expect(parseLiveTurns('')).toEqual([]);
  });

  test.each([
    ['a line cut off by a crash', '{"start":3,"end":6,"vo'],
    ['a turn that ends before it begins', '{"start":6,"end":3,"voice":1}'],
    ['a time below zero', '{"start":-1,"end":3,"voice":1}'],
    ['a time that is no number', '{"start":"3","end":6,"voice":1}'],
    ['a voice that is no whole number', '{"start":3,"end":6,"voice":1.5}'],
    ['a voice number no recording has', `{"start":3,"end":6,"voice":${LIVE.most + 1}}`],
    ['a voice numbered zero', '{"start":3,"end":6,"voice":0}'],
    ['something else in the line', '{"start":3,"end":6,"voice":1,"print":[1,2]}'],
    ['a line that is no turn', '[1,2,3]'],
    ['a line that is nothing', 'null'],
  ])('%s is left out, and the lines around it stay', (_name, line) => {
    const good = '{"start":0,"end":1,"voice":1}';
    expect(parseLiveTurns(`${good}\n${line}\n${good}\n`)).toEqual([
      { start: 0, end: 1, voice: 1 },
      { start: 0, end: 1, voice: 1 },
    ]);
  });
});

describe('the names voice memory gave the voices of a recording, kept beside its turns', () => {
  const text = [
    '{"start":3,"end":6,"voice":1}',
    '{"voice":1,"name":"Ana Souza"}',
    '{"start":6,"end":9,"voice":2}',
    '{"voice":2,"name":"Bruno Lima"}',
    '{"voice":1,"name":"Carla Dias"}',
    '',
  ].join('\n');

  test('a line of a voice and a name is a name; the first one a voice was given stands', () => {
    expect([...parseLiveNames(text)]).toEqual([
      [1, 'Ana Souza'],
      [2, 'Bruno Lima'],
    ]);
    expect(parseLiveNames('').size).toBe(0);
  });

  test('the turns are read as before: a line of a name is no turn', () => {
    expect(parseLiveTurns(text)).toEqual([
      { start: 3, end: 6, voice: 1 },
      { start: 6, end: 9, voice: 2 },
    ]);
  });

  test.each([
    ['a name that is no text', '{"voice":1,"name":5}'],
    ['no name at all', '{"voice":1,"name":""}'],
    ['a name longer than a name may be', `{"voice":1,"name":"${'a'.repeat(201)}"}`],
    ['a voice number no recording has', `{"voice":${LIVE.most + 1},"name":"Ana Souza"}`],
    ['something else in the line', '{"voice":1,"name":"Ana Souza","print":[1]}'],
    ['a line cut off by a crash', '{"voice":1,"na'],
  ])('%s is left out', (_name, line) => {
    expect(parseLiveNames(`${line}\n{"voice":2,"name":"Bruno Lima"}\n`)).toEqual(
      new Map([[2, 'Bruno Lima']]),
    );
  });
});

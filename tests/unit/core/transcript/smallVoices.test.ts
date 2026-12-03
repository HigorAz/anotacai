import { describe, expect, test } from 'vitest';
import {
  countedVoices,
  splitHasTooManyVoices,
  VOICE_LEAST_SEC,
  VOICE_SHARE_LEAST,
  VOICES_OVER_INVITED,
  withoutSmallVoices,
} from '../../../../src/core/transcript/speakerFlow.ts';
import { speakerLabels, type Turn } from '../../../../src/core/transcript/speakers.ts';

// The split after a meeting, and the voices in it that said next to nothing.
//
// MEASURED: the seconds each voice of the split had in a meeting of 2 h 44 min with 11 people invited (2026-12-02,
// the app's own split run again on its audio; numbers only). 23 voices; the split was dropped for being more than
// 11 + 2, though 7 of them had under ten seconds each.
const MEASURED = [
  5893, 609, 238, 150, 128, 114, 86, 63, 62, 55, 49, 33, 30, 29, 19, 15, 9, 8, 6, 3, 2, 1, 0.4,
];
const INVITED = 11;

/** One turn a voice, one after the other, in the order given. */
const inARow = (seconds: number[]): Turn[] => {
  let at = 0;
  return seconds.map((sec, i) => {
    const turn = { start: at, end: at + sec, speaker: `S${i + 1}` };
    at += sec;
    return turn;
  });
};
const secondsOf = (turns: Turn[]): number => turns.reduce((sum, t) => sum + t.end - t.start, 0);

describe('which voices of a split count against the invite', () => {
  test('the measured meeting: 7 of its 23 voices count, and the split is kept for 11 people invited', () => {
    const turns = inARow(MEASURED);
    expect(speakerLabels(turns)).toHaveLength(23);
    expect(countedVoices(turns)).toBe(7);
    expect(splitHasTooManyVoices(turns, INVITED)).toBe(false);
  });

  test('the limit is still the people invited and two more, of the voices that count', () => {
    const turns = inARow(MEASURED);
    expect(VOICES_OVER_INVITED).toBe(2);
    expect(splitHasTooManyVoices(turns, 5)).toBe(false); // 7 for 5 + 2
    expect(splitHasTooManyVoices(turns, 4)).toBe(true); // 7 for 4 + 2
  });

  test('many voices that all said much are still too many', () => {
    const turns = inARow(Array.from({ length: 14 }, () => 120));
    expect(countedVoices(turns)).toBe(14);
    expect(splitHasTooManyVoices(turns, INVITED)).toBe(true);
    expect(splitHasTooManyVoices(turns, 12)).toBe(false);
  });

  test('never without an invite', () => {
    expect(splitHasTooManyVoices(inARow(Array.from({ length: 40 }, () => 60)), 0)).toBe(false);
  });

  test('a voice counts from exactly the share on, and one just under it does not', () => {
    expect(VOICE_SHARE_LEAST).toBe(0.01);
    // 1,000 s in all: ten seconds is exactly 1%.
    expect(countedVoices(inARow([990, 10]))).toBe(2);
    expect(countedVoices(inARow([990.5, 9.5]))).toBe(1);
  });

  test('the turns of one voice are added up before it is weighed', () => {
    const turns: Turn[] = [
      { start: 0, end: 950, speaker: 'S1' },
      ...Array.from({ length: 10 }, (_, i) => ({ start: 950 + i * 5, end: 955 + i * 5, speaker: 'S2' })),
    ];
    expect(countedVoices(turns)).toBe(2); // S2: ten turns of 5 s, 5% in all
  });

  test('no turns, no voices', () => {
    expect(countedVoices([])).toBe(0);
    expect(splitHasTooManyVoices([], 3)).toBe(false);
  });
});

describe('a voice that spoke under ten seconds in all is no speaker of its own', () => {
  test('the measured meeting: 16 voices stay, 7 go with the voice before them, and no second is lost', () => {
    const turns = inARow(MEASURED);
    const { turns: out, kept, moved } = withoutSmallVoices(turns);
    expect(speakerLabels(out)).toEqual(Array.from({ length: 16 }, (_, i) => `S${i + 1}`));
    expect(kept.size).toBe(16);
    expect(moved.voices).toBe(7);
    expect(moved.seconds).toBeCloseTo(29.4, 5);
    expect(secondsOf(out)).toBeCloseTo(secondsOf(turns), 5);
    expect(out).toHaveLength(turns.length);
  });

  test('a small voice between two turns of one voice goes with it', () => {
    const turns: Turn[] = [
      { start: 0, end: 20, speaker: 'S1' },
      { start: 20, end: 23, speaker: 'S2' },
      { start: 23, end: 40, speaker: 'S1' },
    ];
    expect(withoutSmallVoices(turns).turns).toEqual([
      { start: 0, end: 20, speaker: 'S1' },
      { start: 20, end: 23, speaker: 'S1' },
      { start: 23, end: 40, speaker: 'S1' },
    ]);
  });

  test('it goes with the voice before it, whoever spoke after', () => {
    const turns: Turn[] = [
      { start: 0, end: 20, speaker: 'S1' },
      { start: 20, end: 23, speaker: 'S2' },
      { start: 23, end: 40, speaker: 'S3' },
    ];
    const { turns: out, kept, moved } = withoutSmallVoices(turns);
    expect(out.map((t) => t.speaker)).toEqual(['S1', 'S1', 'S2']);
    // The third voice is the second now, and its print is to be found under the label it had.
    expect([...kept]).toEqual([
      ['S1', 'S1'],
      ['S3', 'S2'],
    ]);
    expect(moved).toEqual({ voices: 1, seconds: 3 });
  });

  test('at the very start it goes with the first voice that is one', () => {
    const turns: Turn[] = [
      { start: 0, end: 2, speaker: 'S1' },
      { start: 2, end: 4, speaker: 'S2' },
      { start: 4, end: 30, speaker: 'S3' },
      { start: 30, end: 50, speaker: 'S4' },
    ];
    expect(withoutSmallVoices(turns).turns.map((t) => t.speaker)).toEqual(['S1', 'S1', 'S1', 'S2']);
  });

  test('two small voices in a row both go with the voice before them', () => {
    const turns: Turn[] = [
      { start: 0, end: 30, speaker: 'S1' },
      { start: 30, end: 50, speaker: 'S2' },
      { start: 50, end: 52, speaker: 'S3' },
      { start: 52, end: 55, speaker: 'S4' },
      { start: 55, end: 70, speaker: 'S1' },
    ];
    expect(withoutSmallVoices(turns).turns.map((t) => t.speaker)).toEqual(['S1', 'S2', 'S2', 'S2', 'S1']);
  });

  test('exactly ten seconds is a speaker, and a little less is not', () => {
    expect(VOICE_LEAST_SEC).toBe(10);
    const at = (sec: number): Turn[] => [
      { start: 0, end: 30, speaker: 'S1' },
      { start: 30, end: 30 + sec, speaker: 'S2' },
    ];
    expect(speakerLabels(withoutSmallVoices(at(10)).turns)).toEqual(['S1', 'S2']);
    expect(speakerLabels(withoutSmallVoices(at(9.9)).turns)).toEqual(['S1']);
  });

  test('many short turns of one voice add up: it is a speaker', () => {
    const turns: Turn[] = [
      { start: 0, end: 30, speaker: 'S1' },
      ...Array.from({ length: 5 }, (_, i) => ({ start: 30 + i * 10, end: 32 + i * 10, speaker: 'S2' })),
    ];
    expect(speakerLabels(withoutSmallVoices(turns).turns)).toEqual(['S1', 'S2']);
  });

  test('a split in which no voice reaches the bar is left as it is', () => {
    const turns: Turn[] = [
      { start: 0, end: 6, speaker: 'S1' },
      { start: 6, end: 14, speaker: 'S2' },
    ];
    const { turns: out, kept, moved } = withoutSmallVoices(turns);
    expect(out).toBe(turns);
    expect([...kept]).toEqual([
      ['S1', 'S1'],
      ['S2', 'S2'],
    ]);
    expect(moved).toEqual({ voices: 0, seconds: 0 });
  });

  test('a split with no small voice is left as it is, and so is none at all', () => {
    const turns: Turn[] = [
      { start: 0, end: 20, speaker: 'S1' },
      { start: 20, end: 45, speaker: 'S2' },
    ];
    expect(withoutSmallVoices(turns).turns).toBe(turns);
    expect(withoutSmallVoices([])).toEqual({ turns: [], kept: new Map(), moved: { voices: 0, seconds: 0 } });
  });

  test('turns that came out of order are put by time first', () => {
    const turns: Turn[] = [
      { start: 23, end: 40, speaker: 'S3' },
      { start: 20, end: 23, speaker: 'S2' },
      { start: 0, end: 20, speaker: 'S1' },
    ];
    expect(withoutSmallVoices(turns).turns).toEqual([
      { start: 0, end: 20, speaker: 'S1' },
      { start: 20, end: 23, speaker: 'S1' },
      { start: 23, end: 40, speaker: 'S2' },
    ]);
  });
});

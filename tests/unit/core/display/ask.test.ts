import { describe, expect, test } from 'vitest';
import {
  ASK_NO_MEETING,
  ASK_SIZE,
  ASK_WIDTH,
  type Ask,
  askBounds,
  askOffers,
  askSameSubject,
  askView,
} from '../../../../src/core/display/ask.ts';

const CALL: Ask = { kind: 'record', gongOnCall: false, language: 'pt' };
const MEETING: Ask = {
  kind: 'record',
  event: { id: 'e1', title: 'Design review' },
  gongOnCall: false,
  language: 'pt',
};

describe('what the ask window shows for a call', () => {
  test('a call with no meeting: Record and Not this one, and no rule to make', () => {
    const view = askView(CALL, 1);
    expect(view).toMatchObject({ id: 1, kind: 'record', label: 'Record this call?', title: ASK_NO_MEETING });
    expect(view.notes).toEqual([]);
    expect(view.buttons.map((b) => [b.action, b.look])).toEqual([
      ['record', 'rec'],
      ['skip', 'quiet'],
    ]);
  });

  test('a meeting of the calendar: its title, and the switch that makes a never-record rule', () => {
    const view = askView(MEETING, 2);
    expect(view.title).toBe('Design review');
    expect(view.buttons.map((b) => [b.action, b.label, b.look])).toEqual([
      ['record', 'Record', 'rec'],
      ['skip', 'Not this one', 'quiet'],
      ['never', 'Never record this meeting', 'link'],
    ]);
  });

  test('the record offer says the main language the recording would start with', () => {
    expect(askView({ ...MEETING, language: 'en' }, 2).language).toBe('en');
    expect(askView({ ...CALL, language: 'auto' }, 2).language).toBe('auto');
  });

  test('Gong on the call is said', () => {
    expect(askView({ ...MEETING, gongOnCall: true }, 3).notes).toEqual(['Gong is on this call']);
  });
});

describe('an answer counts only for the question that is shown', () => {
  const view = askView(CALL, 7);
  test('the same question and a button it has', () => {
    expect(askOffers(view, 7, 'record')).toBe(true);
    expect(askOffers(view, 7, 'skip')).toBe(true);
  });
  test('an older question, a button it does not have, or no question', () => {
    expect(askOffers(view, 6, 'record')).toBe(false);
    expect(askOffers(view, 7, 'never')).toBe(false);
    expect(askOffers(undefined, 7, 'record')).toBe(false);
  });
});

describe('where the ask window stands', () => {
  const work = { x: 0, y: 25, width: 1440, height: 875 };
  test('at the top of the work area, in the middle', () => {
    expect(askBounds(work, askView(CALL, 1))).toEqual({ x: 530, y: 37, ...ASK_SIZE });
  });
  test('on a screen that does not start at zero', () => {
    const second = { x: -3440, y: 0, width: 3440, height: 1440 };
    const b = askBounds(second, askView(CALL, 1));
    expect(b.x).toBe(-3440 + (3440 - ASK_WIDTH) / 2);
    expect(b.y).toBe(12);
  });
  test('the plain record offer is the size its window opens at, with the row of its language', () => {
    expect(askBounds(work, askView(CALL, 1))).toMatchObject(ASK_SIZE);
    const { language: _, ...without } = askView(CALL, 1);
    expect(askBounds(work, without).height).toBeLessThan(ASK_SIZE.height);
  });
  test('taller for a note and for the switch', () => {
    const plain = askBounds(work, askView(CALL, 1)).height;
    const meeting = askBounds(work, askView(MEETING, 1)).height;
    const gong = askBounds(work, askView({ ...MEETING, gongOnCall: true }, 1)).height;
    expect(meeting).toBeGreaterThan(plain);
    expect(gong).toBeGreaterThan(meeting);
  });
  test('never wider or taller than a small work area, and inside it', () => {
    const small = { x: 10, y: 10, width: 300, height: 80 };
    expect(askBounds(small, askView({ ...MEETING, gongOnCall: true }, 1))).toEqual({
      x: 10,
      y: 10,
      width: 300,
      height: 80,
    });
  });
});

describe('whether two questions are about the same thing', () => {
  const other: Ask = {
    kind: 'record',
    event: { id: 'e2', title: 'Design review' },
    gongOnCall: false,
    language: 'pt',
  };
  test('the same meeting, whatever its title or Gong say now', () => {
    expect(askSameSubject(MEETING, { ...MEETING, gongOnCall: true })).toBe(true);
    expect(askSameSubject(MEETING, { ...MEETING, event: { id: 'e1', title: 'Renamed' } })).toBe(true);
    expect(askSameSubject(CALL, { ...CALL })).toBe(true);
  });
  test('another meeting, even with the same title; a meeting against none', () => {
    expect(askSameSubject(MEETING, other)).toBe(false);
    expect(askSameSubject(MEETING, CALL)).toBe(false);
    expect(askSameSubject(CALL, MEETING)).toBe(false);
  });
});

describe('what the ask window shows when the call of a recording seems to be over', () => {
  const ended: Ask = { kind: 'call-ended', stopInSec: 30 };
  test('what is going to happen and when, Keep recording as the filled button, Stop now quiet', () => {
    expect(askView(ended, 4)).toEqual({
      id: 4,
      kind: 'call-ended',
      label: 'The call seems to be over',
      title: 'Recording stops in',
      countdownSec: 30,
      notes: [],
      buttons: [
        { action: 'keep', label: 'Keep recording', look: 'go' },
        { action: 'stop', label: 'Stop now', look: 'quiet' },
      ],
    });
  });
  test('the seconds are whole and never under zero', () => {
    expect(askView({ kind: 'call-ended', stopInSec: 29.6 }, 1).countdownSec).toBe(30);
    expect(askView({ kind: 'call-ended', stopInSec: -3 }, 1).countdownSec).toBe(0);
  });
  test('it is not the question about recording, and two of it are the same question', () => {
    expect(askSameSubject(ended, CALL)).toBe(false);
    expect(askSameSubject(CALL, ended)).toBe(false);
    expect(askSameSubject(ended, { kind: 'call-ended', stopInSec: 5 })).toBe(true);
  });
  test('it is the plain question without the row of the language, which only the record offer has', () => {
    const work = { x: 0, y: 25, width: 1440, height: 875 };
    expect(askView(ended, 1).language).toBeUndefined();
    const plain = askBounds(work, askView(CALL, 1));
    const bounds = askBounds(work, askView(ended, 1));
    expect(bounds).toMatchObject({ x: plain.x, y: plain.y, width: plain.width });
    expect(bounds.height).toBeLessThan(plain.height);
  });
});

describe('what the ask window shows when nobody has spoken for a while', () => {
  const silent: Ask = { kind: 'silence', forSec: 60 };
  test('for how long, the question, Keep recording as the filled button and Stop recording quiet; no countdown', () => {
    expect(askView(silent, 9)).toEqual({
      id: 9,
      kind: 'silence',
      label: 'Nobody has spoken for 1 minute',
      title: 'Stop recording?',
      notes: [],
      buttons: [
        { action: 'keep', label: 'Keep recording', look: 'go' },
        { action: 'stop', label: 'Stop recording', look: 'quiet' },
      ],
    });
    expect('countdownSec' in askView(silent, 9)).toBe(false);
  });
  test('the time as the notices say it', () => {
    expect(askView({ kind: 'silence', forSec: 90 }, 1).label).toBe('Nobody has spoken for 90 seconds');
    expect(askView({ kind: 'silence', forSec: 240 }, 1).label).toBe('Nobody has spoken for 4 minutes');
    expect(askView({ kind: 'silence', forSec: 119.6 }, 1).label).toBe('Nobody has spoken for 2 minutes');
  });
  test('it is a question of its own kind', () => {
    expect(askSameSubject(silent, { kind: 'call-ended', stopInSec: 30 })).toBe(false);
    expect(askSameSubject(silent, CALL)).toBe(false);
    expect(askSameSubject(silent, { kind: 'silence', forSec: 120 })).toBe(true);
  });
});

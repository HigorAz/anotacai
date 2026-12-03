import { describe, expect, test } from 'vitest';
import { renderTranscript } from '../../../src/core/meetingFile/format.ts';
import {
  elapsedSeconds,
  type NoteEdit,
  noteStamp,
  plainBreaks,
  STAMP_INPUTS,
  stampEdit,
} from '../../../src/core/noteStamps.ts';
import { type ClockMark, inRealTime } from '../../../src/core/stt/timeMap.ts';

const S = 727; // 00:12:07
const STAMP = '[00:12:07] ';
const at = (from: number, inserted: string, to = from): NoteEdit => ({ from, to, inserted });

describe('stampEdit: the text and the caret after an edit of the notes', () => {
  // before, edit, then the text and the caret after it ('|' in `after` is the caret).
  const table: [string, string, NoteEdit, string][] = [
    ['first character of an empty box', '', at(0, 'a'), `${STAMP}a|`],
    ['first character of an empty line at the end', 'one\n', at(4, 'b'), `one\n${STAMP}b|`],
    ['first character of an empty line between two', 'one\n\ntwo', at(4, 'b'), `one\n${STAMP}b|\ntwo`],
    ['in the middle of a line that has text', 'one two', at(3, 'x'), 'onex| two'],
    ['at the end of a line that has text', 'one', at(3, 'x'), 'onex|'],
    ['at the start of a line that has text', 'one', at(0, 'x'), 'x|one'],
    ['after a stamp the owner left alone', `${STAMP}`, at(11, 'x'), `${STAMP}x|`],
    ['on a line that is only spaces', ' ', at(1, 'x'), ' x|'],
    ['Enter at the end of a line: the new line has no stamp yet', 'one', at(3, '\n'), 'one\n|'],
    ['Enter on an empty line', 'one\n', at(4, '\n'), 'one\n\n|'],
    [
      'a paste of several lines onto an empty line: one stamp',
      'one\n',
      at(4, 'a\nb\nc'),
      `one\n${STAMP}a\nb\nc|`,
    ],
    ['a paste of several lines into a line that has text', 'one', at(3, 'a\nb'), 'onea\nb|'],
    ['a paste that starts with a line break', '', at(0, '\na'), '\na|'],
    ['a paste with Windows line ends onto an empty line', '', at(0, 'a\r\nb\rc'), `${STAMP}a\nb\nc|`],
    ['a paste that starts with a Windows line end', '', at(0, '\r\na'), '\na|'],
    ['typing over the whole of a line', 'one\ntwo', at(4, 'x', 7), `one\n${STAMP}x|`],
    ['typing over part of a line', 'one two', at(4, 'x', 7), 'one x|'],
    ['typing over all of the box', 'one\ntwo', at(0, 'x', 7), `${STAMP}x|`],
    ['the stamp of a line deleted by the owner (Backspace)', `one\n${STAMP}`, at(4, '', 15), 'one\n|'],
    ['the last character of a stamp deleted', STAMP, at(10, '', 11), '[00:12:07]|'],
    ['a character deleted from a line', 'one', at(2, '', 3), 'on|'],
    ['a line joined to the one above by Backspace', 'one\ntwo', at(3, '', 4), 'one|two'],
    ['an accented first character composed of two keys, at its end', '', at(0, 'á'), `${STAMP}á|`],
    ['a character composed in the middle of a line', 'ma', at(2, 'ã'), 'maã|'],
  ];
  test.each(table)('%s', (_, before, edit, after) => {
    const out = stampEdit(before, edit, S);
    expect(`${out.text.slice(0, out.caret)}|${out.text.slice(out.caret)}`).toBe(after);
  });

  test('a stamp comes with typing and a paste only: not with a drop, a text replacement or a yank', () => {
    expect([...STAMP_INPUTS].sort()).toEqual(['insertFromPaste', 'insertText']);
    for (const kind of ['insertFromDrop', 'insertReplacementText', 'insertFromYank', 'insertLineBreak'])
      expect(STAMP_INPUTS.has(kind)).toBe(false);
  });

  test('line breaks of every kind become those of the text box', () => {
    expect(plainBreaks('a\r\nb\rc\nd')).toBe('a\nb\nc\nd');
  });

  test('a stamp says where it went and what it is, for the window to put it there', () => {
    expect(stampEdit('one\n', at(4, 'b'), S).stamp).toEqual({ at: 4, text: STAMP });
    expect(stampEdit('one', at(3, 'x'), S).stamp).toBeUndefined();
  });

  test('while a composition is on, nothing: its stamp comes once it is over', () => {
    const during = stampEdit('', { ...at(0, '´'), composing: true }, S);
    expect(during).toEqual({ text: '´', caret: 1 });
    expect(stampEdit('', at(0, 'á'), S)).toMatchObject({ text: `${STAMP}á`, stamp: { at: 0 } });
  });

  test('with no recording to count from (none, over, or the switch off) nothing is added', () => {
    expect(stampEdit('', at(0, 'a'), undefined)).toEqual({ text: 'a', caret: 1 });
    expect(stampEdit('one\n', at(4, 'a\nb'), undefined)).toEqual({ text: 'one\na\nb', caret: 7 });
  });

  test('a stamp is the form of the transcript lines, hours going on past a day', () => {
    expect(noteStamp(0)).toBe('[00:00:00] ');
    expect(noteStamp(7)).toBe('[00:00:07] ');
    expect(noteStamp(90_005)).toBe('[25:00:05] ');
  });
});

describe('elapsedSeconds: real time since the recording started', () => {
  const start = '2026-11-28T15:45:00.000-03:00';
  const ms = Date.parse(start);
  test('whole seconds, as the transcript counts them', () => {
    expect(elapsedSeconds(start, ms)).toBe(0);
    expect(elapsedSeconds(start, ms + 999)).toBe(0);
    expect(elapsedSeconds(start, ms + 727_400)).toBe(727);
  });
  test('a clock a little behind the start reads zero; no start or one that cannot be read is none', () => {
    expect(elapsedSeconds(start, ms - 500)).toBe(0);
    expect(elapsedSeconds(undefined, ms)).toBeUndefined();
    expect(elapsedSeconds('soon', ms)).toBeUndefined();
  });

  test('after a pause a note carries the time the transcript gives what is said at that moment', () => {
    // 10 s recorded, a pause of 5 minutes (nothing of it in the files), then a phrase 2 s after the resume: at
    // 12 s in the audio, 312 s in real time.
    const pause: ClockMark = { channel: 'both', offset: 10 * 16_000, realMs: 300_000, written: 0 };
    const said = inRealTime([{ channel: 'me', start: 12, end: 13, text: 'depois da pausa' }], [pause]);
    const line = renderTranscript(start, said);
    expect(line).toBe('[00:05:12] Me: depois da pausa');
    const note = stampEdit('', at(0, 'n'), elapsedSeconds(start, ms + 312_400)).text;
    expect(note).toBe('[00:05:12] n');
    expect(note.slice(0, 11)).toBe(line.slice(0, 11));
  });
});

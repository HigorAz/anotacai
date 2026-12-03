import { describe, expect, test } from 'vitest';
import {
  namesFromWindow,
  parseWindowLine,
  parseWindowReads,
  peopleNoteLine,
  speakingForm,
  WINDOW_AFTER_SEC,
  WINDOW_BEFORE_SEC,
  WINDOW_PEOPLE_MOST,
  WINDOW_READS_LEAST,
  type WindowPerson,
  type WindowRead,
  windowReadLine,
} from '../../../../src/core/transcript/callWindow.ts';
import type { Turn } from '../../../../src/core/transcript/speakers.ts';

// Made-up meetings in the shapes of the one that was measured (2026-12-02): a read of the
// window every three seconds, one person who speaks most of the time, a mark that stays on a moment too long.
const ON = 'a1b2';
const OFF = 'c3d4';
const ANA = { id: '1111', name: 'Ana Souza' };
const BIA = { id: '2222', name: 'Bia Lima' };
const RUI = { id: '3333', name: 'Rui Lima' };
const ME = { id: '4444', name: 'Eva Dias' };

/** A read of the panel: these people are marked as speaking, the others of the meeting are not. */
const panel = (at: number, speaking: { id: string }[], all = [ANA, BIA, RUI, ME]): WindowRead => ({
  at,
  people: all.map((p): WindowPerson => ({ ...p, form: speaking.some((s) => s.id === p.id) ? ON : OFF })),
});
const turn = (start: number, end: number, speaker: string): Turn => ({ start, end, speaker });
/** Reads every 3 s from `from` up to `to`, each marking who `who` says speaks then. */
const reads = (from: number, to: number, who: (at: number) => { id: string }[]): WindowRead[] => {
  const out: WindowRead[] = [];
  for (let at = from; at < to; at += 3) out.push(panel(at, who(at)));
  return out;
};

describe('a line of the helper and the lines of a session', () => {
  test('a read with the panel, with a caption, with both; and that it cannot look', () => {
    const people = [{ id: '1111', name: 'Ana Souza', form: ON }];
    expect(parseWindowLine(JSON.stringify({ at: 1_796_212_581_866, people }))).toEqual({
      type: 'read',
      at: 1_796_212_581_866,
      people,
    });
    expect(parseWindowLine('{"at":5,"caption":"Ana Souza"}\n')).toEqual({
      type: 'read',
      at: 5,
      caption: 'Ana Souza',
    });
    expect(parseWindowLine(JSON.stringify({ at: 5, people, caption: 'Bia Lima' }))).toEqual({
      type: 'read',
      at: 5,
      people,
      caption: 'Bia Lima',
    });
    expect(parseWindowLine('{"error":"not-trusted"}')).toEqual({ type: 'error', code: 'not-trusted' });
  });

  test.each([
    ['no JSON', 'at 5'],
    ['a list', '[1]'],
    ['no time', '{"caption":"Ana Souza"}'],
    ['a time that is none', '{"at":-1,"caption":"Ana Souza"}'],
    ['nothing read', '{"at":5}'],
    ['an empty panel', '{"at":5,"people":[]}'],
    ['a key that is not known', '{"at":5,"caption":"Ana Souza","text":"what was said"}'],
    [
      'a row with a key that is not known',
      '{"at":5,"people":[{"id":"1111","name":"Ana","form":"a1b2","said":"x"}]}',
    ],
    ['a row without a name', '{"at":5,"people":[{"id":"1111","name":" ","form":"a1b2"}]}'],
    ['a row whose key is no key', '{"at":5,"people":[{"id":"8:orgid:1","name":"Ana","form":"a1b2"}]}'],
    ['a form that is a class name', '{"at":5,"people":[{"id":"1111","name":"Ana","form":"fui-StyledText"}]}'],
    ['one row of two that cannot be read', '{"at":5,"people":[{"id":"1111","name":"Ana","form":"a1b2"},{}]}'],
    ['a caption that is no text', '{"at":5,"caption":7}'],
    ['a caption longer than a name', `{"at":5,"caption":"${'a'.repeat(201)}"}`],
    ['an error with more to it', '{"error":"not-trusted","detail":"x"}'],
    ['an error that is a sentence', '{"error":"Not trusted: /Users/ana"}'],
  ])('%s is no line', (_what, line) => {
    expect(parseWindowLine(line)).toBeUndefined();
  });

  test('more rows than a panel has is no read', () => {
    const row = (i: number) => ({ id: i.toString(16).padStart(4, '0'), name: `P ${i}`, form: ON });
    const most = Array.from({ length: WINDOW_PEOPLE_MOST }, (_, i) => row(i));
    expect(parseWindowLine(JSON.stringify({ at: 5, people: most }))?.type).toBe('read');
    expect(parseWindowLine(JSON.stringify({ at: 5, people: [...most, row(999)] }))).toBeUndefined();
  });

  test('what is kept is read back, in the order of the time, and a line that is no read is left out', () => {
    const first = panel(12.3456, [ANA]);
    const second: WindowRead = { at: 15, caption: 'Bia Lima' };
    const text = `${windowReadLine(second)}not a line\n{"at":99999999,"caption":"x"}\n${windowReadLine(first)}`;
    expect(parseWindowReads(text)).toEqual([{ ...first, at: 12.346 }, second]);
    expect(parseWindowReads('')).toEqual([]);
    // The line holds the time, names and forms, and no other key.
    expect(Object.keys(JSON.parse(windowReadLine(first))).sort()).toEqual(['at', 'people']);
    expect(windowReadLine({ at: 1, caption: 'Ana Souza' })).toBe('{"at":1,"caption":"Ana Souza"}\n');
  });
});

describe('which form of the avatar means speaking', () => {
  const turns = [turn(0, 300, 'S1')];
  test('the one fewer rows have, when it goes with somebody speaking', () => {
    expect(
      speakingForm(
        turns,
        reads(0, 300, () => [ANA]),
      ),
    ).toBe(ON);
  });
  test('none with one form only, with three, or with both as common', () => {
    expect(
      speakingForm(
        turns,
        reads(0, 300, () => []),
      ),
    ).toBeUndefined();
    const third = reads(0, 300, () => [ANA]).map((r, i) =>
      i === 0 ? { ...r, people: r.people?.map((p) => (p.id === RUI.id ? { ...p, form: 'eeee' } : p)) } : r,
    );
    expect(speakingForm(turns, third)).toBeUndefined();
    expect(
      speakingForm(
        turns,
        reads(0, 300, () => [ANA, BIA]),
      ),
    ).toBeUndefined();
  });
  test('none when the form is there while nobody speaks', () => {
    // Half of its reads are in a silence: whatever it marks, it is not who speaks.
    const half = [turn(0, 150, 'S1')];
    expect(
      speakingForm(
        half,
        reads(0, 300, () => [ANA]),
      ),
    ).toBeUndefined();
    // Nearly all of them with speech: it is.
    expect(
      speakingForm(
        [turn(0, 270, 'S1')],
        reads(0, 300, () => [ANA]),
      ),
    ).toBe(ON);
  });
});

describe('the names the window gives the voices', () => {
  test('one who speaks most of the time, and a second whose minutes the first one’s mark stays on in', () => {
    // S1 speaks all but a minute; S4 has that minute. The mark of the first person is still on in half of it.
    const turns = [turn(0, 100, 'S1'), turn(100, 160, 'S4'), turn(160, 600, 'S1')];
    const who = (at: number) => (at >= 100 && at < 160 ? (at % 2 === 0 ? [BIA, ANA] : [BIA]) : [ANA]);
    expect(namesFromWindow(turns, reads(0, 600, who))).toEqual({ S1: 'Ana Souza', S4: 'Bia Lima' });
  });

  test('a person the split cut in two is one name on both voices', () => {
    const turns = [turn(0, 60, 'S1'), turn(60, 120, 'S2'), turn(120, 200, 'S3')];
    const who = (at: number) => (at < 120 ? [ANA] : [BIA]);
    expect(namesFromWindow(turns, reads(0, 200, who))).toEqual({
      S1: 'Ana Souza',
      S2: 'Ana Souza',
      S3: 'Bia Lima',
    });
  });

  test('a voice that spoke at too few reads has no name', () => {
    const turns = [turn(0, 300, 'S1'), turn(300, 300 + (WINDOW_READS_LEAST - 1) * 3 - 2, 'S2')];
    const who = (at: number) => (at < 300 ? [ANA] : [BIA]);
    const all = reads(0, 330, who);
    expect(namesFromWindow(turns, all)).toEqual({ S1: 'Ana Souza' });
    // One read more of it speaking, and it has.
    const longer = [turn(0, 300, 'S1'), turn(300, 300 + WINDOW_READS_LEAST * 3 - 2, 'S2')];
    expect(namesFromWindow(longer, all)).toEqual({ S1: 'Ana Souza', S2: 'Bia Lima' });
  });

  test('two people marked alike while a voice speaks: no name', () => {
    const turns = [turn(0, 300, 'S1'), turn(300, 400, 'S2')];
    const who = (at: number) => (at < 300 ? [ANA] : [BIA, RUI]);
    expect(namesFromWindow(turns, reads(0, 400, who))).toEqual({ S1: 'Ana Souza' });
  });

  test('a person marked at too few of a voice’s reads, or as often when it is silent, is not its name', () => {
    // Marked at 6 of its 10 reads.
    const some = [turn(0, 300, 'S1'), turn(300, 330, 'S2')];
    const sixth = (at: number) => (at < 300 ? [ANA] : (at - 300) / 3 < 6 ? [BIA] : []);
    expect(namesFromWindow(some, reads(0, 330, sixth))).toEqual({ S1: 'Ana Souza' });
    // A voice that speaks a minute while the person who is marked through the whole meeting is marked: the mark
    // says who is marked always, not whose voice this is.
    const always = [turn(0, 240, 'S1'), turn(240, 300, 'S2')];
    expect(
      namesFromWindow(
        always,
        reads(0, 300, () => [ANA]),
      ),
    ).toEqual({});
  });

  test('a mark is taken a moment before a turn and a moment after it, and no further', () => {
    const turns = [turn(100, 130, 'S1')];
    const five = (from: number) =>
      Array.from({ length: WINDOW_READS_LEAST }, (_, i) => panel(from + i * 0.01, [ANA]));
    const silence = reads(200, 260, () => []);
    expect(namesFromWindow(turns, [...five(100 - WINDOW_BEFORE_SEC), ...silence])).toEqual({
      S1: 'Ana Souza',
    });
    expect(namesFromWindow(turns, [...five(130 + WINDOW_AFTER_SEC - 0.05), ...silence])).toEqual({
      S1: 'Ana Souza',
    });
    expect(namesFromWindow(turns, [...five(130 + WINDOW_AFTER_SEC + 0.01), ...silence])).toEqual({});
    expect(namesFromWindow(turns, [...five(100 - WINDOW_BEFORE_SEC - 0.1), ...silence])).toEqual({});
  });

  test('captions name the voice that speaks while their speaker is that person', () => {
    const turns = [turn(0, 60, 'S1'), turn(60, 120, 'S2')];
    const captions: WindowRead[] = [];
    for (let at = 0; at < 120; at += 3) captions.push({ at, caption: at < 60 ? 'Ana Souza' : 'Bia Lima' });
    expect(namesFromWindow(turns, captions)).toEqual({ S1: 'Ana Souza', S2: 'Bia Lima' });
  });

  test('a panel whose form cannot be told says nothing, and captions of the same meeting still do', () => {
    const turns = [turn(0, 60, 'S1'), turn(60, 120, 'S2')];
    // Everybody in one form through the meeting.
    const flat = reads(0, 120, () => []);
    expect(namesFromWindow(turns, flat)).toEqual({});
    const withCaptions = flat.map((r) => (r.at < 60 ? { ...r, caption: 'Ana Souza' } : r));
    expect(namesFromWindow(turns, withCaptions)).toEqual({ S1: 'Ana Souza' });
    // Captions were on for half of the first voice's minute only: the reads of the panel that say nothing do
    // not count against her, so the voice is still hers.
    const half = flat.map((r) => (r.at < 30 ? { ...r, caption: 'Ana Souza' } : r));
    expect(namesFromWindow(turns, half)).toEqual({ S1: 'Ana Souza' });
  });

  test('two rows of one name are one person, and no reads or no turns are no names', () => {
    const twin = { id: '5555', name: 'Ana Souza' };
    const turns = [turn(0, 60, 'S1'), turn(60, 120, 'S2')];
    const who = (at: number) => (at < 60 ? [ANA] : [twin]);
    const all = [ANA, twin, BIA, RUI, ME];
    const both: WindowRead[] = [];
    for (let at = 0; at < 120; at += 3) both.push(panel(at, who(at), all));
    // One name speaks through both voices: it is marked as often when either is silent, so it tells neither.
    expect(namesFromWindow(turns, both)).toEqual({});
    expect(namesFromWindow([], both)).toEqual({});
    expect(namesFromWindow(turns, [])).toEqual({});
  });
});

describe('what the helper did about the People panel', () => {
  test('a note is a line of its own with a code and nothing else', () => {
    expect(parseWindowLine('{"note":"people-opened"}')).toEqual({ type: 'note', code: 'people-opened' });
    expect(parseWindowLine('{"note":"people-gone-612s"}\n')).toEqual({
      type: 'note',
      code: 'people-gone-612s',
    });
    // Words, a name, another key with it, or no code at all: not a note, and nothing else either.
    for (const line of [
      '{"note":"Ana Souza left"}',
      '{"note":"people-opened","name":"Ana Souza"}',
      '{"note":"people-opened","at":5,"caption":"Ana Souza"}',
      '{"note":""}',
      '{"note":7}',
      `{"note":"${'a'.repeat(41)}"}`,
    ])
      expect(parseWindowLine(line), line).toBeUndefined();
  });

  test('the kept log says it in words, with the seconds the panel was open and no name', () => {
    expect(peopleNoteLine('people-pressed')).toBe('teams: people pressed');
    expect(peopleNoteLine('people-opened')).toBe('teams: people opened');
    expect(peopleNoteLine('people-not-opened')).toBe('teams: people not opened');
    expect(peopleNoteLine('people-already-open')).toBe('teams: people already open');
    expect(peopleNoteLine('people-captions-on')).toBe('teams: people left closed, captions on');
    expect(peopleNoteLine('people-press-failed')).toBe('teams: people could not be pressed');
    expect(peopleNoteLine('people-gone-612s')).toBe('teams: people gone after 612 s');
    expect(peopleNoteLine('people-gone-0s')).toBe('teams: people gone after 0 s');
    // The panel is closed again by the helper after a while: whether it went, or was left to the owner.
    expect(peopleNoteLine('people-closed')).toBe('teams: people closed again');
    expect(peopleNoteLine('people-not-closed')).toBe('teams: people not closed');
    expect(peopleNoteLine('people-left-open')).toBe('teams: people left open, in use');
  });

  test("a code that is none of the helper's is not written", () => {
    for (const code of [
      'ana-souza',
      'people-gone-s',
      'people-gone-12',
      'people-gone-1234567s',
      'toString',
      '',
    ])
      expect(peopleNoteLine(code), code).toBeUndefined();
  });
});

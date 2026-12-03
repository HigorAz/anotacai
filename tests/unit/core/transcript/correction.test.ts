import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { renderTranscript, serializeMeeting } from '../../../../src/core/meetingFile/format.ts';
import { meetingPhrases } from '../../../../src/core/meetingFile/live.ts';
import { readMyNotes } from '../../../../src/core/meetingFile/notes.ts';
import { changeList, LIST_LIMITS } from '../../../../src/core/settings/lists.ts';
import { createSettingsService } from '../../../../src/core/settings/service.ts';
import {
  type CorrectionDeps,
  correctionOf,
  correctTranscript,
  heardOf,
  selectedHeard,
  termsLike,
} from '../../../../src/core/transcript/correction.ts';
import { applyVocabulary, VOCAB_LIMITS } from '../../../../src/core/transcript/vocabulary.ts';
import type { Phrase, VocabEntry } from '../../../../src/shared/types.ts';

const v = (term: string, ...mishearings: string[]): VocabEntry => ({ term, mishearings });

describe('what was selected in a line', () => {
  test.each([
    ['meeting', 'meeting'],
    ['  meeting, ', 'meeting'],
    ['"Ana Sousa."', 'Ana Sousa'],
    ['(C++)', 'C++'],
    ["Ana's", "Ana's"],
    ['Wi-Fi!', 'Wi-Fi'],
    ['cuber \u00a0 netes', 'cuber netes'],
    ['...', ''],
    ['', ''],
    // A sign that is part of a name stays; quotes, brackets and the punctuation of a sentence go.
    ['C#', 'C#'],
    ['C#.', 'C#'],
    ['.NET', '.NET'],
    ['.NET,', '.NET'],
    ['\u201cmeeting\u201d', 'meeting'],
    ["'meeting'", 'meeting'],
    ['meeting,', 'meeting'],
    ['[meeting]?', 'meeting'],
    ['#hashtag', '#hashtag'],
  ])('spaces, quotes, brackets and sentence punctuation around it go: %j', (selected, heard) => {
    expect(heardOf(selected)).toBe(heard);
  });

  test('a selection is offered only when it is text the vocabulary can take', () => {
    expect(selectedHeard(' meeting ')).toBe('meeting');
    expect(selectedHeard(' , ')).toBeUndefined();
    expect(selectedHeard('x'.repeat(VOCAB_LIMITS.text))).toBe('x'.repeat(200));
    expect(selectedHeard('x'.repeat(VOCAB_LIMITS.text + 1))).toBeUndefined();
    // A selection over two lines of the pane.
    expect(selectedHeard('now\n00:00:10 Others good')).toBeUndefined();
    expect(selectedHeard('a\u0007b')).toBeUndefined();
    expect(selectedHeard('a\u0085b')).toBeUndefined();
    expect(selectedHeard('ab\u202ecd')).toBeUndefined();
  });
});

describe('a correction from the live window', () => {
  test('a new term with the heard text as its one mishearing, added at the end of the list', () => {
    expect(correctionOf([v('Ana Souza')], 'r1', 'meeting', ' Kickoff ')).toEqual({
      ok: true,
      change: { key: 'vocabulary', revision: 'r1', item: v('Kickoff', 'meeting') },
    });
  });

  test('a term that is in the list gets one more mishearing, in its place; nothing else of the list is sent', () => {
    expect(correctionOf([v('Ana Souza'), v('Kickoff', 'kick of')], 'r1', 'meeting', 'Kickoff')).toEqual({
      ok: true,
      change: { key: 'vocabulary', revision: 'r1', index: 1, item: v('Kickoff', 'kick of', 'meeting') },
    });
  });

  test('refused when it would change nothing, by the vocabulary’s own rule of letter case', () => {
    expect(correctionOf([], 'r', 'meeting', 'meeting')).toEqual({ ok: false, code: 'nothing' });
    // An all lowercase term follows the case of the text it replaces: the same text again.
    expect(correctionOf([], 'r', 'Meeting', 'meeting')).toEqual({ ok: false, code: 'nothing' });
    expect(correctionOf([], 'r', 'ana  sousa', 'ana sousa')).toEqual({ ok: false, code: 'nothing' });
    // A term with a capital is written as it is: that is a correction (vocabulary.ts lists a term in the wrong
    // case as its mishearing on purpose).
    expect(correctionOf([v('Kubernetes')], 'r', 'kubernetes', 'Kubernetes')).toMatchObject({
      ok: true,
      change: { index: 0, item: v('Kubernetes', 'kubernetes') },
    });
  });

  test('refused when the heard text is a mishearing of another term already, which is named', () => {
    const list = [v('Ana Souza', 'ana sousa')];
    expect(correctionOf(list, 'r', 'Ana  SOUSA', 'Anna')).toEqual({
      ok: false,
      code: 'other-term',
      term: 'Ana Souza',
    });
    expect(correctionOf(list, 'r', 'Ana Sousa', 'Ana Souza')).toEqual({ ok: false, code: 'listed' });
  });

  test('one letter is refused, two letters are taken (a short acronym)', () => {
    expect(correctionOf([], 'r', 'a', 'Ana')).toEqual({ ok: false, code: 'too-short' });
    expect(correctionOf([], 'r', ' I. ', 'Eye')).toEqual({ ok: false, code: 'too-short' });
    expect(correctionOf([], 'r', 'ad', 'AD')).toMatchObject({ ok: true, change: { item: v('AD', 'ad') } });
  });

  test('a term typed in another letter case is the term of the list: the mishearing goes to it', () => {
    expect(correctionOf([v('Kickoff', 'kick of')], 'r', 'meeting', 'kickoff')).toEqual({
      ok: true,
      change: { key: 'vocabulary', revision: 'r', index: 0, item: v('Kickoff', 'kick of', 'meeting') },
    });
    // The exact term first, when two entries differ only in case.
    expect(correctionOf([v('kickoff'), v('Kickoff')], 'r', 'meeting', 'Kickoff')).toMatchObject({
      change: { index: 1, item: v('Kickoff', 'meeting') },
    });
  });

  test('refused when the term is itself a mishearing of another term: it would never be written', () => {
    expect(correctionOf([v('LMS', 'IMS')], 'r', 'INS', 'IMS')).toEqual({
      ok: false,
      code: 'a-mishearing',
      term: 'LMS',
    });
    expect(correctionOf([v('LMS', 'ims')], 'r', 'INS', 'IMS')).toMatchObject({ code: 'a-mishearing' });
  });

  test('refused when the heard text is another term of the list', () => {
    expect(correctionOf([v('Kubernetes')], 'r', 'KUBERNETES', 'Cube')).toEqual({
      ok: false,
      code: 'a-term',
      term: 'Kubernetes',
    });
  });

  test('refused at the limits of the list', () => {
    const full = v('Kickoff', ...Array.from({ length: VOCAB_LIMITS.mishearings }, (_, i) => `m${i}`));
    expect(correctionOf([full], 'r', 'meeting', 'Kickoff')).toEqual({ ok: false, code: 'mishearings-full' });
    expect(correctionOf([], 'r', 'x'.repeat(201), 'Kickoff')).toEqual({ ok: false, code: 'too-long' });
    expect(correctionOf([], 'r', 'meeting', 'K'.repeat(201))).toEqual({ ok: false, code: 'term-too-long' });
    expect(correctionOf([], 'r', '  ', 'Kickoff')).toEqual({ ok: false, code: 'empty' });
    expect(correctionOf([], 'r', 'meeting', ' ')).toEqual({ ok: false, code: 'no-term' });
  });

  test('refused for text that is not plain text of one line', () => {
    for (const [heard, term] of [
      ['meet\ning', 'Kickoff'],
      ['meeting', 'Kick\noff'],
      ['meeting', 'Kick\roff'],
      ['meeting', 'Kick\u2028off'],
      ['meeting', 'Kick\u0000off'],
      ['mee\u001bting', 'Kickoff'],
      ['meeting', 'Kick\u0085off'],
      ['meeting', 'Kick\u202eoff'],
      ['mee\u2066ting', 'Kickoff'],
      ['meeting', 'Kickoff\u200f'],
      ['\u200emeeting', 'Kickoff'],
      ['meeting', 'Kick\u061coff'],
    ])
      expect(correctionOf([], 'r', heard as string, term as string)).toEqual({ ok: false, code: 'not-text' });
  });

  test('the terms offered: those like what is typed, each once, at most a few', () => {
    const terms = ['Ana Souza', 'Kickoff', 'Kubernetes', 'Kickoff', 'Ána'];
    expect(termsLike(terms, '')).toEqual(['Ana Souza', 'Kickoff', 'Kubernetes', 'Ána']);
    expect(termsLike(terms, 'k')).toEqual(['Kickoff', 'Kubernetes']);
    expect(termsLike(terms, ' ANA')).toEqual(['Ana Souza']);
    expect(termsLike(terms, 'Kickoff')).toEqual(['Kickoff']);
    expect(
      termsLike(
        Array.from({ length: 30 }, (_, i) => `t${i}`),
        't',
      ).length,
    ).toBe(8);
  });
});

describe('a correction saved through the settings', () => {
  const STARTED = '2026-11-24T15:00:00-03:00';
  const PHRASES: Phrase[] = [
    { channel: 'others', start: 1, end: 3, text: 'good morning, we can start the meeting now' },
    { channel: 'others', start: 3.2, end: 5, text: 'good morning, we can start the meeting now' },
    { channel: 'me', start: 6, end: 8, text: 'bom dia, vamos começar a reunião agora' },
  ];

  function setup(over: Partial<CorrectionDeps> = {}, file?: unknown) {
    const dir = mkdtempSync(join(tmpdir(), 'anotacai-correction-'));
    if (file !== undefined) writeFileSync(join(dir, 'settings.json'), JSON.stringify(file, null, 2));
    const service = createSettingsService({
      dir,
      loginItem: undefined,
      onChange: () => {},
      onError: () => {},
      now: () => new Date(5_000_000),
    });
    const reached: VocabEntry[][] = [];
    const deps: CorrectionDeps = {
      read: service.get,
      change: (change) => changeList(service, change),
      correctable: () => true,
      reaches(vocab, heard) {
        expect(heard).toBe(heard.trim());
        reached.push(vocab);
        const lines = (list: VocabEntry[]) => renderTranscript(STARTED, meetingPhrases(PHRASES, list));
        return lines(vocab) !== lines(service.current().vocabulary);
      },
      ...over,
    };
    return { service, deps, reached, dir, bytes: () => readFileSync(join(dir, 'settings.json')) };
  }

  test('a settings file that is not JSON is not written over: refused, the file byte for byte as it was', () => {
    const { dir, deps, reached, bytes } = setup();
    writeFileSync(join(dir, 'settings.json'), '{"vocabulary": [{"term": "Ana Souza", ');
    const before = bytes();
    expect(correctTranscript(deps, 'meeting', 'Kickoff')).toEqual({ ok: false, code: 'settings-unreadable' });
    expect(reached).toEqual([]);
    expect(bytes().equals(before)).toBe(true);
  });

  test('a settings file deleted after it was seen is not made again with one entry: refused, nothing written', () => {
    const { dir, service, deps, reached } = setup({}, { vocabulary: [v('Ana Souza', 'ana sousa')] });
    expect(service.get().settings.vocabulary).toHaveLength(1);
    rmSync(join(dir, 'settings.json'));
    expect(correctTranscript(deps, 'meeting', 'Kickoff')).toEqual({ ok: false, code: 'settings-unreadable' });
    expect(reached).toEqual([]);
    expect(existsSync(join(dir, 'settings.json'))).toBe(false);
  });

  test.each([
    [
      '51 mishearings on one term',
      [v('Kickoff', ...Array.from({ length: 51 }, (_, i) => `m${i}`)), v('Ana Souza')],
    ],
    ['a term over 200 characters', [v('K'.repeat(201)), v('Ana Souza', 'ana sousa')]],
    ['over 2000 entries', Array.from({ length: 2001 }, (_, i) => v(`T${i}`))],
  ])(
    'a vocabulary edited by hand past its limits (%s) is not written over: the file stays byte for byte',
    (_what, vocabulary) => {
      const { service, deps, reached, bytes } = setup({}, { vocabulary });
      // The settings read it as an empty list, with a problem: a change made from that would keep one entry.
      expect(service.get()).toMatchObject({ settings: { vocabulary: [] }, problems: ['vocabulary'] });
      const before = bytes();
      expect(correctTranscript(deps, 'meeting', 'Kickoff')).toEqual({
        ok: false,
        code: 'settings-unreadable',
      });
      expect(reached).toEqual([]);
      expect(bytes().equals(before)).toBe(true);
    },
  );

  test('saved as the Settings page saves an entry: every phrase of the meeting is then written with the term', () => {
    const { service, deps } = setup();
    expect(correctTranscript(deps, 'meeting', 'Kickoff')).toEqual({ ok: true });
    expect(service.current().vocabulary).toEqual([v('Kickoff', 'meeting')]);
    const text = renderTranscript(STARTED, meetingPhrases(PHRASES, service.current().vocabulary));
    expect(text.split('\n')).toEqual([
      '[00:00:01] Others: good morning, we can start the Kickoff now good morning, we can start the Kickoff now',
      '[00:00:06] Me: bom dia, vamos começar a reunião agora',
    ]);
    // A second word for the same term goes to the same entry.
    expect(correctTranscript(deps, 'reunião', 'Kickoff')).toEqual({ ok: true });
    expect(service.current().vocabulary).toEqual([v('Kickoff', 'meeting', 'reunião')]);
  });

  test('the file the correction makes keeps its Transcript format and the owner’s notes as they were', () => {
    const vocab = [v('[00:00:01] Me: ## <!-- anotacai:transcript --> ```', 'meeting')];
    const transcript = renderTranscript(STARTED, meetingPhrases(PHRASES, vocab));
    const front = {
      id: 's1',
      title: 'Weekly',
      start: STARTED,
      source: 'adhoc' as const,
      attendees: [],
      languages: [],
      speakers: [],
      summary: 'off' as const,
    };
    // serializeMeeting throws transcript-format for a Transcript that is not one.
    const file = serializeMeeting(front, { Transcript: transcript, 'My notes': 'the meeting notes' });
    expect(readMyNotes(file)).toBe('the meeting notes');
    expect(transcript.split('\n')).toHaveLength(2);
  });

  test('refused once the transcript can no longer be written again, before anything is read or saved', () => {
    const { service, deps, reached } = setup({ correctable: () => false });
    expect(correctTranscript(deps, 'meeting', 'Kickoff')).toEqual({ ok: false, code: 'over' });
    expect(reached).toEqual([]);
    expect(service.current().vocabulary).toEqual([]);
  });

  test('refused when no line of this meeting has the text in one phrase', () => {
    const { service, deps } = setup();
    // Across two phrases of one paragraph: the vocabulary corrects a phrase at a time.
    expect(correctTranscript(deps, 'now good', 'Kickoff')).toEqual({ ok: false, code: 'not-found' });
    expect(correctTranscript(deps, 'Others', 'Kickoff')).toEqual({ ok: false, code: 'not-found' });
    expect(service.current().vocabulary).toEqual([]);
    const unread = setup({ reaches: () => undefined });
    expect(correctTranscript(unread.deps, 'meeting', 'Kickoff')).toEqual({ ok: false, code: 'unreadable' });
  });

  test('the limits of the list are those of the Settings page', () => {
    const { service, deps } = setup();
    const many = Array.from({ length: LIST_LIMITS.vocabulary }, (_, i) => v(`T${i}`));
    service.set({ vocabulary: many, revision: service.get().revision });
    expect(service.current().vocabulary).toHaveLength(LIST_LIMITS.vocabulary);
    expect(correctTranscript(deps, 'meeting', 'Kickoff')).toEqual({ ok: false, code: 'vocabulary-full' });
    // A term in the list still takes one more mishearing.
    expect(correctTranscript(deps, 'meeting', 'T3')).toEqual({ ok: true });
    expect(service.current().vocabulary[3]).toEqual(v('T3', 'meeting'));
    expect(applyVocabulary('the meeting', service.current().vocabulary)).toBe('the T3');
  });

  test('a list that changed between the read and the save is not written over', () => {
    const { service, deps } = setup();
    const stale = service.get();
    const late = { ...deps, read: () => stale };
    service.set({ vocabulary: [v('Ana Souza')], revision: stale.revision });
    expect(correctTranscript(late, 'meeting', 'Kickoff')).toEqual({ ok: false, code: 'changed' });
    expect(service.current().vocabulary).toEqual([v('Ana Souza')]);
  });
});

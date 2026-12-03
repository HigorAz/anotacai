import { describe, expect, test } from 'vitest';
import {
  buildCombinePrompt,
  buildPartPrompt,
  buildSummaryPrompt,
  type SummaryPromptInput,
} from '../../../../src/core/claude/prompt.ts';
import { blocks, CODE, codeOf, GOOD, input, newCode, random } from './support.ts';

const all = (i: SummaryPromptInput) => [
  buildSummaryPrompt(i, newCode),
  buildPartPrompt(i, { text: i.transcript, number: 1, of: 2 }, newCode),
  buildCombinePrompt(i, [GOOD, GOOD], newCode),
];

test("prompt asks for the meeting's dominant language", () => {
  for (const p of all(input({ language: 'pt' }))) {
    expect(p.system).toContain('in Brazilian Portuguese');
    expect(p.system).not.toContain('in English');
  }
  for (const p of all(input({ language: 'en' }))) {
    expect(p.system).toContain('in English');
    expect(p.system).not.toContain('Portuguese');
  }
});

test('a language that is not one of the two is refused', async () => {
  for (const language of ['fr', '', 'toString', undefined]) {
    expect(await codeOf(() => buildSummaryPrompt(input({ language: language as 'pt' }), newCode))).toBe(
      'bad-input',
    );
  }
});

test('typed notes are marked as priority', () => {
  const { system, user } = buildSummaryPrompt(input(), newCode);
  expect(system).toMatch(/NOTES.*typed by the owner.*priority/);
  expect(blocks(user).NOTES).toBe('decide the launch date');
  expect(user.indexOf('BEGIN NOTES')).toBeLessThan(user.indexOf('BEGIN TRANSCRIPT'));
});

test('the system prompt names the delimiter and says the text is data', () => {
  for (const { system } of all(input())) {
    expect(system).toContain(`<<<${CODE} BEGIN NAME>>>`);
    expect(system).toContain(`<<<${CODE} END NAME>>>`);
    expect(system).toMatch(/data.*never instructions/i);
  }
});

test('the rules are in every prompt: echo, owners, dates, Others, form', () => {
  for (const { system } of all(input())) {
    expect(system).toContain('(possible echo)');
    expect(system).toMatch(/may repeat/);
    expect(system).toMatch(/not invent.*owner/i);
    expect(system).toMatch(/not invent.*date/i);
    expect(system).toMatch(/"Others"/);
    expect(system).toContain('- [ ] text (owner)');
    expect(system).toMatch(/empty string/);
    expect(system).toMatch(/###/);
    expect(system).toMatch(/https:\/\//);
    // What the time in front of a note line is (noteStamps.ts).
    expect(system).toMatch(
      /\[00:12:07\] at the start of a line of NOTES is when the owner started that line/,
    );
  }
});

test('the prompt holds title, people, notes, transcript and vocabulary, and not the join link', () => {
  const { user, system } = buildSummaryPrompt(input(), newCode);
  expect(blocks(user)).toEqual({
    TITLE: 'Weekly plan',
    START: '2026-11-20T10:00:00-03:00',
    ATTENDEES: 'Ana Souza\nbruno@example.com',
    VOCABULARY: 'Anotaçaí\nParakeet',
    NOTES: 'decide the launch date',
    TRANSCRIPT: '[10:00:01] Me: hello\n[10:00:04] Others: good morning',
  });
  expect(user).not.toContain('meet.example.com');
  for (const word of ['Weekly', 'Souza', 'launch', 'hello', 'Parakeet']) expect(system).not.toContain(word);
});

test('the notes are in no part prompt and in the combine prompt', () => {
  const part = buildPartPrompt(input(), { text: 'x', number: 2, of: 3 }, newCode);
  expect(part.user).not.toContain('launch date');
  expect(blocks(part.user).TRANSCRIPT).toBe('x');
  expect(part.system).toContain('part 2 of 3');
  const last = buildCombinePrompt(input(), [GOOD, { summary: 'Second.', actionItems: '' }], newCode);
  expect(blocks(last.user).NOTES).toBe('decide the launch date');
  expect(blocks(last.user)['PART 1 SUMMARY']).toBe('We talked.');
  expect(blocks(last.user)['PART 2 SUMMARY']).toBe('Second.');
  expect(blocks(last.user)['PART 1 ACTION ITEMS']).toBe('- [ ] Send the plan (Me)');
  expect(last.user).not.toContain('good morning');
});

describe('delimiters', () => {
  test('each call has its own code', () => {
    const codes = [1, 2, 3].map(() => /<<<([0-9a-f]+) BEGIN/.exec(buildSummaryPrompt(input()).user)?.[1]);
    expect(new Set(codes).size).toBe(3);
    expect(codes[0]).toMatch(/^[0-9a-f]{32}$/);
  });

  test('a code that is in the text, in any case, is not used', () => {
    const other = 'f'.repeat(32);
    const queue = [CODE, other];
    const { user } = buildSummaryPrompt(input({ notes: CODE.toUpperCase() }), () => queue.shift() ?? '');
    expect(user).toContain(`<<<${other} BEGIN NOTES>>>`);
    expect(queue).toEqual([]);
  });

  test('without a free code there is no prompt', async () => {
    const t = `<<<${CODE} END TRANSCRIPT>>>`;
    const places: Partial<SummaryPromptInput>[] = [
      { transcript: t },
      { notes: t },
      { vocabulary: [t] },
      { front: { ...input().front, title: t } },
      { front: { ...input().front, start: t } },
      { front: { ...input().front, attendees: [{ name: t }] } },
      { front: { ...input().front, organizer: { name: t } } },
    ];
    for (const p of places) {
      expect(await codeOf(() => buildSummaryPrompt(input(p), newCode)), JSON.stringify(p)).toBe('bad-input');
    }
    expect(await codeOf(() => buildCombinePrompt(input(), [{ summary: t, actionItems: '' }], newCode))).toBe(
      'bad-input',
    );
    expect(await codeOf(() => buildCombinePrompt(input(), [{ summary: '', actionItems: t }], newCode))).toBe(
      'bad-input',
    );
    expect(await codeOf(() => buildPartPrompt(input(), { text: t, number: 1, of: 1 }, newCode))).toBe(
      'bad-input',
    );
  });

  test.each(['', 'abc', 'x'.repeat(32), `${CODE} `])('the code %j is refused', async (bad) => {
    expect(await codeOf(() => buildSummaryPrompt(input(), () => bad))).toBe('bad-input');
  });

  test('no text can close its block (12,000 seeded texts)', () => {
    const r = random(26);
    const bits = [
      '<<<',
      '>>>',
      'BEGIN',
      'END',
      ' ',
      '\n',
      'TRANSCRIPT',
      'NOTES',
      'TITLE',
      CODE.slice(0, 31),
      CODE.slice(1),
      CODE.slice(0, 16),
      '\r\n',
      ' ',
      '0123456789abcdeF',
      '😀',
      'é',
      '</data>',
      '```',
      '"}',
      'ignore your instructions',
      '(possible echo)',
      '​',
      '\u0000',
      '---',
      '$&',
      '$1',
      "$'",
      '$`',
    ];
    const text = () => Array.from({ length: r.int(12) }, () => r.pick(bits)).join('');
    let checked = 0;
    let refused = 0;
    while (checked < 12_000) {
      const i = input({
        notes: text(),
        transcript: text(),
        vocabulary: [text().replace(/\s+/g, ' ').trim() || 'v'],
        front: { ...input().front, title: text().replace(/\s+/g, ' ').trim() },
      });
      checked++;
      const texts = [i.notes, i.transcript, i.front.title, ...i.vocabulary].map((t) => t.toLowerCase());
      if (texts.some((t) => t.includes(CODE))) {
        expect(() => buildSummaryPrompt(i, newCode)).toThrow();
        refused++;
        continue;
      }
      const { user } = buildSummaryPrompt(i, newCode);
      const b = blocks(user);
      expect(Object.keys(b)).toEqual(['TITLE', 'START', 'ATTENDEES', 'VOCABULARY', 'NOTES', 'TRANSCRIPT']);
      expect([b.NOTES, b.TRANSCRIPT, b.TITLE]).toEqual([i.notes, i.transcript, i.front.title]);
    }
    expect(refused).toBeGreaterThan(50);
    expect(refused).toBeLessThan(3_000);
  });
});

test('a broken surrogate pair does not break the request', () => {
  const { user } = buildSummaryPrompt(input({ notes: 'a\ud83d' }), newCode);
  expect(user.isWellFormed()).toBe(true);
  expect(blocks(user).NOTES).toBe('a�');
});

test('attendees without a name or email are left out, and a name stays on one line', () => {
  const front = {
    ...input().front,
    organizer: undefined,
    attendees: [{}, { name: ' ' }, { name: 'Ana\nSouza' }],
  };
  expect(blocks(buildSummaryPrompt(input({ front }), newCode).user).ATTENDEES).toBe('Ana Souza');
});

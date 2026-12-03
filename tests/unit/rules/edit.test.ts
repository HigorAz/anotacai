import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { editProblems, previewRule } from '../../../src/core/rules/edit.ts';
import { matchRules } from '../../../src/core/rules/rules.ts';
import { UNREADABLE_RULE } from '../../../src/core/settings/schema.ts';
import { createSettingsService } from '../../../src/core/settings/service.ts';
import type { CalendarEvent, Rule } from '../../../src/shared/types.ts';

function event(id: string, title: string, over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id,
    providerId: 'graph',
    calendarId: 'work',
    title,
    start: '2026-11-24T15:00:00-03:00',
    end: '2026-11-24T16:00:00-03:00',
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    attendees: [{ name: 'Ana Souza', email: 'ana.souza@example.com' }],
    attendeesKnown: true,
    ...over,
  };
}

const never: Rule = { id: 'r1', effect: 'never-record', match: { titlePattern: 'board' } };
const badPattern = { id: 'r2', effect: 'never-record', match: { titlePattern: '   ' } };

function service(before?: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-rules-edit-'));
  if (before !== undefined) writeFileSync(join(dir, 'settings.json'), JSON.stringify(before));
  const changes: unknown[] = [];
  const s = createSettingsService({
    dir,
    loginItem: undefined,
    onChange: (next) => changes.push(next),
    onError: () => {},
    now: () => new Date(5_000_000),
  });
  return { dir, s, changes, raw: () => readFileSync(join(dir, 'settings.json'), 'utf8') };
}

describe('editProblems', () => {
  test('a usable rule passes', () => {
    expect(editProblems({ rules: [] }, { rules: [never] })).toEqual([]);
  });

  test('a new rule with an empty title pattern is refused', () => {
    expect(editProblems({ rules: [] }, { rules: [never, badPattern] })).toEqual(['rules']);
  });

  test('a rule that was already there as it is, written by hand, may stay', () => {
    expect(editProblems({ rules: [badPattern, UNREADABLE_RULE] }, { rules: [never, badPattern] })).toEqual(
      [],
    );
    // Changed, it is new.
    const changed = { ...badPattern, match: { titlePattern: '' } };
    expect(editProblems({ rules: [badPattern] }, { rules: [changed] })).toEqual(['rules']);
  });

  test('the rule of settings that could not be read may always be given back', () => {
    expect(editProblems({ rules: [] }, { rules: [UNREADABLE_RULE, never] })).toEqual([]);
  });

  test('two rules with one id are refused', () => {
    const twin = { ...never, match: { titlePattern: 'salary' } };
    expect(editProblems({ rules: [] }, { rules: [never, twin] })).toEqual(['rules']);
  });

  test('two rules written by hand with one id do not keep another rule from being saved', () => {
    const twin = { ...never, effect: 'block-summary', match: { titlePattern: 'salary' } };
    const other: Rule = { id: 'r9', effect: 'auto-record', match: { calendarId: 'work' } };
    expect(editProblems({ rules: [never, twin] }, { rules: [never, twin, other] })).toEqual([]);
    // A new one with the id of another is refused.
    expect(editProblems({ rules: [never] }, { rules: [never, { ...other, id: 'r1' }] })).toEqual(['rules']);
  });

  test('a new rule holds only an id, an effect and a match', () => {
    expect(editProblems({ rules: [] }, { rules: [{ ...never, note: 'x'.repeat(100_000) }] })).toEqual([
      'rules',
    ]);
    // One written by hand with a note of the owner's stays.
    const noted = { ...never, note: 'mine' };
    expect(editProblems({ rules: [noted] }, { rules: [noted] })).toEqual([]);
  });

  test('a Gong address must be an email address, or empty for none', () => {
    expect(editProblems({ rules: [] }, { gongAddress: 'recorder@example.com' })).toEqual([]);
    expect(editProblems({ rules: [] }, { gongAddress: '' })).toEqual([]);
    expect(editProblems({ rules: [] }, { gongAddress: 'not an address' })).toEqual(['gongAddress']);
    expect(editProblems({ rules: [] }, { gongAddress: 'a@example.com, b@example.com' })).toEqual([
      'gongAddress',
    ]);
  });

  test('what it does not judge is left to the schema', () => {
    expect(editProblems({ rules: [] }, { maxTitle: 12 })).toEqual([]);
    expect(editProblems({ rules: [] }, null)).toEqual([]);
    expect(editProblems({ rules: [] }, { rules: 'all' })).toEqual([]);
  });
});

describe('through the real settings', () => {
  test('a rule saved there changes the next decision', () => {
    const { s, changes } = service();
    const board = event('e1', 'Board Review');
    const rules = () => s.current().rules as Rule[];
    expect(matchRules(board, rules()).record).toBe('ask');
    const result = s.set({ revision: s.get().revision, rules: [never] });
    expect(result.problems).toEqual([]);
    expect(changes).toHaveLength(1);
    expect(matchRules(board, rules()).record).toBe('never');
    expect(matchRules(event('e2', 'Planning'), rules()).record).toBe('ask');
  });

  test('a bad pattern is never saved, and the file is left as it was', () => {
    const { s, changes, raw } = service({ rules: [never] });
    const before = raw();
    const result = s.set({ revision: s.get().revision, rules: [never, badPattern] });
    expect(result.problems).toEqual(['rules']);
    expect(result.settings.rules).toEqual([never]);
    expect(raw()).toBe(before);
    expect(changes).toEqual([]);
  });

  test('a stale list is refused as stale, whatever its rules', () => {
    const { s, dir } = service({ rules: [never] });
    const { revision } = s.get();
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ rules: [] }));
    expect(s.set({ revision, rules: [badPattern] }).problems).toEqual(['changed']);
  });

  test('a bad Gong address is never saved', () => {
    const { s, raw } = service({ gongAddress: 'recorder@example.com' });
    const before = raw();
    expect(s.set({ gongAddress: 'recorder at example' }).problems).toEqual(['gongAddress']);
    expect(raw()).toBe(before);
    expect(s.set({ gongAddress: 'notes@example.com' }).problems).toEqual([]);
    expect(s.current().gongAddress).toBe('notes@example.com');
  });

  test('vocabulary and retention go through the schema: unknown keys and bad values are refused', () => {
    const { s, raw } = service({ maxTitle: 20 });
    const before = raw();
    expect(
      s.set({ vocabulary: [{ term: 'Anotaçaí', mishearings: ['anotasai'], extra: 1 }] }).problems,
    ).toEqual(['vocabulary']);
    expect(s.set({ vocabulary: [{ term: '  ', mishearings: [] }] }).problems).toEqual(['vocabulary']);
    expect(s.set({ audioRetention: 'sometimes' }).problems).toEqual(['audioRetention']);
    expect(s.set({ vocabularies: [] }).problems).toEqual(['vocabularies']);
    expect(raw()).toBe(before);
    expect(s.set({ vocabulary: [{ term: 'Anotaçaí', mishearings: ['anotasai'] }] }).problems).toEqual([]);
    expect(s.set({ audioRetention: 'delete-after-transcript' }).problems).toEqual([]);
    expect(s.current()).toMatchObject({
      vocabulary: [{ term: 'Anotaçaí', mishearings: ['anotasai'] }],
      audioRetention: 'delete-after-transcript',
    });
  });
});

describe('previewRule', () => {
  const today = [
    event('e1', 'Board Review'),
    event('e2', 'Planning'),
    event('e3', 'Board Lunch', { attendees: [], attendeesKnown: false }),
  ];

  test("names today's meetings the rule matches, and those it cannot tell", () => {
    expect(previewRule(never, today)).toEqual({
      matches: [
        { id: 'e1', title: 'Board Review', start: '2026-11-24T15:00:00-03:00' },
        { id: 'e3', title: 'Board Lunch', start: '2026-11-24T15:00:00-03:00' },
      ],
      unsure: [],
    });
    expect(previewRule(never, [...today, event('e4', 'Board', { titleCut: true })]).unsure).toEqual([]);
    const byPerson: Rule = { id: 'p', effect: 'never-record', match: { attendeeDomain: 'example.com' } };
    expect(previewRule(byPerson, today)).toMatchObject({
      matches: [{ id: 'e1' }, { id: 'e2' }],
      unsure: [{ id: 'e3', title: 'Board Lunch' }],
    });
  });

  test('each effect is judged by what it does', () => {
    const effects: Rule['effect'][] = [
      'never-record',
      'auto-record',
      'full-screen-alert',
      'allow-summary',
      'block-summary',
    ];
    for (const effect of effects)
      expect(previewRule({ id: 'x', effect, match: { titlePattern: 'planning' } }, today).matches).toEqual([
        { id: 'e2', title: 'Planning', start: '2026-11-24T15:00:00-03:00' },
      ]);
  });

  test('a rule that cannot be used says why, and matches nothing', () => {
    expect(previewRule(badPattern, today)).toEqual({
      problem: 'The title pattern is empty.',
      matches: [],
      unsure: [],
    });
    expect(previewRule({ id: 'x', effect: 'never-record', match: {} }, today).problem).toBe(
      'The rule has nothing to match.',
    );
  });
});

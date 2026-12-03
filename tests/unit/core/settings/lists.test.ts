import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { argsOf } from '../../../../src/core/ipcArgs.ts';
import { RULE_LIMITS } from '../../../../src/core/rules/limits.ts';
import { ruleProblem } from '../../../../src/core/rules/rules.ts';
import { changeList, LIST_LIMITS, listKeysIn, setFromWindow } from '../../../../src/core/settings/lists.ts';
import { createSettingsService } from '../../../../src/core/settings/service.ts';

function setUp(before?: unknown) {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-lists-'));
  if (before !== undefined) writeFileSync(join(dir, 'settings.json'), JSON.stringify(before));
  const s = createSettingsService({
    dir,
    loginItem: undefined,
    onChange: () => {},
    onError: () => {},
    now: () => new Date(5_000_000),
  });
  return { s, raw: () => JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) };
}

const rule = (n: number) => ({ id: `rule-${n}`, effect: 'never-record', match: { titlePattern: `t${n}` } });
const sizeOf = (v: unknown) => JSON.stringify(v).length;

describe('the largest valid item fits the cap of its channel, every character escaped', () => {
  const worst = (n: number) => '\u0001'.repeat(n); // JSON writes each as \u0001: six characters
  // A value of that length that is otherwise right.
  const longest = (field: string, n: number) =>
    field === 'attendeeEmail' ? `${'a'.repeat(n - 12)}@example.com` : 'a'.repeat(n);

  test('a rule', () => {
    const big = {
      id: worst(RULE_LIMITS.id),
      effect: 'full-screen-alert',
      match: {
        titlePattern: worst(RULE_LIMITS.titlePattern),
        attendeeEmail: worst(RULE_LIMITS.attendeeEmail),
        attendeeDomain: worst(RULE_LIMITS.attendeeDomain),
        calendarId: worst(RULE_LIMITS.calendarId),
        eventId: worst(RULE_LIMITS.eventId),
        seriesId: worst(RULE_LIMITS.seriesId),
        starred: true,
        hasLink: true,
        minAttendees: Number.MAX_SAFE_INTEGER,
        maxAttendees: Number.MAX_SAFE_INTEGER,
      },
    };
    expect(sizeOf(big)).toBeLessThanOrEqual(LIST_LIMITS.ruleBytes);
    expect(argsOf('settings:list', [{ key: 'rules', revision: 'r', item: big }])).toBeDefined();
    // One character past a limit, and the matcher refuses it.
    for (const [field, at] of [
      ['titlePattern', RULE_LIMITS.titlePattern],
      ['attendeeEmail', RULE_LIMITS.attendeeEmail],
      ['attendeeDomain', RULE_LIMITS.attendeeDomain],
      ['calendarId', RULE_LIMITS.calendarId],
      ['eventId', RULE_LIMITS.eventId],
      ['seriesId', RULE_LIMITS.seriesId],
    ] as const)
      expect(
        ruleProblem({ id: 'x', effect: 'never-record', match: { [field]: longest(field, at + 1) } }),
      ).toMatch(/over \d+ characters/);
    for (const field of ['attendeeEmail', 'attendeeDomain', 'calendarId', 'eventId', 'seriesId'] as const)
      expect(
        ruleProblem({
          id: 'x',
          effect: 'never-record',
          match: { [field]: longest(field, RULE_LIMITS[field]) },
        }),
      ).toBeUndefined();
    expect(
      ruleProblem({ id: 'x'.repeat(RULE_LIMITS.id + 1), effect: 'never-record', match: { calendarId: 'c' } }),
    ).toBe(`The rule id is over ${RULE_LIMITS.id} characters.`);
    expect(
      argsOf('settings:list', [
        { key: 'rules', revision: 'r', item: { id: worst(Math.ceil(LIST_LIMITS.ruleBytes / 6)) } },
      ]),
    ).toBeUndefined();
  });

  test('a vocabulary entry', () => {
    const big = { term: worst(200), mishearings: Array(50).fill(worst(200)) };
    expect(sizeOf(big)).toBeLessThanOrEqual(LIST_LIMITS.vocabBytes);
    expect(argsOf('settings:list', [{ key: 'vocabulary', revision: 'r', item: big }])).toBeDefined();
    const over = { term: worst(200), mishearings: Array(60).fill(worst(200)) };
    expect(argsOf('settings:list', [{ key: 'vocabulary', revision: 'r', item: over }])).toBeUndefined();
  });

  test('the channel takes nothing else', () => {
    for (const bad of [
      { key: 'filters', revision: 'r', item: {} },
      { key: 'rules', revision: 'r' },
      { key: 'rules', revision: 'r', remove: -1 },
      { key: 'rules', revision: 'r', remove: 1.5 },
      { key: 'rules', revision: 'r', item: {}, remove: 0 },
      { key: 'rules', item: {} },
    ])
      expect(argsOf('settings:list', [bad]), JSON.stringify(bad)).toBeUndefined();
    expect(argsOf('settings:list', [{ key: 'rules', revision: 'r', remove: 0 }])).toBeDefined();
    expect(argsOf('settings:list', [{ key: 'vocabulary', revision: 'r', index: 2, item: {} }])).toBeDefined();
  });
});

describe('changeList', () => {
  test('adds, replaces and removes one item, with the revision of the list shown', () => {
    const { s, raw } = setUp({ rules: [rule(1)] });
    let r = changeList(s, { key: 'rules', revision: s.get().revision, item: rule(2) });
    expect(r.problems).toEqual([]);
    r = changeList(s, {
      key: 'rules',
      revision: r.revision,
      index: 0,
      item: { ...rule(1), effect: 'block-summary' },
    });
    expect(r.problems).toEqual([]);
    r = changeList(s, { key: 'rules', revision: r.revision, remove: 1 });
    expect(raw().rules).toEqual([{ ...rule(1), effect: 'block-summary' }]);
    const v = changeList(s, {
      key: 'vocabulary',
      revision: r.revision,
      item: { term: 'Anotaçaí', mishearings: [] },
    });
    expect(v.problems).toEqual([]);
    expect(raw().vocabulary).toEqual([{ term: 'Anotaçaí', mishearings: [] }]);
  });

  test('a stale revision or a place that is not there is refused as changed', () => {
    const { s } = setUp({ rules: [rule(1)], vocabulary: [{ term: 'Ana', mishearings: [] }] });
    const { revision } = s.get();
    expect(changeList(s, { key: 'vocabulary', revision: 'old', remove: 0 }).problems).toEqual(['changed']);
    expect(changeList(s, { key: 'vocabulary', revision, remove: 1 }).problems).toEqual(['changed']);
    expect(changeList(s, { key: 'rules', revision, index: 3, item: rule(2) }).problems).toEqual(['changed']);
    expect(s.current().vocabulary).toHaveLength(1);
  });

  test('a full list takes no more, and a list over the bounds, written by hand, can still be shortened', () => {
    const many = Array.from({ length: LIST_LIMITS.rules + 5 }, (_, i) => rule(i + 1));
    const { s, raw } = setUp({ rules: many });
    const { revision } = s.get();
    expect(changeList(s, { key: 'rules', revision, item: rule(999) }).problems).toEqual(['rules-full']);
    // Replacing one is not adding one.
    const swapped = changeList(s, { key: 'rules', revision, index: 0, item: rule(999) });
    expect(swapped.problems).toEqual([]);
    expect(changeList(s, { key: 'rules', revision: swapped.revision, remove: 0 }).problems).toEqual([]);
    expect(raw().rules).toHaveLength(LIST_LIMITS.rules + 4);

    const words = Array.from({ length: LIST_LIMITS.vocabulary }, (_, i) => ({
      term: `w${i}`,
      mishearings: [],
    }));
    const v = setUp({ vocabulary: words });
    const rev = v.s.get().revision;
    expect(
      changeList(v.s, { key: 'vocabulary', revision: rev, item: { term: 'x', mishearings: [] } }).problems,
    ).toEqual(['vocabulary-full']);
    expect(changeList(v.s, { key: 'vocabulary', revision: rev, remove: 3 }).problems).toEqual([]);
  });

  test('what the item must be is still judged by the settings: a bad rule or entry is refused', () => {
    const { s } = setUp({});
    const { revision } = s.get();
    expect(
      changeList(s, { key: 'rules', revision, item: { ...rule(1), match: { titlePattern: ' ' } } }).problems,
    ).toEqual(['rules']);
    expect(
      changeList(s, { key: 'vocabulary', revision, item: { term: '', mishearings: [] } }).problems,
    ).toEqual(['vocabulary']);
  });
});

describe('the whole list has a size', () => {
  const words = (i: number) => ({ term: `t${i}`, mishearings: Array(10).fill('x'.repeat(200)) });
  const extra = (len: number) => ({ term: 'last', mishearings: ['y'.repeat(len)] });
  // Entries, then a padding entry, so that an added `extra(room)` lands the list exactly on the bound.
  function nearBound(): { base: unknown[]; room: number } {
    const base: unknown[] = [];
    const roomOf = () => LIST_LIMITS.listBytes - sizeOf([...base, extra(0)]);
    while (roomOf() > 2500) base.push(words(base.length));
    const pad: string[] = [];
    base.push({ term: 'pad', mishearings: pad });
    while (roomOf() >= 200) pad.push('z'.repeat(Math.min(200, roomOf() - 103)));
    return { base, room: roomOf() };
  }

  test('a change that leaves the list at the bound is saved; one past it is refused', () => {
    const { base, room } = nearBound();
    expect(room).toBeGreaterThan(0);
    expect(room).toBeLessThan(200);
    expect(sizeOf([...base, extra(room)])).toBe(LIST_LIMITS.listBytes);
    const at = setUp({ vocabulary: base });
    const ok = changeList(at.s, { key: 'vocabulary', revision: at.s.get().revision, item: extra(room) });
    expect(ok.problems).toEqual([]);
    expect(sizeOf(at.raw().vocabulary)).toBe(LIST_LIMITS.listBytes);
    const past = setUp({ vocabulary: base });
    const before = past.raw();
    const no = changeList(past.s, {
      key: 'vocabulary',
      revision: past.s.get().revision,
      item: extra(room + 1),
    });
    expect(no.problems).toEqual(['vocabulary-too-large']);
    expect(past.raw()).toEqual(before);
    // A replacement that grows the list past it is refused too.
    const grown = {
      term: 't0',
      mishearings: [...Array(10).fill('x'.repeat(200)), 'w'.repeat(200), 'w'.repeat(200)],
    };
    const swap = changeList(past.s, {
      key: 'vocabulary',
      revision: past.s.get().revision,
      index: 0,
      item: grown,
    });
    expect(swap.problems).toEqual(['vocabulary-too-large']);
  });

  test('rules have the same bound', () => {
    const big = (i: number) => ({
      id: `rule-${i}`,
      effect: 'never-record',
      match: { titlePattern: 'p'.repeat(500), attendeeDomain: 'd'.repeat(250), calendarId: 'c'.repeat(1000) },
    });
    const { s } = setUp({ rules: Array.from({ length: 100 }, (_, i) => big(i)) });
    let r = s.get();
    let added = 0;
    for (let i = 100; i < 199; i++) {
      r = changeList(s, { key: 'rules', revision: r.revision, item: big(i) });
      if (r.problems.length > 0) break;
      added++;
    }
    expect(r.problems).toEqual(['rules-too-large']);
    expect(added).toBeGreaterThan(0);
    expect(sizeOf(s.current().rules)).toBeLessThanOrEqual(LIST_LIMITS.listBytes);
    expect(sizeOf([...s.current().rules, big(999)])).toBeGreaterThan(LIST_LIMITS.listBytes);
  });

  test('a list over the bound, written by hand, can still be shortened, and a replacement that shrinks it saved', () => {
    const { s, raw } = setUp({ vocabulary: Array.from({ length: 200 }, (_, i) => words(i)) });
    expect(sizeOf(raw().vocabulary)).toBeGreaterThan(LIST_LIMITS.listBytes);
    let r = changeList(s, { key: 'vocabulary', revision: s.get().revision, remove: 0 });
    expect(r.problems).toEqual([]);
    r = changeList(s, {
      key: 'vocabulary',
      revision: r.revision,
      index: 0,
      item: { term: 'short', mishearings: [] },
    });
    expect(r.problems).toEqual([]);
    const more = changeList(s, {
      key: 'vocabulary',
      revision: r.revision,
      item: { term: 'more', mishearings: [] },
    });
    expect(more.problems).toEqual(['vocabulary-too-large']);
  });
});

test('a window changes rules and vocabulary only through settings:list', () => {
  expect(listKeysIn({ rules: [] })).toEqual(['rules']);
  expect(listKeysIn({ vocabulary: [], maxTitle: 12 })).toEqual(['vocabulary']);
  expect(listKeysIn({ maxTitle: 12, gongAddress: '' })).toEqual([]);
  expect(listKeysIn(null)).toEqual([]);
});

test('settings:set from a window refuses rules and vocabulary, and saves nothing of the patch', () => {
  const { s, raw } = setUp({ maxTitle: 20 });
  const { revision } = s.get();
  const before = raw();
  expect(setFromWindow(s, { revision, rules: [rule(1)], maxTitle: 12 }, []).problems).toEqual(['rules']);
  expect(setFromWindow(s, { vocabulary: [{ term: 'Ana', mishearings: [] }] }, []).problems).toEqual([
    'vocabulary',
  ]);
  // What the other checks of the window say comes first.
  expect(setFromWindow(s, { claudePath: '/x', rules: [] }, ['claudePath']).problems).toEqual([
    'claudePath',
    'rules',
  ]);
  expect(raw()).toEqual(before);
  expect(setFromWindow(s, { maxTitle: 12 }, []).problems).toEqual([]);
  expect(raw()).toEqual({ maxTitle: 12 });
});

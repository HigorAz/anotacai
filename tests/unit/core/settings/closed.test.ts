import { expect, test } from 'vitest';
import {
  CLOSED_LINES,
  type ClosedReason,
  closedReason,
  createStartFresh,
  type Question,
} from '../../../../src/core/settings/closed.ts';
import { closedSettings, defaultSettings, UNREADABLE_RULE } from '../../../../src/core/settings/schema.ts';

const reason = (state: Parameters<typeof closedReason>[0]['state'], code?: string, rules: unknown[] = []) =>
  closedReason({
    state,
    settings: { ...defaultSettings(), rules },
    ...(code !== undefined && { cause: Object.assign(new Error(code), { code }) }),
  });

test.each([
  ['missing', undefined, 'missing'],
  ['corrupt', undefined, 'corrupt'],
  ['unreadable', 'EACCES', 'unreadable'],
  ['unreadable', 'EISDIR', 'unreadable'],
  ['unreadable', 'EBUSY', 'busy'],
  ['ok', undefined, undefined],
  ['first start', undefined, undefined],
] as const)('settings that are %s (%s) are closed as %s', (state, code, expected) => {
  expect(reason(state, code)).toBe(expected);
});

test('a rule nobody can read holds recording back in a file that can be read', () => {
  expect(reason('ok', undefined, [{ id: 'r1' }, { ...UNREADABLE_RULE }])).toBe('rules');
  expect(reason('ok', undefined, [{ id: 'r1' }])).toBeUndefined();
  expect(closedSettings().rules).toEqual([UNREADABLE_RULE]);
});

test('every line says in plain words that recording stays strict', () => {
  const reasons: ClosedReason[] = ['missing', 'corrupt', 'unreadable', 'busy', 'rules'];
  expect(Object.keys(CLOSED_LINES).toSorted()).toEqual(reasons.toSorted());
  for (const line of Object.values(CLOSED_LINES)) expect(line).toMatch(/: recording rules stay strict$/);
  expect(new Set(Object.values(CLOSED_LINES)).size).toBe(reasons.length);
});

function setUp(problems: string[], answer: () => Promise<boolean>) {
  const seen = { asked: [] as Question[], told: [] as string[], fresh: 0 };
  const run = createStartFresh({
    dir: '/data/anotacai',
    startFresh: () => {
      seen.fresh++;
      return { problems };
    },
    ask: (question) => {
      seen.asked.push(question);
      return answer();
    },
    tell: (title, message) => seen.told.push(`${title}: ${message}`),
  });
  return { seen, run };
}

test('the question says what happens and where the backups are, and yes starts fresh', async () => {
  const { seen, run } = setUp([], async () => true);
  await run();
  expect(seen).toMatchObject({ fresh: 1, told: [] });
  expect(seen.asked).toHaveLength(1);
  expect(seen.asked[0]?.detail).toContain('no recording rules');
  expect(seen.asked[0]?.detail).toContain('/data/anotacai');
});

test('no changes nothing', async () => {
  const { seen, run } = setUp(['disk'], async () => false);
  await run();
  expect(seen).toMatchObject({ fresh: 0, told: [] });
});

test('it asks once while the question is open, and again afterwards', async () => {
  const answers: ((yes: boolean) => void)[] = [];
  const { seen, run } = setUp([], () => new Promise((resolve) => answers.push(resolve)));
  const first = run();
  const again = run();
  expect(seen.asked).toHaveLength(1);
  await again;
  answers[0]?.(true);
  await first;
  const second = run();
  expect(seen.asked).toHaveLength(2);
  answers[1]?.(false);
  await second;
  expect(seen.fresh).toBe(1);
});

test('a question that fails can be asked again', async () => {
  const { seen, run } = setUp([], () => Promise.reject(new Error('no screen')));
  await expect(run()).rejects.toThrow('no screen');
  await expect(run()).rejects.toThrow('no screen');
  expect(seen).toMatchObject({ fresh: 0 });
  expect(seen.asked).toHaveLength(2);
});

test.each([
  ['missing', 'missing'],
  ['unreadable', 'cannot be read'],
  ['changed', 'changed in the meantime'],
  ['disk', 'disk'],
])('a refusal is told with its reason: %s', async (problem, words) => {
  const { seen, run } = setUp([problem], async () => true);
  await run();
  expect(seen.told).toEqual([expect.stringContaining(words)]);
});

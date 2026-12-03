import { expect, test } from 'vitest';
import { argsOf } from '../../../../src/core/ipcArgs.ts';
import { SettingsSchema } from '../../../../src/core/settings/schema.ts';

const big = (n: number) => 'x'.repeat(n);

test('a patch from a window over 64 KB is refused before anything sees it', () => {
  expect(argsOf('settings:set', [{ gongAddress: big(20 * 1024 * 1024) }])).toBeUndefined();
  expect(argsOf('settings:set', [{ rules: [{ id: big(65 * 1024) }] }])).toBeUndefined();
  expect(argsOf('settings:set', [{ gongAddress: big(60 * 1024) }])).toBeDefined();
  // What a window can send but JSON cannot hold.
  expect(argsOf('settings:set', [{ maxTitle: 10n }])).toBeUndefined();
});

test.each([
  ['gongAddress', { gongAddress: big(321) }, { gongAddress: big(320) }],
  [
    'the app id',
    { calendars: { graph: { clientId: big(101) } } },
    { calendars: { graph: { clientId: big(100) } } },
  ],
  [
    'the tenant',
    { calendars: { graph: { tenant: big(257) } } },
    { calendars: { graph: { tenant: big(256) } } },
  ],
  ['the meetings folder', { meetingsFolder: `/${big(1024)}` }, { meetingsFolder: `/${big(1023)}` }],
  ['the daily folder', { dailyFolder: `/${big(1024)}` }, { dailyFolder: `/${big(1023)}` }],
  ['a hidden calendar', { calendars: { hiddenIds: [big(1025)] } }, { calendars: { hiddenIds: [big(1024)] } }],
])('%s has a longest value', (_, over, under) => {
  expect(SettingsSchema.safeParse(over).success).toBe(false);
  expect(SettingsSchema.safeParse(under).success).toBe(true);
});

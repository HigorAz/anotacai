import { expect, test } from 'vitest';
import { defaultSettings, notesFolders, SettingsSchema } from '../../../../src/core/settings/schema.ts';
import { patchSettings } from '../../../../src/core/settings/store.ts';

test('a daily folder set to null is the default again, which may be made', () => {
  const cleared = SettingsSchema.parse({ dailyFolder: null });
  expect(notesFolders(cleared, 'darwin', '/Users/ana')).toMatchObject({
    daily: '/Users/ana/notes/daily',
    makeDaily: true,
  });
  const set = { ...defaultSettings(), dailyFolder: '/Volumes/x/d' };
  const patched = patchSettings(set, { dailyFolder: null });
  expect(patched.problems).toEqual([]);
  expect(notesFolders(patched.settings, 'darwin', '/Users/ana').daily).toBe('/Users/ana/notes/daily');
});

test('the folders of the notes: those chosen, else the defaults, which may be made', () => {
  expect(notesFolders(defaultSettings(), 'darwin', '/Users/ana')).toEqual({
    meetings: '/Users/ana/notes/meetings',
    daily: '/Users/ana/notes/daily',
    makeDaily: true,
  });
  const chosen = { ...defaultSettings(), meetingsFolder: '/Volumes/x/m', dailyFolder: '/Volumes/x/d' };
  expect(notesFolders(chosen, 'darwin', '/Users/ana')).toEqual({
    meetings: '/Volumes/x/m',
    daily: '/Volumes/x/d',
    makeDaily: false,
  });
  expect(notesFolders(defaultSettings(), 'win32', 'C:\\Users\\ana')).toEqual({
    meetings: 'C:\\Users\\ana\\Anotacai\\meetings',
    daily: 'C:\\Users\\ana\\Anotacai\\daily',
    makeDaily: true,
  });
});

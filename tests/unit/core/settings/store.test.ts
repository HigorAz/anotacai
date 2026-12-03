import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { DEFAULT_FILTERS } from '../../../../src/core/calendar/filters.ts';
import { closedSettings, defaultFolders, defaultSettings } from '../../../../src/core/settings/schema.ts';
import {
  type Change,
  changeSettings,
  type Disk,
  loadSettings,
  patchSettings,
  readSettings,
  readSnapshot,
  SettingsError,
  saveSettings,
  startFresh,
} from '../../../../src/core/settings/store.ts';

const dir = () => mkdtempSync(join(tmpdir(), 'anotacai-settings-'));
const put = (d: string, text: string | Uint8Array) => writeFileSync(join(d, 'settings.json'), text);
const raw = (d: string) => JSON.parse(readFileSync(join(d, 'settings.json'), 'utf8'));
const backups = (d: string) => readdirSync(d).filter((f) => f.startsWith('settings.backup-'));

test('the defaults are the values the design fixes', () => {
  expect(defaultSettings()).toMatchObject({
    reminderLeadSec: 60,
    calendarPollSec: 120,
    silenceStopSec: 60,
    stopWhenCallEnds: true,
    briefLeadMin: 10,
    audioRetention: 7,
    summaries: 'off',
    voiceMemory: false,
    callWindowNames: true,
    callWindowOpensPeople: true,
    launchAtLogin: false,
    rules: [],
    filters: DEFAULT_FILTERS,
  });
});

// The summaries switch of 2026-11-27: the three values before become two, and none of them sends more than it did.
test.each([
  ['a new install', 'off', undefined],
  ['off', 'off', 'off'],
  ['ask for each meeting', 'ask', 'ask'],
  ['always, which is asked again now,', 'ask', 'always'],
])('a settings file from before with %s reads as %s', (_, now, old) => {
  const d = dir();
  const text = JSON.stringify(old === undefined ? { maxTitle: 12 } : { maxTitle: 12, summaries: old });
  put(d, text);
  expect(readSettings(d)).toEqual({
    settings: { ...defaultSettings(), maxTitle: 12, summaries: now },
    problems: [],
  });
  // Reading writes nothing, and a save of another key keeps the value as it was written.
  expect(readFileSync(join(d, 'settings.json'), 'utf8')).toBe(text);
  changeSettings(d, { reminderLeadSec: 90 });
  expect(raw(d).summaries).toBe(old);
  expect(readSettings(d).settings.summaries).toBe(now);
  expect(backups(d)).toEqual([]);
});

test('summaries default to the Claude Code command line and the default model, with no path yet', () => {
  expect(defaultSettings()).toMatchObject({ summaryBackend: 'cli', summaryModel: 'claude-opus-5-5' });
  expect(defaultSettings().claudePath).toBeUndefined();
});

test('briefs and the daily digest are on by default', () => {
  expect(defaultSettings()).toMatchObject({ briefs: true, digest: true });
  expect(defaultSettings().dailyFolder).toBeUndefined();
});

test('default folders per system', () => {
  expect(defaultFolders('darwin', '/Users/ana')).toEqual({
    meetings: '/Users/ana/notes/meetings',
    daily: '/Users/ana/notes/daily',
  });
  expect(defaultFolders('win32', 'C:\\Users\\ana')).toEqual({
    meetings: 'C:\\Users\\ana\\Anotacai\\meetings',
    daily: 'C:\\Users\\ana\\Anotacai\\daily',
  });
});

test('settings round-trip', () => {
  const d = dir();
  const s = {
    ...defaultSettings(),
    reminderLeadSec: 120,
    rules: [{ id: 'r1', effect: 'never-record', match: {} }],
  };
  saveSettings(d, s);
  expect(loadSettings(d)).toEqual(s);
  expect(readdirSync(d)).toEqual(['settings.json']);
});

test('no file gives the defaults and creates nothing', () => {
  const d = dir();
  expect(readSettings(d)).toEqual({ settings: defaultSettings(), problems: [] });
  expect(readdirSync(d)).toEqual([]);
});

test.each([['{ not json'], [''], ['[]'], ['null'], ['"text"']])(
  'corrupt settings fall back and back up: %j',
  (text) => {
    const d = dir();
    put(d, text);
    const { settings, problems } = readSettings(d);
    expect(settings).toEqual(closedSettings());
    expect(problems).toEqual(['file']);
    // The save is what would lose it, so the save backs it up.
    expect(readdirSync(d)).toEqual(['settings.json']);
    changeSettings(d, { maxTitle: 12 });
    expect(backups(d)).toHaveLength(1);
    expect(readFileSync(join(d, backups(d)[0] ?? ''), 'utf8')).toBe(text);
  },
);

test('one bad value does not cost the others, above all the rules', () => {
  const d = dir();
  const rules = [{ id: 'r1', effect: 'never-record', match: { titlePattern: 'salary' } }];
  put(d, JSON.stringify({ reminderLeadSec: 'soon', maxTitle: 12, rules }));
  const { settings, problems } = readSettings(d);
  expect(settings).toMatchObject({ reminderLeadSec: 60, maxTitle: 12, rules });
  expect(problems).toEqual(['reminderLeadSec']);
  changeSettings(d, { reminderLeadSec: 90 });
  expect(backups(d)).toHaveLength(1);
  expect(readFileSync(join(d, backups(d)[0] ?? ''), 'utf8')).toContain('soon');
});

test('rules are kept exactly as written, broken ones too, so the matcher can fail closed on them', () => {
  const d = dir();
  const rules = [{ effect: 'never_record' }, null, 'text', 7];
  put(d, JSON.stringify({ rules }));
  expect(loadSettings(d).rules).toEqual(rules);
});

test('rules that are not a list become one rule nobody can read, never an empty list', () => {
  const d = dir();
  put(d, JSON.stringify({ rules: { titlePattern: 'salary' } }));
  const { settings, problems } = readSettings(d);
  expect(settings.rules).toEqual([{ titlePattern: 'salary' }]);
  expect(problems).toEqual(['rules']);
});

test('keys from a newer version survive a load and a save', () => {
  const d = dir();
  put(d, JSON.stringify({ fromTheFuture: { a: 1 }, filters: { ...DEFAULT_FILTERS, newer: true } }));
  saveSettings(d, loadSettings(d));
  const saved = JSON.parse(readFileSync(join(d, 'settings.json'), 'utf8'));
  expect(saved.fromTheFuture).toEqual({ a: 1 });
  expect(saved.filters.newer).toBe(true);
});

test.each([
  ['reminderLeadSec', -1],
  ['reminderLeadSec', 1e9],
  ['reminderLeadSec', 3601],
  ['calendarPollSec', 29],
  ['calendarPollSec', 3601],
  ['silenceStopSec', 29],
  ['silenceStopSec', 3601],
  ['briefLeadMin', 0],
  ['briefLeadMin', 121],
  ['maxTitle', 4],
  ['maxTitle', 101],
  ['calendarPollSec', 0],
  ['calendarPollSec', 1.5],
  ['maxTitle', 0],
  ['audioRetention', -3],
  ['audioRetention', 'never'],
  ['summaries', 'sometimes'],
  ['voiceMemory', 'yes'],
  ['callWindowNames', 'yes'],
  ['callWindowOpensPeople', 'yes'],
  ['briefs', 'yes'],
  ['digest', 1],
  ['dailyFolder', 'daily'],
  ['filters', 'none'],
  ['filters', ['hideDeclined']],
  ['meetingsFolder', 'relative/path'],
  ['summaryBackend', 'web'],
  ['summaryModel', 'gpt'],
  ['summaryModel', 'claude opus'],
  ['claudePath', 'claude'],
])('%s = %j is refused', (key, value) => {
  const d = dir();
  put(d, JSON.stringify({ [key]: value }));
  expect(readSettings(d).problems).toEqual([key]);
});

test('a bad filter is refused by its own name', () => {
  const d = dir();
  put(d, JSON.stringify({ filters: { hideDeclined: 'no' } }));
  expect(readSettings(d).problems).toEqual(['filters.hideDeclined']);
});

test.each([
  ['reminderLeadSec', 0],
  ['reminderLeadSec', 3600],
  ['calendarPollSec', 30],
  ['calendarPollSec', 3600],
  ['silenceStopSec', 30],
  ['silenceStopSec', 3600],
  ['briefLeadMin', 1],
  ['briefLeadMin', 120],
  ['maxTitle', 5],
  ['maxTitle', 100],
])('%s = %j is accepted', (key, value) => {
  const d = dir();
  put(d, JSON.stringify({ [key]: value }));
  expect(readSettings(d)).toMatchObject({ problems: [], settings: { [key]: value } });
});

test.each([['forever'], ['delete-after-transcript'], [1], [365]])('audioRetention %j is accepted', (v) => {
  const d = dir();
  put(d, JSON.stringify({ audioRetention: v }));
  expect(readSettings(d).problems).toEqual([]);
});

test('a repeated load of the same corrupt file keeps one backup', () => {
  const d = dir();
  for (let i = 0; i < 3; i++) {
    put(d, '{ not json');
    readSettings(d);
    readSettings(d);
    changeSettings(d, { maxTitle: 12 });
  }
  expect(backups(d)).toHaveLength(1);
});

test('a byte order mark is not corruption', () => {
  const d = dir();
  put(d, '\ufeff{"maxTitle": 12}');
  expect(readSettings(d)).toMatchObject({ problems: [], settings: { maxTitle: 12 } });
});

test('a __proto__ key changes nothing', () => {
  const d = dir();
  put(d, '{"__proto__": {"reminderLeadSec": 5}, "maxTitle": 12}');
  expect(loadSettings(d)).toMatchObject({ reminderLeadSec: 60, maxTitle: 12 });
  expect(Object.getPrototypeOf(loadSettings(d))).toBe(Object.prototype);
  expect(({} as Record<string, unknown>).reminderLeadSec).toBeUndefined();
});

test('settings that cannot be read at all are not overwritten by a save', () => {
  const d = dir();
  mkdirSync(join(d, 'settings.json'));
  expect(readSettings(d)).toEqual({ settings: closedSettings(), problems: ['file'] });
  expect(() => saveSettings(d, defaultSettings())).toThrow(SettingsError);
  expect(readdirSync(d)).toEqual(['settings.json']);
});

test('saving creates the folder', () => {
  const d = join(dir(), 'a', 'b');
  saveSettings(d, defaultSettings());
  expect(loadSettings(d)).toEqual(defaultSettings());
});

test.skipIf(process.platform === 'win32')('only the owner can read the settings', () => {
  const d = dir();
  saveSettings(d, defaultSettings());
  expect(statSync(join(d, 'settings.json')).mode & 0o777).toBe(0o600);
});

test.skipIf(process.platform === 'win32')('only the owner can read a backup', () => {
  const d = dir();
  put(d, '{ not json');
  changeSettings(d, { maxTitle: 12 });
  expect(statSync(join(d, backups(d)[0] ?? '')).mode & 0o777).toBe(0o600);
});

test('a patch changes one filter and keeps the others', () => {
  const current = defaultSettings();
  const own = {
    ...current,
    filters: { ...current.filters, hideAllDay: false, calendarIds: ['a'], newer: 1 },
  };
  expect(patchSettings(own, { filters: { hideTentative: true } })).toEqual({
    settings: { ...own, filters: { ...own.filters, hideTentative: true } },
    problems: [],
  });
});

test('a patch changes only the keys it names', () => {
  const current = { ...defaultSettings(), rules: [{ id: 'r1' }], maxTitle: 12 };
  expect(patchSettings(current, { reminderLeadSec: 90 })).toEqual({
    settings: { ...current, reminderLeadSec: 90 },
    problems: [],
  });
});

test.each([
  [{ reminderLeadSec: 90, maxTitle: 'x' }, ['maxTitle']],
  [{ rules: 'none' }, ['rules']],
  [{ surprise: 1 }, ['surprise']],
  [{ rules: undefined }, ['rules']],
  [{ gongAddress: undefined }, ['gongAddress']],
  [{ filters: { calendarIds: undefined } }, ['filters.calendarIds']],
  [{ filters: undefined }, ['filters']],
  [{ filters: null }, ['filters']],
  [{ filters: [] }, ['filters']],
  [{ filters: { hideTentative: 'x' } }, ['filters.hideTentative']],
  [{ filters: { surprise: true } }, ['filters.surprise']],
  [{ constructor: 1 }, ['constructor']],
  [{ toString: 1 }, ['toString']],
  [{ filters: { constructor: true } }, ['filters.constructor']],
  [JSON.parse('{"__proto__": {"maxTitle": 12}}'), ['__proto__']],
  [JSON.parse('{"filters": {"__proto__": {"hideTentative": true}}}'), ['filters.__proto__']],
  [null, ['patch']],
  [[], ['patch']],
  ['text', ['patch']],
])('a patch with a problem changes nothing: %j', (patch, problems) => {
  const current = { ...defaultSettings(), rules: [{ id: 'r1' }] };
  expect(patchSettings(current, patch)).toEqual({ settings: current, problems });
});

const PRIVATE = {
  summaries: 'off',
  audioRetention: 'forever',
  voiceMemory: false,
  callWindowNames: false,
  callWindowOpensPeople: false,
};
const canLimit = process.platform !== 'win32' && process.getuid?.() !== 0;

test('settings nobody can trust hold back everything private', () => {
  expect(closedSettings()).toEqual({
    ...defaultSettings(),
    ...PRIVATE,
    calendars: CLOSED_CALENDARS,
    rules: closedSettings().rules,
  });
  // What the rule matcher needs to hold auto-record and summaries: one rule without an effect it knows.
  expect(closedSettings().rules).toHaveLength(1);
  expect(closedSettings().rules[0]).not.toHaveProperty('effect');
});

const LATIN1 = Buffer.from(
  '{"rules":[{"id":"r1","effect":"never-record","match":{"titlePattern":"salário"}}]}',
  'latin1',
);
const UTF16 = Buffer.from('\ufeff{"summaries":"off","maxTitle":12}', 'utf16le');
const UTF16_BARE = Buffer.from('{"summaries":"off","maxTitle":12}', 'utf16le');

test.each([
  ['Latin-1', LATIN1],
  ['UTF-16', UTF16],
  ['UTF-16 without a mark', UTF16_BARE],
])('a %s file closes everything and its bytes are backed up', (_, bytes) => {
  const d = dir();
  put(d, bytes);
  expect(readSettings(d)).toEqual({ settings: closedSettings(), problems: ['file'] });
  changeSettings(d, { maxTitle: 12 });
  expect(backups(d)).toHaveLength(1);
  expect(readFileSync(join(d, backups(d)[0] ?? '')).equals(bytes)).toBe(true);
});

test.skipIf(!canLimit)('a file nobody may read closes everything and is never overwritten', () => {
  const d = dir();
  const text = JSON.stringify({ rules: [{ id: 'r1' }], maxTitle: 12 });
  put(d, text);
  chmodSync(join(d, 'settings.json'), 0o000);
  expect(readSettings(d)).toEqual({ settings: closedSettings(), problems: ['file'] });
  let error: unknown;
  try {
    changeSettings(d, { reminderLeadSec: 90 });
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(SettingsError);
  expect((error as SettingsError).reason).toBe('unreadable');
  expect((error as SettingsError).message).toBe('unreadable (EACCES)');
  chmodSync(join(d, 'settings.json'), 0o600);
  expect(readFileSync(join(d, 'settings.json'), 'utf8')).toBe(text);
  expect(readdirSync(d)).toEqual(['settings.json']);
  // Once it can be read again, saving works and keeps what was there.
  changeSettings(d, { reminderLeadSec: 90 });
  expect(raw(d)).toEqual({ rules: [{ id: 'r1' }], maxTitle: 12, reminderLeadSec: 90 });
});

test.each([
  ['audioRetention', 5000, 'forever'],
  ['audioRetention', 'Forever', 'forever'],
  ['audioRetention', 0, 'forever'],
  ['audioRetention', null, 'forever'],
  ['summaries', 'Off', 'off'],
  ['summaries', false, 'off'],
  ['voiceMemory', 'true', false],
  ['voiceMemory', null, false],
  // On unless the owner says otherwise, and off when what the file says of it cannot be used.
  ['callWindowNames', 'true', false],
  ['callWindowNames', 1, false],
  ['callWindowOpensPeople', 'true', false],
  ['callWindowOpensPeople', 0, false],
])('an unusable privacy value closes: %s = %j', (key, value, closed) => {
  const d = dir();
  put(d, JSON.stringify({ [key]: value }));
  const { settings, problems } = readSettings(d);
  expect(settings).toEqual({ ...defaultSettings(), [key]: closed });
  expect(problems).toEqual([key]);
});

test.each([['none'], [null], [7], [false]])('rules that are %j become a list holding it', (value) => {
  const d = dir();
  put(d, JSON.stringify({ rules: value }));
  expect(readSettings(d)).toMatchObject({ settings: { rules: [value] }, problems: ['rules'] });
});

test('a single rule that is not in a list is kept and held back', () => {
  const d = dir();
  const rule = { id: 'r1', effect: 'auto-record', match: { titlePattern: 'standup' } };
  put(d, JSON.stringify({ rules: rule }));
  const { settings, problems } = readSettings(d);
  expect(settings.rules).toEqual([rule, ...closedSettings().rules]);
  expect(problems).toEqual(['rules']);
});

test('one bad filter does not cost the others', () => {
  const d = dir();
  put(
    d,
    JSON.stringify({ filters: { hideDeclined: 'no', hideAllDay: false, calendarIds: ['a'], newer: 1 } }),
  );
  const { settings, problems } = readSettings(d);
  expect(settings.filters).toEqual({ ...DEFAULT_FILTERS, hideAllDay: false, calendarIds: ['a'], newer: 1 });
  expect(problems).toEqual(['filters.hideDeclined']);
});

test('keys named after object methods are kept like any other key', () => {
  const d = dir();
  put(d, '{"constructor": 1, "toString": 2, "maxTitle": 12, "filters": {"valueOf": 3}}');
  const { settings, problems } = readSettings(d);
  expect(problems).toEqual([]);
  expect(settings.maxTitle).toBe(12);
  changeSettings(d, { maxTitle: 13 });
  expect(raw(d)).toMatchObject({ constructor: 1, toString: 2, maxTitle: 13, filters: { valueOf: 3 } });
});

test('a __proto__ key inside filters changes nothing', () => {
  const d = dir();
  put(d, '{"filters": {"__proto__": {"hideTentative": true}}}');
  const { filters } = loadSettings(d);
  expect(filters).toEqual(DEFAULT_FILTERS);
  expect(Object.getPrototypeOf(filters)).toBe(Object.prototype);
});

test('a save writes only what changed onto what is on disk', () => {
  const d = dir();
  const rules = [{ id: 'r1' }];
  put(d, JSON.stringify({ rules, summaries: 'Off', other: 1, filters: { hideAllDay: false, newer: 2 } }));
  const result = changeSettings(d, { maxTitle: 12, filters: { hideTentative: true } });
  expect(raw(d)).toEqual({
    rules,
    summaries: 'Off',
    other: 1,
    filters: { hideAllDay: false, newer: 2, hideTentative: true },
    maxTitle: 12,
  });
  expect(result).toEqual(readSnapshot(d));
  expect(result.problems).toEqual(['summaries']);
  expect(result.settings.summaries).toBe('off');
});

test('a change that is undefined never removes what is on disk', () => {
  const d = dir();
  put(d, JSON.stringify({ rules: [{ id: 'r1' }], filters: { calendarIds: ['a'] } }));
  changeSettings(d, { rules: undefined, filters: { calendarIds: undefined } });
  expect(raw(d)).toEqual({ rules: [{ id: 'r1' }], filters: { calendarIds: ['a'] } });
});

test('saving over a corrupt file keeps everything private closed, also after a restart', () => {
  const d = dir();
  put(d, '{ not json');
  const result = changeSettings(d, { maxTitle: 12 });
  expect(result.settings).toEqual({ ...closedSettings(), maxTitle: 12 });
  expect(loadSettings(d)).toEqual({ ...closedSettings(), maxTitle: 12 });
  expect(readFileSync(join(d, backups(d)[0] ?? ''), 'utf8')).toBe('{ not json');
});

// The name a backup of these bytes gets, occupied by a folder so it cannot be written.
function blockBackup(d: string, text: string, kind = 'damage'): void {
  mkdirSync(join(d, nameOf(text, kind)));
}
function nameOf(text: string, kind = 'damage'): string {
  return `settings.backup-${kind}-${createHash('sha256').update(text).digest('hex').slice(0, 16)}.json`;
}

test('a backup that cannot be written blocks the save that would lose the original', () => {
  const d = dir();
  put(d, '{ not json');
  blockBackup(d, '{ not json');
  expect(readSettings(d)).toEqual({ settings: closedSettings(), problems: ['file'] });
  expect(() => changeSettings(d, { maxTitle: 12 })).toThrow(
    expect.objectContaining({ name: 'SettingsError', reason: 'backup' }),
  );
  expect(readFileSync(join(d, 'settings.json'), 'utf8')).toBe('{ not json');
});

test('a backup that cannot be written blocks replacing a bad value, not the other keys', () => {
  const d = dir();
  const text = JSON.stringify({ rules: 'never salary', filters: { hideDeclined: 'no' } });
  put(d, text);
  blockBackup(d, text);
  for (const change of [{ rules: [] }, { filters: { hideDeclined: true } }])
    expect(() => changeSettings(d, change)).toThrow(expect.objectContaining({ reason: 'backup' }));
  expect(readFileSync(join(d, 'settings.json'), 'utf8')).toBe(text);
  changeSettings(d, { maxTitle: 12 });
  expect(raw(d)).toMatchObject({ rules: 'never salary', filters: { hideDeclined: 'no' }, maxTitle: 12 });
});

test.skipIf(!canLimit)('a backup folder that is not writable never stops the app', () => {
  const d = dir();
  put(d, '{ not json');
  chmodSync(d, 0o500);
  try {
    expect(readSettings(d)).toEqual({ settings: closedSettings(), problems: ['file'] });
    expect(() => changeSettings(d, { maxTitle: 12 })).toThrow(expect.objectContaining({ reason: 'backup' }));
  } finally {
    chmodSync(d, 0o700);
  }
  expect(readFileSync(join(d, 'settings.json'), 'utf8')).toBe('{ not json');
});

test('a backup of the right name but other content is written again', () => {
  const d = dir();
  put(d, '{ not json');
  writeFileSync(join(d, nameOf('{ not json')), '{ no');
  changeSettings(d, { maxTitle: 12 });
  expect(readFileSync(join(d, nameOf('{ not json')), 'utf8')).toBe('{ not json');
});

test('the newest 10 backups are kept, the one just needed among them', () => {
  const d = dir();
  for (let i = 1; i <= 12; i++) backup(d, i, `old ${i}`);
  for (const name of ['settings.backup-mine.json', 'settings.backup-damage-mine.json']) {
    writeFileSync(join(d, name), `the owner made ${name}`);
    utimesSync(join(d, name), 1000, 1000);
  }
  put(d, '{ not json');
  changeSettings(d, { maxTitle: 12 });
  const kept = backups(d).map((f) => readFileSync(join(d, f), 'utf8'));
  const old = Array.from({ length: 9 }, (_, i) => `old ${i + 4}`);
  const own = ['settings.backup-mine.json', 'settings.backup-damage-mine.json'].map(
    (n) => `the owner made ${n}`,
  );
  expect(kept.toSorted()).toEqual(['{ not json', ...own, ...old].toSorted());
});

test('a backup name taken by a folder does not stop the pruning', () => {
  const d = dir();
  const folder = 'settings.backup-damage-00000000.json';
  mkdirSync(join(d, folder));
  utimesSync(join(d, folder), 1000, 1000);
  for (let i = 1; i <= 12; i++) backup(d, i, 'x');
  put(d, '{ not json');
  changeSettings(d, { maxTitle: 12 });
  expect(backups(d).filter((name) => name !== folder)).toHaveLength(10);
  expect(backups(d)).toContain(folder);
});

test('an old backup that is needed again is kept although it is the oldest', () => {
  const d = dir();
  put(d, '{ not json');
  changeSettings(d, { maxTitle: 12 });
  const needed = backups(d)[0] ?? '';
  utimesSync(join(d, needed), 1000, 1000);
  for (let i = 1; i <= 12; i++) backup(d, i, 'x');
  put(d, '{ not json');
  changeSettings(d, { maxTitle: 12 });
  expect(backups(d)).toHaveLength(10);
  expect(backups(d)).toContain(needed);
});

test('a read never writes, however bad the file', () => {
  const d = dir();
  for (const text of ['{ not json', '{"summaries": "Off"}', '{"a": 1, "a": 2}', '{"Rules": []}']) {
    put(d, text);
    readSettings(d);
    expect(readdirSync(d)).toEqual(['settings.json']);
  }
});

test('a save that keeps a bad value writes no backup', () => {
  const d = dir();
  put(d, '{"summaries": "Off"}');
  for (let i = 10; i < 20; i++) changeSettings(d, { maxTitle: i });
  expect(backups(d)).toEqual([]);
  expect(raw(d).summaries).toBe('Off');
});

test('a corrupt file replaced by hand followed by 10 saves with a bad value keeps the corrupt original', () => {
  const d = dir();
  const broken = '{"rules": [{"id": "r1", "effect": "never-record"}],';
  put(d, broken);
  changeSettings(d, { maxTitle: 12 });
  put(d, '{"summaries": "Off", "rules": [{"id": "r1"}]}');
  for (let i = 10; i < 20; i++) changeSettings(d, { maxTitle: i, launchAtLogin: i % 2 === 0 });
  expect(backups(d).map((f) => readFileSync(join(d, f), 'utf8'))).toEqual([broken]);
});

function backup(d: string, at: number, text: string | Uint8Array, kind = 'damage'): void {
  const name = join(d, `settings.backup-${kind}-${at.toString(16).padStart(8, '0')}.json`);
  writeFileSync(name, text);
  utimesSync(name, 1_000_000 + at * 60, 1_000_000 + at * 60);
}
const kept = (d: string) => backups(d).map((f) => readFileSync(join(d, f), 'latin1'));

test.each([
  ['readable', '{"rules": [{"id": "r1"}]}'],
  ['misspelt', '{"Rules": [{"id": "r1"}]}'],
  ['broken', '{"rules": [{"id": "r1"}'],
  ['Latin-1', Buffer.from('{"rules": [{"id": "salário"}]}', 'latin1')],
  ['UTF-16', Buffer.from('\ufeff{"rules": [{"id": "r1"}]}', 'utf16le')],
])('pruning never removes the newest backup that holds rules, here a %s one', (_, text) => {
  const d = dir();
  backup(d, 1, '{"rules": [{"id": "older"}]}');
  backup(d, 2, text);
  for (let i = 3; i <= 14; i++) backup(d, i, i % 2 === 0 ? '{"rules": []}' : '{"other": {"rules": [1]}}');
  put(d, '{ not json');
  changeSettings(d, { maxTitle: 12 });
  // The newest 10, and this one.
  expect(kept(d)).toHaveLength(11);
  expect(kept(d)).toContain(Buffer.from(text).toString('latin1'));
  expect(kept(d).some((k) => k.includes('older'))).toBe(false);
});

function fakeDisk(platform: string, failures: string[]) {
  const slept: number[] = [];
  const written: { path: string; options: unknown }[] = [];
  let tries = 0;
  const disk: Disk = {
    platform,
    writeFile(path, data, options) {
      written.push({ path, options });
      writeFileSync(path, data, options);
    },
    rename(from, to) {
      const code = failures[tries++];
      if (code) throw Object.assign(new Error(code), { code });
      renameSync(from, to);
    },
    sleep: (ms) => slept.push(ms),
  };
  return { disk, slept, written, tries: () => tries };
}

test('the file is flushed to the disk before it takes the place of the old one', () => {
  const d = dir();
  const { disk, written } = fakeDisk('darwin', []);
  changeSettings(d, { maxTitle: 12 }, { disk });
  expect(written).toEqual([
    { path: expect.stringContaining(join(d, '.settings-')), options: { mode: 0o600, flush: true } },
  ]);
});

test.each(['EBUSY', 'EPERM', 'EACCES'])('on Windows a rename that fails with %s is tried again', (code) => {
  const d = dir();
  const { disk, slept } = fakeDisk('win32', [code, code, code]);
  changeSettings(d, { maxTitle: 12 }, { disk });
  expect(raw(d)).toEqual({ maxTitle: 12 });
  expect(slept).toHaveLength(3);
});

test('on Windows it gives up after at most 500 ms and leaves nothing behind', () => {
  const d = dir();
  put(d, '{"maxTitle": 20}');
  const { disk, slept, tries } = fakeDisk(
    'win32',
    Array.from({ length: 100 }, () => 'EBUSY'),
  );
  expect(() => changeSettings(d, { maxTitle: 12 }, { disk })).toThrow(
    expect.objectContaining({ reason: 'write', message: 'write (EBUSY)' }),
  );
  expect(slept.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(500);
  expect(tries()).toBeGreaterThan(2);
  expect(raw(d)).toEqual({ maxTitle: 20 });
  expect(readdirSync(d)).toEqual(['settings.json']);
});

test.each([
  ['win32', 'ENOSPC'],
  ['darwin', 'EACCES'],
])('%s does not wait for %s, which will not pass', (platform, code) => {
  const { disk, slept } = fakeDisk(platform, [code]);
  expect(() => changeSettings(dir(), { maxTitle: 12 }, { disk })).toThrow(
    expect.objectContaining({ reason: 'write', message: `write (${code})` }),
  );
  expect(slept).toEqual([]);
});

const bytesOf = (d: string) => readFileSync(join(d, 'settings.json'), 'utf8');
const NEVER = { id: 'r1', effect: 'never-record', match: { titlePattern: 'salary' } };

test.each([
  ['two rules blocks', `{"rules": [${JSON.stringify(NEVER)}], "maxTitle": 12, "rules": []}`],
  ['the same key twice', '{"maxTitle": 12, "maxTitle": 12}'],
  ['inside filters', '{"filters": {"hideAllDay": true, "hideAllDay": false}}'],
  ['inside a rule', '{"rules": [{"id": "r1", "effect": "never-record", "effect": "auto-record"}]}'],
  ['deep inside an unknown key', '{"future": [1, {"a": {"b": 1, "c": [], "b": 2}}]}'],
  ['written with an escape', '{"rules": [1], "r\\u0075les": []}'],
  ['with a quote in it', '{"a\\"b": 1, "a\\"b": 2}'],
  ['__proto__', '{"__proto__": 1, "__proto__": 2}'],
])('duplicate keys make the file corrupt: %s', (_, text) => {
  const d = dir();
  put(d, text);
  expect(readSettings(d)).toEqual({ settings: closedSettings(), problems: ['file'] });
  changeSettings(d, { maxTitle: 13 });
  expect(backups(d).map((f) => readFileSync(join(d, f), 'utf8'))).toEqual([text]);
  expect(loadSettings(d)).toEqual({ ...closedSettings(), maxTitle: 13 });
});

test('the same key in different objects, or as a value, is no duplicate', () => {
  const d = dir();
  put(
    d,
    '{"a": {"x": 1}, "b": {"x": 2, "a": ["x", "x"]}, "x": "a", "c": "{\\"x\\": 1, \\"x\\": 2}", "d": ["b", "b"]}',
  );
  expect(readSettings(d).problems).toEqual([]);
  // Quotes inside a key.
  put(d, '{"k\\"a": 1, "k\\"b": 2, "k\\\\": 3}');
  expect(readSettings(d).problems).toEqual([]);
});

test.each([
  ['Summaries', 'always', 'summaries', 'off'],
  ['SUMMARIES', 'off', 'summaries', 'off'],
  ['AudioRetention', 7, 'audioRetention', 'forever'],
  ['voicememory', true, 'voiceMemory', false],
  ['MaxTitle', 12, 'maxTitle', 30],
  ['Filters', { hideAllDay: false }, 'filters', DEFAULT_FILTERS],
])('%s = %j counts as an unusable %s', (wrong, value, key, closed) => {
  const d = dir();
  put(d, JSON.stringify({ [wrong]: value }));
  const { settings, problems } = readSettings(d);
  expect(settings).toEqual({ ...defaultSettings(), [key]: closed });
  expect(problems).toEqual([key]);
});

test('a privacy value written twice in different letter case is closed and reported once', () => {
  const d = dir();
  put(d, '{"Summaries": "ask", "summaries": "ask", "SUMMARIES": "ask"}');
  expect(readSettings(d)).toMatchObject({ settings: { summaries: 'off' }, problems: ['summaries'] });
  put(d, '{"summaries": "ask", "Summaries": "ask"}');
  expect(readSettings(d).settings.summaries).toBe('off');
});

test('rules under a misspelt key are kept, also beside the right one, and held back', () => {
  const d = dir();
  const [closed] = closedSettings().rules;
  put(d, JSON.stringify({ Rules: [NEVER] }));
  expect(readSettings(d)).toMatchObject({ settings: { rules: [NEVER, closed] }, problems: ['rules'] });
  for (const both of [
    { rules: [{ id: 'r2' }], RULES: [NEVER] },
    { RULES: [NEVER], rules: [{ id: 'r2' }] },
  ]) {
    put(d, JSON.stringify(both));
    const { settings, problems } = readSettings(d);
    expect(settings.rules).toEqual([{ id: 'r2' }, NEVER, closed]);
    expect(problems).toEqual(['rules']);
  }
});

test('replacing a key removes its misspelt copy, which is backed up', () => {
  const d = dir();
  const text = JSON.stringify({ Rules: [NEVER], maxTitle: 12 });
  put(d, text);
  changeSettings(d, { maxTitle: 13 });
  expect(raw(d)).toEqual({ Rules: [NEVER], maxTitle: 13 });
  expect(backups(d)).toEqual([]);
  const before = bytesOf(d);
  changeSettings(d, { rules: [NEVER] });
  expect(raw(d)).toEqual({ rules: [NEVER], maxTitle: 13 });
  expect(backups(d).map((f) => readFileSync(join(d, f), 'utf8'))).toEqual([before]);
  expect(readSettings(d).problems).toEqual([]);
});

test('a missing file is a first start only while no backup exists', () => {
  const d = dir();
  backup(d, 1, '{ not json');
  expect(readSettings(d)).toEqual({ settings: closedSettings(), problems: ['missing'] });
  expect(() => changeSettings(d, { maxTitle: 12 })).toThrow(expect.objectContaining({ reason: 'missing' }));
  expect(readdirSync(d)).toEqual(backups(d));
  rmSync(join(d, backups(d)[0] ?? ''));
  expect(readSettings(d)).toEqual({ settings: defaultSettings(), problems: [] });
  changeSettings(d, { maxTitle: 12 });
  expect(raw(d)).toEqual({ maxTitle: 12 });
});

// Making links needs a privilege on Windows.
const LINKS = process.platform !== 'win32';

test.skipIf(!LINKS)('a dangling link is unreadable, not a first start, and stays as it is', () => {
  const d = dir();
  symlinkSync(join(d, 'elsewhere.json'), join(d, 'settings.json'));
  expect(readSettings(d)).toEqual({ settings: closedSettings(), problems: ['file'] });
  expect(() => changeSettings(d, { maxTitle: 12 })).toThrow(
    expect.objectContaining({ reason: 'unreadable' }),
  );
  expect(readdirSync(d)).toEqual(['settings.json']);
  expect(readlinkSync(join(d, 'settings.json'))).toBe(join(d, 'elsewhere.json'));
});

test.skipIf(!LINKS)('a link that points at itself is unreadable', () => {
  const d = dir();
  symlinkSync(join(d, 'settings.json'), join(d, 'settings.json'));
  expect(readSettings(d).problems).toEqual(['file']);
});

test.skipIf(!LINKS)('a good link is kept and its target is written', () => {
  const d = dir();
  const other = dir();
  const target = join(other, 'mine.json');
  writeFileSync(target, '{"maxTitle": 20, "rules": [{"id": "r1"}]}');
  symlinkSync(target, join(d, 'settings.json'));
  expect(readSettings(d)).toMatchObject({ problems: [], settings: { maxTitle: 20 } });
  changeSettings(d, { maxTitle: 12 });
  expect(lstatSync(join(d, 'settings.json')).isSymbolicLink()).toBe(true);
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ maxTitle: 12, rules: [{ id: 'r1' }] });
  expect(readdirSync(other)).toEqual(['mine.json']);
  expect(readdirSync(d)).toEqual(['settings.json']);
});

test.skipIf(process.platform !== 'win32')(
  'on Windows a file held open without sharing closes everything, is never overwritten, and loads when it is free',
  async () => {
    const d = dir();
    const text = JSON.stringify({ rules: [NEVER], summaries: 'ask' });
    put(d, text);
    const script =
      "$f=[IO.File]::Open($env:LOCK_PATH,'Open','ReadWrite','None');[Console]::Out.WriteLine('locked');" +
      '[Console]::In.ReadLine();$f.Close()';
    const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, LOCK_PATH: join(d, 'settings.json') },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const exited = once(holder, 'exit');
    try {
      await once(holder.stdout, 'data');
      // Proves the lock is real.
      expect(() => bytesOf(d)).toThrow(/EBUSY|EPERM|EACCES/);
      expect(readSettings(d)).toEqual({ settings: closedSettings(), problems: ['file'] });
      expect(() => changeSettings(d, { maxTitle: 12 })).toThrow(
        expect.objectContaining({ reason: 'unreadable' }),
      );
    } finally {
      holder.stdin.write('\n');
      await exited;
    }
    expect(bytesOf(d)).toBe(text);
    expect(readdirSync(d)).toEqual(['settings.json']);
    expect(readSettings(d)).toMatchObject({
      problems: [],
      settings: { rules: [NEVER], summaries: 'ask' },
    });
    changeSettings(d, { maxTitle: 12 });
    expect(raw(d)).toEqual({ rules: [NEVER], summaries: 'ask', maxTitle: 12 });
  },
  60_000,
);

// A busy rename on Windows, with an edit by hand before the attempt of this number.
function editedDisk(at: number, edit: () => void, busy = 5) {
  let tries = 0;
  const { disk } = fakeDisk('win32', []);
  disk.rename = (from, to) => {
    if (tries++ < busy) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    renameSync(from, to);
  };
  let waits = 0;
  disk.sleep = () => {
    if (++waits === at) edit();
  };
  return disk;
}

test.each([1, 2, 3, 4, 5].flatMap((at) => [[at, 'a list'] as const, [at, 'another key'] as const]))(
  'an edit by hand in waiting step %i of a busy rename is never lost, with a patch of %s',
  (at, kind) => {
    const d = dir();
    put(d, JSON.stringify({ rules: [{ id: 'r1' }] }));
    const { revision } = readSnapshot(d);
    const byHand = JSON.stringify({ rules: [{ id: 'r1' }, { id: 'by hand' }] });
    const disk = editedDisk(at, () => put(d, byHand));
    const change = kind === 'a list' ? { rules: [{ id: 'r1' }, { id: 'r2' }] } : { maxTitle: 12 };
    expect(() => changeSettings(d, change, { disk, revision })).toThrow(
      expect.objectContaining({ name: 'SettingsError', reason: 'changed' }),
    );
    expect(readFileSync(join(d, 'settings.json'), 'utf8')).toBe(byHand);
    expect(readdirSync(d)).toEqual(['settings.json']);
  },
);

test('an edit by hand just before the first rename is never lost', () => {
  const d = dir();
  put(d, '{"maxTitle": 20}');
  const { disk } = fakeDisk('darwin', []);
  const write = disk.writeFile;
  disk.writeFile = (...args) => {
    write(...args);
    put(d, '{"maxTitle": 25}');
  };
  expect(() => changeSettings(d, { maxTitle: 12 }, { disk })).toThrow(
    expect.objectContaining({ reason: 'changed' }),
  );
  expect(raw(d)).toEqual({ maxTitle: 25 });
});

test('a busy rename without an edit still saves in the last attempt', () => {
  const d = dir();
  put(d, '{"maxTitle": 20}');
  changeSettings(d, { maxTitle: 12 }, { disk: editedDisk(0, () => {}) });
  expect(raw(d)).toEqual({ maxTitle: 12 });
});

test.each([
  ['vanishes', (d: string) => rmSync(join(d, 'settings.json')), '{"maxTitle": 20}'],
  ['appears', (d: string) => put(d, '{"maxTitle": 25}'), undefined],
])('a file that %s while the rename is busy is a change too', (_, edit, before) => {
  const d = dir();
  if (before !== undefined) put(d, before);
  const disk = editedDisk(2, () => edit(d));
  expect(() => changeSettings(d, { maxTitle: 12 }, { disk })).toThrow(
    expect.objectContaining({ reason: 'changed' }),
  );
  expect(readdirSync(d)).toEqual(before === undefined ? ['settings.json'] : []);
});

test.skipIf(!LINKS)('a link that leads elsewhere by the time of the rename is a change too', () => {
  const d = dir();
  const other = dir();
  for (const name of ['a.json', 'b.json']) writeFileSync(join(other, name), '{"maxTitle": 20}');
  symlinkSync(join(other, 'a.json'), join(d, 'settings.json'));
  const disk = editedDisk(2, () => {
    rmSync(join(d, 'settings.json'));
    symlinkSync(join(other, 'b.json'), join(d, 'settings.json'));
  });
  expect(() => changeSettings(d, { maxTitle: 12 }, { disk })).toThrow(
    expect.objectContaining({ reason: 'changed' }),
  );
  expect(readFileSync(join(other, 'a.json'), 'utf8')).toBe('{"maxTitle": 20}');
});

test.skipIf(!canLimit)('a file that cannot be read while the rename is busy is not replaced', () => {
  const d = dir();
  put(d, '{"maxTitle": 20}');
  const disk = editedDisk(1, () => chmodSync(join(d, 'settings.json'), 0o000));
  expect(() => changeSettings(d, { maxTitle: 12 }, { disk })).toThrow(
    expect.objectContaining({ reason: 'write', message: 'write (EACCES)' }),
  );
  chmodSync(join(d, 'settings.json'), 0o600);
  expect(raw(d)).toEqual({ maxTitle: 20 });
  // The scanner lets go in time: the save goes through.
  const later = editedDisk(1, () => chmodSync(join(d, 'settings.json'), 0o000), 1);
  let waits = 0;
  const { sleep } = later;
  later.sleep = (ms) => {
    sleep(ms);
    if (++waits === 3) chmodSync(join(d, 'settings.json'), 0o600);
  };
  changeSettings(d, { maxTitle: 12 }, { disk: later });
  expect(raw(d)).toEqual({ maxTitle: 12 });
});

test.skipIf(!canLimit)('a folder that cannot be searched is unreadable, not a first start', () => {
  const d = dir();
  chmodSync(d, 0o600); // may be listed, and lists no backup
  try {
    expect(readSettings(d)).toEqual({ settings: closedSettings(), problems: ['file'] });
  } finally {
    chmodSync(d, 0o700);
  }
});

test.skipIf(!canLimit)('a folder that cannot be listed may hold backups, so it is no first start', () => {
  const d = dir();
  chmodSync(d, 0o300); // may be searched, and the file is not there
  try {
    expect(readSettings(d)).toEqual({ settings: closedSettings(), problems: ['missing'] });
  } finally {
    chmodSync(d, 0o700);
  }
});

test.each([
  ['a long whole number', '{"future": 12345678901234567890}'],
  ['too large', '{"future": {"a": [1, 1e400]}}'],
  ['too small', '{"future": 1e-400}'],
  ['too many decimals', '{"future": -0.1000000000000000000001}'],
  ['inside a rule', '{"rules": [{"id": 12345678901234567890}]}'],
  ['of a known key', '{"maxTitle": 1e400}'],
])('a number that a save would change is backed up first: %s', (_, text) => {
  const d = dir();
  put(d, text);
  changeSettings(d, { reminderLeadSec: 90 });
  expect(backups(d).map((f) => readFileSync(join(d, f), 'utf8'))).toEqual([text]);
  changeSettings(d, { reminderLeadSec: 91 });
  expect(backups(d)).toHaveLength(1);
});

test('numbers that keep their value are no loss, however they are written', () => {
  const d = dir();
  put(
    d,
    '{"a": [1.0, 1.50, 5e-1, 0.50, 1e2, 1E+2, 10e-1, -0, 0.0, 0e5, 100000000000000000000, 1e21, 0.1, 5e-7, -2.5], "b": "12345678901234567890", "c\\"1e400": 1}',
  );
  changeSettings(d, { maxTitle: 12 });
  expect(backups(d)).toEqual([]);
});

test('a number that a save would change blocks it when it cannot be backed up', () => {
  const d = dir();
  const text = '{"future": 1e400}';
  put(d, text);
  blockBackup(d, text);
  expect(() => changeSettings(d, { maxTitle: 12 })).toThrow(expect.objectContaining({ reason: 'backup' }));
  expect(bytesOf(d)).toBe(text);
});

const BLOCK = { id: 'r2', effect: 'block-summary', match: { attendeeDomain: 'example.com' } };
const AUTO = { id: 'r3', effect: 'auto-record', match: { titlePattern: 'standup' } };

test.each([
  ['removes a never-record rule', { rules: [NEVER, AUTO] }, { rules: [AUTO] }],
  ['removes a block-summary rule', { rules: [BLOCK] }, { rules: [] }],
  ['removes one of two equal rules', { rules: [NEVER, NEVER] }, { rules: [NEVER] }],
  [
    'narrows a never-record rule',
    { rules: [NEVER] },
    { rules: [{ ...NEVER, match: { titlePattern: 'x' } }] },
  ],
  ['turns a never-record rule round', { rules: [NEVER] }, { rules: [{ ...NEVER, effect: 'auto-record' }] }],
  ['removes a rule nobody can read', { rules: ['never salary'] }, { rules: [] }],
  ['lets summaries ask', { summaries: 'off' }, { summaries: 'ask' }],
  ['lets summaries ask, from the default', { maxTitle: 12 }, { summaries: 'ask' }],
  ['turns voice memory on', { voiceMemory: false }, { voiceMemory: true }],
  ['turns names from the call window on', { callWindowNames: false }, { callWindowNames: true }],
  ['lets the app open People in a call', { callWindowOpensPeople: false }, { callWindowOpensPeople: true }],
  ['deletes audio after some days', { audioRetention: 'forever' }, { audioRetention: 3650 }],
  ['deletes audio sooner', { audioRetention: 30 }, { audioRetention: 7 }],
  ['deletes audio at once', { audioRetention: 1 }, { audioRetention: 'delete-after-transcript' }],
] as [string, object, Change][])('a save that %s is backed up first', (_, before, change) => {
  const d = dir();
  const text = JSON.stringify(before);
  put(d, text);
  changeSettings(d, change);
  expect(backups(d)).toEqual([nameOf(text, 'loosening')]);
  expect(readFileSync(join(d, nameOf(text, 'loosening')), 'utf8')).toBe(text);
});

test.each([
  ['adds and orders rules', { rules: [NEVER, AUTO] }, { rules: [AUTO, BLOCK, NEVER] }],
  [
    'writes a rule with its keys in another order',
    { rules: [NEVER] },
    { rules: [{ match: NEVER.match, effect: NEVER.effect, id: 'r1' }] },
  ],
  [
    'removes a rule that protects nothing',
    { rules: [AUTO, { effect: 'allow-summary' }, { effect: 'full-screen-alert' }] },
    { rules: [] },
  ],
  ['turns summaries off', { summaries: 'ask' }, { summaries: 'off' }],
  ['keeps summaries on, from the old always', { summaries: 'always' }, { summaries: 'ask' }],
  ['keeps summaries', { summaries: 'ask' }, { summaries: 'ask' }],
  ['turns voice memory off', { voiceMemory: true }, { voiceMemory: false }],
  ['turns names from the call window off', { callWindowNames: true }, { callWindowNames: false }],
  [
    'stops the app opening People in a call',
    { callWindowOpensPeople: true },
    { callWindowOpensPeople: false },
  ],
  ['keeps the opening of People as it is by default', { maxTitle: 12 }, { callWindowOpensPeople: true }],
  ['keeps names from the call window as they are by default', { maxTitle: 12 }, { callWindowNames: true }],
  ['keeps voice memory', { voiceMemory: true }, { voiceMemory: true }],
  ['keeps audio longer', { audioRetention: 'delete-after-transcript' }, { audioRetention: 1 }],
  ['keeps audio forever', { audioRetention: 3650 }, { audioRetention: 'forever' }],
  ['keeps audio as long', { audioRetention: 'forever' }, { audioRetention: 'forever' }],
  ['replaces the rule of closed settings', { rules: closedSettings().rules }, { rules: [NEVER] }],
] as [string, object, Change][])('a save that %s needs no backup', (_, before, change) => {
  const d = dir();
  put(d, JSON.stringify(before));
  changeSettings(d, change);
  expect(backups(d)).toEqual([]);
});

test('a save that loosens is blocked when it cannot be backed up', () => {
  const d = dir();
  const text = JSON.stringify({ rules: [NEVER] });
  put(d, text);
  blockBackup(d, text, 'loosening');
  expect(() => saveSettings(d, { rules: [] })).toThrow(expect.objectContaining({ reason: 'backup' }));
  expect(bytesOf(d)).toBe(text);
});

test('a corrupt file and the last good copy are both backed up, and neither prunes the other', () => {
  const d = dir();
  const good = JSON.stringify({ rules: [NEVER] });
  put(d, '');
  changeSettings(d, { maxTitle: 12 });
  const [empty = ''] = backups(d);
  utimesSync(join(d, empty), 1000, 1000);
  for (let i = 1; i <= 12; i++) backup(d, i, `{"rules": [${i}]}`);
  put(d, '');
  changeSettings(d, { maxTitle: 12 }, { lastGood: Buffer.from(good) });
  expect(backups(d)).toHaveLength(10);
  expect(kept(d)).toContain(good);
  expect(backups(d)).toContain(empty);
});

test('a last good copy that cannot be backed up blocks the save, and a file that can be read needs none', () => {
  const d = dir();
  const good = JSON.stringify({ rules: [NEVER] });
  blockBackup(d, good);
  put(d, '{"maxTitle": 20}');
  changeSettings(d, { maxTitle: 12 }, { lastGood: Buffer.from(good) });
  const loose = '{"summaries": "off"}';
  put(d, loose);
  changeSettings(d, { summaries: 'ask' }, { lastGood: Buffer.from('{"maxTitle": 7}') });
  const files = backups(d).filter((f) => statSync(join(d, f)).isFile());
  expect(files.map((f) => readFileSync(join(d, f), 'utf8'))).toEqual([loose]);
  put(d, '');
  expect(() => changeSettings(d, { maxTitle: 12 }, { lastGood: Buffer.from(good) })).toThrow(
    expect.objectContaining({ reason: 'backup' }),
  );
  expect(bytesOf(d)).toBe('');
});

test('damage and loosening are kept apart, the newest 10 of each', () => {
  const d = dir();
  for (let i = 1; i <= 12; i++) {
    backup(d, i, `damage ${i}`);
    backup(d, i, i === 2 ? '{"rules": [{"id": "loosening 2"}]}' : `loosening ${i}`, 'loosening');
  }
  put(d, '{"summaries": "off"}');
  changeSettings(d, { summaries: 'ask' });
  const ofKind = (kind: string) => backups(d).filter((name) => name.includes(`-${kind}-`));
  expect([ofKind('damage').length, ofKind('loosening').length]).toEqual([12, 10]);
  put(d, '{ not json');
  changeSettings(d, { maxTitle: 12 });
  expect([ofKind('damage').length, ofKind('loosening').length]).toEqual([10, 10]);
  for (const text of ['damage 4', 'loosening 4', '{ not json', '{"summaries": "off"}'])
    expect(kept(d)).toContain(text);
  for (const text of ['damage 3', '{"rules": [{"id": "loosening 2"}]}', 'loosening 3'])
    expect(kept(d)).not.toContain(text);
});

test('a save that loosens and loses is one backup, of damage', () => {
  const d = dir();
  const text = '{"summaries": "off", "future": 1e400}';
  put(d, text);
  changeSettings(d, { summaries: 'ask' });
  expect(backups(d)).toEqual([nameOf(text)]);
});

test('a corrupt file with rules outlives any number of saves that loosen', () => {
  const d = dir();
  const broken = `{"rules": [${JSON.stringify(NEVER)}],`;
  put(d, broken);
  changeSettings(d, { maxTitle: 12 });
  for (let i = 0; i < 12; i++) {
    put(d, JSON.stringify({ rules: [{ ...NEVER, id: `n${i}` }] }));
    changeSettings(d, { rules: [] });
  }
  expect(backups(d)).toHaveLength(11);
  expect(kept(d)).toContain(broken);
});

test.each([
  ['a list', '{"rules": [{"id": "unreadable-settings"}]}'],
  ['a misspelt list', '{"Rules": [{"id": "unreadable-settings"}]}'],
  ['a broken file', '{"rules": [ { "id" : "unreadable-settings" } , {"id": "unreadable-settings"}],'],
])('the rule of closed settings counts as no rule in a backup: %s', (_, marker) => {
  const d = dir();
  backup(d, 1, '{"rules": [{"id": "real"}]}');
  backup(d, 2, marker);
  for (let i = 3; i <= 14; i++) backup(d, i, 'x');
  put(d, '{ not json');
  changeSettings(d, { maxTitle: 12 });
  expect(kept(d)).toContain('{"rules": [{"id": "real"}]}');
  expect(kept(d)).not.toContain(marker);
});

test('a rule beside the one of closed settings is a rule', () => {
  const d = dir();
  const mixed = '{"rules": [{"id": "unreadable-settings"}, {"id": "real"}],';
  backup(d, 1, '{"rules": [{"id": "older"}]}');
  backup(d, 2, mixed);
  for (let i = 3; i <= 14; i++) backup(d, i, 'x');
  put(d, '{ not json');
  changeSettings(d, { maxTitle: 12 });
  expect(kept(d)).toContain(mixed);
  expect(kept(d)).toHaveLength(11);
});

test('bytes that are backed up again are not written again, and get a new time', () => {
  const d = dir();
  put(d, '{ not json');
  changeSettings(d, { maxTitle: 12 });
  const path = join(d, nameOf('{ not json'));
  utimesSync(path, 1000, 1000);
  put(d, '{ not json');
  const { disk, written } = fakeDisk('darwin', []);
  changeSettings(d, { maxTitle: 12 }, { disk, now: () => new Date(5_000_000) });
  // The settings, and nothing else.
  expect(written).toHaveLength(1);
  expect(statSync(path).mtimeMs).toBe(5_000_000);
  expect(backups(d)).toEqual([nameOf('{ not json')]);
});

test('of a corrupt file and the last good copy, the corrupt one is the newer backup', () => {
  const d = dir();
  const broken = `{"rules": [${JSON.stringify(NEVER)}],`;
  put(d, broken);
  const lastGood = Buffer.from('{"rules": [{"id": "good"}]}');
  const order: string[] = [];
  const { disk } = fakeDisk('darwin', []);
  disk.rename = (from, to) => {
    order.push(to);
    renameSync(from, to);
  };
  changeSettings(d, { maxTitle: 12 }, { disk, lastGood });
  expect(order.slice(0, 2)).toEqual([join(d, nameOf(lastGood.toString())), join(d, nameOf(broken))]);
});

test.skipIf(!canLimit)('backups that cannot be listed stop no save', () => {
  const d = dir();
  put(d, '{ not json');
  chmodSync(d, 0o300);
  try {
    expect(() => changeSettings(d, { maxTitle: 12 })).not.toThrow();
  } finally {
    chmodSync(d, 0o700);
  }
  expect(raw(d).maxTitle).toBe(12);
  expect(kept(d)).toEqual(['{ not json']);
});

test('a save that is refused removes no backup', () => {
  const d = dir();
  for (let i = 1; i <= 12; i++) backup(d, i, 'x');
  put(d, '{ not json');
  const { disk } = fakeDisk('darwin', ['', 'ENOSPC']);
  expect(() => changeSettings(d, { maxTitle: 12 }, { disk })).toThrow(
    expect.objectContaining({ reason: 'write' }),
  );
  expect(backups(d)).toHaveLength(13);
});

test.each(['settings.backup-0123456789abcdef.json', 'settings.backup-mine.json'])(
  'any backup makes a missing file no first start: %s',
  (name) => {
    const d = dir();
    writeFileSync(join(d, name), 'x');
    expect(readSettings(d)).toEqual({ settings: closedSettings(), problems: ['missing'] });
  },
);

test('a start without a file says what was seen, and what was seen once stays', () => {
  const d = dir();
  expect(readSnapshot(d)).toMatchObject({ state: 'first start', seen: 'folder' });
  expect(readSnapshot(d, 'file')).toMatchObject({ state: 'missing', seen: 'file' });
  const gone = join(d, 'gone');
  expect(readSnapshot(gone)).toMatchObject({ state: 'first start', seen: 'nothing' });
  expect(readSnapshot(gone, 'folder')).toMatchObject({ state: 'missing', seen: 'file' });
  put(d, '{}');
  expect(readSnapshot(d)).toMatchObject({ state: 'ok', seen: 'file' });
  put(d, '');
  expect(readSnapshot(d)).toMatchObject({ state: 'corrupt', seen: 'file' });
});

test('start fresh over a corrupt file writes the defaults and keeps every backup', () => {
  const d = dir();
  for (let i = 1; i <= 12; i++) backup(d, i, `old ${i}`);
  put(d, '{ not json');
  expect(startFresh(d, { lastGood: Buffer.from('{"maxTitle": 20}') })).toEqual(readSnapshot(d));
  expect(raw(d)).toEqual(defaultSettings());
  expect(readSettings(d)).toEqual({ settings: defaultSettings(), problems: [] });
  expect(backups(d)).toHaveLength(14);
  expect(readFileSync(join(d, nameOf('{ not json')), 'utf8')).toBe('{ not json');
  expect(readFileSync(join(d, nameOf('{"maxTitle": 20}')), 'utf8')).toBe('{"maxTitle": 20}');
});

test('start fresh works when the file is missing, and when its folder is gone too', () => {
  const d = dir();
  backup(d, 1, 'x');
  startFresh(d);
  expect(raw(d)).toEqual(defaultSettings());
  expect(kept(d)).toEqual(['x']);
  const gone = join(d, 'gone');
  startFresh(gone, { seen: 'folder', lastGood: Buffer.from('{}') });
  expect(raw(gone)).toEqual(defaultSettings());
  expect(kept(gone)).toEqual(['{}']);
});

test.each([
  ['a good file', '{"maxTitle": 20}'],
  ['a first start', undefined],
  ['an unusable value', '{"summaries": "Off"}'],
])('start fresh is refused over %s', (_, text) => {
  const d = dir();
  if (text !== undefined) put(d, text);
  expect(() => startFresh(d)).toThrow(expect.objectContaining({ reason: 'changed' }));
  expect(readdirSync(d)).toEqual(text === undefined ? [] : ['settings.json']);
});

test('start fresh ends what a save over a corrupt file left closed', () => {
  const d = dir();
  put(d, '{ not json');
  changeSettings(d, { maxTitle: 12 });
  const left = bytesOf(d);
  startFresh(d);
  expect(raw(d)).toEqual(defaultSettings());
  expect(kept(d).toSorted()).toEqual([left, '{ not json'].toSorted());
});

test('start fresh puts a file that is no file aside', () => {
  const d = dir();
  mkdirSync(join(d, 'settings.json'));
  writeFileSync(join(d, 'settings.json', 'mine'), 'x');
  startFresh(d);
  expect(raw(d)).toEqual(defaultSettings());
  const [aside = ''] = backups(d);
  expect(aside).toMatch(/^settings\.backup-damage-[0-9a-f]{32}\.json$/);
  expect(readFileSync(join(d, aside, 'mine'), 'utf8')).toBe('x');
});

test.skipIf(!canLimit)('start fresh puts a file nobody may read aside, and no save removes it', () => {
  const d = dir();
  put(d, '{"rules": [1]}');
  chmodSync(join(d, 'settings.json'), 0o000);
  startFresh(d);
  expect(raw(d)).toEqual(defaultSettings());
  const [aside = ''] = backups(d);
  utimesSync(join(d, aside), 1000, 1000);
  for (let i = 1; i <= 12; i++) backup(d, i, 'x');
  put(d, '{ not json');
  changeSettings(d, { maxTitle: 12 });
  expect(backups(d)).toHaveLength(11);
  chmodSync(join(d, aside), 0o600);
  expect(readFileSync(join(d, aside), 'utf8')).toBe('{"rules": [1]}');
});

test.skipIf(!LINKS)('start fresh puts a dangling link aside, and writes the target of a good one', () => {
  const d = dir();
  symlinkSync(join(d, 'elsewhere.json'), join(d, 'settings.json'));
  startFresh(d);
  expect(readlinkSync(join(d, backups(d)[0] ?? ''))).toBe(join(d, 'elsewhere.json'));
  expect(lstatSync(join(d, 'settings.json')).isFile()).toBe(true);
  const linked = dir();
  const target = join(dir(), 'mine.json');
  writeFileSync(target, '{ not json');
  symlinkSync(target, join(linked, 'settings.json'));
  startFresh(linked);
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(defaultSettings());
  expect(lstatSync(join(linked, 'settings.json')).isSymbolicLink()).toBe(true);
});

test('start fresh is refused when the copy fails, when the file cannot be moved, and on an edit in between', () => {
  const d = dir();
  put(d, '{ not json');
  blockBackup(d, '{ not json');
  expect(() => startFresh(d)).toThrow(expect.objectContaining({ reason: 'backup' }));
  expect(bytesOf(d)).toBe('{ not json');

  const held = dir();
  mkdirSync(join(held, 'settings.json'));
  const { disk } = fakeDisk('win32', ['EBUSY']);
  expect(() => startFresh(held, { disk })).toThrow(expect.objectContaining({ reason: 'unreadable' }));
  expect(readdirSync(held)).toEqual(['settings.json']);

  for (const before of ['{ not json', undefined]) {
    const e = dir();
    if (before === undefined) mkdirSync(join(e, 'settings.json'));
    else put(e, before);
    const edited = fakeDisk('darwin', []).disk;
    const { writeFile } = edited;
    edited.writeFile = (...args) => {
      writeFile(...args);
      rmSync(join(e, 'settings.json'), { recursive: true });
      put(e, '{"maxTitle": 25}');
    };
    if (before !== undefined) writeFileSync(join(e, nameOf(before)), before);
    expect(() => startFresh(e, { disk: edited })).toThrow(expect.objectContaining({ reason: 'changed' }));
    expect(raw(e)).toEqual({ maxTitle: 25 });
  }
});

test.skipIf(!canLimit)(
  'a corrupt file that cannot be read by the time of the rename stays where it is',
  () => {
    const d = dir();
    put(d, '{ not json');
    const { disk } = fakeDisk('darwin', []);
    const { writeFile } = disk;
    disk.writeFile = (...args) => {
      writeFile(...args);
      chmodSync(join(d, 'settings.json'), 0o000);
    };
    writeFileSync(join(d, nameOf('{ not json')), '{ not json');
    expect(() => startFresh(d, { disk })).toThrow(expect.objectContaining({ reason: 'write' }));
    chmodSync(join(d, 'settings.json'), 0o600);
    expect(bytesOf(d)).toBe('{ not json');
  },
);

// ---- Calendars ----

const CLOSED_CALENDARS = { eventkit: false, hiddenIds: [], feeds: [], graph: {}, google: {} };

test('no calendar is read until the owner says so', () => {
  expect(defaultSettings().calendars).toEqual({ hiddenIds: [], feeds: [], graph: {}, google: {} });
  expect(closedSettings().calendars).toEqual(CLOSED_CALENDARS);
});

test('calendars that can be used are read as they are', () => {
  const d = dir();
  const calendars = {
    eventkit: true,
    hiddenIds: ['cal1'],
    feeds: [{ id: 'a1', name: 'Work' }],
    graph: { clientId: 'c', tenant: 't' },
  };
  put(d, JSON.stringify({ calendars }));
  expect(readSettings(d)).toMatchObject({ settings: { calendars }, problems: [] });
});

test.each<[string, unknown, string[], object]>([
  ['a switch that is none', { eventkit: 'yes' }, ['calendars.eventkit'], { eventkit: false }],
  [
    'feeds that are no list',
    { eventkit: true, feeds: {} },
    ['calendars.feeds'],
    { eventkit: true, feeds: [] },
  ],
  [
    'the same feed twice',
    {
      feeds: [
        { id: 'a', name: 'A' },
        { id: 'a', name: 'B' },
      ],
    },
    ['calendars.feeds'],
    { feeds: [] },
  ],
  [
    'a feed with its address',
    { feeds: [{ id: 'a', name: 'A', url: 'https://example.com/x' }] },
    ['calendars.feeds'],
    { feeds: [] },
  ],
  [
    'an address as a name',
    { feeds: [{ id: 'a', name: 'https://example.com/x' }] },
    ['calendars.feeds'],
    { feeds: [] },
  ],
  [
    'an id that is no name of a secret',
    { feeds: [{ id: '../a', name: 'A' }] },
    ['calendars.feeds'],
    { feeds: [] },
  ],
  ['a client id that is no text', { graph: { clientId: 1 } }, ['calendars.graph'], { graph: {} }],
  [
    'hidden calendars nobody can tell',
    { eventkit: true, hiddenIds: 'cal1' },
    ['calendars.hiddenIds'],
    CLOSED_CALENDARS,
  ],
  ['no object at all', 'all of them', ['calendars'], CLOSED_CALENDARS],
])('%s is closed and named', (_, calendars, problems, found) => {
  const d = dir();
  put(d, JSON.stringify({ calendars, rules: [{ id: 'r' }] }));
  const read = readSettings(d);
  expect(read.problems).toEqual(problems);
  expect(read.settings.calendars).toMatchObject(found);
  expect(read.settings.rules).toEqual([{ id: 'r' }]);
});

test('a key of calendars that is not known is kept in the file and goes nowhere else', () => {
  const d = dir();
  put(d, JSON.stringify({ calendars: { eventkit: true, caldav: ['x'] } }));
  expect(loadSettings(d).calendars).toEqual({
    eventkit: true,
    hiddenIds: [],
    feeds: [],
    graph: {},
    google: {},
  });
  changeSettings(d, { calendars: { eventkit: false } });
  expect(raw(d).calendars).toEqual({ eventkit: false, caldav: ['x'] });
});

test('one key of calendars is changed without the others', () => {
  const d = dir();
  put(d, JSON.stringify({ calendars: { hiddenIds: ['cal1'], feeds: [{ id: 'a', name: 'A' }] } }));
  changeSettings(d, { calendars: { eventkit: true } });
  expect(loadSettings(d).calendars).toMatchObject({
    eventkit: true,
    hiddenIds: ['cal1'],
    feeds: [{ id: 'a', name: 'A' }],
  });
});

test('a bad key of calendars in a patch is named and nothing changes', () => {
  expect(patchSettings(defaultSettings(), { calendars: { eventkit: 1, hiddenIds: ['a'] } })).toEqual({
    settings: defaultSettings(),
    problems: ['calendars.eventkit'],
  });
});

test.each([
  ['feeds', { feeds: [] }],
  ['hiddenIds', { hiddenIds: [] }],
])('the list calendars.%s is replaced only in the file it was made from', (_, calendars) => {
  const d = dir();
  put(d, JSON.stringify({ calendars: { feeds: [{ id: 'a', name: 'A' }] } }));
  const { revision } = readSnapshot(d);
  put(d, JSON.stringify({ calendars: { feeds: [{ id: 'b', name: 'B' }] } }));
  expect(() => changeSettings(d, { calendars }, { revision })).toThrow('changed');
  expect(() => changeSettings(d, { calendars: { eventkit: true } }, { revision })).not.toThrow();
});

test('a save that replaces a bad key of calendars backs the file up', () => {
  const d = dir();
  put(d, JSON.stringify({ calendars: { feeds: 'x' } }));
  changeSettings(d, { calendars: { eventkit: true } });
  expect(backups(d)).toEqual([]);
  changeSettings(d, { calendars: { feeds: [] } });
  expect(backups(d)).toHaveLength(1);
});

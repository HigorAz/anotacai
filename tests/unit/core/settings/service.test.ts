import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { CLOSED_LINES } from '../../../../src/core/settings/closed.ts';
import { closedSettings, defaultSettings, type Settings } from '../../../../src/core/settings/schema.ts';
import { createSettingsService } from '../../../../src/core/settings/service.ts';
import type { Disk } from '../../../../src/core/settings/store.ts';

const file = (dir: string) => join(dir, 'settings.json');
const raw = (dir: string) => JSON.parse(readFileSync(file(dir), 'utf8'));

const newDir = () => mkdtempSync(join(tmpdir(), 'anotacai-service-'));

function setUp(
  before?: string,
  { login = true, open = false, dir = newDir(), disk = {} as { disk?: Disk } } = {},
) {
  if (before !== undefined) writeFileSync(file(dir), before);
  const os = { open, writes: [] as boolean[], reads: 0 };
  const changes: Settings[] = [];
  const errors: string[] = [];
  const service = createSettingsService({
    dir,
    loginItem: login
      ? {
          get: () => {
            os.reads++;
            return os.open;
          },
          set: (on) => {
            os.writes.push(on);
            os.open = on;
          },
        }
      : undefined,
    onChange: (s) => changes.push(s),
    onError: (what) => errors.push(what),
    now: () => new Date(5_000_000),
    ...disk,
  });
  return { dir, os, changes, errors, service };
}

test('a change is saved, kept and told', () => {
  const { dir, service, changes } = setUp();
  const result = service.set({ maxTitle: 12 });
  expect(result).toEqual({
    settings: { ...defaultSettings(), maxTitle: 12 },
    problems: [],
    revision: expect.any(String),
  });
  expect(raw(dir)).toEqual({ maxTitle: 12 });
  expect(service.get()).toEqual(result);
  expect(changes).toEqual([result.settings]);
});

test('a rule added by hand between two saves survives and is used at once', () => {
  const { dir, service } = setUp(JSON.stringify({ rules: [{ id: 'r1' }] }));
  service.set({ maxTitle: 12 });
  writeFileSync(file(dir), JSON.stringify({ ...raw(dir), rules: [{ id: 'r1' }, { id: 'r2' }] }));
  service.set({ reminderLeadSec: 90 });
  expect(raw(dir)).toEqual({ rules: [{ id: 'r1' }, { id: 'r2' }], maxTitle: 12, reminderLeadSec: 90 });
  expect(service.get().settings.rules).toEqual([{ id: 'r1' }, { id: 'r2' }]);
});

test('a refused change saves nothing and tells nobody', () => {
  const { dir, service, changes, os } = setUp('{"maxTitle": 20}');
  const result = service.set({ maxTitle: 12, rules: undefined, launchAtLogin: true });
  expect(result.problems).toEqual(['rules']);
  expect(result.settings.maxTitle).toBe(20);
  expect(raw(dir)).toEqual({ maxTitle: 20 });
  expect(changes).toEqual([]);
  expect(os.writes).toEqual([]);
});

test('a save that fails is reported as failed and changes nothing', () => {
  const { dir, service, changes, os, errors } = setUp('{"summaries": "Off"}');
  expect(service.get().problems).toEqual(['summaries']);
  rmSync(file(dir));
  mkdirSync(file(dir)); // present, but cannot be read
  const result = service.set({ maxTitle: 12, launchAtLogin: true });
  expect(result.problems).toEqual(['unreadable']);
  expect(result.settings.maxTitle).toBe(30);
  expect(service.get().problems).toEqual(['file']);
  expect(service.get().settings.launchAtLogin).toBe(false);
  expect(changes).toEqual([]);
  expect(os.writes).toEqual([]);
  expect(errors).toEqual(['settings not saved']);
});

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'a file that becomes readable again ends the refusal',
  () => {
    const { dir, service } = setUp('{"maxTitle": 20}');
    chmodSync(file(dir), 0o000);
    expect(service.set({ reminderLeadSec: 90 }).problems).toEqual(['unreadable']);
    chmodSync(file(dir), 0o600);
    expect(service.set({ reminderLeadSec: 90 }).problems).toEqual([]);
    expect(raw(dir)).toEqual({ maxTitle: 20, reminderLeadSec: 90 });
  },
);

test('a good save does not hide a value that is still bad', () => {
  const { service } = setUp('{"summaries": "Off"}');
  expect(service.set({ maxTitle: 12 }).problems).toEqual([]);
  expect(service.get().problems).toEqual(['summaries']);
  service.set({ summaries: 'ask' });
  expect(service.get()).toMatchObject({ problems: [], settings: { summaries: 'ask' } });
});

test('a corrupt file starts closed', () => {
  expect(setUp('{ not json').service.get()).toMatchObject({ settings: closedSettings(), problems: ['file'] });
});

test('starting never writes the login item, whatever the file says', () => {
  const { os, service } = setUp('{"launchAtLogin": true}');
  expect(service.get().settings.launchAtLogin).toBe(false); // the system's state, not the file's
  expect(os.writes).toEqual([]);
});

test('the login item is read from the system each time', () => {
  const { os, service, changes } = setUp();
  os.open = true; // the owner changed it in the system settings
  expect(service.get().settings.launchAtLogin).toBe(true);
  service.set({ maxTitle: 12 });
  expect(changes.at(-1)?.launchAtLogin).toBe(true);
  expect(os.writes).toEqual([]);
});

test('the login item is written when the owner changes it, and only then', () => {
  const { dir, os, service } = setUp();
  expect(service.set({ launchAtLogin: true }).settings.launchAtLogin).toBe(true);
  expect(os.writes).toEqual([true]);
  expect(raw(dir).launchAtLogin).toBe(true);
  service.set({ maxTitle: 12 });
  service.set({ launchAtLogin: true });
  expect(os.writes).toEqual([true]);
  // Off in the system, on in the file: the system is what is compared.
  os.open = false;
  service.set({ launchAtLogin: true });
  expect(os.writes).toEqual([true, true]);
});

test('a login item the system refuses is reported, and the settings are still saved', () => {
  const { dir } = setUp();
  const errors: string[] = [];
  const service = createSettingsService({
    dir,
    loginItem: {
      get: () => false,
      set: () => {
        throw new Error('denied');
      },
    },
    onChange: () => {},
    onError: (what) => errors.push(what),
    now: () => new Date(),
  });
  const result = service.set({ maxTitle: 12, launchAtLogin: true });
  expect(result).toMatchObject({
    problems: ['launchAtLogin'],
    settings: { maxTitle: 12, launchAtLogin: false },
  });
  expect(raw(dir).maxTitle).toBe(12);
  expect(errors).toEqual(['login item not changed']);
});

test('a development or test build never touches the login item', () => {
  const { os, service } = setUp('{"launchAtLogin": true}', { login: false });
  expect(service.get().settings.launchAtLogin).toBe(true);
  expect(service.set({ launchAtLogin: false }).settings.launchAtLogin).toBe(false);
  expect(os).toMatchObject({ reads: 0, writes: [] });
});

const r1 = { id: 'r1', effect: 'never-record', match: { titlePattern: 'salary' } };
const r2 = { id: 'r2', effect: 'never-record', match: { titlePattern: 'board' } };

test('get reads the file again', () => {
  const { dir, service } = setUp('{"maxTitle": 20}');
  writeFileSync(file(dir), JSON.stringify({ maxTitle: 25, rules: [r1] }));
  expect(service.get()).toMatchObject({ settings: { maxTitle: 25, rules: [r1] }, problems: [] });
  expect(service.current().maxTitle).toBe(25);
});

test('a refused change answers with the file as it is now', () => {
  const { dir, service } = setUp('{"maxTitle": 20}');
  writeFileSync(file(dir), JSON.stringify({ maxTitle: 25, rules: [r1] }));
  const result = service.set({ surprise: 1 });
  expect(result).toMatchObject({ problems: ['surprise'], settings: { maxTitle: 25, rules: [r1] } });
  expect(result.revision).toBe(service.get().revision);
});

test('a list is replaced with the revision of the last get', () => {
  const { dir, service } = setUp(JSON.stringify({ rules: [r1] }));
  const { revision } = service.get();
  const result = service.set({ revision, rules: [r1, r2] });
  expect(result.problems).toEqual([]);
  // The answer carries the next one, and a revision is never stored.
  expect(service.set({ revision: result.revision, rules: [r2] }).problems).toEqual([]);
  expect(raw(dir)).toEqual({ rules: [r2] });
  expect(service.get().revision).not.toBe(revision);
});

test.each([
  ['rules', { rules: [r1] }],
  ['filters.calendarIds', { filters: { calendarIds: ['a'] } }],
])('a stale %s is refused with the fresh settings', (_, patch) => {
  const { dir, service, changes, errors } = setUp(JSON.stringify({ rules: [r1] }));
  const { revision } = service.get();
  const byHand = JSON.stringify({ rules: [r1, r2], filters: { calendarIds: ['a', 'b'] } });
  writeFileSync(file(dir), byHand);
  for (const stale of [
    { revision, ...patch },
    patch,
    { ...patch, revision: 7 },
    { ...patch, revision: undefined },
  ]) {
    const result = service.set(stale);
    expect(result.problems).toEqual(['changed']);
    expect(result.settings).toMatchObject({ rules: [r1, r2], filters: { calendarIds: ['a', 'b'] } });
    expect(result.revision).toBe(service.get().revision);
  }
  expect(readFileSync(file(dir), 'utf8')).toBe(byHand);
  expect(changes).toEqual([]);
  expect(errors).toEqual([]);
});

test('other keys need no revision, also after an edit by hand', () => {
  const { dir, service } = setUp('{"maxTitle": 20}');
  const { revision } = service.get();
  writeFileSync(file(dir), JSON.stringify({ rules: [r1] }));
  expect(service.set({ revision, maxTitle: 12, filters: { hideAllDay: false } }).problems).toEqual([]);
  expect(raw(dir)).toEqual({ rules: [r1], maxTitle: 12, filters: { hideAllDay: false } });
});

test('a list on a first start is saved with the revision of the missing file', () => {
  const { dir, service } = setUp();
  expect(service.set({ revision: service.get().revision, rules: [r1] }).problems).toEqual([]);
  expect(raw(dir)).toEqual({ rules: [r1] });
});

test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'a list made from closed settings never replaces the rules of a file that became readable',
  () => {
    const text = JSON.stringify({ rules: [r1] });
    const { dir, service } = setUp();
    writeFileSync(file(dir), text);
    chmodSync(file(dir), 0o000);
    const { revision, settings, problems } = service.get();
    expect(problems).toEqual(['file']);
    chmodSync(file(dir), 0o600);
    const result = service.set({ revision, rules: [...settings.rules, r2] });
    expect(result).toMatchObject({ problems: ['changed'], settings: { rules: [r1] } });
    expect(readFileSync(file(dir), 'utf8')).toBe(text);
  },
);

test('a file that vanishes while running closes everything and nothing is saved', () => {
  const text = JSON.stringify({ summaries: 'off', rules: [r1] });
  const { dir, service, changes, os } = setUp(text);
  rmSync(file(dir));
  const result = service.set({ maxTitle: 12, launchAtLogin: true });
  expect(result).toMatchObject({ problems: ['missing'], settings: closedSettings() });
  expect(service.get()).toMatchObject({ problems: ['missing'], settings: closedSettings() });
  expect(readdirSync(dir)).toEqual([]);
  expect(changes).toEqual([]);
  expect(os.writes).toEqual([]);
  writeFileSync(file(dir), text);
  expect(service.get()).toMatchObject({ problems: [], settings: { summaries: 'off', rules: [r1] } });
  expect(service.set({ maxTitle: 12 }).problems).toEqual([]);
  expect(raw(dir)).toEqual({ summaries: 'off', rules: [r1], maxTitle: 12 });
});

test('a file the app wrote itself counts as read', () => {
  const { dir, service } = setUp();
  service.set({ maxTitle: 12 });
  rmSync(file(dir));
  expect(service.get().problems).toEqual(['missing']);
});

test('deleting the backups of a missing file opens nothing until a restart', () => {
  const { dir, service } = setUp('{ not json');
  service.set({ maxTitle: 12 });
  rmSync(file(dir));
  expect(service.get().problems).toEqual(['missing']);
  for (const name of readdirSync(dir)) rmSync(join(dir, name));
  expect(service.get()).toMatchObject({ problems: ['missing'], settings: closedSettings() });
  expect(service.set({ maxTitle: 12 }).problems).toEqual(['missing']);
  const restarted = setUp(undefined, { dir }).service;
  expect(restarted.get()).toMatchObject({ problems: [], settings: defaultSettings() });
  expect(restarted.set({ maxTitle: 12 }).problems).toEqual([]);
});

test('a login item that silently stays as it was is reported', () => {
  const { dir } = setUp();
  const errors: string[] = [];
  const service = createSettingsService({
    dir,
    loginItem: { get: () => false, set: () => {} },
    onChange: () => {},
    onError: (what) => errors.push(what),
    now: () => new Date(),
  });
  expect(service.set({ launchAtLogin: true })).toMatchObject({
    problems: ['launchAtLogin'],
    settings: { launchAtLogin: false },
  });
  expect(errors).toEqual(['login item not changed']);
});

test('a listener that throws does not undo the report of a saved change', () => {
  const { dir } = setUp();
  const errors: string[] = [];
  const service = createSettingsService({
    dir,
    loginItem: undefined,
    onChange: () => {
      throw new Error('window gone');
    },
    onError: (what) => errors.push(what),
    now: () => new Date(),
  });
  expect(service.set({ maxTitle: 12 })).toMatchObject({ problems: [], settings: { maxTitle: 12 } });
  expect(raw(dir)).toEqual({ maxTitle: 12 });
  expect(errors).toEqual(['change not told']);
});

const backups = (d: string) => readdirSync(d).filter((f) => f.startsWith('settings.backup-'));
const cannotLimit = process.platform === 'win32' || process.getuid?.() === 0;

test.each([
  ['an empty', ''],
  ['a corrupt', '{ not json'],
])('%s file that then goes missing opens nothing', (_, text) => {
  const { dir, service } = setUp(text);
  expect(service.get().problems).toEqual(['file']);
  rmSync(file(dir));
  expect(service.get()).toMatchObject({ problems: ['missing'], settings: closedSettings() });
  expect(service.set({ maxTitle: 12 })).toMatchObject({
    problems: ['missing'],
    settings: closedSettings(),
  });
  expect(readdirSync(dir)).toEqual([]);
});

test.skipIf(cannotLimit)('an unreadable file that then goes missing opens nothing', () => {
  const { dir, service } = setUp();
  writeFileSync(file(dir), '{"summaries": "off"}');
  chmodSync(file(dir), 0o000);
  expect(service.get().problems).toEqual(['file']);
  rmSync(file(dir));
  expect(service.get()).toMatchObject({ problems: ['missing'], settings: closedSettings() });
  expect(service.set({ maxTitle: 12 }).problems).toEqual(['missing']);
  expect(readdirSync(dir)).toEqual([]);
});

test.each([
  ['with a file in it', '{"summaries": "off"}'],
  ['without one', undefined],
])('a folder that was there and is gone opens nothing: %s', (_, before) => {
  const { dir, service } = setUp(before);
  service.get();
  rmSync(dir, { recursive: true });
  expect(service.get()).toMatchObject({ problems: ['missing'], settings: closedSettings() });
  expect(service.set({ maxTitle: 12 }).problems).toEqual(['missing']);
  expect(existsSync(dir)).toBe(false);
  mkdirSync(dir);
  expect(service.get()).toMatchObject({ problems: ['missing'], settings: closedSettings() });
});

test('a folder that goes with its backups is not the owner asking for a fresh start', () => {
  const { dir, service } = setUp('{ not json');
  service.set({ maxTitle: 12 });
  rmSync(file(dir));
  expect(service.get().problems).toEqual(['missing']);
  rmSync(dir, { recursive: true });
  expect(service.get()).toMatchObject({ problems: ['missing'], settings: closedSettings() });
  expect(service.get().problems).toEqual(['missing']);
  mkdirSync(dir);
  expect(service.get().problems).toEqual(['missing']);
});

test('a folder that never was is a first start', () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'anotacai-service-')), 'later');
  const service = createSettingsService({
    dir,
    loginItem: undefined,
    onChange: () => {},
    onError: () => {},
    now: () => new Date(),
  });
  expect(service.get().problems).toEqual([]);
  expect(service.set({ maxTitle: 12 }).problems).toEqual([]);
  expect(raw(dir)).toEqual({ maxTitle: 12 });
});

test('an edit by hand while a rename is busy is answered with the fresh settings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-service-'));
  writeFileSync(file(dir), JSON.stringify({ rules: [r1] }));
  const byHand = JSON.stringify({ rules: [r1, r2], maxTitle: 25 });
  const changes: Settings[] = [];
  const errors: string[] = [];
  const disk: Disk = {
    platform: 'win32',
    writeFile: writeFileSync,
    rename: () => {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    },
    sleep: () => writeFileSync(file(dir), byHand),
  };
  const service = createSettingsService({
    dir,
    loginItem: undefined,
    onChange: (s) => changes.push(s),
    onError: (what) => errors.push(what),
    now: () => new Date(),
    disk,
  });
  const result = service.set({ maxTitle: 12 });
  expect(result).toMatchObject({ problems: ['changed'], settings: { rules: [r1, r2], maxTitle: 25 } });
  expect(result.revision).toBe(service.get().revision);
  expect(service.current().maxTitle).toBe(25);
  expect(readFileSync(file(dir), 'utf8')).toBe(byHand);
  expect([changes, errors]).toEqual([[], []]);
});

test.each([
  ['read', (_: ReturnType<typeof setUp>) => {}],
  ['written by the app', (s: ReturnType<typeof setUp>) => s.service.set({ maxTitle: 12 })],
])('a file emptied on disk is backed up together with the last good copy %s', (_, act) => {
  const s = setUp(JSON.stringify({ rules: [r1], summaries: 'off' }));
  s.service.get();
  act(s);
  const good = readFileSync(file(s.dir), 'utf8');
  writeFileSync(file(s.dir), '');
  expect(s.service.get()).toMatchObject({ problems: ['file'], settings: closedSettings() });
  expect(s.service.set({ reminderLeadSec: 90 }).problems).toEqual([]);
  const saved = backups(s.dir).map((f) => readFileSync(join(s.dir, f), 'utf8'));
  expect(saved.toSorted()).toEqual(['', good].toSorted());
});

test.skipIf(cannotLimit)('after an unreadable moment current is read again by itself', () => {
  const { dir, service } = setUp('{"maxTitle": 20, "summaries": "always"}');
  chmodSync(file(dir), 0o000);
  expect(service.get().settings.summaries).toBe('off');
  expect(service.current().summaries).toBe('off');
  chmodSync(file(dir), 0o600);
  expect(service.current()).toMatchObject({ maxTitle: 20, summaries: 'ask' });
});

test.each([
  ['a corrupt file', '{ not json'],
  ['a missing file', undefined],
])('after %s current is read again by itself', (_, bad) => {
  const { dir, service } = setUp('{"maxTitle": 20}');
  if (bad === undefined) rmSync(file(dir));
  else writeFileSync(file(dir), bad);
  expect(service.get().settings.maxTitle).toBe(30);
  writeFileSync(file(dir), '{"maxTitle": 20}');
  expect(service.current().maxTitle).toBe(20);
});

test('current does not read a file that was fine', () => {
  const { dir, service } = setUp('{"maxTitle": 20}');
  writeFileSync(file(dir), '{"maxTitle": 25}');
  expect(service.current().maxTitle).toBe(20);
});

test.skipIf(cannotLimit)('a folder that cannot be listed for a moment opens nothing afterwards', () => {
  const { dir, service } = setUp(JSON.stringify({ summaries: 'off', rules: [r1] }));
  rmSync(file(dir));
  chmodSync(dir, 0o300);
  expect(service.get().problems).toEqual(['missing']);
  chmodSync(dir, 0o700);
  expect(service.get()).toMatchObject({ problems: ['missing'], settings: closedSettings() });
  expect(service.current()).toEqual(closedSettings());
});

test.skipIf(cannotLimit)('a start in a folder that cannot be listed stays closed until a restart', () => {
  const dir = newDir();
  chmodSync(dir, 0o300);
  const { service } = setUp(undefined, { dir });
  expect(service.current()).toEqual(closedSettings());
  chmodSync(dir, 0o700);
  expect(service.get().problems).toEqual(['missing']);
  expect(setUp(undefined, { dir }).service.get()).toMatchObject({
    problems: [],
    settings: defaultSettings(),
  });
});

test('settings.json deleted on purpose: start fresh is the way out, and it lasts', () => {
  const { dir, service } = setUp(JSON.stringify({ rules: [r1] }));
  service.set({ revision: service.get().revision, rules: [] });
  rmSync(file(dir));
  const { service: later, changes } = setUp(undefined, { dir });
  expect(later.set({ maxTitle: 12 }).problems).toEqual(['missing']);
  const before = backups(dir);
  expect(later.startFresh()).toMatchObject({ problems: [], settings: defaultSettings() });
  expect(changes).toEqual([defaultSettings()]);
  expect(backups(dir)).toEqual(before);
  expect(later.set({ maxTitle: 12 }).problems).toEqual([]);
  expect(setUp(undefined, { dir }).service.get()).toMatchObject({ problems: [], settings: { maxTitle: 12 } });
});

test('start fresh keeps a copy of the file this run had, and never touches the login item', () => {
  const text = JSON.stringify({ rules: [r1], launchAtLogin: true });
  const { dir, service, os } = setUp(text, { open: true });
  rmSync(file(dir));
  expect(service.startFresh()).toMatchObject({ problems: [], settings: { rules: [], launchAtLogin: true } });
  expect(backups(dir).map((f) => readFileSync(join(dir, f), 'utf8'))).toEqual([text]);
  expect(os.writes).toEqual([]);
});

test('start fresh makes a folder that is gone again, with a copy of the file in it', () => {
  const { dir, service } = setUp('{"maxTitle": 20}');
  rmSync(dir, { recursive: true });
  expect(service.startFresh()).toMatchObject({ problems: [], settings: defaultSettings() });
  expect(raw(dir)).toEqual(defaultSettings());
  expect(backups(dir).map((f) => readFileSync(join(dir, f), 'utf8'))).toEqual(['{"maxTitle": 20}']);
});

test('start fresh is refused when the settings can be used again, and answers with them', () => {
  const { dir, service, changes, errors } = setUp('{ not json');
  writeFileSync(file(dir), JSON.stringify({ rules: [r1] }));
  expect(service.startFresh()).toMatchObject({ problems: ['changed'], settings: { rules: [r1] } });
  expect(raw(dir)).toEqual({ rules: [r1] });
  expect([changes, errors]).toEqual([[], []]);
});

test('a start fresh that fails after it made the folder opens nothing', () => {
  const disk: Disk = {
    platform: 'darwin',
    writeFile: () => {
      throw Object.assign(new Error('full'), { code: 'ENOSPC' });
    },
    rename: () => {},
    sleep: () => {},
  };
  const { dir, service, errors } = setUp(undefined, { disk: { disk } });
  rmSync(dir, { recursive: true });
  expect(service.startFresh()).toMatchObject({ problems: ['disk'], settings: closedSettings() });
  expect(existsSync(dir)).toBe(true);
  expect(service.get()).toMatchObject({ problems: ['missing'], settings: closedSettings() });
  expect(errors).toEqual(['settings not saved']);
});

test('a save that the disk does not take says so', () => {
  const full = () => {
    throw Object.assign(new Error('full'), { code: 'ENOSPC' });
  };
  const disk: Disk = { platform: 'darwin', writeFile: writeFileSync, rename: full, sleep: () => {} };
  expect(setUp('{"maxTitle": 20}', { disk: { disk } }).service.set({ maxTitle: 12 }).problems).toEqual([
    'disk',
  ]);
  // The backup fails before the save.
  expect(setUp('{ not json', { disk: { disk } }).service.set({ maxTitle: 12 }).problems).toEqual(['disk']);
});

test('a backup that is used again gets the time of the app', () => {
  const { dir, service } = setUp('{ not json');
  service.set({ maxTitle: 12 });
  writeFileSync(file(dir), '{ not json');
  service.set({ maxTitle: 13 });
  const times = backups(dir).map((name) => statSync(join(dir, name)).mtimeMs);
  expect(times).toContain(5_000_000);
});

test('the menu line follows what was read last, until start fresh', () => {
  const { dir, service } = setUp('{"maxTitle": 20}');
  expect(service.notice()).toBeUndefined();
  writeFileSync(file(dir), '{ not json');
  service.get();
  expect(service.notice()).toBe(CLOSED_LINES.corrupt);
  service.set({ maxTitle: 12 });
  // Saved, and still strict.
  expect(service.notice()).toBe(CLOSED_LINES.rules);
  rmSync(file(dir));
  service.get();
  expect(service.notice()).toBe(CLOSED_LINES.missing);
  mkdirSync(file(dir));
  service.current();
  expect(service.notice()).toBe(CLOSED_LINES.unreadable);
  service.startFresh();
  expect(service.notice()).toBeUndefined();
});

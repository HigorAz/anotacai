import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  createFeedBook,
  feedAddress,
  feedSecret,
  windowPatchProblems,
} from '../../../../src/core/calendar/feedBook.ts';
import { SecretStore } from '../../../../src/core/secrets.ts';
import { createSettingsService } from '../../../../src/core/settings/service.ts';

const ADDRESS = 'https://cal.example.com/private-token/basic.ics';

function setUp(text = '{}') {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-feeds-'));
  writeFileSync(join(dir, 'settings.json'), text);
  const told: unknown[] = [];
  const errors: unknown[] = [];
  const settings = createSettingsService({
    dir,
    loginItem: undefined,
    onChange: (next) => told.push(next.calendars.feeds),
    onError: (...args) => errors.push(args),
    now: () => new Date('2026-11-25T12:00:00Z'),
  });
  const state = { available: true, before: async () => {} };
  const secrets = new SecretStore({
    dir: join(dir, 'secrets'),
    cipher: {
      available: async () => state.available,
      encrypt: async (plain) => {
        await state.before();
        return Buffer.from(plain).map((b) => b ^ 0x5a);
      },
      decrypt: async (data) => ({ text: Buffer.from(data.map((b) => b ^ 0x5a)).toString(), stale: false }),
    },
  });
  const changed: string[] = [];
  let ids = 0;
  const book = createFeedBook({
    settings,
    secrets,
    newId: () => `id-${++ids}`,
    onAddress: (id) => changed.push(id),
  });
  const file = () => readFileSync(join(dir, 'settings.json'), 'utf8');
  const address = async (id: string) => {
    const found = await secrets.read(feedSecret(id));
    return found.state === 'found' ? found.text : found.state;
  };
  return { dir, book, settings, secrets, state, changed, told, errors, file, address };
}

test.each([
  ['https://cal.example.com/a.ics', 'https://cal.example.com/a.ics'],
  ['  webcal://cal.example.com/a.ics ', 'https://cal.example.com/a.ics'],
  ['WEBCALS://cal.example.com/a.ics', 'https://cal.example.com/a.ics'],
  ['http://cal.example.com/a.ics', undefined],
  ['http://127.0.0.1/a.ics', undefined],
  ['https://ana:secret@cal.example.com/a.ics', undefined],
  ['https://ana@cal.example.com/a.ics', undefined],
  ['https://:secret@cal.example.com/a.ics', undefined],
  ['file:///etc/passwd', undefined],
  ['cal.example.com/a.ics', undefined],
  [`https://cal.example.com/${'a'.repeat(4000)}`, undefined],
  ['', undefined],
])('the address %s is kept as %s', (given, kept) => {
  expect(feedAddress(given)).toBe(kept);
});

test('a new feed: the settings get a name and an id, and the address is only in the secrets', async () => {
  const w = setUp();
  expect(await w.book.save({ name: ' Work ', address: ADDRESS })).toEqual({ problems: [], id: 'id-1' });
  expect(JSON.parse(w.file())).toEqual({ calendars: { feeds: [{ id: 'id-1', name: 'Work' }] } });
  expect(await w.address('id-1')).toBe(ADDRESS);
  expect(w.told).toEqual([[{ id: 'id-1', name: 'Work' }]]);
  const everywhere = readdirSync(w.dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(join(e.parentPath, e.name), 'latin1'))
    .join();
  expect(everywhere).not.toMatch(/private-token|cal\.example/);
  expect(JSON.stringify([w.settings.get(), w.errors])).not.toContain('private-token');
});

test('another address takes the place of the secret, and that is told', async () => {
  const w = setUp();
  await w.book.save({ name: 'Work', address: ADDRESS });
  const before = w.file();
  expect(await w.book.save({ id: 'id-1', address: 'webcal://cal.example.com/next' })).toEqual({
    problems: [],
    id: 'id-1',
  });
  expect(await w.address('id-1')).toBe('https://cal.example.com/next');
  expect(w.changed).toEqual(['id-1']);
  expect(w.file()).toBe(before);
});

test('another name leaves the address and the other feeds as they are', async () => {
  const w = setUp();
  await w.book.save({ name: 'Work', address: ADDRESS });
  await w.book.save({ name: 'Home', address: ADDRESS });
  expect(await w.book.save({ id: 'id-1', name: 'Office' })).toEqual({ problems: [], id: 'id-1' });
  expect(w.settings.get().settings.calendars.feeds).toEqual([
    { id: 'id-1', name: 'Office' },
    { id: 'id-2', name: 'Home' },
  ]);
  expect(await w.address('id-1')).toBe(ADDRESS);
  expect(w.changed).toEqual([]);
});

test('a removed feed takes its address with it', async () => {
  const w = setUp();
  await w.book.save({ name: 'Work', address: ADDRESS });
  expect(await w.book.remove('id-1')).toEqual({ problems: [], id: 'id-1' });
  expect(w.settings.get().settings.calendars.feeds).toEqual([]);
  expect(await w.address('id-1')).toBe('absent');
});

test.each<[unknown, string]>([
  [{ address: ADDRESS }, 'name'],
  [{ name: '   ', address: ADDRESS }, 'name'],
  [{ name: ADDRESS, address: ADDRESS }, 'name'],
  [{ name: 'a'.repeat(101), address: ADDRESS }, 'name'],
  [{ name: 1, address: ADDRESS }, 'name'],
  [{ name: 'Work' }, 'address'],
  [{ name: 'Work', address: 'http://cal.example.com/a' }, 'address'],
  [{ name: 'Work', address: {} }, 'address'],
  [{ id: 'nobody', name: 'Work', address: ADDRESS }, 'id'],
  [{ id: '../x', name: 'Work', address: ADDRESS }, 'id'],
  [null, 'name'],
  ['Work', 'name'],
])('%j is refused and nothing is written', async (change, problem) => {
  const w = setUp();
  expect(await w.book.save(change)).toEqual({ problems: [problem] });
  expect(w.file()).toBe('{}');
  expect(readdirSync(w.dir)).toEqual(['settings.json']);
});

test.each([undefined, 1, '', '../x', 'feed_1', 'A', {}])('%j is no feed to remove', async (id) => {
  const w = setUp();
  expect(await w.book.remove(id)).toEqual({ problems: ['id'] });
});

test('without encryption nothing is saved', async () => {
  const w = setUp();
  w.state.available = false;
  expect(await w.book.save({ name: 'Work', address: ADDRESS })).toEqual({ problems: ['secret'] });
  expect(w.file()).toBe('{}');
});

test('settings that refuse a new feed leave no address behind', async () => {
  const feeds = Array.from({ length: 20 }, (_, i) => ({ id: `f${i}`, name: 'F' }));
  const w = setUp(JSON.stringify({ calendars: { feeds } }));
  expect(await w.book.save({ name: 'Work', address: ADDRESS })).toEqual({ problems: ['calendars.feeds'] });
  expect(await w.address('id-1')).toBe('absent');
  expect(w.settings.get().settings.calendars.feeds).toEqual(feeds);
});

test('a feed that was removed while its address was saved stays removed', async () => {
  const w = setUp();
  await w.book.save({ name: 'Work', address: ADDRESS });
  let go = () => {};
  w.state.before = () =>
    new Promise((resolve) => {
      go = resolve;
    });
  const saving = w.book.save({ id: 'id-1', name: 'Office', address: 'https://cal.example.com/next' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await w.book.remove('id-1');
  go();
  expect((await saving).problems).toHaveLength(1);
  expect(w.settings.get().settings.calendars.feeds).toEqual([]);
  expect(await w.address('id-1')).toBe('absent');
  expect(w.changed).toEqual([]);
});

test('another address whose name the settings refuse leaves the old address and tells nothing', async () => {
  const w = setUp();
  await w.book.save({ name: 'Work', address: ADDRESS });
  const refusing = createFeedBook({
    settings: { get: w.settings.get, set: (patch) => ({ ...w.settings.get(), problems: ['disk'], patch }) },
    secrets: w.secrets,
    newId: () => 'never',
    onAddress: (id) => w.changed.push(id),
  });
  const result = await refusing.save({ id: 'id-1', name: 'Office', address: 'https://cal.example.com/next' });
  expect(result).toEqual({ problems: ['disk'] });
  expect(await w.address('id-1')).toBe(ADDRESS);
  expect(w.changed).toEqual([]);
});

test('a name of a million characters is refused before it is looked at', async () => {
  const w = setUp();
  const before = performance.now();
  expect(await w.book.save({ name: '\u0301'.repeat(1_000_000), address: ADDRESS })).toEqual({
    problems: ['name'],
  });
  expect(performance.now() - before).toBeLessThan(50);
});

test('two feeds saved at once are both there', async () => {
  const w = setUp();
  await Promise.all([
    w.book.save({ name: 'Work', address: ADDRESS }),
    w.book.save({ name: 'Home', address: ADDRESS }),
  ]);
  expect(
    w.settings
      .get()
      .settings.calendars.feeds.map((f) => f.name)
      .sort(),
  ).toEqual(['Home', 'Work']);
});

test('settings that lost their feeds delete no address', async () => {
  const w = setUp();
  await w.book.save({ name: 'Work', address: ADDRESS });
  writeFileSync(join(w.dir, 'settings.json'), '{ damaged');
  expect(w.settings.get().settings.calendars.feeds).toEqual([]);
  w.settings.startFresh();
  expect(await w.address('id-1')).toBe(ADDRESS);
  // One that is not in the settings can still be removed.
  expect(await w.book.remove('id-1')).toEqual({ problems: [], id: 'id-1' });
  expect(await w.address('id-1')).toBe('absent');
});

test.each<[unknown, string[]]>([
  [{ calendars: { feeds: [] } }, ['calendars.feeds']],
  [{ calendars: { eventkit: true } }, []],
  [{ maxTitle: 10 }, []],
  [null, []],
  [{ calendars: null }, []],
  [{ claudePath: '/tmp/x' }, ['claudePath']],
  [{ claudePath: '/tmp/x', calendars: { feeds: [] } }, ['calendars.feeds', 'claudePath']],
])('a window may send %j to settings:set but for %j', (patch, problems) => {
  expect(windowPatchProblems(patch)).toEqual(problems);
});

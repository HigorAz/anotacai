import { describe, expect, test } from 'vitest';
import { isInsideSyncFolder, meetingFilename } from '../../../../src/core/meetingFile/filename.ts';

const start = '2026-11-24T15:00:00-03:00';
const name = (title: string, taken: string[] = []) => meetingFilename({ title, start }, new Set(taken));
const bytes = (s: string) => Buffer.byteLength(s, 'utf8');

/** Rules of NTFS and APFS for one name. */
function expectValid(n: string): void {
  expect(n).toMatch(/^2026-11-24 1500 \S.*\.md$/u);
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it looks for
  expect(n).not.toMatch(/[<>:"/\\|?*\u0000-\u001F\u007F-\u009F]/);
  const stem = n.slice(0, -3);
  expect(stem).not.toMatch(/[. ]$/);
  expect(n).not.toMatch(/ {2}/);
  expect(n.split('.')[0]?.trim()).not.toMatch(
    /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i,
  );
  expect(n).toBe(n.normalize('NFC'));
  expect(n.isWellFormed()).toBe(true);
  expect(bytes(n)).toBeLessThanOrEqual(200);
}

test('names the file after the local start and the title', () => {
  expect(name('Client Cadence')).toBe('2026-11-24 1500 Client Cadence.md');
  expect(meetingFilename({ title: 'A', start: '2026-01-02T03:04Z' }, new Set())).toBe('2026-01-02 0304 A.md');
  expect(() => meetingFilename({ title: 'A', start: 'soon' }, new Set())).toThrow(/start/);
  expect(() => meetingFilename({ title: 'A', start: '../../x' }, new Set())).toThrow(/start/);
});

describe('Review Focus 4: emoji, reserved characters, CON, trailing dot or space, accented titles in either Unicode form and 250 character titles give valid names on both OSes', () => {
  test.each([
    [
      '\u{1F680} Launch \u{1F468}\u200D\u{1F469}\u200D\u{1F467}',
      '\u{1F680} Launch \u{1F468}\u200D\u{1F469}\u200D\u{1F467}',
    ],
    ['a<b>c:d"e/f\\g|h?i*j', 'a b c d e f g h i j'],
    ['1:1 Ana / Bruno', '1 1 Ana Bruno'],
    ['../../etc/passwd', '.. .. etc passwd'],
    ['tab\there\nand\u0000nul\u0085x', 'tab here and nul x'],
    ['line\u2028sep \u202Eevil\u202C', 'line sep evil'],
    ['CON', 'CON'],
    ['nul.txt', 'nul.txt'],
    ['COM¹', 'COM¹'],
    ['ends with dot.', 'ends with dot'],
    ['ends with space ', 'ends with space'],
    ['ends . . .', 'ends'],
    ['ends?.', 'ends'],
    ['', 'Meeting'],
    ['   ', 'Meeting'],
    ['...', 'Meeting'],
    ['???', 'Meeting'],
    ['\u200B', 'Meeting'],
    ['Reunião ação', 'Reunião ação'],
    ['Reunião ação'.normalize('NFD'), 'Reunião ação'],
    ['lone \uD83D surrogate', 'lone surrogate'],
    ['a   b', 'a b'],
    ['a\u00A0\u3000b', 'a b'],
  ])('%j', (title, expected) => {
    expect(name(title)).toBe(`2026-11-24 1500 ${expected}.md`);
    expectValid(name(title));
  });

  test.each([
    ['ascii', 'x'.repeat(250)],
    ['accents', 'ã'.repeat(250)],
    ['accents, decomposed', 'ã'.normalize('NFD').repeat(250)],
    ['emoji', '\u{1F600}'.repeat(250)],
    ['emoji families', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'.repeat(50)],
    ['dots at the cut', `${'x'.repeat(170)}${'. '.repeat(40)}`],
    ['one letter with 250 accents', `a${'\u0336'.repeat(250)}`],
  ])('250 characters: %s', (_k, title) => {
    const taken: string[] = [];
    for (let i = 0; i < 12; i++) {
      const n = name(title, taken);
      expectValid(n);
      expect(taken).not.toContain(n);
      taken.push(n);
    }
    expect(bytes(taken[0] ?? '')).toBeGreaterThan(title.includes('. ') || title.startsWith('a') ? 20 : 170);
  });

  test('a dot or space that ends up last after the cut is removed', () => {
    expect(name(`${'x'.repeat(180)}. ${'y'.repeat(50)}`)).toBe(`2026-11-24 1500 ${'x'.repeat(180)}.md`);
    expect(name(`${'x'.repeat(180)} ${'y'.repeat(50)}`)).toBe(`2026-11-24 1500 ${'x'.repeat(180)}.md`);
    expect(name(`${'x'.repeat(181)}${'y'.repeat(50)}`)).toBe(`2026-11-24 1500 ${'x'.repeat(181)}.md`);
  });

  test('an emoji family is never cut in the middle', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    for (let pad = 0; pad < 20; pad++) {
      const n = name('x'.repeat(pad) + family.repeat(50));
      expect(
        n
          .slice('2026-11-24 1500 '.length + pad, -3)
          .split(family)
          .join(''),
      ).toBe('');
    }
  });
});

test('Review Focus 4: two meetings in the same minute, or differing only in letter case, get distinct names', () => {
  expect(name('Sync', ['2026-11-24 1500 Sync.md'])).toBe('2026-11-24 1500 Sync (2).md');
  expect(name('sync', ['2026-11-24 1500 SYNC.md'])).toBe('2026-11-24 1500 sync (2).md');
  expect(name('Sync', ['2026-11-24 1500 sync.MD', '2026-11-24 1500 SYNC (2).md'])).toBe(
    '2026-11-24 1500 Sync (3).md',
  );
  expect(name('ação', ['2026-11-24 1500 AÇÃO.md'.normalize('NFD')])).toBe('2026-11-24 1500 ação (2).md');
  expect(name('Straße', ['2026-11-24 1500 STRASSE.md'])).toBe('2026-11-24 1500 Straße (2).md');
  expect(name('ΟΔΟΣ', ['2026-11-24 1500 οδος.md'])).toBe('2026-11-24 1500 ΟΔΟΣ (2).md');
  expect(name('Sync', ['2026-11-24 1501 Sync.md', 'Sync.md'])).toBe('2026-11-24 1500 Sync.md');
});

test.each([
  ['/Users/ana', '/Users/ana/Library/Mobile Documents/com~apple~CloudDocs/notes', 'iCloud Drive'],
  ['/Users/ana/', '/Users/ana/library/mobile documents/iCloud~md~obsidian/Documents/v', 'iCloud Drive'],
  ['/Users/ana', '/Users/ana/Library/CloudStorage/OneDrive-RealCompany/notes', 'OneDrive'],
  ['/Users/ana', '/Users/ana/Library/CloudStorage/OneDrive-Personal', 'OneDrive'],
  ['/Users/ana', '/Users/ana/Library/CloudStorage/Dropbox/x', 'Dropbox'],
  ['/Users/ana', '/Users/ana/Library/CloudStorage/GoogleDrive-ana@example.com/Meu Drive/x', 'Google Drive'],
  ['/Users/ana', '/Users/ana/Dropbox (Personal)/x', 'Dropbox'],
  ['/Users/ana', '/Users/ana/notes/../Dropbox/x', 'Dropbox'],
  ['/Users/ana', '/Users/ana/Google Drive/x', 'Google Drive'],
  ['/Users/ana', '/Volumes/GoogleDrive/My Drive/x', 'Google Drive'],
  ['C:\\Users\\ana', 'C:\\Users\\ana\\OneDrive - Real Company\\Documents\\x', 'OneDrive'],
  ['C:\\Users\\ana', 'c:/users/ANA/onedrive/x', 'OneDrive'],
  ['C:\\Users\\ana', 'D:\\OneDrive\\x', 'OneDrive'],
  ['C:\\Users\\ana', 'C:\\Users\\ana\\iCloudDrive\\x', 'iCloud Drive'],
  ['C:\\Users\\ana', 'C:\\Users\\ana\\Dropbox', 'Dropbox'],
  ['C:\\Users\\ana', 'G:\\My Drive\\x', 'Google Drive'],
  ['C:\\Users\\ana', 'G:\\Meu Drive\\x', 'Google Drive'],
  ['/Users/ana', '/Users/ana/notes/meetings', undefined],
  ['/Users/ana', '/Users/ana/notes/Dropbox ideas', undefined],
  ['/Users/ana', '/Users/ana/Dropbox/../notes', undefined],
  ['/Users/ana', '/Users/anabela/Dropbox2', undefined],
  ['/Users/ana', '/Users/ana/OneDriveBackup', undefined],
  ['C:\\Users\\ana', 'C:\\Users\\ana\\Anotacai\\meetings', undefined],
])('with home %s, %s is inside %s', (home, path, expected) => {
  expect(isInsideSyncFolder(path, home)).toBe(expected);
});

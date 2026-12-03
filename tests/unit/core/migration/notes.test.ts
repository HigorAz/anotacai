import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { appendFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { applyDigest, renderDigestBlock } from '../../../../src/core/claude/digest.ts';
import { MeetingFileError } from '../../../../src/core/meetingFile/errors.ts';
import { serializeMeeting } from '../../../../src/core/meetingFile/format.ts';
import { readOwnedSection } from '../../../../src/core/meetingFile/sections.ts';
import { migrateNotes, notesDone, renameEarlierMarkers } from '../../../../src/core/migration/notes.ts';
import { FRONT } from '../meetingFile/samples.ts';

// The files in written-at-b768029 were written by the app's own writer at commit b768029, the last one under
// the earlier name, from the made-up meeting below (the script is in the pull request that added them). So the
// test compares two real writers: the earlier one's file, migrated, must be the file this build writes.
const written = (name: string) => readFileSync(join(import.meta.dirname, 'written-at-b768029', name), 'utf8');
const SECTIONS = {
  Summary: 'We agreed on the plan.\n\nAna sends it on Friday.',
  'Action items': '- [ ] Send the plan (Ana Souza)',
  'My notes': 'Ask about the budget.\n\n<!-- a comment of mine -->',
  Transcript: '[15:00:12] Me: oi, tudo bem?\n[15:00:15] Ana Souza: tudo, vamos começar',
};
const DAILY = '# 2026-11-24\n\nMine, above the block.\n';
const digestNow = () =>
  applyDigest(
    DAILY,
    renderDigestBlock(
      '2026-11-24',
      [
        {
          ...FRONT,
          path: '/notes/meetings/2026-11-24 1500 Client Cadence.md',
          summaryText: 'We agreed on the plan.',
        },
      ],
      [],
      { zone: 'America/Sao_Paulo', folder: '/notes/daily' },
    ),
  );
const crlf = (text: string) => text.replace(/\n/g, '\r\n');

test('the fixtures are the earlier writer’s: they carry its markers and none of this build’s', () => {
  expect(written('meeting.md').match(/resenha:/g)).toHaveLength(6);
  expect(written('daily.md').match(/resenha:/g)).toHaveLength(2);
  for (const name of ['meeting.md', 'meeting-empty.md', 'daily.md'])
    expect(written(name)).not.toContain('anotacai');
});

test('this build does not read a file of the earlier writer until it is migrated', () => {
  expect(() => readOwnedSection(written('meeting.md'), 'Summary')).toThrow(MeetingFileError);
  const migrated = renameEarlierMarkers(written('meeting.md'));
  expect(readOwnedSection(migrated, 'Summary')).toBe(SECTIONS.Summary);
  expect(readOwnedSection(migrated, 'Action items')).toBe(SECTIONS['Action items']);
  expect(readOwnedSection(migrated, 'Transcript')).toBe(SECTIONS.Transcript);
});

test.each([
  ['a meeting with text', 'meeting.md', () => serializeMeeting(FRONT, SECTIONS)],
  ['a meeting with empty sections', 'meeting-empty.md', () => serializeMeeting(FRONT, {})],
  ['a daily note with the digest block', 'daily.md', digestNow],
])('%s, migrated, is byte for byte what this build writes', (_, name, now) => {
  expect(renameEarlierMarkers(written(name))).toBe(now());
  expect(renameEarlierMarkers(crlf(written(name)))).toBe(crlf(now()));
  // A file that is already migrated, or was written by this build, is left as it is.
  expect(renameEarlierMarkers(now())).toBe(now());
});

test.each([
  'text <!-- resenha:summary -->',
  ' <!-- resenha:summary -->',
  '<!-- resenha:summary --> text',
  '<!--resenha:summary-->',
  '<!-- RESENHA:summary -->',
  '<!-- resenha:notes -->',
  '<!-- /resenha:start -->',
  '&lt;!-- resenha:summary -->',
  '> <!-- resenha:end -->',
  'Resenha rewrites this block, so anything you write in it is lost. Really.',
  'a resenha de hoje',
])('a line that only looks like a marker is not touched: %j', (line) => {
  const text = `before\n${line}\nafter\n`;
  expect(renameEarlierMarkers(text)).toBe(text);
});

test('a byte order mark in front of a marker on the first line is set aside, as the earlier reader did', () => {
  const daily =
    '\uFEFF<!-- resenha:start -->\nResenha rewrites this block, so anything you write in it is lost.\n\n<!-- resenha:end -->\n';
  expect(renameEarlierMarkers(daily)).toBe(
    '\uFEFF<!-- anotacai:start -->\nAnota\u00e7a\u00ed rewrites this block, so anything you write in it is lost.\n\n<!-- anotacai:end -->\n',
  );
});

test('a carriage return alone ends no line: what follows it is the same line, and no marker', () => {
  const text = 'x\r<!-- resenha:summary -->\ny\n';
  expect(renameEarlierMarkers(text)).toBe(text);
});

test('marker lines keep the spaces behind them and their line ends', () => {
  expect(renameEarlierMarkers('<!-- resenha:summary --> \t\r\nx\r\n<!-- /resenha:summary -->')).toBe(
    '<!-- anotacai:summary --> \t\r\nx\r\n<!-- /anotacai:summary -->',
  );
});

test('the digest refuses to add a block to a daily note that still has the earlier one, and takes it once migrated', () => {
  const block = renderDigestBlock(
    '2026-11-24',
    [{ ...FRONT, path: '/notes/meetings/a.md', summaryText: 'Later.' }],
    [],
    { zone: 'America/Sao_Paulo', folder: '/notes/daily' },
  );
  expect(() => applyDigest(written('daily.md'), block)).toThrow(MeetingFileError);
  expect(() => applyDigest(`\uFEFF${crlf(written('daily.md'))}`, block)).toThrow(/digest markers of Resenha/);
  const migrated = applyDigest(renameEarlierMarkers(written('daily.md')), block);
  expect(migrated.match(/<!-- anotacai:start -->/g)).toHaveLength(1);
  expect(migrated).toContain('Later.');
  // A note that only talks about the earlier marker inside a line is not refused.
  expect(applyDigest('I once saw <!-- resenha:start --> in a file.\n', block)).toContain(
    '<!-- anotacai:start -->',
  );
});

// ---- The folders ----

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function folders() {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-notes-'));
  made.push(root);
  const meetings = join(root, 'notes', 'meetings');
  const daily = join(root, 'notes', 'daily');
  const backup = join(root, 'data', 'migration-backup');
  mkdirSync(meetings, { recursive: true });
  mkdirSync(daily, { recursive: true });
  return {
    meetings,
    daily,
    backup,
    list: [
      { path: meetings, label: 'meetings' },
      { path: daily, label: 'daily' },
    ],
  };
}

test('every note of the earlier writer is copied aside and then rewritten; everything else stays', async () => {
  const f = folders();
  const mine = '# Mine\n\nI wrote about <!-- resenha:summary --> here.\n';
  writeFileSync(join(f.meetings, 'a.md'), written('meeting.md'));
  writeFileSync(join(f.meetings, 'b.md'), written('meeting-empty.md'));
  writeFileSync(join(f.meetings, 'mine.md'), mine);
  writeFileSync(join(f.meetings, 'now.md'), serializeMeeting(FRONT, SECTIONS));
  writeFileSync(join(f.meetings, 'notes.txt'), written('meeting.md'));
  writeFileSync(join(f.meetings, '.hidden.md'), written('meeting.md'));
  writeFileSync(join(f.meetings, 'latin1.md'), Buffer.from([0xe7, 0x0a, 0x78]));
  mkdirSync(join(f.meetings, 'archive'));
  writeFileSync(join(f.meetings, 'archive', 'old.md'), written('meeting.md'));
  writeFileSync(join(f.daily, '2026-11-24.md'), written('daily.md'));

  const result = await migrateNotes(f.list, f.backup);
  expect(result).toEqual({
    changed: [join(f.meetings, 'a.md'), join(f.meetings, 'b.md'), join(f.daily, '2026-11-24.md')],
    failed: [],
    missing: [],
  });
  expect(notesDone(result)).toBe(true);
  expect(readFileSync(join(f.meetings, 'a.md'), 'utf8')).toBe(serializeMeeting(FRONT, SECTIONS));
  expect(readFileSync(join(f.meetings, 'b.md'), 'utf8')).toBe(serializeMeeting(FRONT, {}));
  expect(readFileSync(join(f.daily, '2026-11-24.md'), 'utf8')).toBe(digestNow());
  // The originals, as they were.
  expect(readdirSync(join(f.backup, 'meetings')).sort()).toEqual(['a.md', 'b.md']);
  expect(readFileSync(join(f.backup, 'meetings', 'a.md'), 'utf8')).toBe(written('meeting.md'));
  expect(readFileSync(join(f.backup, 'daily', '2026-11-24.md'), 'utf8')).toBe(written('daily.md'));
  // Not the app's, not Markdown, hidden, not UTF-8, in a folder below: untouched.
  expect(readFileSync(join(f.meetings, 'mine.md'), 'utf8')).toBe(mine);
  for (const name of ['notes.txt', '.hidden.md', join('archive', 'old.md')])
    expect(readFileSync(join(f.meetings, name), 'utf8')).toBe(written('meeting.md'));
  expect(readFileSync(join(f.meetings, 'latin1.md')).subarray(0, 2)).toEqual(Buffer.from([0xe7, 0x0a]));
  // No temporary file is left in the notes.
  expect(readdirSync(f.meetings).filter((name) => name.endsWith('.tmp'))).toEqual([]);

  // A second run has nothing to do and leaves the first copies alone.
  writeFileSync(join(f.backup, 'meetings', 'a.md'), 'the first copy');
  expect(await migrateNotes(f.list, f.backup)).toEqual({ changed: [], failed: [], missing: [] });
  expect(readFileSync(join(f.backup, 'meetings', 'a.md'), 'utf8')).toBe('the first copy');
});

test.skipIf(process.platform === 'win32')(
  'a rewritten note keeps its permissions and the time it was last changed; its copy is private',
  async () => {
    const f = folders();
    const path = join(f.meetings, 'a.md');
    writeFileSync(path, written('meeting.md'));
    chmodSync(path, 0o640);
    const then = new Date('2026-11-20T12:00:00Z');
    utimesSync(path, then, then);
    await migrateNotes(f.list, f.backup);
    expect(statSync(path).mode & 0o777).toBe(0o640);
    expect(statSync(path).mtime).toEqual(then);
    expect(statSync(join(f.backup, 'meetings', 'a.md')).mode & 0o777).toBe(0o600);
  },
);

test('a copy that is there with other bytes is never written over: the new one goes beside it', async () => {
  const f = folders();
  writeFileSync(join(f.meetings, 'a.md'), written('meeting.md'));
  mkdirSync(join(f.backup, 'meetings'), { recursive: true });
  writeFileSync(join(f.backup, 'meetings', 'a.md'), 'a copy from an earlier start');
  await migrateNotes(f.list, f.backup);
  expect(readFileSync(join(f.backup, 'meetings', 'a.md'), 'utf8')).toBe('a copy from an earlier start');
  expect(readFileSync(join(f.backup, 'meetings', 'a.md.2'), 'utf8')).toBe(written('meeting.md'));
});

test('a note that is not UTF-8 but has an earlier marker is told as failed, and stays as it was', async () => {
  const f = folders();
  const bytes = Buffer.concat([Buffer.from([0xe7, 0x0a]), Buffer.from(written('meeting.md'))]);
  writeFileSync(join(f.meetings, 'latin1.md'), bytes);
  const result = await migrateNotes(f.list, f.backup);
  expect(result).toEqual({ changed: [], failed: [join(f.meetings, 'latin1.md')], missing: [] });
  expect(readFileSync(join(f.meetings, 'latin1.md')).equals(bytes)).toBe(true);
});

test('once told to stop, the pass touches no further file and tells what is left as failed', async () => {
  const f = folders();
  for (const name of ['a.md', 'b.md', 'c.md']) writeFileSync(join(f.meetings, name), written('meeting.md'));
  writeFileSync(join(f.daily, 'd.md'), written('daily.md'));
  let asked = 0;
  // Yes from the third question on: the meetings folder, a.md, then stop at b.md.
  const result = await migrateNotes(f.list, f.backup, {}, () => ++asked > 2);
  expect(result).toEqual({
    changed: [join(f.meetings, 'a.md')],
    failed: [join(f.meetings, 'b.md'), join(f.meetings, 'c.md'), f.daily],
    missing: [],
  });
  expect(readFileSync(join(f.meetings, 'b.md'), 'utf8')).toBe(written('meeting.md'));
  expect(readFileSync(join(f.daily, 'd.md'), 'utf8')).toBe(written('daily.md'));
  expect(notesDone(result)).toBe(false);
});

test('an edit saved while a note is being migrated is kept: the note is read again', async () => {
  const f = folders();
  const path = join(f.meetings, 'a.md');
  writeFileSync(path, written('meeting.md'));
  let reads = 0;
  const result = await migrateNotes(f.list, f.backup, {
    async readFile(file) {
      const bytes = await readFile(file);
      // After the first read, before the replace: the owner saves a line.
      if (++reads === 1) await appendFile(file, '\nSaved meanwhile.\n');
      return bytes;
    },
  });
  expect(result.changed).toEqual([path]);
  expect(readFileSync(path, 'utf8')).toBe(`${serializeMeeting(FRONT, SECTIONS)}\nSaved meanwhile.\n`);
});

test.skipIf(process.platform === 'win32')(
  'a note that cannot be replaced stays as it was and is told; the others go on',
  async () => {
    const f = folders();
    writeFileSync(join(f.meetings, 'a.md'), written('meeting.md'));
    writeFileSync(join(f.meetings, 'b.md'), written('meeting-empty.md'));
    chmodSync(join(f.meetings, 'a.md'), 0o444);
    const result = await migrateNotes(f.list, f.backup);
    expect(result).toEqual({
      changed: [join(f.meetings, 'b.md')],
      failed: [join(f.meetings, 'a.md')],
      missing: [],
    });
    expect(notesDone(result)).toBe(false);
    expect(readFileSync(join(f.meetings, 'a.md'), 'utf8')).toBe(written('meeting.md'));
  },
);

test('a folder that is not there is told as missing, so the notes are tried again later', async () => {
  const f = folders();
  rmSync(f.daily, { recursive: true });
  writeFileSync(join(f.meetings, 'a.md'), written('meeting.md'));
  const result = await migrateNotes(f.list, f.backup);
  expect(result).toEqual({ changed: [join(f.meetings, 'a.md')], failed: [], missing: [f.daily] });
  expect(notesDone(result)).toBe(false);
  expect(existsSync(f.daily)).toBe(false);
});

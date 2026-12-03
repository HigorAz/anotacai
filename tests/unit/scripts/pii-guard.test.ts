import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import { findPii } from '../../../scripts/pii-guard.ts';

function fixture(name: string, body: string | Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-pii-'));
  const path = join(dir, 'graph', name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  return dir;
}

const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
const kinds = (name: string, body: string | Buffer) => findPii(fixture(name, body)).map((h) => h.kind);

const CLEAN = json({
  subject: 'Text 1 https://teams.microsoft.com/l/meetup-join/SCRUBBED1',
  organizer: { emailAddress: { name: 'Person 1', address: 'person1@example.com' } },
  locations: [
    { uniqueId: 'id-1', locationUri: 'https://zoom.us/j/SCRUBBED2' },
    { displayName: 'https://meet.google.com/SCRUBBED3' },
    { displayName: 'https://example.webex.com/meet/SCRUBBED4' },
  ],
});

test('pii-guard fails on a planted email', () => {
  const hits = findPii(fixture('a.json', CLEAN.replace('person1@example.com', 'someone@realcompany.com')));
  expect(hits).toMatchObject([
    { line: 6, kind: 'not-scrubbed' },
    { line: 6, kind: 'email' },
  ]);
});

test('a hit names the file but never repeats the address', () => {
  const [hit] = findPii(fixture('a.json', '{"address":"someone@realcompany.com"}'));
  expect(JSON.stringify(hit)).not.toContain('someone');
  expect(hit?.file).toBe('graph/a.json');
});

test('what the scrubber writes passes', () => {
  expect(findPii(fixture('a.json', CLEAN))).toEqual([]);
  const ics = 'BEGIN:VEVENT\r\nATTENDEE;CN=Person 1:mailto:person1@example.com\r\nEND:VEVENT\r\n';
  expect(findPii(fixture('a.ics', ics))).toEqual([]);
});

test.each([
  ['free text', json({ subject: 'Merger talks' })],
  ['compact JSON', '{"subject":"Text 1"}'],
  ['a missing last newline', JSON.stringify({ subject: 'Text 1' }, null, 2)],
  ['CRLF JSON', CLEAN.replaceAll('\n', '\r\n')],
  ['a duplicate key', '{\n  "subject": "Merger",\n  "subject": "Text 1"\n}\n'],
  ['broken JSON', '{"subject":'],
  ['an empty file', ''],
])('%s is not scrubbed', (_name, body) => {
  expect(kinds('a.json', body)).toEqual(['not-scrubbed']);
});

test('an LF ICS fixture is not scrubbed', () => {
  expect(kinds('a.ics', 'BEGIN:VEVENT\nEND:VEVENT\n')).toEqual(['not-scrubbed']);
});

// Finding 3. Each row holds one leak, in the reviewer's own one-line form and again as canonical JSON,
// so that only the content can be what fails. The kind is the layer that must see it.
test.each([
  ['josé@realcompany.com', 'email'],
  ['ana@ação.com.br', 'email'],
  ['ana\\u0040realcompany.com', 'email'],
  ['ana&#64;realcompany.com', 'email'],
  ['ana&#x40;realcompany.com', 'email'],
  ['https:\\/\\/realcompany.sharepoint.com\\/sites', 'domain'],
  ['HTTPS://REALCOMPANY.COM/x', 'domain'],
  ['www.realcompany.com/deal', 'domain'],
  ['realcompany.sharepoint.com', 'not-scrubbed'],
  ['zoommtg://realcompany.zoom.us/join?confno=987654321&pwd=abc', 'domain'],
  [
    'https://teams.microsoft.com/meetingOptions/?organizerId=11111111-2222&tenantId=33333333-4444',
    'join-link',
  ],
  ['https://teams.microsoft.com/_#/l/meetup-join/19:meeting_Zm9vYmFy/0', 'join-link'],
  ['https://Teams.Microsoft.com/L/MEETUP-JOIN/19%3ameeting_Zm9v%40thread.v2/0', 'join-link'],
  ['https://teams.microsoft.com/l/meetup-join/19%3ameeting_Zm9vYmFy%40thread.v2/0', 'join-link'],
  ['https://teams.microsoft.com/l/meetup-join/SCRUBBED1/19:meeting_Zm9v', 'join-link'],
  ['https://zoom.us/wc/join/987654321?pwd=abc', 'join-link'],
  ['https://zoom.us/j/SCRUBBED1?pwd=RealPasscode', 'join-link'],
  ['meet.google.com/abc-defg-hij', 'join-link'],
  ['https://realcompany.zoom.us/j/SCRUBBED1', 'domain'],
  ['https://realcompany.webex.com/meet/SCRUBBED1', 'domain'],
  ['https://ana:pw@realcompany.com/', 'domain'],
  ['Meeting ID: 234 567 890 123 Passcode: aB3dE9', 'not-scrubbed'],
  ['https://x.example.com/?u=someone%40realcompany.com', 'email'],
  ['https://x.example.com/?data=05%7C02%7Csomeone%2540realcompany.com', 'email'],
  ['x@notexample.com', 'email'],
  ['x@example.com.evil.io', 'email'],
])('the guard catches %s as %s', (leak, kind) => {
  for (const body of [`{"u":"${leak}"}`, `{\n  "subject": "${leak}"\n}\n`]) {
    const found = kinds('a.json', body);
    expect(found).toContain('not-scrubbed');
    expect(found).toContain(kind);
  }
});

test('reserved example domains trip only the fixed-point rule', () => {
  const body = json({ subject: 'x@team.example.org a@b.test https://www.example.com/a' });
  expect(kinds('a.json', body)).toEqual(['not-scrubbed']);
});

test.each([
  ['UTF-16LE', Buffer.from('﻿{"address":"ana@realcompany.com"}', 'utf16le')],
  ['a UTF-8 BOM', Buffer.from(`﻿${CLEAN}`)],
  ['an invalid byte', Buffer.from([0x22, 0xff, 0x22])],
])('%s is an encoding hit', (_name, body) => {
  expect(kinds('a.json', body)).toContain('encoding');
});

test.each([
  ['a.ICS', 'ATTENDEE:mailto:ana@realco\r\n mpany.com'],
  ['a.txt', 'ATTENDEE:mailto:ana@real\r\n company.com'],
])('a folded address in %s is caught and the file type refused', (name, body) => {
  expect(kinds(name, body)).toEqual(expect.arrayContaining(['file-type', 'email']));
});

test('an ICS line folded in the middle of an address is a hit, with any line ending', () => {
  for (const eol of ['\r\n', '\n', '\r']) {
    expect(kinds('a.ics', `ATTENDEE:mailto:someone@realco${eol} mpany.com`)).toContain('email');
  }
});

test.each(['ana@realcompany.com.json', 'Ana Souza/a.json', 'a.b.json', 'josé.json', 'Ana Souza/.gitkeep'])(
  'the name %s is refused and never repeated',
  (name) => {
    const hits = findPii(fixture(name, name.endsWith('.gitkeep') ? '' : CLEAN));
    expect(hits.map((h) => h.kind)).toContain('file-name');
    expect(JSON.stringify(hits)).not.toMatch(/ana|realcompany|josé|a\.b/i);
  },
);

test.each([
  'ana-souza.json',
  'souza.ics',
  'realcompany/a.json',
  'weekly-realcompany.ics',
  '5511999990000.json',
  'weekly-2026-11-24-ana.json',
  'souza/.gitkeep',
  '-.json',
  'a-n-a.json',
  'b-o-b.ics',
  'weekly-a-n-a.json',
  'weekly-b.json',
  '55-11-999-99.json',
  'weekly-55-11.json',
  'weekly-5511.json',
  '119.json',
  '1-2.json',
  '1-2-weekly.json',
  'weekly-1-2-moved.json',
  'weekly-2-a-moved.json',
  '2/weekly.json',
  'google/55-11/weekly.json',
  'a/n/a.json',
])('a name with a word that is not on the list is refused and never repeated: %s', (name) => {
  const hits = findPii(fixture(name, name.endsWith('.gitkeep') ? '' : CLEAN));
  expect(hits.map((h) => h.kind)).toContain('file-name');
  expect(JSON.stringify(hits)).not.toMatch(
    /ana|souza|realcompany|5511|a-n-a|a\/n|b-o-b|55-11|119|ly-b|1-2|2-a|2\/w/i,
  );
});

test.each([
  'google-weekly-moved.json',
  'outlook/all-day-series-2.json',
  'calendar-view-page-2.json',
  'weekly-2-moved.json',
  '2.json',
  '12.json',
  '2-weekly-3.json',
  'a.json',
])('a name of known words passes: %s', (name) => {
  expect(findPii(fixture(name, CLEAN))).toEqual([]);
});

test('only an empty .gitkeep is exempt', () => {
  expect(findPii(fixture('.gitkeep', ''))).toEqual([]);
  expect(kinds('.gitkeep', 'Merger talks')).toEqual(['file-type']);
  expect(kinds('notes', 'Merger talks')).toContain('file-type');
});

// A junction needs no special rights on Windows; elsewhere this is a plain symlink.
test('a link inside the fixtures is refused, not skipped', () => {
  const dir = fixture('a.json', CLEAN);
  symlinkSync(join(dir, 'graph'), join(dir, 'linked'), 'junction');
  expect(findPii(dir).map((h) => h.kind)).toEqual(['file-type']);
});

function guard(dir: string, script = join('scripts', 'pii-guard.ts')) {
  return spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
}

test('the command fails on a leak and passes on clean fixtures, with a count', () => {
  const bad = guard(fixture('a.json', '{"address":"someone@realcompany.com"}'));
  expect(bad.status).toBe(1);
  expect(bad.stderr).toContain('graph/a.json:1: email');
  expect(bad.stdout + bad.stderr).not.toContain('someone');
  expect(bad.stdout).toContain('1 fixture checked');
  const good = guard(fixture('a.json', CLEAN));
  expect(good.status).toBe(0);
  expect(good.stdout).toContain('1 fixture checked');
});

test('the command fails when the folder is missing', () => {
  expect(guard(join(tmpdir(), 'anotacai-no-such-folder')).status).not.toBe(0);
});

test('the command also runs through a linked path', () => {
  const link = join(mkdtempSync(join(tmpdir(), 'anotacai-link-')), 'scripts');
  symlinkSync(resolve('scripts'), link, 'junction');
  const run = guard(fixture('a.json', '{"address":"someone@realcompany.com"}'), join(link, 'pii-guard.ts'));
  expect(run.status).toBe(1);
  expect(run.stderr).toContain('email');
});

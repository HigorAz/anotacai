import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { localTime } from '../../../src/core/recording/manifest.ts';
import { DiskFullError, type DiskIo, PcmSink, realDisk } from '../../../src/core/recording/pcmSink.ts';
import {
  createSessionDir,
  type FoundSession,
  findUnfinishedSessions,
  markSession,
  SessionExistsError,
  scanSessions,
} from '../../../src/core/recording/sessionDir.ts';
import { meta, ramp, tempRoot } from './helpers.ts';

test('unfinished sessions are found, finished ones are not', () => {
  const root = tempRoot();
  const open = createSessionDir(root, meta({ sessionId: 'open' }));
  createSessionDir(root, meta({ sessionId: 'closed', finished: true }));
  const marked = createSessionDir(root, meta({ sessionId: 'marked' }));
  markSession(marked, { finished: true });
  expect(findUnfinishedSessions(root)).toEqual([meta({ sessionId: 'open', dir: open })]);
});

test('a missing root has no sessions', () => {
  expect(findUnfinishedSessions(join(tempRoot(), 'nothing'))).toEqual([]);
});

test('the root is created on first use', () => {
  const root = join(tempRoot(), 'a', 'b');
  const dir = createSessionDir(root, meta());
  expect(dir).toBe(join(root, '20261124-150000-a1'));
  expect(findUnfinishedSessions(root)).toHaveLength(1);
});

test('an ad hoc session without an event round-trips', () => {
  const root = tempRoot();
  const { eventId: _none, ...rest } = meta({ source: 'adhoc' });
  const dir = createSessionDir(root, rest);
  expect(findUnfinishedSessions(root)).toEqual([{ ...rest, dir }]);
});

test('the directory reported is where the session is now, not where it was made', () => {
  const root = tempRoot();
  createSessionDir(root, meta({ dir: join(root, 'stale') }));
  expect(findUnfinishedSessions(root)[0]?.dir).toBe(join(root, '20261124-150000-a1'));
});

test('an existing session is never overwritten', () => {
  const root = tempRoot();
  const dir = createSessionDir(root, meta());
  const sink = new PcmSink(join(dir, 'me.pcm'));
  sink.append(ramp(10));
  sink.close();
  const before = readFileSync(join(dir, 'session.json'));
  expect(() => createSessionDir(root, meta({ title: 'Other' }))).toThrow(SessionExistsError);
  expect(readFileSync(join(dir, 'session.json'))).toEqual(before);
  expect(readdirSync(dir).sort()).toEqual(['me.pcm', 'session.json']);

  mkdirSync(join(root, 'empty'));
  expect(() => createSessionDir(root, meta({ sessionId: 'empty' }))).toThrow(SessionExistsError);
});

test.each([
  '',
  '.',
  '..',
  '../x',
  'a/b',
  'a\\b',
  'C:x',
  'con',
  'NUL',
  'com1',
  'a.',
  'a ',
  'é',
  'a'.repeat(101),
])('a session id that is not a safe folder name is refused: %j', (sessionId) => {
  const root = tempRoot();
  expect(() => createSessionDir(root, meta({ sessionId }))).toThrow(RangeError);
  expect(readdirSync(root)).toEqual([]);
});

test.each([
  ['cut short', '{"sessionId":'],
  ['empty', ''],
  ['of another shape', '{"sessionId":"x","finished":"no"}'],
  ['null', 'null'],
  ['missing', undefined],
])('a session whose manifest is %s is returned anyway, flagged', (_name, text) => {
  const root = tempRoot();
  createSessionDir(root, meta({ sessionId: 'good' }));
  const dir = createSessionDir(root, meta({ sessionId: 'bad' }));
  const sink = new PcmSink(join(dir, 'me.pcm'));
  sink.append(ramp(10));
  sink.close();
  const path = join(dir, 'session.json');
  const before = statSync(join(dir, 'me.pcm'));
  if (text === undefined) rmSync(path);
  else writeFileSync(path, text);

  const found = findUnfinishedSessions(root).sort((a, b) => a.sessionId.localeCompare(b.sessionId));
  expect(found.map((m) => [m.sessionId, m.manifestUnreadable])).toEqual([
    ['bad', true],
    ['good', undefined],
  ]);
  const { startedAt, ...rest } = found[0] as FoundSession;
  expect(rest).toEqual({
    sessionId: 'bad',
    dir,
    title: 'bad',
    source: 'adhoc',
    finished: false,
    transcribed: false,
    manifestUnreadable: true,
  });
  expect(startedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
  expect(Date.parse(startedAt)).toBeLessThanOrEqual(Math.ceil(before.mtimeMs));
  expect(Date.parse(startedAt)).toBeGreaterThan(before.mtimeMs - 60_000);
  expect(existsSync(dir)).toBe(true);
});

test.each([
  ['America/Sao_Paulo', '2026-11-24T15:11:00-03:00'],
  ['Asia/Kolkata', '2026-11-24T23:41:00+05:30'],
  ['Asia/Tokyo', '2026-11-25T03:11:00+09:00'],
  ['UTC', '2026-11-24T18:11:00+00:00'],
  ['America/New_York', '2026-11-24T13:11:00-05:00'],
  ['Pacific/Marquesas', '2026-11-24T08:41:00-09:30'],
])('a recovered start time is written in the zone it is asked for: %s', (zone, written) => {
  expect(localTime(Date.UTC(2026, 10, 24, 18, 11, 0, 999), zone)).toBe(written);
});

test('the offset is the one of that date, not of today', () => {
  expect(localTime(Date.UTC(2026, 6, 1, 16), 'America/New_York')).toBe('2026-07-01T12:00:00-04:00');
  expect(localTime(Date.UTC(2026, 0, 1, 5), 'America/New_York')).toBe('2026-01-01T00:00:00-05:00');
});

test('without a zone the machine decides, for that date', () => {
  for (const ms of [Date.UTC(2026, 0, 15, 12), Date.UTC(2026, 6, 15, 12)]) {
    const minutes = -new Date(ms).getTimezoneOffset();
    const pad = (n: number) => String(n).padStart(2, '0');
    const size = Math.abs(minutes);
    const offset = `${minutes < 0 ? '-' : '+'}${pad(Math.floor(size / 60))}:${pad(size % 60)}`;
    expect(localTime(ms)).toBe(`${new Date(ms + minutes * 60_000).toISOString().slice(0, 19)}${offset}`);
  }
});

test.each(['Nowhere/Land', '', 'not a zone', '+99:99'])(
  'a zone that cannot be used gives the machine zone: %j',
  (zone) => {
    const ms = Date.UTC(2026, 10, 24, 18, 11);
    expect(localTime(ms, zone)).toBe(localTime(ms));
    const root = tempRoot();
    rmSync(join(createSessionDir(root, meta()), 'session.json'));
    writeFileSync(join(root, '20261124-150000-a1', 'me.pcm'), '');
    expect(findUnfinishedSessions(root, zone)).toHaveLength(1);
  },
);

test('the zone reaches a session found without its manifest', () => {
  const root = tempRoot();
  rmSync(join(createSessionDir(root, meta()), 'session.json'));
  writeFileSync(join(root, '20261124-150000-a1', 'me.pcm'), '');
  expect(findUnfinishedSessions(root, 'Asia/Kolkata')[0]?.startedAt).toMatch(/\+05:30$/);
  expect(findUnfinishedSessions(root, 'America/Sao_Paulo')[0]?.startedAt).toMatch(/-03:00$/);
});

test('a flagged session can be marked, and the damaged manifest is kept aside', () => {
  const root = tempRoot();
  const dir = createSessionDir(root, meta());
  writeFileSync(join(dir, 'session.json'), '{"title":');
  markSession(dir, { finished: true });
  expect(findUnfinishedSessions(root)).toEqual([]);
  expect(readFileSync(join(dir, 'session.json.bad'), 'utf8')).toBe('{"title":');
});

test('a manifest set aside earlier is not replaced by a later one', () => {
  const root = tempRoot();
  const dir = createSessionDir(root, meta());
  for (const text of ['first', 'second']) {
    writeFileSync(join(dir, 'session.json'), text);
    markSession(dir, { transcribed: true });
  }
  expect(readFileSync(join(dir, 'session.json.bad'), 'utf8')).toBe('first');
});

test('folders and files that are no session are skipped and reported', () => {
  const root = tempRoot();
  createSessionDir(root, meta({ sessionId: 'good' }));
  mkdirSync(join(root, 'nothing here'));
  writeFileSync(join(root, 'stray.txt'), '');
  const { sessions, skipped } = scanSessions(root);
  expect(sessions.map((m) => m.sessionId)).toEqual(['good']);
  expect(skipped.map((k) => k.path)).toEqual([join(root, 'nothing here')]);
});

test('a session whose manifest cannot be written leaves no folder, and the id can be used again', () => {
  for (const step of ['open', 'write', 'rename'] as const) {
    const root = tempRoot();
    const io: DiskIo = {
      ...realDisk,
      [step]: () => {
        throw Object.assign(new Error('ENOSPC: simulated'), { code: 'ENOSPC' });
      },
    };
    expect(() => createSessionDir(root, meta(), io)).toThrow(DiskFullError);
    expect(readdirSync(root)).toEqual([]);
    expect(findUnfinishedSessions(root)).toEqual([]);
    createSessionDir(root, meta());
    expect(findUnfinishedSessions(root)).toHaveLength(1);
  }
});

test('markSession keeps the sample counts', () => {
  const root = tempRoot();
  const dir = createSessionDir(root, meta());
  const sink = new PcmSink(join(dir, 'me.pcm'));
  sink.append(ramp(10));
  markSession(dir, { finished: true });
  sink.append(ramp(10));
  sink.close();
  markSession(dir, { transcribed: true });
  expect(JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))).toMatchObject({
    finished: true,
    transcribed: true,
    samples: { me: 20, others: 0 },
  });
});

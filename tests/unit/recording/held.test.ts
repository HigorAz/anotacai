import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { DiskFullError, type DiskIo, DiskWriteError, realDisk } from '../../../src/core/recording/disk.ts';
import { expiredAudio } from '../../../src/core/recording/retention.ts';
import {
  createSessionDir,
  findHeldSessions,
  findUnfinishedSessions,
  HELD,
  holdSession,
  isHeld,
  markSession,
  releaseSession,
  scanSessions,
} from '../../../src/core/recording/sessionDir.ts';
import { meta, tempRoot } from './helpers.ts';

function made(over: Parameters<typeof meta>[0] = {}) {
  const root = tempRoot();
  return { root, dir: createSessionDir(root, meta(over)) };
}
const ids = (found: { sessionId: string }[]) => found.map((s) => s.sessionId);
const fails = (code: string) => () => {
  throw Object.assign(new Error('x'), { code });
};

describe('a held session', () => {
  test('is told apart from others, and only until it is released', () => {
    const { root, dir } = made({ finished: true });
    expect(isHeld(dir)).toBe(false);
    expect(findHeldSessions(root)).toEqual([]);
    holdSession(dir);
    expect(isHeld(dir)).toBe(true);
    expect(findHeldSessions(root)).toEqual([{ ...meta({ finished: true }), dir, held: true }]);
    expect(scanSessions(root).sessions).toEqual([{ ...meta({ finished: true }), dir, held: true }]);
    releaseSession(dir);
    expect(isHeld(dir)).toBe(false);
    expect(scanSessions(root).sessions).toEqual([{ ...meta({ finished: true }), dir }]);
  });

  test('is not among the sessions to recover and transcribe', () => {
    const { root, dir } = made();
    expect(ids(findUnfinishedSessions(root))).toEqual([meta().sessionId]);
    holdSession(dir);
    expect(findUnfinishedSessions(root)).toEqual([]);
    expect(ids(findHeldSessions(root))).toEqual([meta().sessionId]);
    releaseSession(dir);
    expect(ids(findUnfinishedSessions(root))).toEqual([meta().sessionId]);
  });

  test('stays held when its manifest is lost', () => {
    const { root, dir } = made();
    holdSession(dir);
    writeFileSync(join(dir, 'session.json'), 'damaged');
    expect(findUnfinishedSessions(root)).toEqual([]);
    expect(findHeldSessions(root)).toMatchObject([{ manifestUnreadable: true, held: true }]);
  });

  test('keeps its manifest and its audio as they are', () => {
    const { dir } = made();
    writeFileSync(join(dir, 'me.pcm'), 'audio');
    const before = readFileSync(join(dir, 'session.json'), 'utf8');
    holdSession(dir);
    markSession(dir, { finished: true });
    releaseSession(dir);
    expect(JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))).toEqual({
      ...JSON.parse(before),
      finished: true,
    });
    expect(readFileSync(join(dir, 'me.pcm'), 'utf8')).toBe('audio');
  });

  test('holding and releasing twice do no harm', () => {
    const { dir } = made();
    releaseSession(dir);
    holdSession(dir);
    holdSession(dir);
    expect(isHeld(dir)).toBe(true);
    releaseSession(dir);
    releaseSession(dir);
    expect(isHeld(dir)).toBe(false);
  });

  test.skipIf(process.platform === 'win32')('has a mark for the owner only', () => {
    const { dir } = made();
    holdSession(dir);
    expect(statSync(join(dir, HELD)).mode & 0o777).toBe(0o600);
  });

  test('counts as held when that cannot be told', () => {
    const { dir } = made();
    mkdirSync(join(dir, HELD));
    expect(isHeld(dir)).toBe(true);
    writeFileSync(join(dir, 'file'), '');
    expect(isHeld(join(dir, 'file'))).toBe(process.platform !== 'win32'); // ENOTDIR, not "there is none"
  });

  test('a hold that cannot be written says so', () => {
    const { dir } = made();
    expect(() => holdSession(dir, { ...realDisk, open: fails('ENOSPC') })).toThrow(DiskFullError);
    expect(() => holdSession(dir, { ...realDisk, fsync: fails('EIO') })).toThrow(DiskWriteError);
  });

  test('a mark that is there is enough, whatever became of the write', () => {
    const { dir } = made();
    const io: DiskIo = { ...realDisk, write: fails('ENOSPC') };
    expect(() => holdSession(dir, io)).toThrow(DiskFullError);
    expect(isHeld(dir)).toBe(true);
  });

  test('a release that cannot be made says so and leaves it held', () => {
    const { dir } = made();
    holdSession(dir);
    expect(() => releaseSession(dir, { ...realDisk, unlink: fails('EIO') })).toThrow(DiskWriteError);
    expect(isHeld(dir)).toBe(true);
  });

  test('retention never lists it, with any setting and at any age', () => {
    const facts = {
      open: new Set<string>(),
      fileTime: () => 0,
      clock: { seenAt: Date.parse('2026-11-24T18:00:00Z'), trustedFrom: 0 },
    };
    const now = new Date('2026-11-24T18:00:00Z');
    const old = {
      ...meta({ startedAt: '2020-01-01T00:00:00Z', dir: '/audio/a', finished: true, transcribed: true }),
    };
    for (const keep of [0, 1, 7, 'delete-after-transcript'] as const) {
      expect(expiredAudio([old], now, keep, facts)).toEqual(['/audio/a']);
      expect(expiredAudio([{ ...old, held: true }], now, keep, facts)).toEqual([]);
    }
  });
});

import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { DiskFullError, type DiskIo, DiskWriteError, realDisk } from '../../../src/core/recording/disk.ts';
import { appendGaps, GAPS, GapLog, type GapMark, readGaps } from '../../../src/core/recording/gaps.ts';
import { planRecovery } from '../../../src/core/recording/recovery.ts';
import { createSessionDir } from '../../../src/core/recording/sessionDir.ts';
import { meta, tempRoot } from './helpers.ts';

const WALL = Date.parse('2026-11-24T18:00:00Z');
const at = (sec: number, wallJump = 0) => ({ wall: WALL + sec * 1000 + wallJump, mono: 5000 + sec * 1000 });
const sleep: GapMark = {
  gap: 1,
  channel: 'both',
  reason: 'sleep',
  offset: 16_000,
  start: '2026-11-24T18:00:01.000Z',
  end: '2026-11-24T20:00:01.000Z',
  realMs: 7_200_000,
  written: 9_600_000,
};
const lost: GapMark = { gap: 2, channel: 'me', reason: 'lost', offset: 5, start: '2026-11-24T18:00:02.000Z' };
const newDir = () => createSessionDir(tempRoot(), meta());
const path = (dir: string) => join(dir, GAPS);
const text = (dir: string) => readFileSync(path(dir), 'utf8');

describe('the log', () => {
  test('says when a gap began, how long it really was and how much of it was written', () => {
    const log = new GapLog();
    expect(log.open('both', 'sleep', 16_000, at(1))).toEqual({
      gap: 1,
      channel: 'both',
      reason: 'sleep',
      offset: 16_000,
      start: '2026-11-24T18:00:01.000Z',
    });
    expect(log.isOpen('both')).toBe(true);
    expect(log.close('both', 9_616_000, at(7201))).toEqual(sleep);
    expect(log.isOpen('both')).toBe(false);
  });

  test('the real length does not depend on the wall clock', () => {
    const log = new GapLog();
    log.open('me', 'lost', 0, at(0));
    expect(log.close('me', 16_000, at(1, -86_400_000))).toMatchObject({
      end: '2026-11-23T18:00:01.000Z',
      realMs: 1000,
    });
  });

  test('a gap that is open is not opened again, and none is closed twice', () => {
    const log = new GapLog();
    log.open('me', 'lost', 0, at(0));
    expect(log.open('me', 'late', 5, at(1))).toBeUndefined();
    expect(log.close('others', 5, at(1))).toBeUndefined();
    expect(log.close('me', 5, at(1))).toBeDefined();
    expect(log.close('me', 5, at(1))).toBeUndefined();
  });

  test('gaps of different channels are open at once, each with a number of its own', () => {
    const log = new GapLog();
    expect(log.open('me', 'lost', 0, at(0))?.gap).toBe(1);
    expect(log.open('both', 'pause', 0, at(0))?.gap).toBe(2);
    expect(log.open('others', 'lost', 0, at(0))?.gap).toBe(3);
    expect(log.close('me', 9, at(1))?.gap).toBe(1);
    expect(log.open('me', 'lost', 0, at(0))?.gap).toBe(4);
  });

  test('a length is never negative', () => {
    const log = new GapLog();
    log.open('me', 'lost', 50, at(5));
    expect(log.close('me', 10, at(1))).toMatchObject({ realMs: 0, written: 0 });
  });
});

describe('the file', () => {
  test('holds one JSON line for each mark', () => {
    const dir = newDir();
    appendGaps(dir, [sleep]);
    appendGaps(dir, [lost, { ...lost, gap: 3 }]);
    const lines = text(dir).split('\n');
    expect(lines.pop()).toBe('');
    expect(lines.map((l) => JSON.parse(l))).toEqual([sleep, lost, { ...lost, gap: 3 }]);
    expect(readGaps(dir)).toEqual([sleep, lost, { ...lost, gap: 3 }]);
  });

  test('a gap at the very start, of no length, is read', () => {
    const dir = newDir();
    const none = { ...sleep, offset: 0, realMs: 0, written: 0 };
    appendGaps(dir, [none]);
    expect(readGaps(dir)).toEqual([none]);
  });

  test('a later mark of the same gap replaces the first, where that stood', () => {
    const dir = newDir();
    const closed = { ...lost, end: sleep.end, realMs: 10, written: 160 };
    appendGaps(dir, [lost]);
    appendGaps(dir, [{ ...sleep, gap: 7 }]);
    appendGaps(dir, [closed]);
    expect(readGaps(dir)).toEqual([closed, { ...sleep, gap: 7 }]);
  });

  test.skipIf(process.platform === 'win32')('is for the owner only', () => {
    const dir = newDir();
    appendGaps(dir, [sleep]);
    expect(statSync(path(dir)).mode & 0o777).toBe(0o600);
  });

  test('nothing to add makes no file', () => {
    const dir = newDir();
    appendGaps(dir, []);
    expect(readGaps(dir)).toEqual([]);
    expect(() => text(dir)).toThrow('ENOENT');
  });

  test('is flushed, after the bytes', () => {
    const calls: string[] = [];
    const io: DiskIo = {
      ...realDisk,
      write: (...a) => {
        calls.push('write');
        return realDisk.write(...a);
      },
      fsync: (fd) => {
        calls.push('fsync');
        realDisk.fsync(fd);
      },
    };
    appendGaps(newDir(), [sleep, lost], io);
    expect(calls.at(-1)).toBe('fsync');
    expect(calls).toContain('write');
  });

  test('a broken last line is skipped, and what is added after it is not', () => {
    const dir = newDir();
    appendGaps(dir, [sleep]);
    appendFileSync(path(dir), '{"gap":2,"chan');
    expect(readGaps(dir)).toEqual([sleep]);
    appendGaps(dir, [lost]);
    expect(readGaps(dir)).toEqual([sleep, lost]);
  });

  test.each([
    'null',
    '[]',
    '7',
    '{}',
    '{"gap":1}',
    JSON.stringify({ ...sleep, channel: 'them' }),
    JSON.stringify({ ...sleep, reason: 'boredom' }),
    JSON.stringify({ ...sleep, offset: -1 }),
    JSON.stringify({ ...sleep, offset: 1.5 }),
    JSON.stringify({ ...sleep, gap: 0 }),
    JSON.stringify({ ...sleep, start: 5 }),
    JSON.stringify({ ...sleep, end: 5 }),
    JSON.stringify({ ...sleep, realMs: '5' }),
    JSON.stringify({ ...sleep, written: -5 }),
    '\u0000\u0000\u0000',
    '',
  ])('a line of %j is skipped wherever it stands', (line) => {
    const dir = newDir();
    writeFileSync(path(dir), `${line}\n${JSON.stringify(lost)}\r\n${line}\n`);
    expect(readGaps(dir)).toEqual([lost]);
  });

  test('a file that cannot be read gives no gaps', () => {
    const io: DiskIo = {
      ...realDisk,
      read: () => {
        throw Object.assign(new Error('x'), { code: 'EIO' });
      },
    };
    const dir = newDir();
    appendGaps(dir, [sleep]);
    expect(readGaps(dir, io)).toEqual([]);
  });

  test('a write that fails says so and leaves the marks before it as they were', () => {
    for (const [code, type] of [
      ['ENOSPC', DiskFullError],
      ['EIO', DiskWriteError],
    ] as const) {
      const dir = newDir();
      appendGaps(dir, [sleep]);
      const before = text(dir);
      let left = 1;
      const io: DiskIo = {
        ...realDisk,
        write: (fd, bytes, offset, _length, position) => {
          if (left-- > 0) return realDisk.write(fd, bytes, offset, 3, position);
          throw Object.assign(new Error('x'), { code });
        },
      };
      expect(() => appendGaps(dir, [lost], io)).toThrow(type);
      expect(text(dir)).toBe(before);
      appendGaps(dir, [lost]);
      expect(readGaps(dir)).toEqual([sleep, lost]);
    }
  });

  test('when what was written of it cannot be cut off, the next mark is still read', () => {
    const dir = newDir();
    appendGaps(dir, [sleep]);
    let left = 1;
    const io: DiskIo = {
      ...realDisk,
      write: (fd, bytes, offset, _length, position) => {
        if (left-- > 0) return realDisk.write(fd, bytes, offset, 3, position);
        throw Object.assign(new Error('x'), { code: 'EIO' });
      },
      truncate: () => {
        throw Object.assign(new Error('x'), { code: 'EIO' });
      },
    };
    expect(() => appendGaps(dir, [lost], io)).toThrow(DiskWriteError);
    appendGaps(dir, [lost]);
    expect(readGaps(dir)).toEqual([sleep, lost]);
  });

  test('a file that is busy for a moment is tried again', () => {
    const dir = newDir();
    appendGaps(dir, [sleep]);
    let fails = 2;
    const io: DiskIo = {
      ...realDisk,
      openEnd: (p) => {
        if (fails-- > 0) throw Object.assign(new Error('x'), { code: 'EBUSY' });
        return realDisk.openEnd(p);
      },
    };
    appendGaps(dir, [lost], io);
    expect(readGaps(dir)).toEqual([sleep, lost]);
  });

  test('a folder that is gone is a typed error', () => {
    expect(() => appendGaps(join(tempRoot(), 'none'), [sleep])).toThrow(DiskWriteError);
  });

  test('the manifest and the audio are not touched', () => {
    const dir = newDir();
    const before = readFileSync(join(dir, 'session.json'), 'utf8');
    appendGaps(dir, [sleep]);
    expect(readFileSync(join(dir, 'session.json'), 'utf8')).toBe(before);
  });
});

test('recovery reports the gaps, and nothing when there are none', () => {
  const dir = newDir();
  expect(planRecovery(meta({ dir }))).toEqual({
    usableSamples: { me: 0, others: 0 },
    recordedSamples: { me: 0, others: 0 },
  });
  appendGaps(dir, [sleep]);
  expect(planRecovery(meta({ dir })).gaps).toEqual([sleep]);
  appendGaps(dir, [lost]);
  appendFileSync(path(dir), '{"gap":');
  expect(planRecovery(meta({ dir })).gaps).toEqual([sleep, lost]);
});

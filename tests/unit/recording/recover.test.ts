import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { appendGaps } from '../../../src/core/recording/gaps.ts';
import { readManifest } from '../../../src/core/recording/manifest.ts';
import { PcmSink, realDisk } from '../../../src/core/recording/pcmSink.ts';
import { cleanLocks, finalizeSession, recoverSessions } from '../../../src/core/recording/recover.ts';
import { createSessionDir, holdSession, markSession } from '../../../src/core/recording/sessionDir.ts';
import { JOURNAL, readJournal } from '../../../src/core/stt/journal.ts';
import type { Phrase } from '../../../src/shared/types.ts';
import { meta, ramp } from './helpers.ts';

// A folder of this file's own: the shared temporary folder holds a great many entries, and making folders there
// beside the other test files was most of the time of this file in the full suite.
const BASE = mkdtempSync(join(tmpdir(), 'anotacai-recover-'));
afterAll(() => rmSync(BASE, { recursive: true, force: true }));
const tempRoot = () => mkdtempSync(join(BASE, 'r-'));

// A process id no program has: what a crash leaves in a marker.
const DEAD = 999_999;

function cutOff(me: number, others: number, id = '20261124-150000-a1') {
  const root = tempRoot();
  const dir = createSessionDir(root, meta({ sessionId: id }));
  for (const [name, n] of [
    ['me.pcm', me],
    ['others.pcm', others],
  ] as const) {
    const sink = new PcmSink(join(dir, name));
    sink.append(ramp(n));
    sink.close();
    // What a kill leaves: the marker of a process that is gone, and a private file of its lock.
    writeFileSync(join(dir, `${name}.lock`), `${DEAD} 0b6f2c1e-1111-4222-8333-944445555666`);
    writeFileSync(join(dir, `${name}.lock.7d1e2f3a-1111-4222-8333-944445555666`), `${DEAD} x`);
  }
  return { root, dir };
}

const phrase = (channel: Phrase['channel'], start: number, end: number): Phrase => ({
  channel,
  start,
  end,
  text: `${channel} ${start}`,
});
const journalOf = (dir: string, phrases: Phrase[], torn = '') =>
  writeFileSync(join(dir, JOURNAL), `${phrases.map((p) => JSON.stringify(p)).join('\n')}\n${torn}`);

test('a session cut off is trimmed by the rule of recovery, marked finished, and its locks are cleaned', () => {
  const { dir } = cutOff(32_000, 30_001);
  appendFileSync(join(dir, 'me.pcm'), Buffer.from([1])); // half a sample
  const done = finalizeSession(dir);
  expect(done).toEqual({ usableSamples: { me: 30_001, others: 30_001 } });
  expect(statSync(join(dir, 'me.pcm')).size).toBe(60_002);
  expect(statSync(join(dir, 'others.pcm')).size).toBe(60_002);
  expect(readManifest(dir, realDisk)).toMatchObject({ finished: true, transcribed: false });
  expect(readdirSync(dir).sort()).toEqual(['me.pcm', 'others.pcm', 'session.json']);
});

test('a channel lost for longer than 5 s keeps the other one whole', () => {
  const { dir } = cutOff(200_000, 50_000);
  expect(finalizeSession(dir).usableSamples).toEqual({ me: 200_000, others: 50_000 });
  expect(statSync(join(dir, 'me.pcm')).size).toBe(400_000);
});

test('the gaps are kept as they were', () => {
  const { dir } = cutOff(16_000, 16_000);
  const mark = {
    gap: 1,
    channel: 'others',
    reason: 'lost',
    offset: 8000,
    start: '2026-11-24T18:00:00.500Z',
  } as const;
  appendGaps(dir, [mark]);
  const before = readFileSync(join(dir, 'gaps.jsonl'), 'utf8');
  finalizeSession(dir);
  expect(readFileSync(join(dir, 'gaps.jsonl'), 'utf8')).toBe(before);
});

test('phrases of a trimmed channel that its lost audio decided leave the journal; the rest stay as they were', () => {
  // me loses 0.5 s; a phrase of it that ends within 6.5 s of the new end may have been ended by what is gone.
  const { dir } = cutOff(200_000, 192_000);
  const kept = [phrase('me', 0, 4), phrase('others', 0, 11.5), phrase('others', 11.6, 11.9)];
  journalOf(dir, [...kept, phrase('me', 4.2, 5.6), phrase('me', 6, 11.9)], '{"channel":"me","sta');
  finalizeSession(dir);
  expect(readJournal(dir)).toEqual(kept);
  // Nothing trimmed: the journal is not touched, its torn line too.
  const untouched = cutOff(48_000, 48_000, 'b2');
  journalOf(untouched.dir, [phrase('me', 0, 2.9), phrase('others', 0, 2.9)], '{"channel":"me","sta');
  const before = readFileSync(join(untouched.dir, JOURNAL), 'utf8');
  finalizeSession(untouched.dir);
  expect(readFileSync(join(untouched.dir, JOURNAL), 'utf8')).toBe(before);
});

test('a second crash at any step of a recovery recovers to the same session', () => {
  // Each step a recovery takes on the disk, stopped before it, then a whole recovery after.
  const reference = cutOff(48_000, 40_000);
  journalOf(reference.dir, [phrase('me', 0, 1), phrase('me', 1.2, 2.8)]);
  finalizeSession(reference.dir);
  const expected = snapshot(reference.dir);
  for (let stop = 0; stop < 12; stop++) {
    const s = cutOff(48_000, 40_000);
    journalOf(s.dir, [phrase('me', 0, 1), phrase('me', 1.2, 2.8)]);
    let steps = 0;
    const io = {
      ...realDisk,
      write(...args: Parameters<typeof realDisk.write>) {
        if (steps++ === stop) throw Object.assign(new Error('killed'), { code: 'EIO' });
        return realDisk.write(...args);
      },
      truncate(fd: number, n: number) {
        if (steps++ === stop) throw Object.assign(new Error('killed'), { code: 'EIO' });
        realDisk.truncate(fd, n);
      },
      rename(from: string, to: string) {
        if (steps++ === stop) throw Object.assign(new Error('killed'), { code: 'EIO' });
        realDisk.rename(from, to);
      },
    };
    try {
      finalizeSession(s.dir, io);
    } catch {
      // the crash
    }
    // The next launch, as it finds the session.
    recoverSessions(s.root, { open: new Set() });
    expect(snapshot(s.dir)).toEqual(expected);
  }
});

function snapshot(dir: string) {
  const { sessionId: _id, ...manifest } = readManifest(dir, realDisk) ?? {};
  return {
    files: readdirSync(dir).sort(),
    me: statSync(join(dir, 'me.pcm')).size,
    others: statSync(join(dir, 'others.pcm')).size,
    journal: readJournal(dir),
    manifest,
  };
}

test('a session that is being written now is left alone', () => {
  const { root, dir } = cutOff(16_000, 16_000);
  const sink = new PcmSink(join(dir, 'others.pcm'));
  try {
    expect(recoverSessions(root, { open: new Set() })).toEqual([
      { sessionId: '20261124-150000-a1', dir, held: false, outcome: 'busy' },
    ]);
    expect(readManifest(dir, realDisk)?.finished).toBe(false);
  } finally {
    sink.close();
  }
  expect(recoverSessions(root, { open: new Set(['20261124-150000-a1']) })).toEqual([]);
  expect(recoverSessions(root, { open: new Set() })).toEqual([
    { sessionId: '20261124-150000-a1', dir, held: false, outcome: 'finalized' },
  ]);
});

test('held, finished and unreadable sessions: held ones are finalized and say so, finished ones are not seen', () => {
  const { root, dir } = cutOff(16_000, 16_000);
  holdSession(dir);
  const done = createSessionDir(root, meta({ sessionId: 'done' }));
  markSession(done, { finished: true });
  const broken = createSessionDir(root, meta({ sessionId: 'broken' }));
  const sink = new PcmSink(join(broken, 'me.pcm'));
  sink.append(ramp(100));
  sink.close();
  writeFileSync(join(broken, 'session.json'), '{"sessionId":');
  const found = recoverSessions(root, { open: new Set() });
  expect(found).toEqual([
    { sessionId: '20261124-150000-a1', dir, held: true, outcome: 'finalized' },
    { sessionId: 'broken', dir: broken, held: false, outcome: 'finalized' },
  ]);
  expect(readManifest(dir, realDisk)).toMatchObject({ finished: true, transcribed: false });
  expect(existsSync(join(dir, 'held'))).toBe(true);
  expect(readManifest(broken, realDisk)).toMatchObject({ sessionId: 'broken', finished: true });
  expect(existsSync(join(broken, 'session.json.bad'))).toBe(true);
});

test('a session the disk refuses is reported failed with its code, and its audio stays', () => {
  const { root, dir } = cutOff(16_000, 8000);
  const io = {
    ...realDisk,
    truncate() {
      throw Object.assign(new Error('no'), { code: 'EACCES' });
    },
  };
  expect(recoverSessions(root, { open: new Set() }, io)).toEqual([
    { sessionId: '20261124-150000-a1', dir, held: false, outcome: 'failed', code: 'EACCES' },
  ]);
  expect(statSync(join(dir, 'me.pcm')).size).toBe(32_000);
  expect(readManifest(dir, realDisk)?.finished).toBe(false);
});

test('at launch the lock leftovers of a killed process go from every session folder that nobody writes', () => {
  const { root, dir } = cutOff(16_000, 16_000);
  markSession(dir, { finished: true, transcribed: true });
  const busy = cutOff(16_000, 16_000, 'busy');
  const moved = join(root, 'busy');
  // Its own root: the same id under another one.
  renameSync(busy.dir, moved);
  const sink = new PcmSink(join(moved, 'others.pcm'));
  const open = cutOff(16_000, 16_000, 'open');
  renameSync(open.dir, join(root, 'open'));
  try {
    expect(cleanLocks(root, { open: new Set(['open']) })).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(['me.pcm', 'others.pcm', 'session.json']);
    expect(readdirSync(moved).filter((n) => n.includes('.lock')).length).toBeGreaterThan(0);
    expect(readdirSync(join(root, 'open')).filter((n) => n.includes('.lock')).length).toBe(4);
  } finally {
    sink.close();
  }
});

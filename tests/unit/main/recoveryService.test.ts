import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { readManifest } from '../../../src/core/recording/manifest.ts';
import { PcmSink, realDisk } from '../../../src/core/recording/pcmSink.ts';
import { planRecovery } from '../../../src/core/recording/recovery.ts';
import type { KeepDays } from '../../../src/core/recording/retention.ts';
import {
  createSessionDir,
  type FoundSession,
  holdSession,
  markSession,
} from '../../../src/core/recording/sessionDir.ts';
import { JOURNAL, realJournalDisk } from '../../../src/core/stt/journal.ts';
import {
  createRecovery,
  NOT_RECOVERED,
  RECOVERING_LINE,
  sweepAudio,
} from '../../../src/main/services/recoveryService.ts';
import type { Channel, SessionMeta } from '../../../src/shared/types.ts';
import { meta } from '../recording/helpers.ts';
import { FULL_SIZE, sized } from '../seeds.ts';
import { audio, seeded } from '../stt/speech.ts';
import { folders, type Launch, launchApp, meetingFileOf, transcriptOf } from './pipeline.ts';

// Every file written here is flushed to the disk, which costs milliseconds each on a Mac and is most of the time of
// the orders below. No test looks at the flush, so it is left out unless ANOTACAI_SEEDS is set (as stt/world.ts does).
if (!FULL_SIZE) {
  realDisk.fsync = () => {};
  realJournalDisk.flush = () => {};
}

// One folder of this file's own for all its sessions: the shared temporary folder holds a great many entries, and
// making folders there beside the other test files was most of the time of this file in the full suite.
const BASE = mkdtempSync(join(tmpdir(), 'anotacai-recovery-'));
afterAll(() => rmSync(BASE, { recursive: true, force: true }));
const tempRoot = () => mkdtempSync(join(BASE, 'r-'));

const CHUNK = 16_000; // a second; the capture appends more often, which changes nothing here
const CHUNKS = 4;
const DEAD = 999_999; // a process id no program has

// Speech and silence in turns, other on each channel, the same in every test.
function sound(seed: number): Record<Channel, Int16Array> {
  const make = (s: number) => {
    const random = seeded(s);
    const stretches = Array.from({ length: 12 }, (_, i) => ({
      speech: i % 2 === 0,
      samples: 6000 + Math.floor(random() * 8000),
    }));
    return audio(random, stretches).slice(0, CHUNK * CHUNKS);
  };
  return { me: make(seed), others: make(seed + 1) };
}
const SOUND = sound(7);
const ORDERS = sized(200, 10);
const SESSION = meta({ sessionId: '20261124-150000-k1', source: 'adhoc', eventId: undefined });

const turns = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
};

type Kill = { step: number; tear?: number; tornLine?: boolean; turns: () => number };

/** A recording as the app makes it, transcribed live as it goes, cut off by a crash before `kill.step`. */
async function recordUntil(root: string, meetings: string, kill: Kill): Promise<string> {
  const l = launchApp(root, meetings);
  const facts: SessionMeta = { ...SESSION };
  const dir = createSessionDir(root, facts);
  l.files.started({ ...facts, dir });
  l.stt.live({ sessionId: facts.sessionId, dir });
  l.stt.load('parakeet-v3');
  const sinks = { me: new PcmSink(join(dir, 'me.pcm')), others: new PcmSink(join(dir, 'others.pcm')) };
  let step = 0;
  outer: for (let i = 0; i < CHUNKS; i++) {
    for (const channel of ['me', 'others'] as const) {
      const chunk = SOUND[channel].subarray(i * CHUNK, (i + 1) * CHUNK);
      if (++step === kill.step) {
        // What was being written when the process died.
        if (kill.tear)
          appendFileSync(join(dir, `${channel}.pcm`), Buffer.from(chunk.buffer, chunk.byteOffset, kill.tear));
        break outer;
      }
      sinks[channel].append(chunk);
      l.stt.audio(facts.sessionId, channel, sinks[channel].samplesWritten());
      await turns(kill.turns());
    }
  }
  await l.files.settled();
  l.crash();
  if (kill.tornLine) appendFileSync(join(dir, JOURNAL), '{"channel":"others","start":1.');
  for (const channel of ['me', 'others'] as const) {
    sinks[channel].close();
    writeFileSync(join(dir, `${channel}.pcm.lock`), `${DEAD} 0b6f2c1e-1111-4222-8333-944445555666`);
  }
  return dir;
}

/** The next launch: recovery, then the catch-up and the model, as recording.ts does them. */
function relaunch(root: string, meetings: string, more: { open?: () => string[] } = {}) {
  // The meetings folder too, for what a crash left there.
  const notices: string[] = [];
  let changes = 0;
  const recovery = createRecovery({
    root,
    openSessions: more.open ?? (() => []),
    meetingsFolder: () => meetings,
    notify: (text) => notices.push(text),
    changed: () => changes++,
    log: () => {},
    timeZone: 'America/Sao_Paulo',
  });
  const l: Launch = launchApp(root, meetings, { caughtUp: (id, ok) => recovery.ended(id, ok) });
  const found = recovery.run();
  l.app.catchUp(root);
  l.stt.load('parakeet-v3');
  return { l, recovery, found, notices, changes: () => changes };
}

/** A recording of exactly these samples that was stopped, and caught up at a later launch. */
const references = new Map<string, Promise<string>>();
function uncut(samples: Record<Channel, number>): Promise<string> {
  const key = `${samples.me} ${samples.others}`;
  let made = references.get(key);
  if (!made) {
    made = (async () => {
      const { root, meetings } = folders(tempRoot());
      const l = launchApp(root, meetings);
      const dir = createSessionDir(root, SESSION);
      l.files.started({ ...SESSION, dir });
      await l.files.settled();
      for (const channel of ['me', 'others'] as const) {
        const sink = new PcmSink(join(dir, `${channel}.pcm`));
        for (let at = 0; at < samples[channel]; at += CHUNK)
          sink.append(SOUND[channel].subarray(at, Math.min(at + CHUNK, samples[channel])));
        sink.close();
      }
      markSession(dir, { finished: true });
      l.crash(); // the app quit after the stop, before the transcription
      const next = launchApp(root, meetings);
      next.app.catchUp(root);
      next.stt.load('parakeet-v3');
      return meetingFileOf(dir, meetings);
    })();
    references.set(key, made);
  }
  return made;
}

function firstDifference(got: string, want: string): { line?: number; got?: string; want?: string } {
  if (got === want) return {};
  const a = got.split('\n');
  const b = want.split('\n');
  const line = a.findIndex((l, i) => l !== b[i]);
  const at = line === -1 ? a.length : line;
  return { line: at, got: a[at] ?? '(end)', want: b[at] ?? '(end)' };
}

describe('recovery at launch', () => {
  test('recovery produces a file for a session killed mid-recording', async () => {
    const { root, meetings } = folders(tempRoot());
    const dir = await recordUntil(root, meetings, { step: 6, tear: 3001, turns: () => 2 });
    const usable = planRecovery({ dir } as FoundSession).usableSamples;
    // Others was cut in the middle of a chunk, half a sample too: both keep what others has (ruling B).
    expect(usable).toEqual({ me: 2 * CHUNK + 1500, others: 2 * CHUNK + 1500 });
    const { found, notices } = relaunch(root, meetings);
    expect(found).toEqual([{ sessionId: SESSION.sessionId, dir, held: false, outcome: 'finalized' }]);
    const text = await meetingFileOf(dir, meetings);
    expect(text).toBe(await uncut(usable));
    expect(transcriptOf(text)).toMatch(/\] Me: w\S+ n\d+$/m);
    expect(transcriptOf(text)).toMatch(/\] Others: w\S+ n\d+$/m);
    expect(text).toMatch(/^source: adhoc$/m);
    expect(notices).toEqual([]);
  });

  // 200 orders with ANOTACAI_SEEDS; the suite runs 10 of the same seeds. Under a second alone; beside the others
  // in the gate it took 12.6 s once (measured 2026-11-30) and timed out at ten, so it has a minute.
  test(
    `a recording killed at ${ORDERS} random moments recovers to the file of the uncut run`,
    async () => {
      // Each order has a seed of its own and folders of its own, so they run ten at a time and repeat all the same.
      const one = async (order: number) => {
        const random = seeded(2411 + order);
        const kill: Kill = {
          step: 2 + Math.floor(random() * (2 * CHUNKS - 1)),
          turns: () => Math.floor(random() * 4),
          ...(random() < 0.5 && { tear: 1 + Math.floor(random() * (2 * CHUNK - 1)) }),
          ...(random() < 0.3 && { tornLine: true }),
        };
        const base = tempRoot();
        const { root, meetings } = folders(base);
        const dir = await recordUntil(root, meetings, kill);
        const usable = planRecovery({ dir } as FoundSession).usableSamples;
        relaunch(root, meetings);
        const text = await meetingFileOf(dir, meetings);
        rmSync(base, { recursive: true, force: true });
        // The first line that differs, not the whole file: a diff of two long texts takes minutes.
        expect({
          order,
          kill: { ...kill, turns: undefined },
          ...firstDifference(text, await uncut(usable)),
        }).toEqual({
          order,
          kill: { ...kill, turns: undefined },
        });
      };
      const orders = ORDERS;
      for (let from = 0; from < orders; from += 10)
        await Promise.all(Array.from({ length: Math.min(10, orders - from) }, (_, i) => one(from + i)));
    },
    sized(120_000, 60_000),
  );

  test('a second crash while the recovered session is transcribed ends in the same file at the launch after', async () => {
    const { root, meetings } = folders(tempRoot());
    const dir = await recordUntil(root, meetings, { step: 7, turns: () => 0 });
    const usable = planRecovery({ dir } as FoundSession).usableSamples;
    for (const wait of [0, 1, 3, 6]) {
      const second = relaunch(root, meetings);
      await turns(wait);
      second.l.crash();
    }
    relaunch(root, meetings);
    expect(await meetingFileOf(dir, meetings)).toBe(await uncut(usable));
  });

  test('a recording that runs while recovery does is left alone, and both end in their own files', async () => {
    const { root, meetings } = folders(tempRoot());
    const crashed = await recordUntil(root, meetings, { step: 5, turns: () => 1 });
    // The new recording of this launch: its folder, its open sinks, its id among the open sessions.
    const now = meta({ sessionId: '20261124-160000-n1', source: 'adhoc', eventId: undefined });
    const dir = createSessionDir(root, now);
    const sink = new PcmSink(join(dir, 'me.pcm'));
    sink.append(SOUND.me.subarray(0, CHUNK));
    const { found } = relaunch(root, meetings, { open: () => [now.sessionId] });
    expect(found.map((f) => f.sessionId)).toEqual([SESSION.sessionId]);
    await meetingFileOf(crashed, meetings);
    expect(readManifest(dir, realDisk)).toMatchObject({ finished: false, transcribed: false });
    expect(statSync(join(dir, 'me.pcm')).size).toBe(CHUNK * 2);
    sink.append(SOUND.me.subarray(CHUNK, 2 * CHUNK)); // it goes on
    sink.close();
    expect(statSync(join(dir, 'me.pcm')).size).toBe(CHUNK * 4);
  });

  test('a recording whose sinks are open, even if it is not known as open, is not touched', async () => {
    const { root, meetings } = folders(tempRoot());
    const dir = createSessionDir(root, SESSION);
    const sink = new PcmSink(join(dir, 'others.pcm'));
    sink.append(SOUND.others.subarray(0, CHUNK));
    const { found, notices } = relaunch(root, meetings);
    expect(found).toEqual([{ sessionId: SESSION.sessionId, dir, held: false, outcome: 'busy' }]);
    expect(readManifest(dir, realDisk)?.finished).toBe(false);
    expect(notices).toEqual([]);
    sink.close();
  });

  test('a held session is finalized and kept, and nothing is transcribed or written of it', async () => {
    const { root, meetings } = folders(tempRoot());
    const dir = await recordUntil(root, meetings, { step: 5, turns: () => 0 });
    holdSession(dir);
    const before = readFileSync(join(meetings, readdirSync(meetings)[0] ?? ''), 'utf8');
    const { found, l } = relaunch(root, meetings);
    expect(found).toEqual([{ sessionId: SESSION.sessionId, dir, held: true, outcome: 'finalized' }]);
    await turns(50);
    await l.files.settled();
    expect(readManifest(dir, realDisk)).toMatchObject({ finished: true, transcribed: false });
    expect(l.events.filter((e) => e.type === 'done')).toEqual([]);
    const after = readFileSync(join(meetings, readdirSync(meetings)[0] ?? ''), 'utf8');
    expect(after).toBe(before);
  });

  test('the tray line shows while a recovered session waits for its transcript, and goes with it', async () => {
    const { root, meetings } = folders(tempRoot());
    const dir = await recordUntil(root, meetings, { step: 3, turns: () => 0 });
    const run = relaunch(root, meetings);
    expect(run.recovery.line()).toBe(RECOVERING_LINE);
    await meetingFileOf(dir, meetings);
    await expect.poll(() => run.recovery.line()).toBeUndefined();
    expect(run.changes()).toBeGreaterThanOrEqual(2);
    // Nothing to recover: no line at all.
    const again = relaunch(root, meetings);
    expect(again.found).toEqual([]);
    expect(again.recovery.line()).toBeUndefined();
  });

  test('a session that cannot be recovered is told once, without its title, and its audio is kept', async () => {
    const { root, meetings } = folders(tempRoot());
    const one = await recordUntil(root, meetings, { step: 3, turns: () => 0 });
    // A journal that is no journal: the transcription refuses it, and the session stays as it is.
    writeFileSync(join(one, JOURNAL), 'not a journal\n');
    const run = relaunch(root, meetings);
    await expect.poll(() => run.notices).toEqual([NOT_RECOVERED]);
    expect(NOT_RECOVERED).not.toContain(SESSION.title);
    expect(statSync(join(one, 'me.pcm')).size).toBeGreaterThan(0);
    expect(readManifest(one, realDisk)).toMatchObject({ finished: true, transcribed: false });
    expect(run.recovery.line()).toBeUndefined();
  });

  test('a crash while the meeting file is first made leaves nothing behind once recovered, and the file has its name', async () => {
    const { root, meetings } = folders(tempRoot());
    // A process killed between the copy and its rename: that rename never ends.
    const l = launchApp(root, meetings, { writerIo: { rename: () => new Promise<void>(() => {}) } });
    const dir = createSessionDir(root, SESSION);
    l.files.started({ ...SESSION, dir });
    await expect
      .poll(() => readdirSync(meetings).sort(), { timeout: 5000 })
      .toEqual([expect.stringMatching(/^\.anotacai-[0-9a-f-]{36}\.tmp$/), expect.stringMatching(/\.md$/)]);
    const reserved = readdirSync(meetings).find((n) => n.endsWith('.md')) ?? '';
    expect(statSync(join(meetings, reserved)).size).toBe(0);
    const sink = new PcmSink(join(dir, 'me.pcm'));
    sink.append(SOUND.me.subarray(0, CHUNK));
    sink.close();
    l.crash();
    // An empty file of the owner and a file of the owner's own are never touched.
    writeFileSync(join(meetings, 'empty of the owner.md'), '');
    writeFileSync(join(meetings, '.anotacai-notes.tmp'), 'mine');
    relaunch(root, meetings);
    await expect.poll(() => readManifest(dir, realDisk)?.transcribed, { timeout: 8000 }).toBe(true);
    expect(readdirSync(meetings).sort()).toEqual(
      ['.anotacai-notes.tmp', 'empty of the owner.md', reserved].sort(),
    );
    expect(readFileSync(join(meetings, reserved), 'utf8')).toContain(`id: ${SESSION.sessionId}`);
  });

  test("a crash's hidden copies are cleaned at launch in the daily and briefs folders too, and nothing else there", () => {
    const { root, meetings } = folders(tempRoot());
    const daily = join(root, '..', 'daily');
    const briefs = join(meetings, 'briefs');
    const copy = '.anotacai-0b6f2c1e-1111-4222-8333-944445555666.tmp';
    for (const folder of [daily, briefs]) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, copy), 'half');
      writeFileSync(join(folder, '2026-11-24.md'), 'mine');
      writeFileSync(join(folder, '.anotacai-notes.tmp'), 'not one of ours');
    }
    createRecovery({
      root,
      openSessions: () => [],
      meetingsFolder: () => meetings,
      otherFolders: () => [daily, briefs],
      notify: () => {},
      changed: () => {},
      log: () => {},
    }).run();
    for (const folder of [daily, briefs])
      expect(readdirSync(folder).toSorted()).toEqual(['.anotacai-notes.tmp', '2026-11-24.md']);
  });

  test('a session the disk refuses to finalize is told once and stays for the next launch', () => {
    const { root } = folders(tempRoot());
    const notices: string[] = [];
    const dirs = ['a1', 'a2'].map((id) => createSessionDir(root, meta({ sessionId: id })));
    for (const dir of dirs) writeFileSync(join(dir, 'me.pcm'), Buffer.alloc(10));
    const recovery = createRecovery({
      root,
      openSessions: () => [],
      notify: (text) => notices.push(text),
      changed: () => {},
      log: () => {},
      io: {
        ...realDisk,
        rename() {
          throw Object.assign(new Error('no'), { code: 'EROFS' });
        },
      },
    });
    expect(recovery.run().map((r) => r.outcome)).toEqual(['failed', 'failed']);
    expect(notices).toEqual([NOT_RECOVERED]);
    expect(recovery.line()).toBeUndefined();
    for (const dir of dirs) expect(readManifest(dir, realDisk)?.finished).toBe(false);
  });
});

describe('audio retention', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const sweep = (root: string, keepDays: KeepDays, open: string[] = []) =>
    sweepAudio({ root, clockFile: join(root, '..', 'retention-clock.json'), now, keepDays, open });

  test('audio is deleted only after its transcript is on disk', async () => {
    const { root, meetings } = folders(tempRoot());
    const dir = await recordUntil(root, meetings, { step: 5, turns: () => 0 });
    // The meeting file cannot be written: the session stays untranscribed, and its audio with it.
    const first = launchApp(root, meetings, { written: () => false });
    createRecovery({
      root,
      openSessions: () => [],
      notify: () => {},
      changed: () => {},
      log: () => {},
    }).run();
    first.app.catchUp(root);
    first.stt.load('parakeet-v3');
    await expect.poll(() => first.events.some((e) => e.type === 'done')).toBe(true);
    await turns(20);
    expect(readManifest(dir, realDisk)).toMatchObject({ finished: true, transcribed: false });
    expect(sweep(root, 'delete-after-transcript')).toEqual([]);
    expect(statSync(join(dir, 'me.pcm')).size).toBeGreaterThan(0);
    first.crash();
    // At the next launch it is written; only then does the audio go, and the journal and the file stay.
    const second = launchApp(root, meetings);
    second.app.catchUp(root);
    second.stt.load('parakeet-v3');
    const text = await meetingFileOf(dir, meetings);
    expect(sweep(root, 'delete-after-transcript')).toEqual([dir]);
    expect(readdirSync(dir).filter((n) => n.endsWith('.pcm'))).toEqual([]);
    expect(readFileSync(join(dir, JOURNAL), 'utf8').length).toBeGreaterThan(0);
    expect(transcriptOf(readFileSync(join(meetings, readdirSync(meetings)[0] ?? ''), 'utf8'))).toBe(
      transcriptOf(text),
    );
  });

  test('held, untranscribed, unfinished and open sessions keep their audio whatever the setting', () => {
    const { root } = folders(tempRoot());
    const make = (id: string, change: { finished?: boolean; transcribed?: boolean }, held = false) => {
      const dir = createSessionDir(root, meta({ sessionId: id, startedAt: '2026-11-01T10:00:00-03:00' }));
      writeFileSync(join(dir, 'others.pcm'), Buffer.alloc(100));
      if (Object.keys(change).length > 0) markSession(dir, change);
      if (held) holdSession(dir);
      return dir;
    };
    const done = make('done', { finished: true, transcribed: true });
    make('held', { finished: true, transcribed: true }, true);
    make('untranscribed', { finished: true });
    make('unfinished', {});
    make('open', { finished: true, transcribed: true });
    expect(sweep(root, 'delete-after-transcript', ['open'])).toEqual([done]);
    expect(sweep(root, 'forever')).toEqual([]);
  });

  test('a number of days counts only once the clock was seen a day before; the clock is kept between runs', () => {
    const { root } = folders(tempRoot());
    const dir = createSessionDir(root, meta({ sessionId: 'old', startedAt: '2026-11-01T10:00:00-03:00' }));
    writeFileSync(join(dir, 'me.pcm'), Buffer.alloc(100));
    const old = new Date('2026-11-01T14:00:00Z').getTime() / 1000;
    utimesSync(join(dir, 'me.pcm'), old, old);
    markSession(dir, { finished: true, transcribed: true });
    // Never seen before: no age is believed yet.
    expect(sweep(root, 7)).toEqual([]);
    const later = (h: number) =>
      sweepAudio({
        root,
        clockFile: join(root, '..', 'retention-clock.json'),
        now: new Date(now.getTime() + h * 3_600_000),
        keepDays: 7,
        open: [],
      });
    expect(later(12)).toEqual([]);
    expect(later(25)).toEqual([dir]);
  });
});

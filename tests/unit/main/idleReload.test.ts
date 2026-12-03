import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { createSessionDir, markSession } from '../../../src/core/recording/sessionDir.ts';
import { meta } from '../recording/helpers.ts';
import { audio, seeded } from '../stt/speech.ts';
import { folders, launchApp } from './pipeline.ts';

// The speech process is freed when idle and loaded again for the next need (core/stt/service.ts IDLE_MS). Its
// `ready` then is not the first of the run: the catch-up that follows the first one is not run again, so a session
// whose catch-up failed in this run is not queued at every reload. Through the app's real chain, with the real
// engine on a fake model (pipeline.ts).

const BASE = mkdtempSync(join(tmpdir(), 'anotacai-idle-'));
afterAll(() => rmSync(BASE, { recursive: true, force: true }));

const R = 16_000;
const pcmOf = (seed: number) =>
  audio(
    seeded(seed),
    Array.from({ length: 6 }, (_, i) => ({ speech: i % 2 === 1, samples: R })),
  );

function finishedSession(root: string, sessionId: string, seed: number): string {
  const dir = createSessionDir(root, meta({ sessionId, source: 'adhoc', eventId: undefined }));
  const pcm = pcmOf(seed);
  writeFileSync(join(dir, 'me.pcm'), Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength));
  markSession(dir, { finished: true });
  return dir;
}

test('a reload after an idle time does not queue again a catch-up that failed in this run', async () => {
  const { root, meetings } = folders(mkdtempSync(join(BASE, 'r-')));
  const failing = '20261124-150000-f1';
  finishedSession(root, failing, 1);
  // Its meeting file cannot be written: the catch-up ends untranscribed.
  const l = launchApp(root, meetings, { written: (id) => id !== failing, idleMs: 50 });
  const doneOf = (id: string) => l.events.filter((e) => e.type === 'done' && e.sessionId === id).length;
  try {
    expect(l.app.catchUp(root)).toEqual([failing]);
    l.stt.load('parakeet-v3');
    await expect.poll(() => doneOf(failing)).toBe(1);
    // Freed once nothing needs it.
    await expect.poll(() => l.kills()).toBe(1);
    // A split of voices of another session needs it again: a new process, which says ready.
    const other = createSessionDir(root, meta({ sessionId: '20261124-160000-s2', source: 'adhoc' }));
    l.stt.diarize({ sessionId: '20261124-160000-s2', dir: other }, join(other, 'none.wav'), 1);
    await expect.poll(() => l.events.filter((e) => e.type === 'diarization').length).toBe(1);
    expect(l.spawns()).toBe(2);
    expect(l.events.filter((e) => e.type === 'model' && e.state === 'ready')).toHaveLength(2);
    // A session's work comes before a split, so a catch-up queued at the reload would have ended by now.
    expect(doneOf(failing)).toBe(1);
  } finally {
    l.crash();
  }
});

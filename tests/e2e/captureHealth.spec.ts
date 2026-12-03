import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, test } from '@playwright/test';
import { stopAsTask } from './pauseResume.ts';
import { orUnpacked } from './unpacked.ts';

// The health check of the capture page on the test build (captureHealth.ts): the system audio's track is ended
// as a device that goes away would end it, with no ended event, so that only the check can find it. The first
// time the page opens it again itself; the second time it is an ended stream as before, which the service's
// reacquires open again. The other side's tone comes back both times.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};

type Hook = {
  anotacaiRecording?: {
    control: { start(): Promise<{ ok: boolean }> };
    service: { status(): { state: string; recordedMs: number }; stop(): boolean; openSessions(): string[] };
    test: { captureWindows(): Electron.BrowserWindow[]; health(): string[] };
  };
};

async function launch(): Promise<{ app: ElectronApplication; dir: string }> {
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-health-'));
  const events = join(dir, 'events.json');
  writeFileSync(events, '[]');
  const env = { ...process.env, ANOTACAI_E2E_DIR: dir, ANOTACAI_E2E_EVENTS: events };
  return {
    app: await _electron.launch({ ...orUnpacked(executablePath), env: env as Record<string, string> }),
    dir,
  };
}

const inPage = (app: ElectronApplication, script: string) =>
  app.evaluate((_electron, code) => {
    const [w] = (globalThis as Hook).anotacaiRecording?.test.captureWindows() ?? [];
    return w ? (w.webContents.executeJavaScript(code) as Promise<number | undefined>) : -1;
  }, script);
const health = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.health() ?? []);

// Times the signal goes from below zero to zero or above, per second.
function crossingsPerSec(pcm: Int16Array): number {
  let n = 0;
  for (let i = 1; i < pcm.length; i++) if ((pcm[i - 1] as number) < 0 && (pcm[i] as number) >= 0) n++;
  return n / (pcm.length / 16_000);
}

test('an ended system audio track is opened again by the page once, then by the reacquires; both files stay one length', async () => {
  const { app, dir } = await launch();
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().state))
      .toBe('recording');
    await expect.poll(() => inPage(app, 'window.anotacaiOpenTracks()')).toBe(2);
    const recorded = () =>
      app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().recordedMs ?? 0);

    // The first end: the page opens it again itself.
    await inPage(app, "window.anotacaiEndTrack('others')");
    await expect
      .poll(() => health(app), { timeout: 10_000 })
      .toEqual(['capture health others ended rebuilt 1']);
    await expect.poll(() => inPage(app, 'window.anotacaiOpenTracks()')).toBe(2);
    // The rebuild is done by the time it is told: what is recorded from here is its tone.
    const rebuiltMs = await recorded();
    await expect.poll(async () => (await recorded()) - rebuiltMs, { timeout: 15_000 }).toBeGreaterThan(3000);

    // The second end: an ended stream as on main, which the service's reacquires open again.
    await inPage(app, "window.anotacaiEndTrack('others')");
    await expect
      .poll(() => health(app), { timeout: 10_000 })
      .toEqual(['capture health others ended rebuilt 1', 'capture health others ended again 2']);
    await expect.poll(() => inPage(app, 'window.anotacaiOpenTracks()'), { timeout: 10_000 }).toBe(2);
    const backMs = await recorded();
    await expect.poll(async () => (await recorded()) - backMs, { timeout: 15_000 }).toBeGreaterThan(2000);

    expect(await stopAsTask(app)).toBe(true);
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length))
      .toBe(0);
    const root = join(dir, 'sessions');
    const [one] = readdirSync(root);
    const session = join(root, one ?? '');
    const samples = (c: 'me' | 'others') => {
      const bytes = readFileSync(join(session, `${c}.pcm`));
      return Int16Array.from({ length: bytes.length / 2 }, (_, i) => bytes.readInt16LE(i * 2));
    };
    const me = samples('me');
    const others = samples('others');
    // One clock for both sides, through both ends.
    expect(others.length).toBe(me.length);
    // The other side's tone after the rebuild and after the reacquire.
    const at = (ms: number) => Math.round((ms / 1000) * 16_000);
    expect(crossingsPerSec(others.subarray(at(rebuiltMs + 500), at(rebuiltMs + 2500)))).toBeCloseTo(1000, -1);
    expect(crossingsPerSec(others.subarray(at(backMs + 500), at(backMs + 1500)))).toBeCloseTo(1000, -1);
    // The second end is a loss of the other side, as any ended stream is, until the reacquire.
    const gaps = readFileSync(join(session, 'gaps.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { channel: string; reason: string });
    expect(gaps.some((g) => g.channel === 'others' && g.reason === 'lost')).toBe(true);
  } finally {
    await app.close();
  }
});

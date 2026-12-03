import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { orUnpacked } from './unpacked.ts';

// When nobody has spoken for a while the ask window asks whether to stop (the stop suggestion of
// core/recording/notices.ts, judged by the transcription's speech detector). The test build, made by
// `npm run dist:e2e`, with its transcription that hears the test tones as speech: with ANOTACAI_E2E_TONES_SEC the
// tones stop after that many seconds, and from then on nobody speaks. The owner's time is set to its shortest,
// 30 s. No real microphone; the meetings folder is the test's own.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const PICTURES = join(process.cwd(), 'test-results', 'screens');

type Hook = {
  anotacaiRecording?: {
    control: { start(eventId?: string): Promise<{ ok: boolean }> };
    service: { status(): { state: string; suggestStop: boolean } };
  };
};

async function launch(): Promise<ElectronApplication> {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-e2e-silence-'));
  const dir = join(root, 'data');
  const meetings = join(root, 'meetings');
  for (const d of [dir, meetings]) mkdirSync(d);
  const events = join(dir, 'events.json');
  writeFileSync(events, '[]');
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({
      meetingsFolder: meetings,
      summaries: 'off',
      briefs: false,
      digest: false,
      silenceStopSec: 30,
    }),
  );
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: events,
    ANOTACAI_E2E_FAKE_STT: '1',
    // Someone speaks on both sides for 6 s, then nobody.
    ANOTACAI_E2E_TONES_SEC: '6',
  };
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
  const app = await _electron.launch({ ...orUnpacked(executablePath), env: env as Record<string, string> });
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
  } catch (e) {
    // A start that never got that far leaves no app behind.
    await app.close();
    throw e;
  }
  return app;
}

const status = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status());
const askPages = (app: ElectronApplication) =>
  app.windows().filter((p) => !p.isClosed() && p.url().endsWith('/ask/index.html'));

/** A recording made by hand, of no call: before this change nothing ever suggested to stop one. */
async function record(app: ElectronApplication): Promise<number> {
  expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
    ok: true,
  });
  await expect.poll(async () => (await status(app))?.state).toBe('recording');
  return Date.now();
}
/** The question, drawn, once a press on it counts (0.7 s after it was drawn). */
async function asked(app: ElectronApplication): Promise<Page> {
  await expect.poll(() => askPages(app).length, { timeout: 70_000 }).toBe(1);
  const page = askPages(app)[0] as Page;
  await expect(page.getByRole('heading')).toHaveText('Nobody has spoken for 30 seconds');
  const from = Date.now();
  await expect.poll(() => Date.now() - from, { intervals: [100] }).toBeGreaterThanOrEqual(900);
  return page;
}

test("nobody has spoken for the owner's time: asked in the ask window; Stop recording stops it", async () => {
  test.setTimeout(150_000);
  const app = await launch();
  try {
    const started = await record(app);
    const page = await asked(app);
    // Not before the 6 s of speech and the 30 s without any had passed.
    expect(Date.now() - started).toBeGreaterThanOrEqual(34_000);
    expect((await status(app))?.suggestStop).toBe(true);
    await expect(page.locator('.title')).toHaveText('Stop recording?');
    await expect(page.getByRole('button')).toHaveText(['Keep recording', 'Stop recording']);
    const fit = await page.evaluate(() => ({
      content: document.documentElement.scrollHeight,
      last: Math.max(
        ...[...document.querySelectorAll('main > *')].map((e) => e.getBoundingClientRect().bottom),
      ),
      window: window.innerHeight,
    }));
    expect(fit.content).toBeLessThanOrEqual(fit.window);
    expect(fit.window - fit.last).toBeGreaterThanOrEqual(10);
    mkdirSync(PICTURES, { recursive: true });
    await page.screenshot({ path: join(PICTURES, 'ask-silence.png') });
    // Nothing stops by itself: it is still recording until the answer.
    expect((await status(app))?.state).toBe('recording');
    await page.getByRole('button', { name: 'Stop recording' }).click();
    await expect.poll(async () => (await status(app))?.state).not.toBe('recording');
    await expect.poll(() => askPages(app).length).toBe(0);
    await expect.poll(async () => (await status(app))?.state, { timeout: 20_000 }).toBe('idle');
  } finally {
    await app.close();
  }
});

test('Keep recording takes the question away for that silence, and the recording goes on', async () => {
  test.setTimeout(150_000);
  const app = await launch();
  try {
    await record(app);
    const page = await asked(app);
    await page.getByRole('button', { name: 'Keep recording' }).click();
    await expect.poll(() => askPages(app).length).toBe(0);
    // The same silence goes on: it is not asked again, though nobody speaks.
    const kept = Date.now();
    await expect.poll(() => Date.now() - kept, { timeout: 40_000 }).toBeGreaterThanOrEqual(25_000);
    expect(askPages(app)).toHaveLength(0);
    expect((await status(app))?.state).toBe('recording');
  } finally {
    await app.close();
  }
});

import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { stopAsTask } from './pauseResume.ts';
import { orUnpacked } from './unpacked.ts';

// A recording whose call is over is stopped, after a question with 30 s to keep it (core/recording/callEnd.ts).
// The test build, made by `npm run dist:e2e`. The call is simulated: the test says when another app has the
// microphone, as the helper's `mic watch` would, and with ANOTACAI_E2E_TONES_SEC the tones that stand for the two
// sides stop after that many seconds, as when everyone has left and nobody talks. No real microphone; the
// meetings folder is the test's own.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const PICTURES = join(process.cwd(), 'test-results', 'screens');

type Hook = {
  anotacaiRecording?: {
    control: { start(eventId?: string): Promise<{ ok: boolean }> };
    service: { status(): { state: string; callQuiet: boolean }; stop(): boolean };
    test: { mic(live: boolean): void; endedStops(): number };
  };
};

async function launch(more: {
  quiet: boolean;
  settings?: Record<string, unknown>;
}): Promise<ElectronApplication> {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-e2e-call-ended-'));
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
      // The other question of a silent recording (nobody has spoken for a while) holds too by the time the call
      // is taken to be over: the end of the call has the window, and Keep recording answers both.
      silenceStopSec: 30,
      ...more.settings,
    }),
  );
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: events,
    ANOTACAI_E2E_FAKE_STT: '1',
    // Both sides are heard for 6 s, then nobody makes a sound.
    ...(more.quiet && { ANOTACAI_E2E_TONES_SEC: '6' }),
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
const state = async (app: ElectronApplication) => (await status(app))?.state;
const mic = (app: ElectronApplication, live: boolean) =>
  app.evaluate((_electron, on) => (globalThis as Hook).anotacaiRecording?.test.mic(on), live);
const stops = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.endedStops());
const askPages = (app: ElectronApplication) =>
  app.windows().filter((p) => !p.isClosed() && p.url().endsWith('/ask/index.html'));

/** Another app takes the microphone and the owner records the call by hand. */
async function recordCall(app: ElectronApplication): Promise<void> {
  await mic(app, true);
  expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
    ok: true,
  });
  await expect.poll(() => state(app)).toBe('recording');
}
/** The question about the end of the call, drawn, once a press on it counts (0.7 s after it was drawn). */
async function endAsked(app: ElectronApplication, timeout: number): Promise<Page> {
  await expect.poll(() => askPages(app).length, { timeout }).toBe(1);
  const page = askPages(app)[0] as Page;
  await expect(page.getByRole('heading')).toHaveText('The call seems to be over');
  const from = Date.now();
  await expect.poll(() => Date.now() - from, { intervals: [100] }).toBeGreaterThanOrEqual(900);
  return page;
}
const waited = async (ms: number) => {
  const from = Date.now();
  await expect.poll(() => Date.now() - from, { timeout: ms + 10_000 }).toBeGreaterThanOrEqual(ms);
};

test('the call ends: asked after 15 s; Keep recording keeps it; at the next end it stops by itself after 30 s', async () => {
  test.setTimeout(240_000);
  const app = await launch({ quiet: true });
  try {
    await recordCall(app);
    // Both sides were heard and have now been silent for 15 s: the service says so.
    await expect.poll(async () => (await status(app))?.callQuiet, { timeout: 40_000 }).toBe(true);
    expect(askPages(app)).toHaveLength(0); // the app of the call still has the microphone
    const letGo = Date.now();
    await mic(app, false);
    const page = await endAsked(app, 30_000);
    expect(Date.now() - letGo).toBeGreaterThanOrEqual(14_000);
    await expect(page.locator('.title')).toHaveText(/^Recording stops in \d+ s$/);
    await expect(page.getByRole('button')).toHaveText(['Keep recording', 'Stop now']);
    // It counts down on the page.
    const seconds = async () =>
      Number(/(\d+) s/.exec((await page.locator('.title').textContent()) ?? '')?.[1]);
    const first = await seconds();
    expect(first).toBeLessThanOrEqual(30);
    await expect.poll(seconds, { timeout: 10_000 }).toBeLessThan(first);
    // All of it shows, with the room the other questions have under their last line.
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
    await page.screenshot({ path: join(PICTURES, 'ask-call-ended.png') });

    await page.getByRole('button', { name: 'Keep recording' }).click();
    await expect.poll(() => askPages(app).length).toBe(0);
    // Kept: the 30 s pass and it still records, and the silence, which has lasted more than its 30 s by now,
    // is not asked about either: one Keep recording answered both questions.
    await waited(33_000);
    expect(await state(app)).toBe('recording');
    expect(await stops(app)).toBe(0);
    expect(askPages(app)).toHaveLength(0);

    // Another call in the same recording, which ends too. This time nobody answers.
    await mic(app, true);
    await waited(2000);
    await mic(app, false);
    await endAsked(app, 30_000);
    const asked = Date.now();
    await expect.poll(() => state(app), { timeout: 45_000 }).not.toBe('recording');
    expect(Date.now() - asked).toBeGreaterThanOrEqual(27_000);
    expect(await stops(app)).toBe(1);
    await expect.poll(() => askPages(app).length).toBe(0);
    await expect.poll(() => state(app), { timeout: 20_000 }).toBe('idle');
  } finally {
    await app.close();
  }
});

// Some apps let go of the microphone when the owner mutes. The other side is still heard: the call goes on.
test('the app lets go of the microphone but the other side is heard: nothing is asked, nothing stops', async () => {
  test.setTimeout(120_000);
  const app = await launch({ quiet: false });
  try {
    await recordCall(app);
    await mic(app, false);
    await waited(22_000); // well past the 15 s after which it would have been asked
    expect(askPages(app)).toHaveLength(0);
    expect(await state(app)).toBe('recording');
    expect(await stops(app)).toBe(0);
    expect((await status(app))?.callQuiet).toBe(false);
    expect(await stopAsTask(app)).toBe(true);
  } finally {
    await app.close();
  }
});

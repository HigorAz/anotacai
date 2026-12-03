import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { stopAsTask } from './pauseResume.ts';
import { orUnpacked } from './unpacked.ts';

// The popover while a recording runs: it says so in a bar at the top, with Pause and Stop, and offers no second
// recording. The test build, made by `npm run dist:e2e`; the capture plays its test tones, and the meetings folder
// is the test's own.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};

type Hook = {
  anotacaiTray?: Electron.Tray;
  anotacaiRecording?: {
    control: { start(eventId?: string): Promise<{ ok: boolean }> };
    service: { status(): { state: string }; stop(): boolean };
    test: { copied(): string[] };
  };
};

async function launch(): Promise<ElectronApplication> {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-e2e-popover-rec-'));
  const dir = join(root, 'data');
  const meetings = join(root, 'meetings');
  for (const d of [dir, meetings]) mkdirSync(d);
  const events = join(dir, 'events.json');
  writeFileSync(events, '[]');
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({ meetingsFolder: meetings, summaries: 'off', briefs: false, digest: false }),
  );
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: events,
    ANOTACAI_E2E_FAKE_STT: '1',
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

const state = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().state);

/** The popover, shown: a click on the tray until it is. It hides again whenever another window takes the focus. */
async function openPopover(app: ElectronApplication): Promise<Page> {
  await expect.poll(() => app.evaluate(() => Boolean((globalThis as Hook).anotacaiTray))).toBe(true);
  const visible = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some(
        (w) => w.webContents.getURL().endsWith('/popover/index.html') && w.isVisible(),
      ),
    );
  await expect
    .poll(
      async () => {
        if (!(await visible())) await app.evaluate(() => (globalThis as Hook).anotacaiTray?.emit('click'));
        return visible();
      },
      { intervals: [400], timeout: 5000 },
    )
    .toBe(true);
  let found: Page | undefined;
  await expect
    .poll(() => {
      found = app.windows().find((p) => !p.isClosed() && p.url().endsWith('/popover/index.html'));
      return found !== undefined;
    })
    .toBe(true);
  return found as Page;
}

test('while a recording runs the popover says so, pauses and stops it, and offers no second one', async () => {
  const app = await launch();
  try {
    let popover = await openPopover(app);
    await expect(popover.getByRole('button', { name: /Start recording now/ })).toBeVisible();
    await expect(popover.locator('.recording-bar')).toHaveCount(0);

    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect.poll(() => state(app)).toBe('recording');
    popover = await openPopover(app);
    const bar = popover.locator('.recording-bar');
    await expect(bar).toHaveClass(/\brecording\b/);
    await expect(bar.locator('.what')).toHaveText('Recording Ad hoc meeting');
    // All of it shows: a title this short is not cut.
    expect(await bar.locator('.what').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    await expect(bar.locator('.time')).toHaveText(/^since \d\d:\d\d$/);
    await expect(bar.locator('.buttons').getByRole('button')).toHaveText(['Pause', 'Stop']);
    // One recording at a time: nothing here starts another.
    await expect(popover.getByRole('button', { name: /Start recording now/ })).toHaveCount(0);
    await expect(popover.getByRole('button', { name: 'Rec', exact: true })).toHaveCount(0);
    // The bar keeps to the popover: its buttons are inside it, and the title gives way to them.
    const fit = await popover.evaluate(() => {
      const main = document.querySelector('main')?.getBoundingClientRect();
      const stop = document.querySelector('[data-recording="stop"]')?.getBoundingClientRect();
      return {
        right: stop?.right ?? 0,
        edge: main?.right ?? 0,
        scroll: document.documentElement.scrollWidth,
        width: window.innerWidth,
      };
    });
    expect(fit.right).toBeLessThanOrEqual(fit.edge);
    expect(fit.scroll).toBeLessThanOrEqual(fit.width);

    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect.poll(() => state(app)).toBe('paused');
    await expect(bar).toHaveClass(/\bpaused\b/);
    await expect(bar.locator('.what')).toHaveText('Paused Ad hoc meeting');
    await expect(bar.locator('.buttons').getByRole('button')).toHaveText(['Resume', 'Stop']);
    // A press of Resume right after one of Pause is not taken (the second click of a double click).
    await popover.waitForTimeout(600);
    await bar.getByRole('button', { name: 'Resume' }).click();
    await expect.poll(() => state(app)).toBe('recording');
    await expect(bar.locator('.buttons').getByRole('button')).toHaveText(['Pause', 'Stop']);

    // A double click on Pause pauses once: it had paused and resumed at once, and the recording went on.
    await bar.locator('[data-recording="pause"]').dblclick();
    await expect.poll(() => state(app)).toBe('paused');
    await popover.waitForTimeout(800);
    expect(await state(app)).toBe('paused');
    await popover.waitForTimeout(600);
    await bar.getByRole('button', { name: 'Resume' }).click();
    await expect.poll(() => state(app)).toBe('recording');
    // A Pause right after a Resume is taken at once: a press of Pause is never the one held back.
    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect.poll(() => state(app)).toBe('paused');
    await popover.waitForTimeout(600);
    await bar.getByRole('button', { name: 'Resume' }).click();
    await expect.poll(() => state(app)).toBe('recording');
    await expect(bar.locator('.buttons').getByRole('button')).toHaveText(['Pause', 'Stop']);

    await bar.getByRole('button', { name: 'Stop' }).click();
    await expect.poll(() => state(app)).not.toBe('recording');
    await expect.poll(() => state(app), { timeout: 20_000 }).toBe('idle');
    // The name prompt of a manual recording took the focus: the popover is opened again, and offers a new one.
    popover = await openPopover(app);
    await expect(popover.locator('.recording-bar')).toHaveCount(0);
    await expect(popover.getByRole('button', { name: /Start recording now/ })).toBeVisible();
  } finally {
    await app.close();
  }
});

test('Copy notice in the bar copies exactly the notice, and nothing more', async () => {
  const app = await launch();
  // The test build keeps what would go on the clipboard instead of writing it: this runs on the owner's Mac.
  const copied = () => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.copied());
  try {
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect.poll(() => state(app)).toBe('recording');
    const popover = await openPopover(app);
    const notices = popover.locator('.recording-bar .announce').getByRole('button');
    // The first recording is Automático: both languages are offered.
    await expect(notices).toHaveText(['Copy notice PT', 'Copy notice EN']);
    expect(await copied()).toEqual([]);
    await notices.nth(1).click();
    await expect.poll(copied).toEqual(['I am recording this meeting for my own notes.']);
    await expect(notices.nth(1)).toHaveText('Copied');
    await expect(notices.nth(1)).toHaveText('Copy notice EN', { timeout: 5000 });
    await notices.nth(0).click();
    await expect
      .poll(copied)
      .toEqual([
        'I am recording this meeting for my own notes.',
        'Estou gravando esta reunião para as minhas anotações.',
      ]);
    // Still recording: a press copies and does nothing else to the recording.
    expect(await state(app)).toBe('recording');
    await expect(popover.locator('.recording-bar')).toHaveClass(/\brecording\b/);
    await stopAsTask(app);
    await expect.poll(() => state(app), { timeout: 20_000 }).toBe('idle');
  } finally {
    await app.close();
  }
});

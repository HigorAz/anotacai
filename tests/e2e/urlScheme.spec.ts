import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { orUnpacked } from './unpacked.ts';

// anotacai:// links through the app's own handler. The test build gets them as macOS gives them, by open-url,
// which the handler listens to on both systems.

const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const NOW = new Date(2026, 10, 24, 10, 0, 0);
const ZOOM = 'https://zoom.us/j/123';

type Hook = { anotacaiRecording?: { service: { status(): { state: string } } } };

function meeting(id: string, title: string, inMs: number, over: Record<string, unknown> = {}) {
  const start = new Date(NOW.getTime() + inMs);
  return {
    id,
    providerId: 'eventkit',
    calendarId: 'c',
    title,
    start: start.toISOString(),
    end: new Date(start.getTime() + 30 * 60_000).toISOString(),
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    attendees: [],
    attendeesKnown: true,
    ...over,
  };
}

async function launch(events: unknown[], settings?: unknown) {
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-'));
  const file = join(dir, 'events.json');
  writeFileSync(file, JSON.stringify(events));
  if (settings !== undefined) writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings));
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: file,
    ANOTACAI_E2E_NOW: NOW.toISOString(),
  };
  const app = await _electron.launch({ ...orUnpacked(executablePath), env: env as Record<string, string> });
  let output = '';
  app.on('console', (message) => {
    output += `${message.text()}\n`;
  });
  return { app, said: () => output };
}

const open = (app: ElectronApplication, url: string) =>
  app.evaluate(({ app: electronApp }, u) => {
    electronApp.emit('open-url', { preventDefault() {} }, u);
  }, url);

const popoverShown = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some(
      (w) => w.webContents.getURL().endsWith('/popover/index.html') && w.isVisible(),
    ),
  );

const state = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().state);

/**
 * How long a wait for the app may take. The 5 s these waits had were passed once in the gate on a loaded Mac
 * (2026-11-30: "record-start", a wait that ended in toBe timed out while another gate and a virus scan ran;
 * which of the three was not kept). Each waits for the thing itself, so a quiet machine loses nothing.
 */
const SLOW = { timeout: 20_000 };
// Above the sum of the waits of the longest test, so a wait that fails says which one it was.
test.describe.configure({ timeout: 120_000 });

/** The tray exists once the app has started, and links are acted on from then. */
const started = (app: ElectronApplication) =>
  expect
    .poll(() => app.evaluate(() => Boolean((globalThis as { anotacaiTray?: unknown }).anotacaiTray)), SLOW)
    .toBe(true);

test('open-today opens the popover with the day', async () => {
  const { app, said } = await launch([meeting('a', 'Team Stand-Up', 20 * 60_000)]);
  try {
    await started(app);
    await open(app, 'anotacai://open-today');
    await expect.poll(() => popoverShown(app), SLOW).toBe(true);
    await expect.poll(said, SLOW).toContain('url: open-today');
    expect(said()).not.toContain('Team Stand-Up');
  } finally {
    await app.close();
  }
});

test('record-start shows Rec and records nothing until it is clicked', async () => {
  const { app, said } = await launch([
    meeting('r', 'Running One', -10 * 60_000, { joinUrl: ZOOM, platform: 'zoom' }),
  ]);
  try {
    await started(app);
    await open(app, 'anotacai://record-start');
    await expect.poll(() => popoverShown(app), SLOW).toBe(true);
    await expect.poll(said, SLOW).toContain('url: record-start');
    // The test hears of a window's page a moment after the app shows the window: wait for it, as every other
    // test of a window does. Read at once, it was not there yet one run in many ("no popover page").
    let popover: Page | undefined;
    await expect
      .poll(() => {
        popover = app.windows().find((p) => p.url().endsWith('/popover/index.html'));
        return popover !== undefined;
      }, SLOW)
      .toBe(true);
    if (!popover) throw new Error('no popover page');
    await expect(popover.getByRole('button', { name: 'Rec', exact: true }).first()).toBeVisible(SLOW);
    expect(await state(app)).not.toBe('recording');
  } finally {
    await app.close();
  }
});

test('record-start during a never-record meeting is refused with the notice, and shows nothing', async () => {
  const rule = { id: 'n', effect: 'never-record', match: { titlePattern: 'Private' } };
  const { app, said } = await launch([meeting('p', 'Private Talk', -10 * 60_000)], { rules: [rule] });
  try {
    await started(app);
    await open(app, 'anotacai://record-start');
    await expect.poll(said, SLOW).toContain('url: notice');
    expect(await popoverShown(app)).toBe(false);
    expect(await state(app)).not.toBe('recording');
  } finally {
    await app.close();
  }
});

test('a link that is not one of the five is refused without its text', async () => {
  const { app, said } = await launch([]);
  try {
    await started(app);
    await open(app, 'anotacai://record-start/secret-path');
    await expect.poll(said, SLOW).toContain('url: refused');
    expect(said()).not.toContain('secret-path');
    expect(await popoverShown(app)).toBe(false);
  } finally {
    await app.close();
  }
});

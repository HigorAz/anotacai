import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';

// The test build, made by `npm run dist:e2e`. With ANOTACAI_E2E_UNPACKED=1, the one electron-vite makes in
// out-e2e (ANOTACAI_BUILD_E2E=1 electron-vite build), run by the Electron of node_modules.
const UNPACKED = process.env.ANOTACAI_E2E_UNPACKED === '1';
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};

type Hook = {
  anotacaiText?: () => string;
  anotacaiMenu?: () => Electron.Menu | undefined;
  anotacaiSettings?: { current(): { pill?: boolean } };
  popped?: string[];
};

const NOW = new Date(2026, 10, 24, 10, 0, 0);

function meeting(id: string, title: string, inMs: number) {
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
  };
}

async function launch(settings: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-'));
  const file = join(dir, 'events.json');
  writeFileSync(file, JSON.stringify([meeting('e1', 'Standup', 12 * 60_000)]));
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings));
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: file,
    ANOTACAI_E2E_NOW: NOW.toISOString(),
  };
  if (UNPACKED)
    return _electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as unknown as string,
      args: [join(process.cwd(), 'out-e2e/main/index.js')],
      env: env as Record<string, string>,
    });
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
  return _electron.launch({ executablePath, env: env as Record<string, string> });
}

async function pillOf(app: ElectronApplication): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(() => {
      found = app.windows().find((p) => p.url().endsWith('/pill/index.html'));
      return found !== undefined;
    })
    .toBe(true);
  return found as Page;
}

const pillWindows = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .filter((w) => w.webContents.getURL().endsWith('/pill/index.html'))
      .map((w) => ({ visible: w.isVisible(), onTop: w.isAlwaysOnTop(), focusable: w.isFocusable() })),
  );

test('pill shows the same text as trayText', async () => {
  const app = await launch({ pill: true });
  try {
    const pill = await pillOf(app);
    const tray = () => app.evaluate(() => (globalThis as Hook).anotacaiText?.() ?? '');
    await expect.poll(tray).toMatch(/^Standup in \d+m$/);
    // Each tick tells the pill the line the tray got, so both read the same once it came.
    await expect.poll(async () => (await pill.locator('.pill').textContent()) === (await tray())).toBe(true);
    expect(await pillWindows(app)).toEqual([{ visible: true, onTop: true, focusable: false }]);
  } finally {
    await app.close();
  }
});

test('the pill goes when its setting is turned off, and comes back when it is on', async () => {
  const app = await launch({ pill: true });
  try {
    await pillOf(app);
    const set = (pill: boolean) =>
      app.evaluate(
        (_e, on) =>
          (globalThis as { anotacaiSettings?: { set(p: unknown): unknown } }).anotacaiSettings?.set({
            pill: on,
          }),
        pill,
      );
    await set(false);
    await expect.poll(() => pillWindows(app)).toEqual([]);
    await set(true);
    await expect.poll(() => pillWindows(app)).toEqual([{ visible: true, onTop: true, focusable: false }]);
  } finally {
    await app.close();
  }
});

test('on macOS there is no pill unless the owner turns it on', async () => {
  test.skip(process.platform !== 'darwin', 'on Windows it is on by default');
  const app = await launch({});
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiText?.() ?? ''))
      .toMatch(/Standup/);
    expect(await pillWindows(app)).toEqual([]);
  } finally {
    await app.close();
  }
});

test('a right click on the pill offers to hide it, which turns its setting off for good', async () => {
  const app = await launch({ pill: true });
  try {
    const pill = await pillOf(app);
    // A native menu cannot be clicked from here: the test takes it as it pops up and presses its only line.
    await app.evaluate(({ Menu }) => {
      Menu.prototype.popup = function (this: Electron.Menu) {
        (globalThis as Hook).popped = this.items.map((i) => i.label);
        this.items[0]?.click();
      };
    });
    await pill.locator('.pill').click({ button: 'right' });
    await expect.poll(() => pillWindows(app)).toEqual([]);
    expect(await app.evaluate(() => (globalThis as Hook).popped)).toEqual(['Hide the floating window']);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiSettings?.current().pill)).toBe(false);
  } finally {
    await app.close();
  }
});

test('the tray menu hides the pill while it shows, and has no such line once it is hidden', async () => {
  const app = await launch({ pill: true });
  try {
    await pillOf(app);
    const lines = () =>
      app.evaluate(() => ((globalThis as Hook).anotacaiMenu?.()?.items ?? []).map((i) => i.label));
    await expect.poll(lines).toContain('Hide the floating window');
    await app.evaluate(() =>
      (globalThis as Hook)
        .anotacaiMenu?.()
        ?.items.find((i) => i.label === 'Hide the floating window')
        ?.click(),
    );
    await expect.poll(() => pillWindows(app)).toEqual([]);
    await expect.poll(lines).not.toContain('Hide the floating window');
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiSettings?.current().pill)).toBe(false);
  } finally {
    await app.close();
  }
});

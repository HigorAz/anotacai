import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';

// A rule added in the settings, in the test build. Made by `npm run dist:e2e`; with ANOTACAI_E2E_UNPACKED=1, the
// one electron-vite makes in out-e2e (ANOTACAI_BUILD_E2E=1 electron-vite build), run by the Electron of node_modules.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const UNPACKED = process.env.ANOTACAI_E2E_UNPACKED === '1';

type Hook = { anotacaiTray?: { emit(event: string): void } };

// Mid-morning, so no meeting of the test falls into another day.
const NOW = new Date(2026, 10, 24, 10, 0, 0);
const MIN = 60_000;

function meeting(id: string, title: string, inMs: number) {
  const start = new Date(NOW.getTime() + inMs);
  return {
    id,
    providerId: 'eventkit',
    calendarId: 'c',
    title,
    start: start.toISOString(),
    end: new Date(start.getTime() + 30 * MIN).toISOString(),
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }],
    attendeesKnown: true,
  };
}

async function launch(events: unknown[]) {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-rules-'));
  const file = join(dir, 'events.json');
  writeFileSync(file, JSON.stringify(events));
  // A meetings folder of the test's own: nothing is written to the owner's notes.
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ meetingsFolder: dir, dailyFolder: dir }));
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: file,
    ANOTACAI_E2E_NOW: NOW.toISOString(),
  };
  const app = UNPACKED
    ? await _electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as unknown as string,
        args: [join(process.cwd(), 'out-e2e/main/index.js')],
        env: env as Record<string, string>,
      })
    : await (async () => {
        const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
        expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
        return _electron.launch({ executablePath, env: env as Record<string, string> });
      })();
  return { app, dir };
}

async function pageOf(app: ElectronApplication, kind: string): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(() => {
      found = app.windows().find((p) => p.url().endsWith(`/${kind}/index.html`));
      return found !== undefined;
    })
    .toBe(true);
  return found as Page;
}

/** A click on the icon, while the popover is hidden, until it shows (as windows.spec.ts does). */
async function clickTray(app: ElectronApplication): Promise<Page> {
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
  return pageOf(app, 'popover');
}

test('a never-record rule added in the settings takes Rec away from the meeting it matches', async () => {
  const { app, dir } = await launch([
    meeting('a', 'Board Review', 20 * MIN),
    meeting('b', 'Team Stand-Up', 40 * MIN),
  ]);
  try {
    const popover = await clickTray(app);
    const rec = (title: string) =>
      popover.locator('.row', { hasText: title }).getByRole('button', { name: 'Rec', exact: true });
    await expect(rec('Board Review')).toBeVisible();
    await popover.getByRole('button', { name: 'Settings' }).click();

    const settings = await pageOf(app, 'settings');
    await settings.getByRole('button', { name: 'Rules' }).click();
    // A pattern the matcher refuses says why, and cannot be saved.
    await settings.getByLabel('Title pattern').fill('   ');
    await settings.getByLabel('Attendee email').fill('not an address');
    await expect(settings.getByText('The attendee email is not an email address.')).toBeVisible();
    await expect(settings.getByRole('button', { name: 'Save the rule' })).toBeDisabled();
    await settings.getByLabel('Attendee email').fill('');
    await settings.getByLabel('Title pattern').fill('board');
    // The preview of today's meetings, from the main process.
    await expect(settings.getByText('Today it matches: Board Review.')).toBeVisible();
    await settings.getByRole('button', { name: 'Save the rule' }).click();
    await expect(settings.getByText('Never record: title matches "board"')).toBeVisible();
    const saved = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
    expect(saved.rules).toEqual([{ id: 'rule-1', effect: 'never-record', match: { titlePattern: 'board' } }]);

    const again = await clickTray(app);
    await expect(again.locator('.row .title')).toHaveText(['Board Review', 'Team Stand-Up']);
    await expect(rec('Board Review')).toHaveCount(0);
    await expect(rec('Team Stand-Up')).toBeVisible();
  } finally {
    await app.close();
  }
});

test("the rules form runs top to bottom at the window's own width, with the rules under it", async () => {
  const { app } = await launch([]);
  try {
    const popover = await clickTray(app);
    await popover.getByRole('button', { name: 'Settings' }).click();
    const settings = await pageOf(app, 'settings');
    await settings.getByRole('button', { name: 'Rules' }).click();
    await settings.getByLabel('Title pattern').fill('board');
    await settings.getByRole('button', { name: 'Save the rule' }).click();
    await expect(settings.getByText('Never record: title matches "board"')).toBeVisible();
    const layout = await settings.evaluate(() => {
      const form = document.querySelector('fieldset.rule-form');
      const list = document.querySelector('ul.rules');
      if (!form || !list) return 'missing';
      const fields = [...form.querySelectorAll(':scope > label')].map((l) => l.getBoundingClientRect());
      const main = document.querySelector('main');
      return {
        fields: fields.length,
        // Each field starts under the one before it: one to a row.
        stacked: fields.every((f, i) => i === 0 || f.top >= (fields[i - 1]?.bottom ?? 0) - 1),
        sideways:
          document.documentElement.scrollWidth > document.documentElement.clientWidth ||
          (main?.scrollWidth ?? 0) > (main?.clientWidth ?? 0),
        listUnder: list.getBoundingClientRect().top >= form.getBoundingClientRect().bottom,
        width: innerWidth,
      };
    });
    // The window is 680 wide. On macOS that is the page's width; on Windows the frame takes its sides of it
    // (14 in all, measured 2026-11-29), so the page is what the window says its content is.
    const widths = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().endsWith('/settings/index.html'),
      );
      return { window: window?.getBounds().width, page: window?.getContentBounds().width };
    });
    expect(widths.window).toBe(680);
    if (process.platform === 'darwin') expect(widths.page).toBe(680);
    expect(layout).toEqual({
      fields: 10,
      stacked: true,
      sideways: false,
      listUnder: true,
      width: widths.page,
    });
  } finally {
    await app.close();
  }
});

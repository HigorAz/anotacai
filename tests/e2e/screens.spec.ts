import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { pauseThenResume, stopAsTask } from './pauseResume.ts';
import { orUnpacked } from './unpacked.ts';

// Pictures of the windows, from the test build with made-up meetings: test-results/screens/*.png. They are for
// a person to look at beside the design; nothing is asserted about how they look. The welcome window and the
// Claude page show paths of this computer, with its user name: look at the pictures here, do not pass them on
// as they are. The folder is not committed.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const OUT = join(process.cwd(), 'test-results', 'screens');
const NOW = new Date(2026, 10, 24, 10, 0, 0);
type Hook = {
  anotacaiTray?: Electron.Tray;
  anotacaiRecording?: {
    dictation?: { down(): void; cancel(): void };
    control: { start(eventId?: string): Promise<{ ok: boolean }> };
    service: {
      status(): { state: string; recordedMs: number };
      pause(): boolean;
      resume(): { ok: boolean };
      stop(): boolean;
    };
    test: { mic(live: boolean): void };
  };
};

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

async function launch(
  events: unknown[],
  settings?: unknown,
  more: Record<string, string> = {},
): Promise<ElectronApplication> {
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-screens-'));
  const file = join(dir, 'events.json');
  writeFileSync(file, JSON.stringify(events));
  if (settings !== undefined) writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings));
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: file,
    ANOTACAI_E2E_NOW: NOW.toISOString(),
    ...more,
  };
  return _electron.launch({ ...orUnpacked(executablePath), env: env as Record<string, string> });
}

async function pageOf(app: ElectronApplication, kind: string): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(() => {
      found = app.windows().find((p) => !p.isClosed() && p.url().endsWith(`/${kind}/index.html`));
      return found !== undefined;
    })
    .toBe(true);
  return found as Page;
}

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

// The whole page, also what is below the bottom of the window.
const shot = (page: Page, name: string) =>
  page.screenshot({ path: join(OUT, `${name}.png`), fullPage: true });
const DAY = 24 * 60 * 60_000;
const EVENTS = [
  meeting('now', 'Weekly planning', -10 * 60_000, { joinUrl: 'https://zoom.us/j/1', platform: 'zoom' }),
  meeting('soon', 'Design review', 45_000, {
    joinUrl: 'https://meet.google.com/abc-defg-hij',
    platform: 'meet',
  }),
  meeting('later', 'Budget check with a long title that does not fit in one line', 3 * 60 * 60_000),
  meeting('maybe', 'Reading group', 5 * 60 * 60_000, { myResponse: 'tentative' }),
  meeting('tomorrow', 'Quarter kickoff', DAY + 60 * 60_000, {
    joinUrl: 'https://zoom.us/j/2',
    platform: 'zoom',
  }),
];

test('pictures of the menu bar window, the reminder card, the welcome window and every settings page', async () => {
  mkdirSync(OUT, { recursive: true });
  const app = await launch(EVENTS);
  try {
    const card = await pageOf(app, 'card');
    await expect(card.locator('.reminder-row .title')).toHaveText(['Design review']);
    await shot(card, 'card');
    await shot(await pageOf(app, 'firstrun'), 'welcome');
    const popover = await clickTray(app);
    await expect(popover.locator('.row .title').first()).toHaveText('Weekly planning');
    await shot(popover, 'popover');
    await popover.getByRole('button', { name: 'Settings' }).click();
    const settings = await pageOf(app, 'settings');
    // The page is known to the test before it has drawn: wait for its list of pages (read at once it was empty,
    // once in the gate).
    await expect.poll(() => settings.locator('nav button').count()).toBeGreaterThan(5);
    const pages = await settings.locator('nav button').allTextContents();
    for (const name of pages) {
      await settings.locator('nav button', { hasText: name }).first().click();
      await expect(settings.locator('nav button[aria-current="page"]')).toHaveText(name);
      // A page that asks the main process first (Dictation) shows only its heading until the answer.
      if (name === 'Dictation') await expect(settings.locator('main section p').first()).toBeVisible();
      await shot(settings, `settings-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`);
    }
  } finally {
    await app.close();
  }
});

test('a picture of the full-screen alert', async () => {
  mkdirSync(OUT, { recursive: true });
  const rule = { id: 'a', effect: 'full-screen-alert', match: { titlePattern: 'Board' } };
  const app = await launch(
    [meeting('b', 'Board meeting', 45_000, { joinUrl: 'https://zoom.us/j/3', platform: 'zoom' })],
    {
      rules: [rule],
    },
  );
  try {
    const alert = await pageOf(app, 'alert');
    await expect(alert.locator('.reminder-row .title')).toHaveText(['Board meeting']);
    await shot(alert, 'alert');
  } finally {
    await app.close();
  }
});

test('pictures of the pill, before and while recording, of the live window and of the name prompt', async () => {
  mkdirSync(OUT, { recursive: true });
  const meetings = mkdtempSync(join(tmpdir(), 'anotacai-e2e-screens-notes-'));
  // The fake recognizer names the test tones, so the live window has lines (as in live.spec.ts).
  const app = await launch(
    [meeting('soon', 'Design review', 12 * 60_000)],
    { pill: true, meetingsFolder: meetings, briefs: false, digest: false },
    { ANOTACAI_E2E_FAKE_STT: '1' },
  );
  try {
    const pill = await pageOf(app, 'pill');
    await expect(pill.locator('.pill')).toHaveText(/Design review in \d+m/);
    await shot(pill, 'pill');
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().state))
      .toBe('recording');
    await expect(pill.locator('.pill.recording')).toHaveCount(1);
    await shot(pill, 'pill-recording');
    const popover = await clickTray(app);
    await expect(popover.locator('.recording-bar.recording')).toContainText('Recording');
    await shot(popover, 'popover-recording');
    await popover.getByRole('button', { name: 'Live transcript and notes' }).click();
    const live = await pageOf(app, 'live');
    await expect(live.getByRole('status')).toHaveText(/^Recording/);
    // The tones go on without a break: a pause cuts a phrase on both sides, so there are lines to show.
    const recorded = () =>
      app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().recordedMs ?? 0);
    await expect.poll(recorded, { timeout: 10_000 }).toBeGreaterThan(1500);
    expect(await pauseThenResume(app)).toEqual({ paused: true, resumed: { ok: true } });
    await expect
      .poll(() => live.locator('.transcript li').count(), { timeout: 15_000 })
      .toBeGreaterThanOrEqual(2);
    await expect(live.getByRole('status')).toHaveText(/^Recording/);
    await shot(live, 'live');
    expect(await stopAsTask(app)).toBe(true);
    const name = await pageOf(app, 'name');
    await expect(name.getByRole('button', { name: 'Save' })).toHaveCount(1);
    await shot(name, 'name');
  } finally {
    await app.close();
  }
});

test('pictures of the strip of a dictation, before the first word and with words on it', async () => {
  mkdirSync(OUT, { recursive: true });
  const app = await launch([], undefined, { ANOTACAI_E2E_FAKE_STT: '1' });
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.dictation?.down());
    const strip = await pageOf(app, 'dictation');
    await expect(strip.locator('.strip')).toHaveCount(1);
    await shot(strip, 'dictation-listening');
    await expect(strip.locator('.strip .open')).toHaveText(/bom dia/, { timeout: 8000 });
    await shot(strip, 'dictation-words');
    // More than its two lines hold, put on the page as the main process would: the end is what shows.
    const long = {
      state: 'listening',
      done: `${'Bom dia pessoal, vamos começar a reunião de planejamento. '.repeat(4)}Hoje revisamos o orçamento.`,
      open: 'e combinamos as datas de entrega',
    };
    await app.evaluate(({ BrowserWindow }, view) => {
      const w = BrowserWindow.getAllWindows().find((x) =>
        x.webContents.getURL().endsWith('/dictation/index.html'),
      );
      w?.webContents.send('dictation:strip-changed', view);
    }, long);
    await expect(strip.locator('.strip .open')).toHaveText('e combinamos as datas de entrega');
    await shot(strip, 'dictation-long');
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.dictation?.cancel());
  } finally {
    await app.close();
  }
});

test('a picture of the ask window, for a call during a meeting', async () => {
  mkdirSync(OUT, { recursive: true });
  const app = await launch([meeting('now', 'Design review', -5 * 60_000)], { briefs: false, digest: false });
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.mic(true));
    // The watch waits 5 s of a live call before it offers.
    await expect
      .poll(() => app.windows().some((p) => p.url().endsWith('/ask/index.html')), { timeout: 15_000 })
      .toBe(true);
    const ask = await pageOf(app, 'ask');
    await expect(ask.getByRole('button', { name: 'Never record this meeting' })).toBeVisible();
    await shot(ask, 'ask');
  } finally {
    await app.close();
  }
});

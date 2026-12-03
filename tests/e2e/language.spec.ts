import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { parseMeeting } from '../../src/core/meetingFile/format.ts';
import { stopAsTask } from './pauseResume.ts';
import { orUnpacked } from './unpacked.ts';

// The main language of a recording (core/recording/language.ts): chosen in the ask window and beside Rec in the
// popover, changed in the live window, and kept in the session and the meeting file. The test build, made by
// `npm run dist:e2e`; the call is simulated (the test tells the microphone watch a call is live), the capture
// plays its test tones, and the meetings folder is the test's own. Only example domains and made-up names.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const MIN = 60_000;

type Hook = {
  anotacaiTray?: { emit(event: string): void };
  anotacaiText?: () => string;
  anotacaiRecording?: {
    service: { status(): { state: string; sessionId?: string }; stop(): boolean };
    test: { mic(live: boolean): void; root: string };
  };
};

/** A meeting that is on, with someone of another company among those invited. */
function external(id: string) {
  const now = Date.now();
  return {
    id,
    providerId: 'eventkit',
    calendarId: 'c',
    title: 'Design review',
    start: new Date(now - 5 * MIN).toISOString(),
    end: new Date(now + 25 * MIN).toISOString(),
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    organizer: { name: 'Ana Souza', email: 'ana@example.com' },
    attendees: [
      { name: 'Ana Souza', email: 'ana@example.com' },
      { name: 'Carla Dias', email: 'carla@example.org' },
    ],
    attendeesKnown: true,
  };
}

async function launch(events: unknown[]): Promise<{ app: ElectronApplication; meetings: string }> {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-e2e-language-'));
  const dir = join(root, 'data');
  const meetings = join(root, 'meetings');
  for (const d of [dir, meetings]) mkdirSync(d);
  const file = join(dir, 'events.json');
  writeFileSync(file, JSON.stringify(events));
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({
      meetingsFolder: meetings,
      summaries: 'off',
      briefs: false,
      digest: false,
      rules: [],
      ownDomains: ['example.com'],
    }),
  );
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: file,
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
    await app.close();
    throw e;
  }
  return { app, meetings };
}

const state = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().state);
const pages = (app: ElectronApplication, kind: string) =>
  app.windows().filter((p) => !p.isClosed() && p.url().endsWith(`/${kind}/index.html`));
async function pageOf(app: ElectronApplication, kind: string): Promise<Page> {
  await expect.poll(() => pages(app, kind).length, { timeout: 15_000 }).toBeGreaterThan(0);
  return pages(app, kind)[0] as Page;
}

/** The manifest of the session that was recorded (session.json). */
async function manifest(app: ElectronApplication): Promise<Record<string, unknown>> {
  const root = (await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.root)) ?? '';
  const [session] = readdirSync(root);
  return JSON.parse(readFileSync(join(root, session ?? '', 'session.json'), 'utf8'));
}
/** The main language in the frontmatter of the one meeting file, or undefined while there is none to read. */
function fileLanguage(meetings: string): string | undefined {
  const name = readdirSync(meetings).find((n) => n.endsWith('.md'));
  if (name === undefined) return undefined;
  try {
    return parseMeeting(readFileSync(join(meetings, name), 'utf8')).front.main_language ?? 'none';
  } catch {
    return undefined; // made empty first, then filled: read again
  }
}

/** The popover, shown: a click on the tray until it is. */
async function openPopover(app: ElectronApplication): Promise<Page> {
  const visible = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some(
        (w) => w.webContents.getURL().endsWith('/popover/index.html') && w.isVisible(),
      ),
    );
  await expect.poll(() => app.evaluate(() => Boolean((globalThis as Hook).anotacaiTray))).toBe(true);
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

/** Opens the list of a language choice and picks an option by its name. */
async function choose(page: Page, name: string): Promise<void> {
  await page.locator('button[name="language"]').click();
  await page.getByRole('option', { name, exact: true }).click();
  await expect(page.locator('button[name="language"]')).toHaveText(name);
}

test('the ask window offers English for a meeting with someone from outside; Português chosen there is recorded', async () => {
  const { app, meetings } = await launch([external('uid-lang:1')]);
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiText?.() ?? ''))
      .toContain('Design');
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.mic(true));
    const page = await pageOf(app, 'ask');
    await expect(page.getByRole('button', { name: 'Record', exact: true })).toBeVisible();
    const language = page.locator('button[name="language"]');
    await expect(language).toHaveText('English');
    // All of it shows, the row of the language too: nothing cut off, no scroll, no room to spare.
    const fit = await page.evaluate(() => ({
      content: document.documentElement.scrollHeight,
      last: Math.max(
        ...[...document.querySelectorAll('main > *')].map((e) => e.getBoundingClientRect().bottom),
      ),
      window: window.innerHeight,
    }));
    expect(fit.content).toBeLessThanOrEqual(fit.window);
    expect(fit.window - fit.last).toBeGreaterThanOrEqual(10);
    expect(fit.window - fit.last).toBeLessThanOrEqual(18);
    // Its list opens over the question, inside the window.
    await language.click();
    const list = page.getByRole('listbox');
    await expect(list).toBeVisible();
    // All of the open list is inside the window: none of it is cut off at the top or the bottom.
    const inside = await list.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: innerHeight, w: innerWidth };
    });
    expect(inside.top).toBeGreaterThanOrEqual(0);
    expect(inside.bottom).toBeLessThanOrEqual(inside.h);
    expect(inside.left).toBeGreaterThanOrEqual(0);
    expect(inside.right).toBeLessThanOrEqual(inside.w);
    await expect(list.getByRole('option')).toHaveText(['Português', 'English', 'Automático']);
    await page.getByRole('option', { name: 'Português', exact: true }).click();
    await expect(language).toHaveText('Português');
    expect(await state(app)).toBe('idle');
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await expect.poll(() => state(app)).toBe('recording');
    expect(await manifest(app)).toMatchObject({ eventId: 'uid-lang:1', language: 'pt' });
    await expect.poll(() => fileLanguage(meetings)).toBe('pt');
    expect(await stopAsTask(app)).toBe(true);
  } finally {
    await app.close();
  }
});

test('the language beside Start recording now is recorded, a change in the live window is kept, and is the next default', async () => {
  test.setTimeout(120_000);
  const { app, meetings } = await launch([]);
  try {
    let popover = await openPopover(app);
    // No recording yet, and no meeting to go by: Automático.
    await expect(popover.locator('.bar button[name="language"]')).toHaveText('Auto');
    await choose(popover, 'EN');
    await popover.getByRole('button', { name: /Start recording now/ }).click();
    await expect.poll(() => state(app)).toBe('recording');
    expect(await manifest(app)).toMatchObject({ source: 'adhoc', language: 'en' });
    await expect.poll(() => fileLanguage(meetings)).toBe('en');

    popover = await openPopover(app);
    await popover.getByRole('button', { name: 'Live transcript and notes' }).click();
    const live = await pageOf(app, 'live');
    await expect(live.locator('button[name="language"]')).toHaveText('English');
    await choose(live, 'Português');
    // From the place the recording was at; the start stays as it was.
    await expect
      .poll(async () => (await manifest(app)).languageChanges)
      .toEqual([{ atSec: expect.any(Number), language: 'pt' }]);
    expect((await manifest(app)).language).toBe('en');
    await expect.poll(() => fileLanguage(meetings)).toBe('pt');

    expect(await stopAsTask(app)).toBe(true);
    await expect.poll(() => state(app), { timeout: 20_000 }).toBe('idle');
    expect(fileLanguage(meetings)).toBe('pt');
    // The next recording with nothing to go by starts with the last one used.
    popover = await openPopover(app);
    await expect(popover.locator('.bar button[name="language"]')).toHaveText('PT');
  } finally {
    await app.close();
  }
});

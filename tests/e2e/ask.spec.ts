import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { stopAsTask } from './pauseResume.ts';
import { orUnpacked } from './unpacked.ts';

// The ask window: the record offer of a call, as a window that stays until it is answered (core/display/ask.ts).
// The test build, made by `npm run dist:e2e`. The call is simulated: the test tells the microphone watch that a
// call is live, as the helper's `mic watch` would. No real microphone, and the meetings folder is the test's own.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const MIN = 60_000;

type Hook = {
  anotacaiText?: () => string;
  anotacaiRecording?: {
    control: { start(eventId?: string): Promise<{ ok: boolean }> };
    service: { status(): { state: string }; stop(): boolean };
    test: { mic(live: boolean): void; root: string };
  };
};

function meeting(
  id: string,
  title: string,
  more: { name: string; email: string }[] = [],
  endsInMs = 25 * MIN,
) {
  const now = Date.now();
  return {
    id,
    providerId: 'eventkit',
    calendarId: 'c',
    title,
    start: new Date(now - 5 * MIN).toISOString(),
    end: new Date(now + endsInMs).toISOString(),
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }, ...more],
    attendeesKnown: true,
  };
}

type Started = { app: ElectronApplication; settings: string };

async function launch(events: unknown[], more: Record<string, unknown> = {}): Promise<Started> {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-e2e-ask-'));
  const dir = join(root, 'data');
  const meetings = join(root, 'meetings');
  for (const d of [dir, meetings]) mkdirSync(d);
  const file = join(dir, 'events.json');
  writeFileSync(file, JSON.stringify(events));
  const settings = join(dir, 'settings.json');
  writeFileSync(
    settings,
    JSON.stringify({
      meetingsFolder: meetings,
      summaries: 'off',
      briefs: false,
      digest: false,
      rules: [],
      ...more,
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
    // A start that never got that far leaves no app behind.
    await app.close();
    throw e;
  }
  return { app, settings };
}

const state = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().state);
const askPages = (app: ElectronApplication) =>
  app.windows().filter((p) => !p.isClosed() && p.url().endsWith('/ask/index.html'));

/** A call goes live; the watch offers it after 5 s, and the window is there with its question drawn. */
async function asked(app: ElectronApplication): Promise<Page> {
  await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.mic(true));
  await expect.poll(() => askPages(app).length, { timeout: 15_000 }).toBe(1);
  const page = askPages(app)[0] as Page;
  await expect(page.getByRole('button', { name: 'Record', exact: true })).toBeVisible();
  await settled();
  return page;
}
/** A press counts once the question has been on the screen for 0.7 s (ASK_SETTLE_MS): the time to read it. */
async function settled(): Promise<void> {
  const from = Date.now();
  await expect.poll(() => Date.now() - from, { intervals: [100] }).toBeGreaterThanOrEqual(900);
}
/** All of it shows: nothing is cut off, nothing scrolls, and the window is not much taller than what it shows. */
async function fits(page: Page): Promise<void> {
  const fit = await page.evaluate(() => ({
    content: document.documentElement.scrollHeight,
    last: Math.max(
      ...[...document.querySelectorAll('main > *')].map((e) => e.getBoundingClientRect().bottom),
    ),
    window: window.innerHeight,
  }));
  expect(fit.content).toBeLessThanOrEqual(fit.window);
  // 12 px of padding under the last line, as above the first.
  expect(fit.window - fit.last).toBeGreaterThanOrEqual(10);
  expect(fit.window - fit.last).toBeLessThanOrEqual(18);
}
const gone = (app: ElectronApplication, timeout = 5000) =>
  expect.poll(() => askPages(app).length, { timeout }).toBe(0);
const sessions = async (app: ElectronApplication) =>
  readdirSync((await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.root)) ?? '');

test('a call during a meeting is asked in a window on top; Record records it as that meeting', async () => {
  const { app } = await launch([meeting('uid-ask:1', 'Design review')]);
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiText?.() ?? ''))
      .toContain('Design');
    const page = await asked(app);
    await expect(page.getByRole('heading')).toHaveText('Record this call?');
    await expect(page.locator('.title')).toHaveText('Design review');
    await expect(page.getByRole('button')).toHaveText([
      'Record',
      'Not this one',
      'Never record this meeting',
    ]);
    // It is where a question is seen and stays there: on top, shown, and it did not take the focus.
    const placed = await app.evaluate(({ BrowserWindow, screen }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('/ask/index.html'));
      const work = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
      return (
        w && {
          top: w.isAlwaysOnTop(),
          visible: w.isVisible(),
          focused: w.isFocused(),
          bounds: w.getBounds(),
          work,
        }
      );
    });
    expect(placed).toMatchObject({ top: true, visible: true, focused: false });
    const { bounds, work } = placed as NonNullable<typeof placed>;
    expect(bounds.y).toBe(work.y + 12);
    expect(Math.abs(bounds.x + bounds.width / 2 - (work.x + work.width / 2))).toBeLessThanOrEqual(1);
    await fits(page);
    // The list of the language opens over the question, all of it inside the window, and closes again.
    await page.locator('button[name="language"]').click();
    const list = await page.getByRole('listbox').evaluate((e) => {
      const r = e.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: innerHeight, w: innerWidth };
    });
    expect(list.top).toBeGreaterThanOrEqual(0);
    expect(list.bottom).toBeLessThanOrEqual(list.h);
    expect(list.left).toBeGreaterThanOrEqual(0);
    expect(list.right).toBeLessThanOrEqual(list.w);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    expect(await state(app)).toBe('idle');
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await expect.poll(() => state(app)).toBe('recording');
    await gone(app);
    const [session] = await sessions(app);
    const root = (await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.root)) ?? '';
    expect(JSON.parse(readFileSync(join(root, session ?? '', 'session.json'), 'utf8'))).toMatchObject({
      source: 'calendar',
      eventId: 'uid-ask:1',
    });
    expect(await stopAsTask(app)).toBe(true);
  } finally {
    await app.close();
  }
});

test('Not this one takes the window away and records nothing', async () => {
  const { app } = await launch([meeting('uid-ask:2', 'Design review')]);
  try {
    const page = await asked(app);
    await page.getByRole('button', { name: 'Not this one' }).click();
    await gone(app);
    expect(await state(app)).toBe('idle');
    expect(await sessions(app)).toEqual([]);
  } finally {
    await app.close();
  }
});

test('Never record this meeting makes the rule for that meeting, and nothing is recorded', async () => {
  // With Gong among the invitees, which the window says: its tallest form.
  const gong = { name: 'Recorder', email: 'recorder@gong.example' };
  const { app, settings } = await launch([meeting('uid-ask:3', 'Design review', [gong])], {
    gongAddress: gong.email,
  });
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiText?.() ?? ''))
      .toContain('Design');
    const page = await asked(app);
    await expect(page.locator('.note')).toHaveText(['Gong is on this call']);
    await fits(page);
    await page.getByRole('button', { name: 'Never record this meeting' }).click();
    await gone(app);
    await expect
      .poll(() => JSON.parse(readFileSync(settings, 'utf8')).rules.map((r: { effect: string }) => r.effect))
      .toEqual(['never-record']);
    expect(JSON.stringify(JSON.parse(readFileSync(settings, 'utf8')).rules)).toContain('uid-ask:3');
    expect(await state(app)).toBe('idle');
    expect(await sessions(app)).toEqual([]);
  } finally {
    await app.close();
  }
});

test('a call with no meeting is asked without a rule to make, and the window goes when the call is over', async () => {
  test.setTimeout(150_000);
  const { app } = await launch([]);
  try {
    const page = await asked(app);
    await expect(page.locator('.title')).toHaveText('Your microphone is on');
    await expect(page.getByRole('button')).toHaveText(['Record', 'Not this one']);
    await fits(page);
    // The other app lets go of the microphone. A mute or a change of device is not the end of the call: after
    // 20 s the question is still there. After 60 s the call counts as over, and it goes.
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.mic(false));
    const idleAt = Date.now();
    await expect.poll(() => Date.now() - idleAt, { timeout: 30_000 }).toBeGreaterThanOrEqual(20_000);
    expect(askPages(app)).toHaveLength(1);
    await gone(app, 60_000);
    expect(Date.now() - idleAt).toBeGreaterThanOrEqual(59_000);
    expect(await state(app)).toBe('idle');
    expect(await sessions(app)).toEqual([]);
  } finally {
    await app.close();
  }
});

test('a recording started another way takes the question away', async () => {
  const { app } = await launch([]);
  try {
    await asked(app);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await gone(app);
    await expect.poll(() => state(app)).toBe('recording');
    expect(await stopAsTask(app)).toBe(true);
  } finally {
    await app.close();
  }
});

// A window that was left open. Before, Record would have recorded the call as the meeting that had ended.
test('Record after the meeting it named has ended asks again, about what is on now, and records only then', async () => {
  test.setTimeout(120_000);
  // Long enough for the app to start and the question to come (5 s of a live call) on a loaded machine.
  const endsIn = 45_000;
  const launched = Date.now();
  const { app } = await launch([meeting('uid-ask:6', 'Design review', [], endsIn)]);
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiText?.() ?? ''))
      .toContain('Design');
    const page = await asked(app);
    await expect(page.locator('.title')).toHaveText('Design review');
    // The meeting ends while the question is shown.
    await expect.poll(() => Date.now() - launched, { timeout: 70_000 }).toBeGreaterThanOrEqual(endsIn + 2000);
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await expect(page.locator('.title')).toHaveText('Your microphone is on');
    // A second click at once (a double click) is not an answer to the question that just came.
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await expect(page.getByRole('button')).toHaveText(['Record', 'Not this one']);
    await fits(page);
    await settled();
    expect(await state(app)).toBe('idle');
    expect(await sessions(app)).toEqual([]);
    await expect(page.locator('.title')).toHaveText('Your microphone is on');
    // The answer to the question as it is now counts: a recording of its own, not of that meeting.
    await page.getByRole('button', { name: 'Record', exact: true }).click();
    await expect.poll(() => state(app)).toBe('recording');
    await gone(app);
    const [session] = await sessions(app);
    const root = (await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.root)) ?? '';
    const manifest = JSON.parse(readFileSync(join(root, session ?? '', 'session.json'), 'utf8'));
    expect(manifest.source).toBe('adhoc');
    expect(manifest.eventId).toBeUndefined();
    expect(await stopAsTask(app)).toBe(true);
  } finally {
    await app.close();
  }
});

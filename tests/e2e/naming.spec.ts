import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { deleteAllowedOn } from '../../src/core/recording/deleteRules.ts';
import { stopAsTask } from './pauseResume.ts';
import { orUnpacked } from './unpacked.ts';

// A manual recording is named when it stops, and again from Rename in the popover (core/meetingFile/retitle.ts,
// main/namePrompt.ts). The test build (`npm run dist:e2e`): the capture page plays tones, nothing real is recorded.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};

type Hook = {
  anotacaiTray?: { emit(event: string): void };
  anotacaiRecording?: {
    control: { start(eventId?: string): Promise<{ ok: boolean }> };
    service: { status(): { state: string }; stop(): boolean };
  };
};

async function launch(): Promise<{ app: ElectronApplication; meetings: string; dir: string }> {
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-name-'));
  const meetings = join(dir, 'meetings');
  mkdirSync(meetings);
  writeFileSync(join(dir, 'events.json'), '[]');
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({ meetingsFolder: meetings, briefs: false, digest: false }),
  );
  const env = { ...process.env, ANOTACAI_E2E_DIR: dir, ANOTACAI_E2E_EVENTS: join(dir, 'events.json') };
  return {
    app: await _electron.launch({ ...orUnpacked(executablePath), env: env as Record<string, string> }),
    meetings,
    dir,
  };
}

const markdown = (meetings: string) => readdirSync(meetings).filter((n) => n.endsWith('.md'));
const titleOf = (path: string) => /^title: (.*)$/m.exec(readFileSync(path, 'utf8'))?.[1];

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
const nameShown = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some(
      (w) => !w.isDestroyed() && w.webContents.getURL().endsWith('/name/index.html') && w.isVisible(),
    ),
  );

/** Records by hand for a moment, then stops: the name window asks. */
async function recordAndStop(app: ElectronApplication, meetings: string, files: number): Promise<Page> {
  await expect
    .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
    .toBe(true);
  expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
    ok: true,
  });
  await expect
    .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().state))
    .toBe('recording');
  await expect.poll(() => markdown(meetings).length).toBe(files);
  expect(await stopAsTask(app)).toBe(true);
  await expect.poll(() => nameShown(app)).toBe(true);
  return pageOf(app, 'name');
}

test('a manual recording is named when it stops, and renamed from the popover; the date and time stay', async () => {
  const { app, meetings } = await launch();
  try {
    const name = await recordAndStop(app, meetings, 1);
    const [first] = markdown(meetings);
    expect(first).toMatch(/^\d{4}-\d{2}-\d{2} \d{4} Ad hoc meeting\.md$/);
    const stamp = first?.slice(0, 15) ?? '';
    await expect(name.getByText(stamp)).toBeVisible();
    const field = name.locator('input[name="title"]');
    await expect(field).toHaveValue('');
    await expect(field).toHaveAttribute('placeholder', 'Ad hoc meeting');
    await field.fill('Call with the bank');
    await field.press('Enter');
    await expect.poll(() => markdown(meetings)).toEqual([`${stamp} Call with the bank.md`]);
    expect(titleOf(join(meetings, `${stamp} Call with the bank.md`))).toBe('Call with the bank');
    await expect.poll(() => nameShown(app)).toBe(false);

    // Later, from the popover.
    await app.evaluate(() => (globalThis as Hook).anotacaiTray?.emit('click'));
    const popover = await pageOf(app, 'popover');
    await expect(popover.getByText('Recent recordings')).toBeVisible();
    await popover.getByRole('button', { name: 'Rename' }).click();
    await expect.poll(() => nameShown(app)).toBe(true);
    const again = await pageOf(app, 'name');
    const field2 = again.locator('input[name="title"]');
    await expect(field2).toHaveValue('Call with the bank');
    await field2.fill('Bank, second call');
    await field2.press('Enter');
    await expect.poll(() => markdown(meetings)).toEqual([`${stamp} Bank, second call.md`]);
    expect(titleOf(join(meetings, `${stamp} Bank, second call.md`))).toBe('Bank, second call');
  } finally {
    await app.close();
  }
});

test('Escape keeps the name it has', async () => {
  const { app, meetings } = await launch();
  try {
    const name = await recordAndStop(app, meetings, 1);
    const [first] = markdown(meetings);
    // Escape closes the window before the key is let go: the press may end with the page gone.
    await name
      .locator('input[name="title"]')
      .press('Escape')
      .catch(() => {});
    await expect.poll(() => nameShown(app)).toBe(false);
    expect(markdown(meetings)).toEqual([first]);
    expect(titleOf(join(meetings, first ?? ''))).toBe('Ad hoc meeting');
  } finally {
    await app.close();
  }
});

/** The answer the test build's confirmation of a delete gives (e2e.ts e2eConfirm), and how many it was asked. */
const answerDelete = (app: ElectronApplication, answer: 'delete' | 'cancel') =>
  app.evaluate((_, a) => Object.assign(globalThis, { anotacaiConfirm: a }), answer);
const confirmations = (app: ElectronApplication) => () =>
  app.evaluate(() => ((globalThis as { anotacaiConfirmed?: unknown[] }).anotacaiConfirmed ?? []).length);
const listed = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).toSorted() : []);
/** The one session of the test build, by its folder in app data. */
const sessionOf = (dir: string): string => join(dir, 'sessions', listed(join(dir, 'sessions'))[0] ?? '');

test('Delete in the name question deletes the recording in place of naming it', async () => {
  test.skip(!deleteAllowedOn(process.platform), 'Delete this recording is not offered on this system yet');
  const { app, meetings, dir } = await launch();
  try {
    const name = await recordAndStop(app, meetings, 1);
    const [first = ''] = markdown(meetings);
    await expect(name.getByRole('button', { name: 'Delete this recording' })).toBeVisible();
    await answerDelete(app, 'delete');
    await name.getByRole('button', { name: 'Delete this recording' }).click();
    await expect.poll(() => markdown(meetings), { timeout: 10_000 }).toEqual([]);
    await expect.poll(() => nameShown(app)).toBe(false);
    expect(await confirmations(app)()).toBe(1);
    // In the Trash under the name it had: nothing was named.
    expect(listed(join(dir, 'trash'))).toEqual([`1-${first}`]);
    await expect.poll(() => listed(sessionOf(dir))).toEqual(['deleted']);
  } finally {
    await app.close();
  }
});

test('Delete beside a recent recording in the popover: refused, it stays; confirmed, it goes from the folder and the list', async () => {
  test.skip(!deleteAllowedOn(process.platform), 'Delete this recording is not offered on this system yet');
  const { app, meetings, dir } = await launch();
  try {
    const name = await recordAndStop(app, meetings, 1);
    const [first = ''] = markdown(meetings);
    const stamp = first.slice(0, 15);
    // Escape closes the window before the key is let go: the press may end with the page gone.
    await name
      .locator('input[name="title"]')
      .press('Escape')
      .catch(() => {});
    await expect.poll(() => nameShown(app)).toBe(false);
    await app.evaluate(() => (globalThis as Hook).anotacaiTray?.emit('click'));
    const popover = await pageOf(app, 'popover');
    await expect(popover.getByText('Recent recordings')).toBeVisible();
    const remove = popover.getByRole('button', { name: `Delete the recording ${stamp}` });
    await expect(popover.locator('.recent li')).toHaveCount(1);
    await expect(remove).toBeVisible();

    await answerDelete(app, 'cancel');
    await remove.click();
    await expect.poll(confirmations(app)).toBe(1);
    expect(markdown(meetings)).toEqual([first]);
    expect(listed(join(dir, 'trash'))).toEqual([]);
    expect(listed(sessionOf(dir))).toContain('me.pcm');

    await answerDelete(app, 'delete');
    await remove.click();
    await expect.poll(() => markdown(meetings), { timeout: 10_000 }).toEqual([]);
    expect(listed(join(dir, 'trash'))).toEqual([`1-${first}`]);
    await expect.poll(() => listed(sessionOf(dir))).toEqual(['deleted']);
    await expect(popover.getByText('Recent recordings')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

/**
 * Longer than the popover needs to read the folder again, even on a loaded Mac, and far shorter than the 5 minutes
 * (300 s) the index is used for when nothing tells it of a change.
 */
const AT_ONCE_MS = 15_000;

test('right after a manual recording stops, the popover has it, unnamed, with Rename and Delete', async () => {
  const { app, meetings } = await launch();
  try {
    await recordAndStop(app, meetings, 1);
    const stamp = (markdown(meetings)[0] ?? '').slice(0, 15);
    // At once, while the name question still asks: nothing named it, nothing told of an end.
    await app.evaluate(() => (globalThis as Hook).anotacaiTray?.emit('click'));
    const popover = await pageOf(app, 'popover');
    const row = popover.locator('.recent li');
    await expect(row).toHaveCount(1, { timeout: AT_ONCE_MS });
    await expect(row).toContainText(stamp);
    await expect(row).toContainText('Ad hoc meeting');
    await expect(row.getByRole('button', { name: 'Rename' })).toBeVisible();
    // Delete is offered only where its manual checks passed (deleteRules.ts).
    await expect(popover.getByRole('button', { name: `Delete the recording ${stamp}` })).toHaveCount(
      deleteAllowedOn(process.platform) ? 1 : 0,
    );
  } finally {
    await app.close();
  }
});

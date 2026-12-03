import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { stopAsTask } from './pauseResume.ts';
import { orUnpacked, UNPACKED } from './unpacked.ts';

// The test build, made by `npm run dist:e2e`.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; " +
  "object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";
const ZOOM = 'https://zoom.us/j/123';
const KINDS = ['popover', 'card', 'alert', 'settings', 'firstrun'] as const;

type Hook = { anotacaiTray?: Electron.Tray };

// The clock the test build starts at: mid-morning, so no meeting of a test falls into another day.
const NOW = new Date(2026, 10, 24, 10, 0, 0);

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

/** The page of a window of the app, once it is there. */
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

/** A click on the icon in the menu bar or the task bar. */
async function clickTray(app: ElectronApplication): Promise<Page> {
  await expect.poll(() => app.evaluate(() => Boolean((globalThis as Hook).anotacaiTray))).toBe(true);
  const visible = () =>
    app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some(
        (w) => w.webContents.getURL().endsWith('/popover/index.html') && w.isVisible(),
      ),
    );
  // A click toggles the popover. Playwright's clicks in another window do not move the system's focus, so the
  // popover may still be open (it then hides on this click), or it hid a moment ago (a click within 300 ms of
  // that is ignored). Click only while it is hidden, and again if a click was ignored.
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

/** The address the next call to open one would open. */
function nextOpened(app: ElectronApplication): Promise<string> {
  return app.evaluate(
    ({ shell }) =>
      new Promise<string>((resolve) => {
        shell.openExternal = async (url: string) => resolve(url);
      }),
  );
}

test("popover lists today's fixture events and opens the join link", async () => {
  const { app } = await launch([
    meeting('a', 'Team Stand-Up', 20 * 60_000, { joinUrl: ZOOM, platform: 'zoom' }),
    meeting('b', 'Client Cadence', 40 * 60_000),
  ]);
  try {
    const popover = await clickTray(app);
    await expect(popover.locator('.row .title')).toHaveText(['Team Stand-Up', 'Client Cadence']);
    await expect(popover.getByText(/^free until \d\d:\d\d$/)).toBeVisible();
    // Recording is available (task 16), so the meetings offer Rec.
    await expect(popover.getByRole('button', { name: 'Rec', exact: true }).first()).toBeVisible();
    const opened = nextOpened(app);
    await popover.getByRole('button', { name: 'Join' }).click();
    expect(await opened).toBe(ZOOM);
  } finally {
    await app.close();
  }
});

test('changing a filter updates the popover', async () => {
  const { app } = await launch([
    meeting('a', 'Team Stand-Up', 20 * 60_000),
    meeting('b', 'Maybe Sync', 40 * 60_000, { myResponse: 'tentative' }),
  ]);
  try {
    const popover = await clickTray(app);
    await expect(popover.locator('.row .title')).toHaveText(['Team Stand-Up', 'Maybe Sync']);
    await popover.getByRole('button', { name: 'Settings' }).click();
    const settings = await pageOf(app, 'settings');
    await settings.getByRole('button', { name: 'Filters' }).click();
    const tentative = settings.getByLabel('Hide tentative meetings');
    await expect(tentative).not.toBeChecked();
    // The box follows the saved settings, so it shows the click once the main process answered.
    await tentative.click();
    await expect(tentative).toBeChecked();
    await clickTray(app);
    await expect(popover.locator('.row .title')).toHaveText(['Team Stand-Up']);
  } finally {
    await app.close();
  }
});

test('a hotkey field takes the keys pressed: Escape keeps them, a duplicate is refused, Backspace turns it off', async () => {
  const { app } = await launch([meeting('a', 'Team Stand-Up', 20 * 60_000)]);
  try {
    const popover = await clickTray(app);
    await popover.getByRole('button', { name: 'Settings' }).click();
    const settings = await pageOf(app, 'settings');
    await settings.getByRole('button', { name: 'Hotkeys' }).click();
    const field = settings.getByLabel('Start or stop recording');
    const saved = () =>
      app.evaluate(
        () =>
          (
            globalThis as { anotacaiSettings?: { current(): { hotkeyRecord: string } } }
          ).anotacaiSettings?.current().hotkeyRecord,
      );
    await field.click();
    await expect(field).toHaveValue('Press the keys…');
    await settings.keyboard.press('Control+Alt+K');
    await expect.poll(saved).toBe('Control+Alt+K');
    await expect(field).toHaveValue('Control+Alt+K');
    await field.click();
    await settings.keyboard.press('Escape');
    await expect(field).toHaveValue('Control+Alt+K');
    await field.click();
    await settings.keyboard.press('Control+Alt+J');
    await expect(settings.getByText('the same keys as Join the next meeting')).toBeVisible();
    expect(await saved()).toBe('Control+Alt+K');
    // Still listening after a refusal: the next press counts.
    await settings.keyboard.press('Backspace');
    await expect.poll(saved).toBe('');
    await expect(field).toHaveValue('');
    await expect(field).toHaveAttribute('placeholder', 'Off');
    await expect(settings.getByText('the same keys as Join the next meeting')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('a choice opens its list inside the window, next to it, and saves what is picked by mouse or keys', async () => {
  const { app } = await launch([meeting('a', 'Team Stand-Up', 20 * 60_000)]);
  try {
    const popover = await clickTray(app);
    await popover.getByRole('button', { name: 'Settings' }).click();
    const settings = await pageOf(app, 'settings');
    await settings.getByRole('button', { name: 'Reminders' }).click();
    const remind = settings.getByRole('combobox', { name: 'Remind me' });
    const list = settings.getByRole('listbox');
    const saved = () =>
      app.evaluate(
        () =>
          (
            globalThis as { anotacaiSettings?: { current(): { reminderLeadSec: number } } }
          ).anotacaiSettings?.current().reminderLeadSec,
      );
    await expect(remind).toHaveText('1 minute before');
    await remind.click();
    await expect(list).toBeVisible();
    // Drawn in the window's own page, against the control: never on another display.
    const where = await settings.evaluate(() => {
      const control = document.querySelector('[aria-expanded="true"]')?.getBoundingClientRect();
      const box = document.querySelector('[role="listbox"]')?.getBoundingClientRect();
      if (!control || !box) return 'missing';
      const inside = box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
      const next = Math.abs(box.top - control.bottom) <= 4 || Math.abs(control.top - box.bottom) <= 4;
      return { inside, next };
    });
    expect(where).toEqual({ inside: true, next: true });
    await settings.getByRole('option', { name: '2 minutes before' }).click();
    await expect.poll(saved).toBe(120);
    await expect(list).toHaveCount(0);
    await expect(remind).toHaveText('2 minutes before');
    // By keys: the arrow opens it on the chosen one, up one, Enter picks.
    await remind.focus();
    await settings.keyboard.press('ArrowDown');
    await expect(list).toBeVisible();
    // The pointer rests where it clicked a moment ago, and the list has opened under it again. The browser then
    // tells the page that the pointer left what was there and is over an option, with no movement (seen in the
    // events of a run that failed: a trusted mouseout and mouseover, movement 0,0). That must not make the
    // option the current one: before, it did, some of the time, and Enter then picked it instead of the one
    // the keys had gone to.
    await settings.evaluate(() => {
      const options = document.querySelectorAll('[role="option"]');
      const option = options[options.length - 1];
      const before = document.querySelector('main');
      if (!option || !before) throw new Error('no list');
      const at = { bubbles: true, cancelable: true, movementX: 0, movementY: 0 };
      before.dispatchEvent(new MouseEvent('mouseout', { ...at, relatedTarget: option }));
      option.dispatchEvent(new MouseEvent('mouseover', { ...at, relatedTarget: before }));
      option.dispatchEvent(new MouseEvent('mousemove', at));
    });
    await expect(settings.locator('[role="option"].active')).toHaveText('2 minutes before');
    await settings.keyboard.press('ArrowUp');
    await settings.keyboard.press('Enter');
    await expect.poll(saved).toBe(60);
    // A pointer that moves over the options does point at them.
    await remind.click();
    const last = await settings.getByRole('option').last().boundingBox();
    const first = await settings.getByRole('option').first().boundingBox();
    await settings.mouse.move((last?.x ?? 0) + 10, (last?.y ?? 0) + (last?.height ?? 0) / 2);
    await settings.mouse.move((first?.x ?? 0) + 10, (first?.y ?? 0) + (first?.height ?? 0) / 2, { steps: 5 });
    await expect(settings.locator('[role="option"].active')).toHaveText('When it starts');
    await settings.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    // Escape and a click outside close it with nothing changed.
    await remind.click();
    await settings.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    await remind.click();
    await settings.getByRole('heading', { name: 'Reminders' }).click();
    await expect(list).toHaveCount(0);
    expect(await saved()).toBe(60);
  } finally {
    await app.close();
  }
});

// The names come from a capture window opened for the question (the test build runs Chromium's made-up devices).
// What is chosen is saved by its name: the ids of the devices are new at every start of the app.
test('the Recording page lists the microphones, saves the one picked by its name, and keeps one that is gone', async () => {
  const { app } = await launch([meeting('a', 'Team Stand-Up', 20 * 60_000)], { microphone: 'Yeti Nano' });
  try {
    const popover = await clickTray(app);
    await popover.getByRole('button', { name: 'Settings' }).click();
    const settings = await pageOf(app, 'settings');
    await settings.getByRole('button', { name: 'Recording' }).click();
    const choice = settings.getByRole('combobox', { name: 'Microphone' });
    const saved = () =>
      app.evaluate(
        () =>
          (
            globalThis as { anotacaiSettings?: { current(): { microphone: string } } }
          ).anotacaiSettings?.current().microphone,
      );
    // The one of the settings is not among the devices: it stays chosen, and the list says it is not connected.
    await expect(choice).toHaveText('Yeti Nano (not connected)');
    await choice.click();
    const options = settings.getByRole('option');
    await expect(options.first()).toHaveText("The system's microphone");
    await expect(options.last()).toHaveText('Yeti Nano (not connected)');
    // The list stays inside the window, with a name in it that is longer than the control.
    const inside = await settings.evaluate(() => {
      const box = document.querySelector('[role="listbox"]')?.getBoundingClientRect();
      return box !== undefined && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
    });
    expect(inside).toBe(true);
    // Chromium's two made-up microphones, without the entry that stands for the system's choice.
    const names = (await options.allTextContents()).slice(1, -1);
    expect(names).toEqual(['Fake Audio Input 1', 'Fake Audio Input 2']);
    const first = names[0] ?? '';
    await options.nth(1).click();
    await expect.poll(saved).toBe(first);
    await expect(choice).toHaveText(first);
    // Chosen and connected: nothing is called missing any more.
    await choice.click();
    await expect(settings.getByRole('option', { name: 'Yeti Nano (not connected)' })).toHaveCount(0);
    await settings.getByRole('option', { name: "The system's microphone" }).click();
    await expect.poll(saved).toBe('');
    // The other choice of the page keeps its width with a short name chosen, and its list takes the width of
    // its longest line: no option is broken in two.
    const kept = settings.getByRole('combobox', { name: 'Keep the audio of a meeting' });
    await expect(kept).toHaveText('7 days');
    // The page is drawn again after a save: measured once it is there.
    await expect.poll(async () => (await kept.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(150);
    await kept.click();
    const heights = await settings
      .getByRole('option')
      .evaluateAll((all) => all.map((o) => Math.round(o.getBoundingClientRect().height)));
    expect(heights).toHaveLength(3);
    expect(new Set(heights).size).toBe(1);
    await settings.keyboard.press('Escape');
    // The window opened for the question is gone again: nothing stays that could capture.
    const left = await app.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('/capture/')).length,
    );
    expect(left).toBe(0);
    // Look again asks once more, and the names are there as before.
    await settings.getByRole('button', { name: 'Look again' }).click();
    await choice.click();
    await expect(settings.getByRole('option')).toHaveText([
      "The system's microphone",
      'Fake Audio Input 1',
      'Fake Audio Input 2',
    ]);
  } finally {
    await app.close();
  }
});

// The settings window opens at 680 by 600 and can be made as large as the screen. A page must not run past the
// right edge at either size (no sideways scrolling), and what it shows keeps to a column a person can read.
test('every settings page fits its window, at the size it opens with and stretched wide', async () => {
  const COLUMN = 720;
  const vocabulary = [
    // More mishearings than a row holds: they take the lines they need, the term stays whole on one.
    {
      term: 'Anotaçaí',
      mishearings: ['a nota sai', 'anota ai', 'a nota saí', 'anotação aí', 'a notas aí', 'anotar sai'],
    },
    { term: 'Tigela', mishearings: [] },
    // A term with no place to break, longer than the card is wide.
    { term: 'Pneumoultramicroscopicossilicovulcanoconiotico'.repeat(2), mishearings: ['x'.repeat(90)] },
  ];
  // A microphone whose name is as long as a name may be, and with no place to break.
  const microphone = 'Microphone'.repeat(20);
  // Two rules too, so the list of rules stands on its page with its buttons.
  const rules = [
    { id: 'r1', effect: 'never-record', match: { titlePattern: 'board' } },
    { id: 'r2', effect: 'full-screen-alert', match: { titlePattern: 'review' } },
  ];
  // And a calendar link, whose row is a field with a button after it.
  const calendars = { feeds: [{ id: 'team', name: 'Team calendar' }] };
  const { app } = await launch([meeting('a', 'Team Stand-Up', 20 * 60_000)], {
    vocabulary,
    microphone,
    rules,
    calendars,
  });
  try {
    const popover = await clickTray(app);
    await popover.getByRole('button', { name: 'Settings' }).click();
    const settings = await pageOf(app, 'settings');
    // The page is known before it has drawn: wait for its list of pages before reading it.
    await expect(settings.locator('nav button', { hasText: 'Vocabulary' })).toBeVisible();
    const pages = await settings.locator('nav button').allTextContents();
    expect(pages).toContain('Vocabulary');
    expect(pages).toContain('Claude');
    const faults: string[] = [];
    const widths: number[] = [];
    for (const [asked, height] of [
      [680, 600],
      [1900, 900],
    ] as const) {
      await app.evaluate(
        ({ BrowserWindow }, [w, h]) => {
          const win = BrowserWindow.getAllWindows().find((x) =>
            x.webContents.getURL().endsWith('/settings/index.html'),
          );
          win?.setContentSize(w, h);
        },
        [asked, height] as const,
      );
      // A screen narrower than what was asked gives what it has: the page is measured at the width it got.
      const got = () => settings.evaluate(() => window.innerWidth);
      await expect.poll(async () => ((await got()) === 680) === (asked === 680)).toBe(true);
      if (asked !== 680) await expect.poll(got).toBeGreaterThan(1000);
      widths.push(await got());
      for (const name of pages) {
        await settings.locator('nav button', { hasText: name }).first().click();
        await expect(settings.locator('nav button[aria-current="page"]')).toHaveText(name);
        // The Claude page gets its commands to copy after it opens: they are the widest thing it shows.
        await expect(settings.getByText('Looking for Node...')).toHaveCount(0);
        // A page that asks the main process for what it lists shows nothing until the answer is there.
        await expect(settings.locator('.settings main > *').first()).toBeVisible();
        const seen = await settings.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          room: document.documentElement.clientWidth,
          shown: Array.from(document.querySelectorAll('.settings main > *'), (part) =>
            Math.round(part.getBoundingClientRect().width),
          ),
          // A button right after another button or a field, on one line with it and with no room between.
          touching: Array.from(document.querySelectorAll<HTMLElement>('.settings main button')).flatMap(
            (b) => {
              const before = b.previousElementSibling;
              if (!(before instanceof HTMLButtonElement) && !(before instanceof HTMLInputElement)) return [];
              const mine = b.getBoundingClientRect();
              const theirs = before.getBoundingClientRect();
              if (mine.width === 0 || theirs.width === 0) return [];
              const oneLine = Math.abs(mine.top - theirs.top) < mine.height / 2;
              return oneLine && mine.left - theirs.right < 4 ? [b.textContent ?? ''] : [];
            },
          ),
        }));
        const at = `${name} at ${asked}`;
        if (seen.scroll > seen.room) faults.push(`${at}: scrolls sideways, ${seen.scroll} in ${seen.room}`);
        const widest = Math.max(0, ...seen.shown);
        if (widest > COLUMN) faults.push(`${at}: ${widest} wide`);
        for (const button of seen.touching) faults.push(`${at}: "${button}" touches what is before it`);
      }
    }
    expect(faults).toEqual([]);
    expect(widths[0]).toBe(680);
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((x) =>
        x.webContents.getURL().endsWith('/settings/index.html'),
      );
      win?.setContentSize(680, 600);
    });
    await expect.poll(() => settings.evaluate(() => window.innerWidth)).toBe(680);
    await settings.locator('nav button', { hasText: 'Vocabulary' }).click();
    const rows = settings.locator('ul.vocabulary li');
    await expect(rows.first().locator('strong')).toHaveText('Anotaçaí');
    await expect(rows.nth(1).locator('strong')).toHaveText('Tigela');
    const tall = (row: number, part: string) =>
      rows
        .nth(row)
        .locator(part)
        .evaluate((el) => el.getBoundingClientRect().height);
    const line = await tall(1, 'strong');
    expect(await tall(0, 'strong')).toBe(line);
    expect(await tall(0, 'span')).toBeGreaterThan(line * 1.5);
  } finally {
    await app.close();
  }
});

test('Rec in the popover records that meeting through RecordingControl', async () => {
  const { app } = await launch([
    meeting('a', 'Team Stand-Up', 20 * 60_000, { joinUrl: ZOOM, platform: 'zoom' }),
  ]);
  type Rec = { service: { status(): { state: string; title?: string }; stop(): boolean } };
  const status = () =>
    app.evaluate(() => (globalThis as { anotacaiRecording?: Rec }).anotacaiRecording?.service.status());
  try {
    const popover = await clickTray(app);
    await popover
      .locator('.row', { hasText: 'Team Stand-Up' })
      .getByRole('button', { name: 'Rec', exact: true })
      .click();
    await expect.poll(async () => (await status())?.state).toBe('recording');
    expect((await status())?.title).toBe('Team Stand-Up');
    await stopAsTask(app);
  } finally {
    await app.close();
  }
});

test('the reminder card shows before a meeting, with Join, and Join opens its link', async () => {
  const { app } = await launch([meeting('a', 'Standup', 45_000, { joinUrl: ZOOM, platform: 'zoom' })]);
  try {
    const card = await pageOf(app, 'card');
    await expect(card.locator('.reminder-row .title')).toHaveText(['Standup']);
    await expect(card.getByRole('button', { name: 'Join and record' })).toHaveCount(1);
    const opened = nextOpened(app);
    await card.getByRole('button', { name: 'Join', exact: true }).click();
    expect(await opened).toBe(ZOOM);
    // The row is done, and the card with it.
    await expect
      .poll(() => app.windows().some((p) => !p.isClosed() && p.url().endsWith('/card/index.html')))
      .toBe(false);
  } finally {
    await app.close();
  }
});

test('closing the card is a Dismiss: it does not come back', async () => {
  const { app } = await launch([meeting('a', 'Standup', 45_000, { joinUrl: ZOOM, platform: 'zoom' })]);
  try {
    await pageOf(app, 'card');
    const cardOpen = () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().endsWith('/card/index.html')),
      );
    // As the close button or Cmd+W would.
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().endsWith('/card/index.html'))
        ?.close(),
    );
    await expect.poll(cardOpen).toBe(false);
    // The display ticks every second this close to a meeting.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    expect(await cardOpen()).toBe(false);
  } finally {
    await app.close();
  }
});

/** Each window the app has open: its address and the options its page runs with. */
function openWindows(app: ElectronApplication) {
  return app.evaluate(async ({ BrowserWindow }) => {
    const all = BrowserWindow.getAllWindows();
    // Asked to open the developer tools, a window that may would have them open within a moment.
    for (const w of all) w.webContents.openDevTools({ mode: 'detach' });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return all.map((w) => {
      // Not in the typings, but what the page really runs with.
      const contents = w.webContents as unknown as {
        getLastWebPreferences(): Electron.WebPreferences | null;
      };
      const prefs = contents.getLastWebPreferences() ?? {};
      return {
        url: w.webContents.getURL(),
        contextIsolation: prefs.contextIsolation,
        sandbox: prefs.sandbox,
        nodeIntegration: prefs.nodeIntegration,
        nodeIntegrationInSubFrames: prefs.nodeIntegrationInSubFrames,
        webviewTag: prefs.webviewTag,
        webSecurity: prefs.webSecurity,
        devToolsOpen: w.webContents.isDevToolsOpened(),
      };
    });
  });
}

/** What a page of the app can reach. */
async function reach(page: Page) {
  return page.evaluate(async () => {
    const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
    const script = document.createElement('script');
    script.textContent = 'globalThis.inlineRan = true';
    document.head.append(script);
    const before = location.href;
    const opened = window.open('https://example.com/');
    location.href = 'https://example.com/';
    await new Promise((resolve) => setTimeout(resolve, 300));
    return {
      csp: meta?.getAttribute('content'),
      inline: (globalThis as { inlineRan?: boolean }).inlineRan === true,
      node:
        typeof (globalThis as { require?: unknown }).require !== 'undefined' ||
        typeof process !== 'undefined',
      opened: opened !== null,
      stayed: location.href === before,
      notifications: await Notification.requestPermission(),
      bridge: Object.keys((globalThis as { anotacai?: object }).anotacai ?? {}).sort(),
    };
  });
}

test("every window's webPreferences and CSP", async () => {
  // Of the packed build: the unpacked one opens the developer tools and runs as a build that is not packed.
  test.skip(UNPACKED, 'the packed test build only');
  const rule = { id: 'a', effect: 'full-screen-alert', match: { titlePattern: 'Board' } };
  // The floating window is on from the first start where there is no menu bar to show the line (pill.spec.ts).
  const pill = process.platform === 'darwin' ? [] : ['pill'];
  const runs = [
    {
      events: [meeting('a', 'Standup', 45_000)],
      settings: undefined,
      // The first start shows the first-run window.
      kinds: ['card', 'firstrun', 'popover', 'settings', ...pill],
    },
    { events: [meeting('b', 'Board', 45_000)], settings: { rules: [rule] }, kinds: ['alert', ...pill] },
  ];
  const seen = new Set<string>();
  for (const run of runs) {
    const { app } = await launch(run.events, run.settings);
    try {
      await pageOf(app, run.kinds[0] ?? '');
      if (run.kinds.includes('popover')) {
        const popover = await clickTray(app);
        await popover.getByRole('button', { name: 'Settings' }).click();
        await pageOf(app, 'settings');
      }
      // The menu of the app has no way to the developer tools or a reload.
      const roles = await app.evaluate(({ Menu }) => {
        const all = (items: Electron.MenuItem[]): string[] =>
          items.flatMap((i) => [String(i.role ?? i.label), ...all(i.submenu?.items ?? [])]);
        return all(Menu.getApplicationMenu()?.items ?? []);
      });
      expect(roles.join(' ')).not.toMatch(/devtools|reload|view/i);
      expect(roles).toContain('paste');
      const windows = await openWindows(app);
      expect(windows.map((w) => w.url.split('/').at(-2)).toSorted()).toEqual(run.kinds.toSorted());
      for (const w of windows) {
        expect(w.url).toMatch(/^file:\/\//);
        expect(w).toMatchObject({
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          nodeIntegrationInSubFrames: false,
          webviewTag: false,
          webSecurity: true,
          devToolsOpen: false,
        });
      }
      for (const kind of run.kinds) {
        const shown = await reach(await pageOf(app, kind));
        expect(shown, kind).toEqual({
          csp: CSP,
          inline: false,
          node: false,
          opened: false,
          stayed: true,
          notifications: 'denied',
          bridge: ['invoke', 'on'],
        });
        seen.add(kind);
      }
    } finally {
      await app.close();
    }
  }
  expect([...seen].toSorted()).toEqual([...KINDS, ...pill].toSorted());
});

test('a renderer message of the wrong shape or from a foreign frame is refused', async () => {
  // Of the packed build: the unpacked one opens the developer tools and runs as a build that is not packed.
  test.skip(UNPACKED, 'the packed test build only');
  const { app, said } = await launch([
    meeting('a', 'Standup', 20 * 60_000, { joinUrl: ZOOM, platform: 'zoom' }),
  ]);
  try {
    const popover = await clickTray(app);
    const asked = await popover.evaluate(async () => {
      const bridge = (
        globalThis as unknown as { anotacai: { invoke(c: string, ...a: unknown[]): Promise<unknown> } }
      ).anotacai;
      const outcome = (p: Promise<unknown>) =>
        p.then(
          () => 'answered',
          (e: unknown) => String(e),
        );
      return {
        good: await outcome(bridge.invoke('popover:get')),
        wrongType: await outcome(bridge.invoke('popover:join', 42)),
        tooMany: await outcome(bridge.invoke('popover:join', 'a', 'b')),
        otherWindow: await outcome(bridge.invoke('settings:set', { launchAtLogin: true })),
      };
    });
    expect(asked.good).toBe('answered');
    expect(asked.wrongType).toMatch(/refused/);
    expect(asked.tooMany).toMatch(/refused/);
    expect(asked.otherWindow).toMatch(/unknown channel/);
    // A window the app did not make, with the same preload: on another page, and on the page of the popover.
    const foreign = await app.evaluate(async ({ app: a, BrowserWindow }) => {
      const ours = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().endsWith('/popover/index.html'),
      );
      const sep = process.platform === 'win32' ? '\\' : '/';
      // The preload of the test build, inside its app archive.
      const preload = [a.getAppPath(), 'out-e2e', 'preload', 'index.cjs'].join(sep);
      const results: string[] = [];
      for (const url of ['data:text/html,<p>elsewhere</p>', ours?.webContents.getURL() ?? '']) {
        const stranger = new BrowserWindow({
          show: false,
          webPreferences: {
            preload,
            sandbox: true,
            contextIsolation: true,
            additionalArguments: ['--anotacai-window=popover'],
          },
        });
        await stranger.loadURL(url);
        results.push(
          await stranger.webContents.executeJavaScript(
            "window.anotacai.invoke('popover:get').then(() => 'answered', (e) => String(e))",
          ),
        );
        stranger.destroy();
      }
      return results;
    });
    expect(foreign).toHaveLength(2);
    for (const answer of foreign) expect(answer).toMatch(/refused/);
    await expect.poll(said).toContain('ipc: a message on popover:join was refused');
    expect(said()).toContain('ipc: a message on popover:get was refused');
  } finally {
    await app.close();
  }
});

test('the popover never holds attendees of copies', async () => {
  const guest = { name: 'Bruno Lima', email: 'bruno.lima@example.com' };
  // One meeting twice in the calendar: the copy with the link is kept, the other's guests go into its copies.
  const { app } = await launch([
    meeting('m', 'Sync', 20 * 60_000, {
      joinUrl: ZOOM,
      platform: 'zoom',
      attendees: [{ email: 'ana@example.com' }],
    }),
    meeting('m', 'Sync', 20 * 60_000, { attendees: [guest] }),
  ]);
  try {
    const popover = await clickTray(app);
    await expect(popover.locator('.row .title')).toHaveText(['Sync']);
    const held = await popover.evaluate(async () => {
      const bridge = (globalThis as unknown as { anotacai: { invoke(c: string): Promise<unknown> } })
        .anotacai;
      return {
        view: JSON.stringify(await bridge.invoke('popover:get')),
        page: document.documentElement.outerHTML,
      };
    });
    expect(held.view).toContain('ana@example.com');
    expect(held.view).not.toMatch(/bruno|Bruno|"copies"/);
    expect(held.page).not.toMatch(/bruno|Bruno|ana@example/);
  } finally {
    await app.close();
  }
});

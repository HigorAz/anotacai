import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { LIVE_MIN, liveDefault, onPixels } from '../../src/core/display/liveBounds.ts';
import { pngSize } from '../../src/core/meetingFile/images.ts';
import { readMyNotes } from '../../src/core/meetingFile/notes.ts';
import { readOwnedSection } from '../../src/core/meetingFile/sections.ts';
import { deleteAllowedOn } from '../../src/core/recording/deleteRules.ts';
import { png } from '../unit/core/meetingFile/png.ts';
import { pauseThenResume, stopAsTask } from './pauseResume.ts';

// The test build, made by `npm run dist:e2e`. With ANOTACAI_E2E_UNPACKED=1, the one electron-vite makes in
// out-e2e (ANOTACAI_BUILD_E2E=1 electron-vite build), run by the Electron of node_modules. The capture page plays
// its test tones, the fake recognizer names them; no real microphone, and the meetings folder is the test's own.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const UNPACKED = process.env.ANOTACAI_E2E_UNPACKED === '1';

type Hook = {
  anotacaiTray?: { emit(event: string): void };
  anotacaiRecording?: {
    control: { start(): Promise<{ ok: boolean }>; toggleVideo(): Promise<{ ok: boolean }> };
    test: { window(read: { people?: { id: string; name: string; form: string }[]; caption?: string }): void };
    service: {
      status(): { state: string; recordedMs: number };
      pause(): boolean;
      resume(): { ok: boolean };
      stop(): boolean;
      openSessions(): string[];
    };
  };
};

async function launch(
  more: Record<string, unknown> = {},
): Promise<{ app: ElectronApplication; meetings: string; dir: string }> {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-e2e-live-'));
  const dir = join(root, 'data');
  const meetings = join(root, 'meetings');
  for (const d of [dir, meetings]) mkdirSync(d);
  const events = join(dir, 'events.json');
  writeFileSync(events, '[]');
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({ meetingsFolder: meetings, summaries: 'off', briefs: false, digest: false, ...more }),
  );
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: events,
    ANOTACAI_E2E_FAKE_STT: '1',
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
  return { app, meetings, dir };
}

const pageOf = async (app: ElectronApplication, kind: string): Promise<Page> => {
  let found: Page | undefined;
  await expect
    .poll(() => {
      found = app.windows().find((p) => !p.isClosed() && p.url().endsWith(`/${kind}/index.html`));
      return found !== undefined;
    })
    .toBe(true);
  return found as Page;
};

/** The popover, opened from the tray as the owner opens it. */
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

/** Through the popover's line, as the owner opens it. */
async function openLive(app: ElectronApplication): Promise<Page> {
  const popover = await openPopover(app);
  await popover.getByRole('button', { name: 'Live transcript and notes' }).click();
  return pageOf(app, 'live');
}

/** How long the recording has recorded, pauses left out: what the waits below poll on. */
const recordedOf = (app: ElectronApplication) => () =>
  app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().recordedMs ?? 0);
const stateOf = (app: ElectronApplication) => () =>
  app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().state);

const meetingFile = (meetings: string): string => {
  const name = readdirSync(meetings).find((n) => n.endsWith('.md'));
  return name === undefined ? '' : join(meetings, name);
};
const notesIn = (meetings: string): string | undefined => {
  const path = meetingFile(meetings);
  return path === '' ? undefined : readMyNotes(readFileSync(path, 'utf8'));
};

test('phrases appear in order and notes persist across reopen', async () => {
  // The notes are checked as typed: without the time in front of their lines, which is the switch's to add.
  const { app, meetings } = await launch({ noteStamps: false });
  const recorded = recordedOf(app);
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().state))
      .toBe('recording');

    let live = await openLive(app);
    const notes = live.getByRole('textbox');
    await expect(live.getByRole('status')).toHaveText(
      'Recording. Your notes are saved into My notes in the meeting file.',
    );
    // The window is as sandboxed and closed as the others.
    expect(
      await live.evaluate(() => ({
        node: typeof (globalThis as { require?: unknown }).require,
        bridge: Object.keys((globalThis as unknown as { anotacai: object }).anotacai)
          .sort()
          .join(','),
        csp: document.querySelector('meta[http-equiv=Content-Security-Policy]')?.getAttribute('content'),
      })),
    ).toEqual({ node: 'undefined', bridge: 'invoke,on', csp: expect.stringMatching(/^default-src 'self';/) });

    await notes.fill('first note from the live window');
    await expect.poll(() => notesIn(meetings), { timeout: 8000 }).toBe('first note from the live window');

    // Closed and opened again: the notes are still there, and more typed goes in on close.
    await notes.fill('first note from the live window\nsecond line');
    await live.close();
    await expect
      .poll(() => notesIn(meetings), { timeout: 8000 })
      .toBe('first note from the live window\nsecond line');
    live = await openLive(app);
    await expect(live.getByRole('textbox')).toHaveValue('first note from the live window\nsecond line');

    // A pause cuts the phrases of both channels; the stop flushes the rest.
    await expect.poll(recorded, { timeout: 10_000 }).toBeGreaterThan(1500);
    expect(await pauseThenResume(app)).toEqual({ paused: true, resumed: { ok: true } });
    await expect.poll(recorded, { timeout: 10_000 }).toBeGreaterThan(3000);
    expect(await stopAsTask(app)).toBe(true);
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length), {
        timeout: 15_000,
      })
      .toBe(0);

    await expect(live.getByRole('status')).toHaveText(
      'The recording is over. Your notes are in the meeting file, under My notes.',
    );
    await expect(live.getByRole('textbox')).toHaveJSProperty('readOnly', true);
    const file = readFileSync(meetingFile(meetings), 'utf8');
    const lines = readOwnedSection(file, 'Transcript').split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.some((l) => / Me: /.test(l))).toBe(true);
    // The other side: Others, or Speaker 1 once its one voice was heard for five seconds.
    expect(lines.some((l) => / (Others|Speaker 1): /.test(l))).toBe(true);
    // The window shows what the file keeps, line for line and in its order.
    await expect
      .poll(() => live.locator('.transcript li').allTextContents(), { timeout: 5000 })
      .toEqual(lines.map((l) => l.replace(/^\[(\S+)\] (.*?): /, '$1 $2 ')));
    expect(readMyNotes(file)).toBe('first note from the live window\nsecond line');
  } finally {
    await app.close();
  }
});

const STAMPED = /^\[(\d{2}):(\d{2}):(\d{2})\] /;
const secondsOf = (line: string): number => {
  const [, h = '', m = '', s = ''] = STAMPED.exec(line) ?? [];
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
};
/** Notes with the time in front of their lines taken out. */
const unstamped = (notes: string | undefined): string | undefined =>
  notes
    ?.split('\n')
    .map((l) => l.replace(STAMPED, ''))
    .join('\n');

const mdFiles = (meetings: string): string[] =>
  readdirSync(meetings)
    .filter((n) => n.endsWith('.md'))
    .sort();

test("a window left open: the next recording's notes start empty and the first meeting's stay in its file", async () => {
  const { app, meetings } = await launch();
  const state = stateOf(app);
  const start = () => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start());
  const stop = () => stopAsTask(app);
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await start()).toEqual({ ok: true });
    await expect.poll(state).toBe('recording');
    let live = await openLive(app);
    await expect(live.getByRole('status')).toHaveText(/^Recording/);
    await live.getByRole('textbox').fill('notes of meeting one');
    await expect(live.getByRole('textbox')).toHaveValue(/^\[\d{2}:\d{2}:\d{2}\] notes of meeting one$/);
    await expect.poll(() => unstamped(notesIn(meetings)), { timeout: 8000 }).toBe('notes of meeting one');

    // Closed and opened again in the middle of the recording: the new page picks the start up and still stamps.
    await liveWindow(app, 'close');
    await expect.poll(() => liveWindow(app, 'bounds')).toBeUndefined();
    live = await openLive(app);
    await expect(live.getByRole('status')).toHaveText(/^Recording/);
    const again = live.getByRole('textbox');
    await expect(again).toHaveValue(/notes of meeting one$/);
    await again.evaluate((box: HTMLTextAreaElement) => {
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    });
    await again.press('Enter');
    await again.pressSequentially('after the reopen', { delay: 0 });
    await expect(again).toHaveValue(/\n\[\d{2}:\d{2}:\d{2}\] after the reopen$/);
    const one = 'notes of meeting one\nafter the reopen';
    await expect.poll(() => unstamped(notesIn(meetings)), { timeout: 8000 }).toBe(one);
    expect(await stop()).toBe(true);
    await expect(live.getByRole('status')).toHaveText(/^The recording is over/, { timeout: 15_000 });
    await expect.poll(state, { timeout: 15_000 }).toBe('idle');

    // The next recording counts from its own start.
    const began = Date.now();
    expect(await start()).toEqual({ ok: true });
    await expect(live.getByRole('status')).toHaveText(/^Recording/, { timeout: 15_000 });
    await expect(live.getByRole('textbox')).toHaveValue('');
    await live.getByRole('textbox').fill('notes of meeting two');
    await expect(live.getByRole('textbox')).toHaveValue(/^\[\d{2}:\d{2}:\d{2}\] notes of meeting two$/);
    const span = Math.ceil((Date.now() - began) / 1000);
    expect(secondsOf(await live.getByRole('textbox').inputValue())).toBeLessThanOrEqual(span);
    await expect.poll(() => mdFiles(meetings).length, { timeout: 8000 }).toBe(2);
    const notesOf = () =>
      mdFiles(meetings).map((n) => unstamped(readMyNotes(readFileSync(join(meetings, n), 'utf8'))));
    await expect.poll(() => notesOf().toSorted(), { timeout: 8000 }).toEqual([one, 'notes of meeting two']);
    expect(await stop()).toBe(true);
    await expect.poll(state, { timeout: 15_000 }).toBe('idle');
    expect(notesOf().toSorted()).toEqual([one, 'notes of meeting two']);
  } finally {
    await app.close();
  }
});

type Bounds = { x: number; y: number; width: number; height: number };

const screensOf = (app: ElectronApplication): Promise<Bounds[]> =>
  app.evaluate(({ screen }) => screen.getAllDisplays().map((d) => d.workArea));

/** The scale of each screen, in the order of screensOf: the app puts the window on that screen's own pixels. */
const scalesOf = (app: ElectronApplication): Promise<number[]> =>
  app.evaluate(({ screen }) => screen.getAllDisplays().map((d) => d.scaleFactor));

const middlePoint = (work: Bounds) => ({
  x: Math.round(work.x + work.width / 2),
  y: Math.round(work.y + work.height / 2),
});

/**
 * The pointer, as the test build is told it is: in the middle of `work` at the first reading, and of `then` at
 * every reading after it (as if it had moved right after a click, before any window followed it).
 */
const pointAt = (app: ElectronApplication, work: Bounds, then: Bounds = work) =>
  app.evaluate(
    (_, [first, later]) => {
      let read = 0;
      Object.assign(globalThis, { anotacaiPointer: () => (read++ === 0 ? first : later) });
    },
    [middlePoint(work), middlePoint(then)] as const,
  );

const middleOf = (work: Bounds, width: number, height: number): Bounds => ({
  x: Math.round(work.x + (work.width - width) / 2),
  y: Math.round(work.y + (work.height - height) / 2),
  width,
  height,
});

/** The live window, asked in the main process. */
const liveWindow = <T>(app: ElectronApplication, ask: string, bounds?: Bounds): Promise<T> =>
  app.evaluate(
    ({ BrowserWindow }, [what, to]) => {
      // A window that is closing is still listed for a moment, and asking it anything throws.
      const window = BrowserWindow.getAllWindows().find(
        // Its webContents can be gone while the window is not yet: reading its address then throws too.
        (w) =>
          !w.isDestroyed() &&
          !w.webContents.isDestroyed() &&
          w.webContents.getURL().endsWith('/live/index.html'),
      );
      if (!window) return undefined as never;
      if (what === 'bounds') return window.getBounds() as never;
      if (what === 'content') return window.getContentSize() as never;
      if (what === 'limits') return { least: window.getMinimumSize(), zoom: window.isMaximizable() } as never;
      if (what === 'close') return window.close() as never;
      // As at the end of a resize by the owner: the system says so of the window.
      window.setBounds(to as Bounds);
      window.emit('resized');
      return window.getBounds() as never;
    },
    [ask, bounds] as const,
  );

test('the live window opens at a size from the screen, has a least size, and opens again as the owner left it', async () => {
  const { app } = await launch();
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    // The work areas of the screens that are there. The window opens on the one the pointer is on, named here
    // since the owner's pointer is the owner's to move while this runs.
    const works = await screensOf(app);
    const [scale = 1] = await scalesOf(app);
    await pointAt(app, works[0] as Bounds);
    const first = onPixels(liveDefault(works[0] as Bounds), scale);

    await openLive(app);
    expect(await liveWindow<Bounds>(app, 'bounds')).toEqual(first);
    expect(await liveWindow(app, 'limits')).toEqual({
      least: [LIVE_MIN.width, LIVE_MIN.height],
      zoom: true,
    });

    // Never moved and closed: nothing is remembered.
    const statePath = join(await app.evaluate(({ app: a }) => a.getPath('userData')), 'window-state.json');
    await liveWindow(app, 'close');
    await expect.poll(() => liveWindow(app, 'bounds')).toBeUndefined();
    expect(existsSync(statePath)).toBe(false);

    // The owner makes it smaller and moves it: that is written down, and the next window opens there.
    await openLive(app);
    const opened = await liveWindow<Bounds>(app, 'bounds');
    // By multiples of 4, which are whole pixels at every scale Windows offers (100, 125, 150, 175, 200 percent).
    const left = { x: opened.x + 20, y: opened.y + 32, width: 700, height: 500 };
    expect(await liveWindow(app, 'resize', left)).toEqual(left);
    await expect
      .poll(() => (existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : undefined))
      .toEqual({ live: left });
    // And every step of it is in the log that can be read afterwards (core/diagnostics/keptLog.ts), in numbers:
    // what the window became, then where it came to rest.
    const logPath = join(await app.evaluate(({ app: a }) => a.getPath('userData')), 'diagnostics.log');
    const at = `${left.x},${left.y} ${left.width}x${left.height}`;
    await expect
      .poll(() => (existsSync(logPath) ? readFileSync(logPath, 'utf8') : ''))
      .toContain(` live: rested at ${at}\n`);
    const logged = readFileSync(logPath, 'utf8').split('\n').filter(Boolean);
    expect(logged.some((l) => l.endsWith(` live: resize ${at}`) || l.endsWith(` live: move ${at}`))).toBe(
      true,
    );
    expect(logged.some((l) => l.endsWith(` live: resized ${at}`))).toBe(true);
    for (const line of logged)
      expect(line).toMatch(
        /^\d{4}-\d{2}-\d{2}T[\d:.]+Z live: (?:rested at|(?:will-)?(?:resize|move)(?: [a-z-]+)?|resized|moved) -?\d+,-?\d+ \d+x\d+$/,
      );
    await liveWindow(app, 'close');
    await expect.poll(() => liveWindow(app, 'bounds')).toBeUndefined();
    await openLive(app);
    await expect.poll(() => liveWindow(app, 'bounds')).toEqual(left);

    // Left on a screen that is not there any more: the size it was left at, in the middle of the pointer's screen.
    await liveWindow(app, 'close');
    await expect.poll(() => liveWindow(app, 'bounds')).toBeUndefined();
    writeFileSync(statePath, JSON.stringify({ live: { x: 50_000, y: 50_000, width: 700, height: 500 } }));
    await openLive(app);
    await expect
      .poll(() => liveWindow(app, 'bounds'))
      .toEqual(onPixels(middleOf(works[0] as Bounds, 700, 500), scale));
  } finally {
    await app.close();
  }
});

test('a recording started by a click opens the live window on the screen of the click, not the one the pointer is on later', async () => {
  const { app } = await launch({ liveOnStart: true });
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    // Two screens where the Mac has them: the click on the last one, the pointer on the first one from right after
    // it. With one screen it is the same screen twice, and the size is still checked.
    const works = await screensOf(app);
    const clicked = works.at(-1) as Bounds;
    const after = works[0] as Bounds;
    const scales = await scalesOf(app);
    const first = onPixels(liveDefault(clicked), scales.at(-1) ?? 1);

    const popover = await openPopover(app);
    await pointAt(app, clicked, after);
    await popover.getByRole('button', { name: /Start recording now/ }).click();
    await expect.poll(stateOf(app)).toBe('recording');
    await expect.poll(() => liveWindow(app, 'bounds')).toEqual(first);

    // Made smaller there and closed; the next recording is started by a click on the other screen: the size it
    // was left at, in the middle of that screen.
    const left = { ...first, width: 700, height: 500 };
    expect(await liveWindow(app, 'resize', left)).toEqual(left);
    await liveWindow(app, 'close');
    await expect.poll(() => liveWindow(app, 'bounds')).toBeUndefined();
    expect(await stopAsTask(app)).toBe(true);
    await expect.poll(stateOf(app), { timeout: 15_000 }).toBe('idle');

    const again = await openPopover(app);
    await pointAt(app, after, clicked);
    await again.getByRole('button', { name: /Start recording now/ }).click();
    await expect.poll(stateOf(app)).toBe('recording');
    await expect
      .poll(() => liveWindow(app, 'bounds'))
      .toEqual(works.length > 1 ? onPixels(middleOf(after, 700, 500), scales[0] ?? 1) : left);
  } finally {
    await app.close();
  }
});

/**
 * Phrases through the fake recognizer: the tones go on, and every pause cuts a phrase on each side that hears
 * them. `cycles` pauses, each after a little more was recorded than the one before, and each resume right after
 * its pause.
 */
async function cutPhrases(app: ElectronApplication, cycles: number): Promise<void> {
  const recorded = recordedOf(app);
  for (let i = 0; i < cycles; i++) {
    const from = await recorded();
    await expect.poll(recorded, { timeout: 10_000 }).toBeGreaterThan(from + 700);
    const twice = await pauseThenResume(app);
    expect(twice).toEqual({ paused: true, resumed: { ok: true } });
  }
}

/** The transcript pane as the window lays it out: where it is scrolled, and whether its last line is in view. */
const paneOf = (live: Page) =>
  live.evaluate(() => {
    const pane = document.querySelector('.transcript .scroll') as HTMLElement;
    const lines = pane.querySelectorAll('li');
    const last = lines[lines.length - 1]?.getBoundingClientRect();
    const box = pane.getBoundingClientRect();
    return {
      top: pane.scrollTop,
      overflow: pane.scrollHeight - pane.clientHeight,
      lines: lines.length,
      length: lines[lines.length - 1]?.textContent?.length ?? 0,
      // The end of the last line: a paragraph taller than the pane is in view when its newest words are.
      lastInView: last !== undefined && last.bottom <= box.bottom + 1 && last.bottom > box.top,
    };
  });

test('the transcript follows the newest line, stays where the owner scrolled to read, and Newest follows again', async () => {
  const { app } = await launch();
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    const live = await openLive(app);
    // The page asks what to show right after it loads: an action before that may come first.
    await expect(live.getByRole('status')).toHaveText(/^Recording/);
    // Small, so that the lines are taller than the pane on any screen.
    const opened = await liveWindow<Bounds>(app, 'bounds');
    await liveWindow(app, 'resize', { ...opened, width: 700, height: 500 });
    const newest = live.getByRole('button', { name: 'Newest' });

    // 10 pauses, each cutting a phrase on both sides (about 1 s each): more lines than the pane shows, and the
    // last one is in view. 10 pauses gave 38 to 40 lines in 23 runs on 2026-11-28.
    await cutPhrases(app, 10);
    await expect.poll(async () => (await paneOf(live)).overflow, { timeout: 15_000 }).toBeGreaterThan(200);
    const produced = (await paneOf(live)).lines;
    expect(produced).toBeGreaterThanOrEqual(30);
    await expect.poll(async () => (await paneOf(live)).lastInView).toBe(true);
    await expect(newest).toHaveCount(0);

    // A smaller window while it follows: still at the end.
    await liveWindow(app, 'resize', { ...opened, width: 700, height: 420 });
    await expect.poll(async () => (await paneOf(live)).lastInView).toBe(true);
    await expect(newest).toHaveCount(0);

    // The owner scrolls up to read: the button shows, and as more phrases come the place is kept.
    await live.locator('.transcript .scroll').hover();
    await live.mouse.wheel(0, -400);
    await expect(newest).toBeVisible();
    // A wheel scroll may still be settling: the place is taken once two reads in a row agree.
    let settled = -1;
    await expect
      .poll(async () => {
        const top = (await paneOf(live)).top;
        const same = top === settled;
        settled = top;
        return same;
      })
      .toBe(true);
    const read = await paneOf(live);
    expect(read.lastInView).toBe(false);
    await cutPhrases(app, 3);
    await expect
      .poll(async () => (await paneOf(live)).lines, { timeout: 15_000 })
      .toBeGreaterThan(read.lines);
    const after = await paneOf(live);
    expect(Math.abs(after.top - read.top)).toBeLessThanOrEqual(1);
    expect(after.lastInView).toBe(false);
    await expect(newest).toBeVisible();

    // Newest: the last line is in view, the button is gone, and the pane follows again.
    await newest.click();
    await expect.poll(async () => (await paneOf(live)).lastInView).toBe(true);
    await expect(newest).toHaveCount(0);
    const lines = after.lines;
    await cutPhrases(app, 2);
    await expect.poll(async () => (await paneOf(live)).lines, { timeout: 15_000 }).toBeGreaterThan(lines);
    await expect.poll(async () => (await paneOf(live)).lastInView).toBe(true);
  } finally {
    await app.close();
  }
});

test('a voice heard for five seconds is Speaker 1 in the window while it records, and in the file', async () => {
  const { app, meetings, dir } = await launch();
  const recorded = recordedOf(app);
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    // A video's sound: the system audio alone, which the test build hears as one voice.
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.toggleVideo())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    const live = await openLive(app);
    const lines = () => live.locator('.transcript li').allTextContents();
    // Phrase after phrase, until the voice has its five seconds: its lines are then Speaker 1, the first too,
    // which was Others while the voice had less (how long that takes on a loaded machine is not counted on here).
    await expect.poll(recorded, { timeout: 20_000 }).toBeGreaterThan(9000);
    await cutPhrases(app, 1);
    await expect
      .poll(async () => (await lines())[0] ?? '', { timeout: 15_000 })
      .toMatch(/^\S+ Speaker 1 good morning/);

    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.toggleVideo())).toEqual({
      ok: true,
    });
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length), {
        timeout: 15_000,
      })
      .toBe(0);
    await expect
      .poll(() => readFileSync(meetingFile(meetings), 'utf8'), { timeout: 8000 })
      .toMatch(/^languages: \[.+\]$/m);
    const file = readFileSync(meetingFile(meetings), 'utf8');
    const written = readOwnedSection(file, 'Transcript').split('\n');
    expect(written[0]).toMatch(/^\[\d{2}:\d{2}:\d{2}\] Speaker 1: good morning/);
    // A last scrap of sound at the stop, too short for a voice of its own, may be a line of Others after it.
    for (const line of written)
      expect(line).toMatch(/^\[\d{2}:\d{2}:\d{2}\] (Speaker 1|Others): good morning/);
    expect(file).toMatch(/^speakers: \[Speaker 1(, Others)?\]$/m);
    // The window shows what the file keeps.
    await expect
      .poll(lines, { timeout: 5000 })
      .toEqual(written.map((l) => l.replace(/^\[(\S+)\] (.*?): /, '$1 $2 ')));

    // Beside the journal: when the voice spoke, a turn a line. Nothing of what it sounded like, and no word.
    const [session = ''] = readdirSync(join(dir, 'sessions'));
    const kept = readFileSync(join(dir, 'sessions', session, 'live-voices.jsonl'), 'utf8');
    const turns = kept.split('\n').filter(Boolean);
    expect(turns.length).toBeGreaterThan(1);
    for (const turn of turns) expect(turn).toMatch(/^\{"start":[\d.]+,"end":[\d.]+,"voice":1\}$/);
    // The journal has the phrases and the time of each word, and no print either.
    expect(readFileSync(join(dir, 'sessions', session, 'transcript.jsonl'), 'utf8')).not.toMatch(/print/);
  } finally {
    await app.close();
  }
});

test('a voice takes the name of who the call window showed as speaking: in the window while it records, in the file, and kept with the session', async () => {
  const { app, meetings, dir } = await launch();
  const recorded = recordedOf(app);
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    // A video's sound: the system audio alone, which the test build hears as one voice.
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.toggleVideo())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    const live = await openLive(app);
    const lines = () => live.locator('.transcript li').allTextContents();
    await expect.poll(recorded, { timeout: 20_000 }).toBeGreaterThan(9000);
    await cutPhrases(app, 1);
    await expect
      .poll(async () => (await lines())[0] ?? '', { timeout: 15_000 })
      .toMatch(/^\S+ Speaker 1 good morning/);

    // The helper is not there in the test build: the test says what the window of a call showed, as its lines
    // would. The People panel is open, three people in it, and Ana Souza is the one marked as speaking.
    const rows = ['Ana Souza', 'Bia Lima', 'Eva Dias'].map((name, i) => ({
      id: `${i + 1}`.repeat(8),
      name,
      form: i === 0 ? 'a1b2c3d4' : 'e5f6a7b8',
    }));
    for (let look = 0; look < 7; look++) {
      await app.evaluate(
        (_electron, people) => (globalThis as Hook).anotacaiRecording?.test.window({ people }),
        rows,
      );
      await new Promise((r) => setTimeout(r, 300));
    }
    // With the next phrase the lines are made again: the voice is her, the first line too.
    await cutPhrases(app, 1);
    await expect
      .poll(async () => (await lines())[0] ?? '', { timeout: 15_000 })
      .toMatch(/^\S+ Ana Souza good morning/);

    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.toggleVideo())).toEqual({
      ok: true,
    });
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length), {
        timeout: 15_000,
      })
      .toBe(0);
    await expect
      .poll(() => readFileSync(meetingFile(meetings), 'utf8'), { timeout: 8000 })
      .toMatch(/^languages: \[.+\]$/m);
    const file = readFileSync(meetingFile(meetings), 'utf8');
    const written = readOwnedSection(file, 'Transcript').split('\n');
    expect(written[0]).toMatch(/^\[\d{2}:\d{2}:\d{2}\] Ana Souza: good morning/);
    // A last scrap of sound at the stop, too short for a voice of its own, may be a line of Others after it.
    for (const line of written)
      expect(line).toMatch(/^\[\d{2}:\d{2}:\d{2}\] (Ana Souza|Others): good morning/);
    expect(file).toMatch(/^speakers: \[Ana Souza(, Others)?\]$/m);
    expect(file).not.toMatch(/Speaker 1/);

    // Beside the journal: each look, a line of a time, the names and the codes of the rows. Nothing else.
    const [session = ''] = readdirSync(join(dir, 'sessions'));
    const kept = readFileSync(join(dir, 'sessions', session, 'call-window.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    expect(kept).toHaveLength(7);
    for (const look of kept) {
      expect(Object.keys(look).sort()).toEqual(['at', 'people']);
      expect(look.people).toEqual(rows);
      expect(look.at).toBeGreaterThan(9);
    }
  } finally {
    await app.close();
  }
});

test('with names from the call window turned off, nothing the window showed is kept or used', async () => {
  const { app, meetings, dir } = await launch({ callWindowNames: false });
  const recorded = recordedOf(app);
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.toggleVideo())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    const live = await openLive(app);
    const lines = () => live.locator('.transcript li').allTextContents();
    await expect.poll(recorded, { timeout: 20_000 }).toBeGreaterThan(9000);
    await cutPhrases(app, 1);
    await expect
      .poll(async () => (await lines())[0] ?? '', { timeout: 15_000 })
      .toMatch(/^\S+ Speaker 1 good morning/);
    // The same looks as in the test above, as a helper that is still running would say them.
    const rows = ['Ana Souza', 'Bia Lima', 'Eva Dias'].map((name, i) => ({
      id: `${i + 1}`.repeat(8),
      name,
      form: i === 0 ? 'a1b2c3d4' : 'e5f6a7b8',
    }));
    for (let look = 0; look < 7; look++) {
      await app.evaluate(
        (_electron, people) => (globalThis as Hook).anotacaiRecording?.test.window({ people }),
        rows,
      );
      await new Promise((r) => setTimeout(r, 300));
    }
    await cutPhrases(app, 1);
    await expect.poll(async () => (await lines()).length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.toggleVideo())).toEqual({
      ok: true,
    });
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length), {
        timeout: 15_000,
      })
      .toBe(0);
    await expect
      .poll(() => readFileSync(meetingFile(meetings), 'utf8'), { timeout: 8000 })
      .toMatch(/^languages: \[.+\]$/m);
    const file = readFileSync(meetingFile(meetings), 'utf8');
    expect(readOwnedSection(file, 'Transcript').split('\n')[0]).toMatch(
      /^\[\d{2}:\d{2}:\d{2}\] Speaker 1: good morning/,
    );
    expect(file).not.toMatch(/Ana Souza/);
    const [session = ''] = readdirSync(join(dir, 'sessions'));
    expect(existsSync(join(dir, 'sessions', session, 'call-window.jsonl'))).toBe(false);
  } finally {
    await app.close();
  }
});

test("the transcript stays at its end while the last speaker's paragraph grows", async () => {
  const { app } = await launch();
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    // A video's sound: the system audio alone, so every phrase is Others and they join into one paragraph.
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.toggleVideo())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    const live = await openLive(app);
    await expect(live.getByRole('status')).toHaveText(/^Recording/);
    const opened = await liveWindow<Bounds>(app, 'bounds');
    await liveWindow(app, 'resize', { ...opened, width: LIVE_MIN.width, height: LIVE_MIN.height });

    // Phrase after phrase until the one paragraph is taller than the pane; after each, its end is in view.
    let length = 0;
    for (let i = 0; i < 40 && (await paneOf(live)).overflow < 100; i++) {
      await cutPhrases(app, 1);
      // The pane moves in the frame after the text grew: the three are polled together.
      const before = length;
      await expect
        .poll(
          async () => {
            const pane = await paneOf(live);
            return pane.length > before && pane.lastInView && pane.lines === 1;
          },
          { timeout: 15_000 },
        )
        .toBe(true);
      length = (await paneOf(live)).length;
    }
    const grown = await paneOf(live);
    expect(grown.overflow).toBeGreaterThanOrEqual(100);
    expect(grown).toMatchObject({ lines: 1, lastInView: true });
    await expect(live.getByRole('button', { name: 'Newest' })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('each line started in the notes gets the time since the recording started, and typing loses nothing', async () => {
  const { app, meetings } = await launch();
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    const began = Date.now();
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    const live = await openLive(app);
    await expect(live.getByRole('status')).toHaveText(/^Recording/);
    const notes = live.getByRole('textbox');
    // Each change of the box, as the page sees it: where the caret is and how long the text is.
    await notes.evaluate((box: HTMLTextAreaElement) => {
      const seen: [number, number][] = [];
      Object.assign(globalThis, { anotacaiCarets: seen });
      box.addEventListener('input', () => seen.push([box.selectionStart, box.value.length]));
    });
    const carets = () =>
      live.evaluate(() => (globalThis as unknown as { anotacaiCarets: [number, number][] }).anotacaiCarets);

    // Typed fast, as keys: two lines, each with its stamp, and every character in its place.
    const first = 'primeira linha, digitada rápido';
    const second = 'segunda: ação e decisão';
    await notes.click();
    await notes.pressSequentially(first, { delay: 0 });
    await notes.press('Enter');
    await notes.pressSequentially(second, { delay: 0 });
    const typed = await notes.inputValue();
    const lines = typed.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(STAMPED);
    expect(lines[1]).toMatch(STAMPED);
    expect(lines.map((l) => l.replace(STAMPED, ''))).toEqual([first, second]);
    // The caret was at the end after every change: it never jumped back into the text.
    const seen = await carets();
    expect(seen.length).toBeGreaterThanOrEqual(first.length + second.length);
    expect(seen.filter(([caret, length]) => caret !== length)).toEqual([]);

    // A third line and Undo: the stamp goes with its character, and the box is as it was before them.
    await notes.press('Enter');
    await notes.pressSequentially('x', { delay: 0 });
    expect((await notes.inputValue()).split('\n')[2]).toMatch(/^\[\d{2}:\d{2}:\d{2}\] x$/);
    await notes.press('ControlOrMeta+z');
    await expect.poll(() => notes.inputValue()).toBe(`${typed}\n`);
    await notes.press('Backspace');
    await expect(notes).toHaveValue(typed);

    // An accented first letter of two keys (a dead key, then the letter), as the system composes it: one stamp
    // once the composition is over, none in the middle of it, and the letter as composed.
    const cdp = await live.context().newCDPSession(live);
    await notes.press('Enter');
    await cdp.send('Input.imeSetComposition', { text: '´', selectionStart: 1, selectionEnd: 1 });
    await expect(notes).toHaveValue(`${typed}\n´`);
    await cdp.send('Input.insertText', { text: 'á' });
    await expect(notes).toHaveValue(/\n\[\d{2}:\d{2}:\d{2}\] á$/);
    await notes.pressSequentially('gua', { delay: 0 });
    await expect(notes).toHaveValue(/\n\[\d{2}:\d{2}:\d{2}\] água$/);
    const all = await notes.inputValue();
    expect(all.split('\n')).toHaveLength(3);
    expect(all.startsWith(`${typed}\n`)).toBe(true);
    expect(all.split('\n')[2]).toMatch(/^\[\d{2}:\d{2}:\d{2}\] água$/);
    expect(await notes.evaluate((box: HTMLTextAreaElement) => box.selectionStart === box.value.length)).toBe(
      true,
    );

    // In the file the notes are plain text, stamps and all.
    await expect.poll(() => notesIn(meetings), { timeout: 8000 }).toBe(all);
    expect(await stopAsTask(app)).toBe(true);
    await expect.poll(stateOf(app), { timeout: 15_000 }).toBe('idle');
    const ended = Date.now();
    const kept = notesIn(meetings) ?? '';
    expect(kept).toBe(all);
    // Both times are inside the recording's span, the second not before the first.
    const span = Math.ceil((ended - began) / 1000);
    const times = kept.split('\n').map(secondsOf);
    expect(times[0]).toBeGreaterThanOrEqual(0);
    expect(times[1]).toBeGreaterThanOrEqual(times[0] as number);
    expect(times[2]).toBeGreaterThanOrEqual(times[1] as number);
    expect(times[2]).toBeLessThanOrEqual(span);
  } finally {
    await app.close();
  }
});

/** A paste into the notes as the browser fires it for an image on the clipboard: no text, a file. */
const pasteImageInto = (live: Page) =>
  live.getByRole('textbox').evaluate((box: HTMLTextAreaElement) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([0])], 'image.png', { type: 'image/png' }));
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
/** What the clipboard of the test build holds: never the owner's clipboard. */
const holdOnClipboard = (app: ElectronApplication, held: { text?: string; png?: Buffer; delayMs?: number }) =>
  app.evaluate((_, h) => Object.assign(globalThis, { anotacaiClipboard: h }), {
    ...(held.text !== undefined && { text: held.text }),
    ...(held.png !== undefined && { png: held.png.toString('base64') }),
    ...(held.delayMs !== undefined && { delayMs: held.delayMs }),
  });
const IMAGE_LINE =
  /^\[(\d{2}):(\d{2}):(\d{2})\] !\[screenshot\]\(images\/([A-Za-z0-9_-]+)\/(\d{6}-\d+\.png)\)$/;

test('an image pasted into the notes is saved beside the meeting file, its line points at it, and the strip shows it after a reopen', async () => {
  const { app, meetings } = await launch();
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    let live = await openLive(app);
    await expect(live.getByRole('status')).toHaveText(/^Recording/);
    const notes = live.getByRole('textbox');
    await notes.click();
    await notes.pressSequentially('before the image', { delay: 0 });

    // An image made here, as a screenshot is put on the clipboard: on a line of its own after the line typed.
    const made = png(40, 30);
    await holdOnClipboard(app, { png: made });
    await pasteImageInto(live);
    await expect(notes).toHaveValue(/\n\[\d{2}:\d{2}:\d{2}\] !\[screenshot\]\(images\/.+\.png\)\n$/);
    const value = await notes.inputValue();
    const [typed = '', line = '', rest] = value.split('\n');
    expect(typed).toMatch(/^\[\d{2}:\d{2}:\d{2}\] before the image$/);
    expect(rest).toBe('');
    // The caret is on the empty line after it, as after typing.
    expect(await notes.evaluate((box: HTMLTextAreaElement) => box.selectionStart === box.value.length)).toBe(
      true,
    );
    const [, hh = '', mm = '', ss = '', id = '', name = ''] = IMAGE_LINE.exec(line) ?? [];
    expect(name).toBe(`${hh}${mm}${ss}-1.png`);
    // The file is there, a PNG of the image's size, in the folder named by the meeting's id.
    const file = join(meetings, 'images', id, name);
    expect(existsSync(file)).toBe(true);
    const saved = readFileSync(file);
    expect([...saved.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(pngSize(saved)).toEqual({ width: 40, height: 30 });
    expect(readFileSync(meetingFile(meetings), 'utf8')).toMatch(new RegExp(`^id: "?${id}"?$`, 'm'));
    // The notes line in the file points at it (My notes keeps no empty line at its end).
    await expect.poll(() => notesIn(meetings), { timeout: 8000 }).toBe(value.replace(/\n$/, ''));
    // The strip shows it, drawn from the blob: the page made.
    const shown = live.locator('.images img');
    await expect(shown).toHaveCount(1);
    expect(await shown.getAttribute('src')).toMatch(/^blob:/);
    await expect.poll(() => shown.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    await expect(live.locator('.images .time')).toHaveText([`${hh}:${mm}:${ss}`]);

    // Text on the clipboard as well (a copy from a spreadsheet): no image is taken, and the window says so.
    await holdOnClipboard(app, { text: 'a1\tb1', png: made });
    await pasteImageInto(live);
    await expect(live.locator('.image-refused')).toHaveText(
      'The image was not added: the clipboard holds text too, so no image was taken. Nothing was put into your notes.',
    );
    expect(await notes.inputValue()).toBe(value);
    // The notice goes once the owner types.
    await notes.pressSequentially('x', { delay: 0 });
    await expect(live.locator('.image-refused')).toHaveCount(0);

    // Paused, the notes still take images; the pause takes first.
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.pause())).toBe(true);
    await expect.poll(stateOf(app)).toBe('paused');
    await holdOnClipboard(app, { png: png(20, 10) });
    await pasteImageInto(live);
    await expect(live.locator('.images img')).toHaveCount(2);
    await expect(live.locator('.image-refused')).toHaveCount(0);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.resume())).toEqual({
      ok: true,
    });
    const both = (await notes.inputValue()).replace(/\n$/, '');
    expect(readdirSync(join(meetings, 'images', id)).toSorted()).toEqual(
      both
        .split('\n')
        .flatMap((l) => IMAGE_LINE.exec(l)?.[5] ?? [])
        .toSorted(),
    );
    await expect.poll(() => notesIn(meetings), { timeout: 8000 }).toBe(both);

    // Closed and opened again: the strip shows them again, once the page has its notes.
    await live.close();
    live = await openLive(app);
    await expect
      .poll(async () => (await live.getByRole('textbox').inputValue()).replace(/\n$/, ''))
      .toBe(both);
    await expect(live.locator('.images img')).toHaveCount(2);
    await expect
      .poll(() =>
        live
          .locator('.images img')
          .evaluateAll((all) => all.map((i) => (i as HTMLImageElement).naturalWidth > 0)),
      )
      .toEqual([true, true]);

    // Over: the notes take nothing more, and the strip is still there.
    expect(await stopAsTask(app)).toBe(true);
    await expect.poll(stateOf(app), { timeout: 15_000 }).toBe('idle');
    await expect(live.getByRole('textbox')).toHaveJSProperty('readOnly', true);
    await expect(live.locator('.images img')).toHaveCount(2);
    expect(readMyNotes(readFileSync(meetingFile(meetings), 'utf8'))).toBe(both);
  } finally {
    await app.close();
  }
});

test('typing on while an image is saved: the line goes at the place of the paste, the caret stays, and a paste with the focus elsewhere can be undone', async () => {
  const { app } = await launch({ noteStamps: false });
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    const live = await openLive(app);
    await expect(live.getByRole('status')).toHaveText(/^Recording/);
    const notes = live.getByRole('textbox');
    await notes.click();
    await notes.pressSequentially('first', { delay: 0 });
    await notes.press('Enter');

    // The answer comes 1.5 s late; meanwhile the owner types on the empty line where they pasted.
    await holdOnClipboard(app, { png: png(30, 20), delayMs: 1500 });
    await pasteImageInto(live);
    await notes.pressSequentially('typed meanwhile', { delay: 0 });
    await expect(notes).toHaveValue(/!\[screenshot\]/, { timeout: 8000 });
    const value = await notes.inputValue();
    const lines = value.split('\n');
    expect(lines[0]).toBe('first');
    expect(lines[1]).toBe('typed meanwhile');
    expect(lines[2]).toMatch(IMAGE_LINE);
    expect(lines).toHaveLength(3);
    // The caret is still at the end of what they were typing, and typing goes on there.
    expect(await notes.evaluate((box: HTMLTextAreaElement) => box.selectionStart)).toBe(
      'first\ntyped meanwhile'.length,
    );
    await notes.pressSequentially(' and on', { delay: 0 });
    expect((await notes.inputValue()).split('\n')[1]).toBe('typed meanwhile and on');

    // The focus on the transcript pane: the line still goes in through the browser's insert, so Cmd+Z takes it.
    const before = await notes.inputValue();
    await live.locator('.transcript .scroll').focus();
    expect(await live.evaluate(() => document.activeElement?.className)).toBe('scroll');
    await holdOnClipboard(app, { png: png(10, 10) });
    await pasteImageInto(live);
    await expect
      .poll(async () => (await notes.inputValue()).split('\n').filter((l) => IMAGE_LINE.test(l)))
      .toHaveLength(2);
    expect(await live.evaluate(() => document.activeElement?.tagName)).toBe('TEXTAREA');
    await notes.press('ControlOrMeta+z');
    await expect(notes).toHaveValue(before);
  } finally {
    await app.close();
  }
});

/**
 * Waits until the lines' text has stood still across a gap longer than the lines' refresh (LINES_MS, 200 ms): a
 * phrase that comes late after a pause rewrites a line's text and would collapse a selection made before it.
 */
async function linesSettled(live: Page): Promise<void> {
  let last = '';
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await live.locator('.transcript .said').allTextContents());
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [500], timeout: 15_000 },
    )
    .toBe(true);
}

/** Selects `word` in the first line of the transcript pane that has it, as a double click on it would. */
const selectWord = (live: Page, word: string) =>
  live.evaluate((w) => {
    const said = [...document.querySelectorAll('.transcript .said')].find((s) => s.textContent?.includes(w));
    const text = said?.firstChild;
    if (!text?.textContent) return false;
    const at = text.textContent.indexOf(w);
    const range = document.createRange();
    range.setStart(text, at);
    range.setEnd(text, at + w.length);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return true;
  }, word);

test('a wrong word selected in the transcript is corrected from the window: every line, the file and the Settings page show the term', async () => {
  const { app, meetings } = await launch();
  const recorded = recordedOf(app);
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    const live = await openLive(app);
    await expect(live.getByRole('status')).toHaveText(/^Recording/);

    // Phrases of both sides (the fake recognizer hears "meeting" on the Others side), cut by a pause that is
    // left on: the lines stand still while a word is selected, and a paused recording can still be corrected.
    await expect.poll(recorded, { timeout: 10_000 }).toBeGreaterThan(1500);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.pause())).toBe(true);
    let last = -1;
    await expect
      .poll(async () => {
        const at = await recorded();
        const still = at === last;
        last = at;
        return still;
      })
      .toBe(true);
    const said = live.locator('.transcript .said');
    await expect
      .poll(async () => (await said.allTextContents()).filter((t) => t.includes('meeting')).length, {
        timeout: 15_000,
      })
      .toBeGreaterThan(0);

    // Selected, and the control shows; Escape closes the panel and saves nothing.
    const correct = live.getByRole('button', { name: 'Correct this word' });
    const panel = live.getByRole('form', { name: 'Correct this word' });
    // Select, press and see the panel as one step, tried again: a late phrase between the selection and the press
    // collapses the selection, and then it is selected again.
    const openPanel = () =>
      expect(async () => {
        await linesSettled(live);
        expect(await selectWord(live, 'meeting')).toBe(true);
        await correct.click({ timeout: 2000 });
        await expect(panel.locator('.heard')).toHaveText('Heard as meeting', { timeout: 2000 });
      }).toPass({ timeout: 30_000 });
    await openPanel();
    await expect(panel.getByLabel('Write it as')).toBeFocused();
    await live.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect
      .poll(async () => (await said.allTextContents()).some((t) => t.includes('meeting')))
      .toBe(true);

    // Again, with the term typed and saved: every line of the meeting is written with it at once.
    await openPanel();
    await panel.getByLabel('Write it as').fill('Kickoff');
    await panel.getByRole('button', { name: 'Save' }).click();
    await expect(panel).toHaveCount(0);
    await expect
      .poll(async () => {
        const texts = await said.allTextContents();
        return {
          meeting: texts.some((t) => t.includes('meeting')),
          kickoff: texts.some((t) => t.includes('Kickoff')),
        };
      })
      .toEqual({ meeting: false, kickoff: true });
    // The file at its next render, while it is still paused.
    const transcript = () => {
      const path = meetingFile(meetings);
      return path === '' ? '' : readOwnedSection(readFileSync(path, 'utf8'), 'Transcript');
    };
    await expect
      .poll(
        () => ({ meeting: transcript().includes('meeting'), kickoff: transcript().includes('Kickoff') }),
        {
          timeout: 15_000,
        },
      )
      .toEqual({ meeting: false, kickoff: true });

    // The Settings page lists it, where it can be removed.
    const popover = await openPopover(app);
    await popover.getByRole('button', { name: 'Settings' }).click();
    const settings = await pageOf(app, 'settings');
    await settings.getByRole('button', { name: 'Vocabulary' }).click();
    await expect(settings.locator('ul.vocabulary li')).toHaveText([/^Kickoff heard as meeting/]);

    // Resumed and stopped: the end of the file has the term too, and the window no longer offers a correction.
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.resume())).toEqual({
      ok: true,
    });
    expect(await stopAsTask(app)).toBe(true);
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length), {
        timeout: 15_000,
      })
      .toBe(0);
    await expect(live.getByRole('status')).toHaveText(/^The recording is over/);
    expect(transcript()).toContain('Kickoff');
    expect(transcript()).not.toContain('meeting');
    await linesSettled(live);
    expect(await selectWord(live, 'Kickoff')).toBe(true);
    await expect(live.getByRole('textbox')).toHaveJSProperty('readOnly', true);
    await expect(correct).toHaveCount(0);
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

test('a recording that is over is deleted from the bar of the live window: Cancel changes nothing, Delete sends the file and its pictures to the Trash and nothing said is kept', async () => {
  test.skip(!deleteAllowedOn(process.platform), 'Delete this recording is not offered on this system yet');
  const { app, meetings, dir } = await launch();
  const trash = join(dir, 'trash');
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    const id = await app.evaluate(
      () =>
        (
          globalThis as { anotacaiRecording?: { service: { status(): { sessionId?: string } } } }
        ).anotacaiRecording?.service.status().sessionId,
    );
    expect(id).toMatch(/^\d{8}-\d{6}-[0-9a-f]{6}$/);
    const session = join(dir, 'sessions', id ?? '');
    const live = await openLive(app);
    await expect(live.getByRole('status')).toHaveText(/^Recording/);
    // Never offered while it records.
    await expect(live.getByRole('button', { name: 'Delete this recording' })).toHaveCount(0);
    const notes = live.getByRole('textbox');
    await notes.click();
    await notes.pressSequentially('a note', { delay: 0 });
    await holdOnClipboard(app, { png: png(40, 30) });
    await pasteImageInto(live);
    await expect(live.locator('.images img')).toHaveCount(1);
    await expect.poll(recordedOf(app), { timeout: 10_000 }).toBeGreaterThan(2500);
    expect(await stopAsTask(app)).toBe(true);
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.openSessions().length), {
        timeout: 15_000,
      })
      .toBe(0);
    await expect(live.getByRole('status')).toHaveText(/^The recording is over/);
    const file = meetingFile(meetings);
    expect(readOwnedSection(readFileSync(file, 'utf8'), 'Transcript')).not.toBe('');
    expect(listed(session)).toContain('transcript.jsonl');

    // Listed in the menu bar window first, so that its going later says something.
    const listing = await openPopover(app);
    await expect(listing.locator('.recent li')).toHaveCount(1);
    await expect(listing.getByRole('button', { name: /^Delete the recording / })).toHaveCount(1);

    // Cancel: nothing changes.
    await answerDelete(app, 'cancel');
    await live.getByRole('button', { name: 'Delete this recording' }).click();
    await expect.poll(confirmations(app)).toBe(1);
    const before = readFileSync(file, 'utf8');
    expect(meetingFile(meetings)).toBe(file);
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(listed(join(meetings, 'images', id ?? ''))).toHaveLength(1);
    expect(listed(session)).toContain('me.pcm');
    expect(listed(trash)).toEqual([]);

    // Delete: the file and the folder of its pictures go to the Trash, and the session keeps nothing said.
    await answerDelete(app, 'delete');
    await live.getByRole('button', { name: 'Delete this recording' }).click();
    await expect.poll(() => meetingFile(meetings), { timeout: 10_000 }).toBe('');
    await expect.poll(() => listed(trash)).toHaveLength(2);
    const [moved = '', pictures = ''] = listed(trash);
    expect(readFileSync(join(trash, moved), 'utf8')).toMatch(new RegExp(`^id: "?${id}"?$`, 'm'));
    expect(pictures).toBe(`2-${id}`);
    expect(listed(join(trash, pictures))).toHaveLength(1);
    expect(existsSync(join(meetings, 'images', id ?? ''))).toBe(false);
    await expect.poll(() => listed(session)).toEqual(['deleted']);
    await expect(live.getByRole('status')).toHaveText(
      /^The recording was deleted: its audio, .* removed for good\. Its meeting file, with your notes and the transcript, is in the Trash/,
    );
    // The panes stay in the page, hidden, for the next recording in this window.
    await expect(live.getByRole('textbox')).toBeHidden();
    await expect(live.getByRole('button', { name: 'Delete this recording' })).toHaveCount(0);
    // Gone from the menu bar window's list, and nothing is made again.
    const popover = await openPopover(app);
    await expect(popover.locator('.recent')).toHaveCount(0);
    expect(readdirSync(meetings).filter((n) => n.endsWith('.md'))).toEqual([]);

    // The next recording in the same window: its panes are back, and the note times and the paste still work.
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    await expect(live.getByRole('status')).toHaveText(/^Recording/);
    const next = live.getByRole('textbox');
    await expect(next).toBeVisible();
    await next.click();
    await next.pressSequentially('the next one', { delay: 0 });
    await expect(next).toHaveValue(/^\[\d{2}:\d{2}:\d{2}\] the next one$/);
    await holdOnClipboard(app, { png: png(20, 10) });
    await pasteImageInto(live);
    await expect(live.locator('.images img')).toHaveCount(1);
  } finally {
    await app.close();
  }
});

/** What of the page lies outside the window, and whether the page itself scrolls: the layout at a size. */
const layoutOf = (live: Page) =>
  live.evaluate(() => {
    const outside: string[] = [];
    for (const el of document.querySelectorAll('.live *')) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      // The lines scroll inside their pane: only the pane has to be in the window.
      if (el.closest('.scroll') && !el.classList.contains('scroll')) continue;
      if (r.right > window.innerWidth + 0.5 || r.bottom > window.innerHeight + 0.5 || r.left < -0.5)
        outside.push(`${el.tagName.toLowerCase()}.${el.className}`);
    }
    const height = (selector: string) =>
      Math.round(document.querySelector(selector)?.getBoundingClientRect().height ?? 0);
    const root = document.documentElement;
    return {
      inner: [window.innerWidth, window.innerHeight],
      outside,
      scrolls: root.scrollWidth > window.innerWidth || root.scrollHeight > window.innerHeight,
      lines: height('.transcript .scroll'),
      notes: height('.notes textarea'),
    };
  });

test('the bar of the live window pauses, resumes and stops the recording, copies the notice and starts the next one', async () => {
  const { app } = await launch();
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    const live = await openLive(app);
    const status = live.getByRole('status');
    // By what it presses: the name of a button may end with its hotkey.
    const button = (action: string) => live.locator(`.top .controls [data-control="${action}"]`);
    await expect(status).toHaveText(/^Recording/);
    await expect(live.locator('.top')).toHaveClass(/recording/);
    await expect(button('pause')).toHaveText(/^Pause/);
    await expect(button('stop')).toHaveText('Stop');
    await expect(button('start')).toHaveCount(0);
    // Since when, and the hotkey of Pause on its button (Control+Alt+P unless the owner changed it).
    await expect(live.locator('.top .controls .since')).toHaveText(/^since \d\d:\d\d$/);
    await expect(button('pause').locator('kbd')).toHaveText(/\S/);

    // Pause: the recording is paused, the bar says so and is no longer red, and the button is Resume.
    await button('pause').click();
    await expect.poll(stateOf(app)).toBe('paused');
    await expect(status).toHaveText(/^Paused/);
    await expect(live.locator('.top')).not.toHaveClass(/recording/);
    await expect(button('pause')).toHaveCount(0);
    await expect(button('resume')).toHaveText(/^Resume/);
    // The notes are typed all the while.
    await expect(live.locator('.notes textarea')).toBeEditable();
    // A press of Resume right after one of Pause is not taken (a double click): the owner waits a moment.
    await live.waitForTimeout(600);
    await button('resume').click();
    await expect.poll(stateOf(app)).toBe('recording');
    await expect(status).toHaveText(/^Recording/);

    // A double click on Pause pauses once: the second press does not resume what the first one paused.
    await live.waitForTimeout(600); // past the time in which a second press is not taken
    await button('pause').dblclick();
    await expect.poll(stateOf(app)).toBe('paused');
    await live.waitForTimeout(800);
    expect(await stateOf(app)()).toBe('paused');
    await expect(status).toHaveText(/^Paused/);
    await live.waitForTimeout(600);
    await button('resume').click();
    await expect.poll(stateOf(app)).toBe('recording');
    // Pause right after a Resume is taken at once: a press of Pause is never the one held back.
    await button('pause').click();
    await expect.poll(stateOf(app)).toBe('paused');
    await live.waitForTimeout(600);
    await button('resume').click();
    await expect.poll(stateOf(app)).toBe('recording');
    await expect(status).toHaveText(/^Recording/);

    // The notice: the entry says Copied for a moment (the test build keeps what would be copied to itself).
    const notice = live.locator('.top .controls [data-announce]').first();
    await expect(notice).toHaveText(/^Copy notice/);
    await notice.click();
    await expect(notice).toHaveText('Copied');

    // Stop: it is finished and over, and the bar offers the next one.
    await button('stop').click();
    await expect(status).toHaveText(/over/, { timeout: 30_000 });
    await expect.poll(stateOf(app), { timeout: 30_000 }).toBe('idle');
    await expect(button('stop')).toHaveCount(0);
    await expect(live.locator('.top .controls [data-announce]')).toHaveCount(0);
    await button('start').click();
    await expect.poll(stateOf(app), { timeout: 15_000 }).toBe('recording');
    await expect(status).toHaveText(/^Recording/);
    await expect(button('pause')).toBeVisible();
    await expect(live.locator('.notes textarea')).toBeEditable();
  } finally {
    await app.close();
  }
});

test('at its least size and at narrow and short ones, in every state of the bar, the whole page is in the window', async () => {
  const { app } = await launch();
  const shots = process.env.ANOTACAI_SHOTS;
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect.poll(stateOf(app)).toBe('recording');
    const live = await openLive(app);
    const status = live.getByRole('status');
    await expect(status).toHaveText(/^Recording/);
    await expect(live.locator('.top .controls [data-control="stop"]')).toBeVisible();
    await cutPhrases(app, 4);
    await live.locator('.notes textarea').fill('one\ntwo\nthree\nfour\nfive\nsix\nseven\neight');
    const opened = await liveWindow<Bounds>(app, 'bounds');
    const sizes = [
      [LIVE_MIN.width, LIVE_MIN.height],
      [LIVE_MIN.width, 700],
      [900, LIVE_MIN.height],
      [700, 500],
    ] as const;
    const whole = async (state: string) => {
      for (const [width, height] of sizes) {
        await liveWindow(app, 'resize', { ...opened, width, height });
        // Once the page has the new size (the window has it before the page is laid out again): nothing outside,
        // the page does not scroll, and both panes keep room to be used. One sample for all of it.
        const inner = await liveWindow<number[]>(app, 'content');
        let seen: Awaited<ReturnType<typeof layoutOf>> | undefined;
        await expect
          .poll(async () => {
            seen = await layoutOf(live);
            return { state, width, height, inner: seen.inner, outside: seen.outside, scrolls: seen.scrolls };
          })
          .toEqual({ state, width, height, inner, outside: [], scrolls: false });
        expect(
          Math.min(seen?.lines ?? 0, seen?.notes ?? 0),
          `${state} ${width}x${height}`,
        ).toBeGreaterThanOrEqual(120);
        if (shots) await live.screenshot({ path: join(shots, `${state}-${width}x${height}.png`) });
      }
    };
    // While it records the bar is at its fullest: the notice in both languages, Pause and Stop.
    await expect(live.locator('.top .controls button')).toHaveCount(4);
    await whole('recording');
    await live.locator('.top .controls [data-control="pause"]').click();
    await expect(status).toHaveText(/^Paused/);
    await whole('paused');
    await live.locator('.top .controls [data-control="stop"]').click();
    await expect(status).toHaveText(/over/, { timeout: 30_000 });
    // Where Delete this recording is offered it is part of the page that has to fit; where it is not, it is absent.
    const del = live.getByRole('button', { name: 'Delete this recording' });
    if (deleteAllowedOn(process.platform)) await expect(del).toBeVisible();
    else await expect(del).toHaveCount(0);
    await expect(live.locator('.top .controls [data-control="start"]')).toBeVisible();
    await whole('over');
  } finally {
    await app.close();
  }
});

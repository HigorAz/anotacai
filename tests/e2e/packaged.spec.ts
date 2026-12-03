import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { UNPACKED } from './unpacked.ts';

// The test build, made by `npm run dist:e2e`.
// The packed build is what these tests are about: with the unpacked one there is nothing of it to look at.
test.skip(UNPACKED, 'the packed test build only');

const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const APP_CODE: Record<string, string> = {
  darwin: 'mac-arm64/Anotacai.app/Contents/Resources/app.asar',
  win32: 'win-unpacked/resources/app.asar',
};

type Hook = {
  anotacaiTray?: Electron.Tray;
  anotacaiText?: () => string;
  anotacaiMenu?: () => Electron.Menu | undefined;
  anotacaiLoginChecked?: () => boolean;
  anotacaiSettings?: {
    get(): { settings: { launchAtLogin: boolean }; problems: string[] };
    set(patch: unknown): { settings: { launchAtLogin: boolean }; problems: string[] };
  };
};

function meeting(start: Date) {
  return {
    id: 'e1',
    providerId: 'ics',
    calendarId: 'c',
    title: 'Standup',
    start: start.toISOString(),
    end: new Date(start.getTime() + 30 * 60_000).toISOString(),
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    attendees: [],
    attendeesKnown: true,
  };
}

async function launch(
  events: unknown[] = [],
  dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-')),
  more: Record<string, string> = {},
) {
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
  const file = join(dir, 'events.json');
  writeFileSync(file, JSON.stringify(events));
  const env = { ...process.env, ANOTACAI_E2E_DIR: dir, ANOTACAI_E2E_EVENTS: file, ...more };
  return { app: await _electron.launch({ executablePath, env: env as Record<string, string> }), dir };
}

test('packaged app launches and shows a tray icon', async () => {
  const { app } = await launch();
  try {
    const tray = () =>
      app.evaluate(({ app: a }) => {
        const t = (globalThis as Hook).anotacaiTray;
        return {
          packaged: a.isPackaged,
          alive: t ? !t.isDestroyed() : false,
          width: t?.getBounds().width ?? 0,
        };
      });
    await expect.poll(async () => (await tray()).alive).toBe(true);
    expect((await tray()).packaged).toBe(true);
    // Windows may park a new icon in the overflow area, where its width is not reported.
    if (process.platform === 'darwin') await expect.poll(async () => (await tray()).width).toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});

test('tray title updates', async () => {
  const event = meeting(new Date(Date.now() + 55_000));
  const { app } = await launch([event]);
  try {
    const shown = () =>
      app.evaluate(() => {
        const h = globalThis as Hook;
        const title = process.platform === 'darwin' ? h.anotacaiTray?.getTitle() : undefined;
        return { text: h.anotacaiText?.() ?? '', title };
      });
    await expect.poll(async () => (await shown()).text).toMatch(/^Standup in \d+s$/);
    const first = await shown();
    if (process.platform === 'darwin') expect(first.title).toBe(first.text);
    await expect.poll(async () => (await shown()).text).not.toBe(first.text);
    expect((await shown()).text).toMatch(/^Standup in \d+s$/);
  } finally {
    await app.close();
  }
});

test('a clock that is set shows within 5 seconds, on Windows within 65', async () => {
  test.setTimeout(150_000);
  // A whole minute, 45 minutes or so ahead: the text changes at a minute of the clock only.
  const start = new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 45 * 60_000);
  const { app } = await launch([meeting(start)]);
  try {
    const text = () => app.evaluate(() => (globalThis as Hook).anotacaiText?.() ?? '');
    await expect.poll(text).toMatch(/^Standup in 4\dm$/);
    const mac = process.platform === 'darwin';
    // On macOS not close to a tick that comes anyway.
    if (mac) await expect.poll(() => new Date().getSeconds(), { timeout: 70_000 }).toBeLessThan(30);
    await app.evaluate(() => {
      const Real = Date;
      const shift = 10 * 60_000;
      globalThis.Date = class extends Real {
        constructor(...args: []) {
          super(...((args.length > 0 ? args : [Real.now() + shift]) as []));
        }
      } as DateConstructor;
    });
    if (mac) {
      await app.evaluate(({ systemPreferences: s }) =>
        s.postLocalNotification('NSSystemClockDidChangeNotification', {}),
      );
    }
    await expect.poll(text, { timeout: mac ? 5000 : 65_000 }).toMatch(/^Standup in 3\dm$/);
  } finally {
    await app.close();
  }
});

test('a second start with the same data folder quits and leaves the first one running', async () => {
  const { app, dir } = await launch();
  try {
    let output = '';
    app.on('console', (message) => {
      output += message.text();
    });
    const trayAlive = () =>
      app.evaluate(() => {
        const t = (globalThis as Hook).anotacaiTray;
        return t !== undefined && !t.isDestroyed();
      });
    await expect.poll(trayAlive).toBe(true);
    const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
    const second = spawnSync(executablePath, [], {
      env: { ...process.env, ANOTACAI_E2E_DIR: dir } as Record<string, string>,
      timeout: 20_000,
    });
    expect(second.error).toBeUndefined();
    expect(second.status).toBe(0);
    expect(await trayAlive()).toBe(true);
    await expect.poll(() => output).toContain('a second start was ignored');
  } finally {
    await app.close();
  }
});

test('a start that fails says so and quits with code 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-'));
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  const run = (extra: Record<string, string>) => {
    const errors = join(dir, 'errors.txt');
    const env: Record<string, string | undefined> = { ...process.env, ANOTACAI_E2E_ERRORS: errors, ...extra };
    if (!extra.ANOTACAI_E2E_DIR) delete env.ANOTACAI_E2E_DIR;
    const out = spawnSync(executablePath, [], { env, timeout: 20_000 });
    expect(out.error).toBeUndefined();
    return { status: out.status, said: readFileSync(errors, 'utf8') };
  };
  const noEvents = run({ ANOTACAI_E2E_DIR: dir, ANOTACAI_E2E_EVENTS: join(dir, 'missing.json') });
  expect(noEvents.status).toBe(1);
  expect(noEvents.said).toContain('Anotaçaí could not start: ENOENT');
  // Before Electron is ready too.
  // It must not write into the owner's own data folder on the way: Chromium's files go to a folder in temp.
  const unset = join(tmpdir(), 'anotacai-e2e-unset');
  rmSync(unset, { recursive: true, force: true });
  const noFolder = run({});
  expect(noFolder.status).toBe(1);
  expect(noFolder.said).toContain('Anotaçaí could not start: a test build needs ANOTACAI_E2E_DIR');
  expect(existsSync(unset)).toBe(true);
});

test('a test build saves the settings and never touches the login item', async () => {
  const { app, dir } = await launch();
  try {
    await expect.poll(() => app.evaluate(() => Boolean((globalThis as Hook).anotacaiSettings))).toBe(true);
    const seen = await app.evaluate(({ app: a }) => {
      const calls: string[] = [];
      a.setLoginItemSettings = () => calls.push('set');
      a.getLoginItemSettings = () => {
        calls.push('get');
        return { openAtLogin: false } as Electron.LoginItemSettings;
      };
      const h = globalThis as Hook;
      const result = h.anotacaiSettings?.set({ launchAtLogin: true });
      return { result, calls, checked: h.anotacaiLoginChecked?.() };
    });
    expect(seen).toMatchObject({
      result: { problems: [], settings: { launchAtLogin: true } },
      calls: [],
      checked: true,
    });
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'))).toEqual({ launchAtLogin: true });
  } finally {
    await app.close();
  }
});

test('a damaged settings file shows in the menu, and start fresh ends it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-'));
  const file = join(dir, 'settings.json');
  writeFileSync(file, '{ not json');
  const { app } = await launch([], dir);
  try {
    const labels = () =>
      app.evaluate(() => (globalThis as Hook).anotacaiMenu?.()?.items.map((item) => item.label) ?? []);
    const line = 'The settings file is damaged: recording rules stay strict';
    await expect.poll(labels).toContain(line);
    // Answers the question with Cancel, then with Start fresh.
    const asked: { detail: string; buttons: string[] }[] = [];
    for (const answer of ['Cancel', 'Start fresh']) {
      asked.push(
        await app.evaluate(
          ({ dialog }, button) =>
            new Promise<{ detail: string; buttons: string[] }>((resolve) => {
              dialog.showMessageBox = (async (opts: Electron.MessageBoxOptions) => {
                const buttons = opts.buttons ?? [];
                resolve({ detail: opts.detail ?? '', buttons });
                return { response: buttons.indexOf(button), checkboxChecked: false };
              }) as typeof dialog.showMessageBox;
              const items = (globalThis as Hook).anotacaiMenu?.()?.items ?? [];
              items.find((item) => item.label === 'Start fresh...')?.click();
            }),
          answer,
        ),
      );
      if (answer === 'Cancel') expect(readFileSync(file, 'utf8')).toBe('{ not json');
    }
    for (const { detail, buttons } of asked) {
      expect(buttons).toEqual(['Start fresh', 'Cancel']);
      expect(detail).toContain(basename(dir));
    }
    await expect.poll(labels).not.toContain(line);
    expect(await labels()).not.toContain('Start fresh...');
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ rules: [], summaries: 'off' });
    const backups = readdirSync(dir).filter((name) => name.startsWith('settings.backup-'));
    expect(backups.map((name) => readFileSync(join(dir, name), 'utf8'))).toEqual(['{ not json']);
  } finally {
    await app.close();
  }
});

test('a feed is read by the worker inside the packaged app, and shows in the menu', async () => {
  // A clock of its own, so the meeting is today at any time of day.
  const clock = new Date(2026, 10, 24, 10, 0, 0);
  const start = new Date(clock.getTime() + 10 * 60_000);
  const utc = (d: Date) => d.toISOString().replace(/[-:]|\.\d+/g, '');
  const calendar = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//example.com//e2e//EN',
    'BEGIN:VEVENT',
    'UID:series@example.com',
    `DTSTAMP:${utc(start)}`,
    // A rule, so that node-ical and what it needs have to load too.
    `DTSTART:${utc(new Date(start.getTime() - 7 * 86_400_000))}`,
    'DURATION:PT30M',
    'RRULE:FREQ=DAILY',
    'SUMMARY:From the feed',
    'LOCATION:https://zoom.us/j/123',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  const asked: string[] = [];
  const server = createServer((request, response) => {
    asked.push(request.url ?? '');
    response.setHeader('content-type', 'text/calendar');
    response.end(calendar);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' ? address?.port : 0;
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-'));
  const feeds = [
    { id: 'local', name: 'Local' },
    { id: 'far', name: 'Far' },
  ];
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ calendars: { feeds } }));
  const addresses = {
    'feed-local': `https://127.0.0.1:${port}/private-token.ics`,
    'feed-far': `https://localhost:${port}/private-token.ics`,
  };
  const { app } = await launch([], dir, {
    ANOTACAI_E2E_FEEDS: JSON.stringify(addresses),
    ANOTACAI_E2E_NOW: clock.toISOString(),
  });
  try {
    let output = '';
    app.on('console', (message) => {
      output += message.text();
    });
    const labels = () =>
      app.evaluate(() => (globalThis as Hook).anotacaiMenu?.()?.items.map((item) => item.label) ?? []);
    await expect.poll(labels, { timeout: 15_000 }).toContain('Join From the feed');
    const shown = await labels();
    expect(shown.filter((label) => label.endsWith('  From the feed')).length).toBeGreaterThan(0);
    // The test build reaches 127.0.0.1 only. The message names the feed, not its address.
    expect(shown).toContain('Calendar links: Far: could not be reached');
    expect(asked).toEqual(['/private-token.ics']);
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiText?.() ?? ''))
      .toMatch(/^From the feed in \d+m$/);
    // A click opens the link, through the system.
    const opened = await app.evaluate(
      ({ shell }) =>
        new Promise<string>((resolve) => {
          shell.openExternal = async (url: string) => resolve(url);
          const items = (globalThis as Hook).anotacaiMenu?.()?.items ?? [];
          items.find((item) => item.label === 'Join From the feed')?.click();
        }),
    );
    expect(opened).toBe('https://zoom.us/j/123');
    // Again on demand.
    await app.evaluate(() => {
      const items = (globalThis as Hook).anotacaiMenu?.()?.items ?? [];
      items.find((item) => item.label === 'Refresh now')?.click();
    });
    await expect.poll(() => asked.length).toBe(2);
    const agenda = join(dir, 'agenda.json');
    await expect.poll(() => existsSync(agenda)).toBe(true);
    expect(JSON.parse(readFileSync(agenda, 'utf8')).events[0]).toMatchObject({ title: 'From the feed' });
    if (process.platform !== 'win32') expect(statSync(agenda).mode & 0o777).toBe(0o600);
    const written = readFileSync(agenda, 'utf8') + readFileSync(join(dir, 'settings.json'), 'utf8');
    expect(written + output).not.toMatch(/private-token|127\.0\.0\.1|zoom\.us/);
  } finally {
    await app.close();
    server.close();
  }
});

test('the app that ships has no test hooks', () => {
  const code = (folder: string) => {
    const file = join(process.cwd(), folder, APP_CODE[process.platform] ?? 'unsupported');
    expect(existsSync(file), `build first: ${file}`).toBe(true);
    return readFileSync(file, 'latin1');
  };
  const HOOKS = [
    'anotacaiMicAsks',
    'a test build downloads the model from 127.0.0.1 only',
    'ANOTACAI_E2E',
    'anotacaiTray',
    'anotacaiText',
    'anotacaiMenu',
    'anotacaiLoginChecked',
    'anotacaiSettings',
    'a test build fetches',
    'anotacaiRecording',
    'use-fake-device-for-media-stream',
    'OscillatorNode',
    'anotacaiOpenTracks',
    'anotacaiEndTrack',
    'anotacaiSystemAudio',
    'anotacaiMicrophone',
    'anotacaiFakeRecognizer',
  ];
  expect(HOOKS.filter((h) => code('dist').includes(h))).toEqual([]);
  // The search can find them: the test build has them all.
  expect(HOOKS.filter((h) => code('dist-e2e').includes(h))).toEqual(HOOKS);
});

test('the packaged app has a valid signature under its own identifier', () => {
  test.skip(process.platform !== 'darwin', 'macOS signature');
  const bundle = join(process.cwd(), 'dist/mac-arm64/Anotacai.app');
  const verify = spawnSync('codesign', ['--verify', '--deep', '--strict', bundle], { encoding: 'utf8' });
  expect(verify.stderr).toBe('');
  expect(verify.status).toBe(0);
  // codesign writes its description to stderr.
  const shown = spawnSync('codesign', ['--display', '--verbose=2', bundle], { encoding: 'utf8' });
  expect(shown.stderr).toMatch(/^Identifier=app\.anotacai\.desktop$/m);
  // A plain build signed by any real certificate is a mistake: only the install signs with one.
  expect(shown.stderr).toMatch(/^Signature=adhoc$/m);
});

test('the packaged app carries a signed helper that works', () => {
  test.skip(process.platform !== 'darwin', 'macOS helper');
  const helper = join(process.cwd(), 'dist/mac-arm64/Anotacai.app/Contents/Resources/helper/anotacai-helper');
  // Checks its own functions only; never touches the calendar.
  const run = spawnSync(helper, ['selftest'], { encoding: 'utf8' });
  expect(run.stdout).toMatch(/^(\d+) of \1 checks passed\n$/);
  expect(run.status).toBe(0);
  const unknown = spawnSync(helper, [], { encoding: 'utf8' });
  expect([unknown.stdout, unknown.stderr, unknown.status]).toEqual(['{"error":"unknown-command"}\n', '', 2]);
  const verify = spawnSync('codesign', ['--verify', '--strict', helper], { encoding: 'utf8' });
  expect(verify.stderr).toBe('');
  expect(verify.status).toBe(0);
  const shown = spawnSync('codesign', ['--display', '--verbose=2', helper], { encoding: 'utf8' });
  expect(shown.stderr).toMatch(/^Identifier=app\.anotacai\.helper$/m);
  expect(shown.stderr).toMatch(/^Signature=adhoc$/m);
  expect(shown.stderr).toMatch(/^Info\.plist entries=\d+$/m);
});

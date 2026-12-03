import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, test } from '@playwright/test';
import { stopAsTask } from './pauseResume.ts';

// An auto-record rule records by itself (final review finding 3). The test build, made by `npm run dist:e2e`; with
// ANOTACAI_E2E_UNPACKED=1, the one electron-vite makes in out-e2e, run by the Electron of node_modules. The call is
// simulated: the test tells the microphone watch that a call is live, and the capture plays its test tones. No
// real microphone, and the meetings folder is the test's own.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const UNPACKED = process.env.ANOTACAI_E2E_UNPACKED === '1';
const MIN = 60_000;

type Hook = {
  anotacaiText?: () => string;
  anotacaiRecording?: {
    service: { status(): { state: string; indicator: boolean }; stop(): boolean };
    test: { mic(live: boolean): void; autoStarts(): number; root: string };
  };
};

function meeting(id: string, title: string) {
  const now = Date.now();
  return {
    id,
    providerId: 'eventkit',
    calendarId: 'c',
    title,
    start: new Date(now - 5 * MIN).toISOString(),
    end: new Date(now + 25 * MIN).toISOString(),
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }],
    attendeesKnown: true,
  };
}

async function launch(rules: unknown[], title: string): Promise<ElectronApplication> {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-e2e-auto-'));
  const dir = join(root, 'data');
  const meetings = join(root, 'meetings');
  for (const d of [dir, meetings]) mkdirSync(d);
  const events = join(dir, 'events.json');
  writeFileSync(events, JSON.stringify([meeting('uid-auto:1', title)]));
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({ meetingsFolder: meetings, summaries: 'off', briefs: false, digest: false, rules }),
  );
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: events,
    ANOTACAI_E2E_FAKE_STT: '1',
  };
  return UNPACKED
    ? _electron.launch({
        executablePath: createRequire(import.meta.url)('electron') as unknown as string,
        args: [join(process.cwd(), 'out-e2e/main/index.js')],
        env: env as Record<string, string>,
      })
    : (async () => {
        const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
        expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
        return _electron.launch({ executablePath, env: env as Record<string, string> });
      })();
}

const state = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().state);

const AUTO = { id: 'auto', effect: 'auto-record', match: { titlePattern: 'standup' } };

test('a call during a meeting under an auto-record rule records by itself, with the indicator', async () => {
  const app = await launch([AUTO], 'Daily Standup');
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    // The calendar has the meeting on now before the call goes live.
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiText?.() ?? ''))
      .toContain('Standup');
    expect(await state(app)).toBe('idle');
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.mic(true));
    // The watch waits 5 s of a live call before it acts.
    await expect.poll(() => state(app), { timeout: 15_000 }).toBe('recording');
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.autoStarts())).toBe(1);
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().indicator)).toBe(
      true,
    );
    await expect.poll(() => app.evaluate(() => (globalThis as Hook).anotacaiText?.() ?? '')).toContain('REC');
    const root = (await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.root)) ?? '';
    const [session] = readdirSync(root);
    expect(JSON.parse(readFileSync(join(root, session ?? '', 'session.json'), 'utf8'))).toMatchObject({
      source: 'calendar',
      eventId: 'uid-auto:1',
    });
    expect(await stopAsTask(app)).toBe(true);
  } finally {
    await app.close();
  }
});

test('never when a never-record rule matches the meeting too', async () => {
  const never = { id: 'never', effect: 'never-record', match: { titlePattern: 'daily' } };
  const app = await launch([AUTO, never], 'Daily Standup');
  try {
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
      .toBe(true);
    await expect
      .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiText?.() ?? ''))
      .toContain('Standup');
    await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.mic(true));
    await new Promise((r) => setTimeout(r, 8000));
    expect(await state(app)).toBe('idle');
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.test.autoStarts())).toBe(0);
  } finally {
    await app.close();
  }
});

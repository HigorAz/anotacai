import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { stopAsTask } from './pauseResume.ts';

// The test build, made by `npm run dist:e2e`. With ANOTACAI_E2E_UNPACKED=1, the one electron-vite makes in
// out-e2e (ANOTACAI_BUILD_E2E=1 electron-vite build), run by the Electron of node_modules.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const UNPACKED = process.env.ANOTACAI_E2E_UNPACKED === '1';

// Mid-morning, so no meeting of a test falls into another day.
const NOW = new Date(2026, 10, 24, 10, 0, 0);
const MIN = 60_000;

function meeting(id: string, title: string, inMs: number, over: Record<string, unknown> = {}) {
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
    organizer: { name: 'Ana Souza', email: 'ana@example.com' },
    attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }],
    attendeesKnown: true,
    ...over,
  };
}

/** The app with its own data folder and notes folders, all in a temporary folder. */
async function launch(
  events: unknown[],
  settings: Record<string, unknown> = {},
  more: Record<string, string> = {},
  notes: Record<string, string> = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-e2e-notes-'));
  const dir = join(root, 'data');
  const meetings = join(root, 'meetings');
  const daily = join(root, 'daily');
  for (const d of [dir, meetings, daily]) mkdirSync(d); // a folder the owner chose is never made
  for (const [name, text] of Object.entries(notes)) writeFileSync(join(meetings, name), text);
  const file = join(dir, 'events.json');
  writeFileSync(file, JSON.stringify(events));
  const all = { meetingsFolder: meetings, dailyFolder: daily, ...settings };
  writeFileSync(join(dir, 'settings.json'), JSON.stringify(all));
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: file,
    ANOTACAI_E2E_NOW: NOW.toISOString(),
    ...more,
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
  return { app, meetings, daily };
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

const briefsIn = (meetings: string): string[] => {
  try {
    return readdirSync(join(meetings, 'briefs')).filter((n) => n.endsWith('.md'));
  } catch {
    return [];
  }
};

test('a meeting 10 minutes ahead gets its brief in the notes folder, and the card links it', async () => {
  const { app, meetings } = await launch(
    [meeting('b1', 'Client Cadence', 10 * MIN, { bodyText: 'Agenda: the plan for next week' })],
    // The card shows as early as the brief, so that both are there at once.
    { reminderLeadSec: 600 },
  );
  try {
    // By its content: the writer makes the file empty first and fills it after.
    const content = () => {
      const [only, ...more] = briefsIn(meetings);
      return only === undefined || more.length > 0
        ? ''
        : readFileSync(join(meetings, 'briefs', only), 'utf8');
    };
    await expect.poll(content, { timeout: 15_000 }).toContain('# Client Cadence');
    const name = briefsIn(meetings)[0] as string;
    const brief = readFileSync(join(meetings, 'briefs', name), 'utf8');
    expect(brief).toContain('# Client Cadence');
    expect(brief).toContain('Agenda: the plan for next week');
    expect(brief).toContain('Ana Souza');

    const card = await pageOf(app, 'card');
    const link = card.getByRole('button', { name: 'Brief' });
    await expect(link).toBeVisible();
    const opened = app.evaluate(
      ({ shell }) =>
        new Promise<string>((resolve) => {
          shell.openPath = async (path: string) => {
            resolve(path);
            return '';
          };
        }),
    );
    await link.click();
    // The real path, which is what was checked.
    expect(await opened).toBe(realpathSync(join(meetings, 'briefs', name)));
  } finally {
    await app.close();
  }
});

type Recording = {
  anotacaiRecording?: {
    control: { start(): Promise<{ ok: boolean }> };
    service: { status(): { state: string }; stop(): boolean; openSessions(): string[] };
  };
};

test('a recording that ends in its meeting file puts that meeting in the daily note', async () => {
  // An earlier meeting of the day, so that the digest of the first tick is there before the recording.
  const earlier = new Date(NOW.getTime() - 60 * MIN).toISOString();
  const note = [
    '---',
    'id: "m1"',
    'title: "Weekly Plan"',
    `start: "${earlier}"`,
    'source: adhoc',
    'attendees: []',
    'languages: []',
    'speakers: []',
    'summary: done',
    '---',
    '',
  ].join('\n');
  const { app, meetings, daily } = await launch(
    [],
    {},
    { ANOTACAI_E2E_FAKE_STT: '1' },
    { 'weekly plan.md': note },
  );
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = `${NOW.getFullYear()}-${pad(NOW.getMonth() + 1)}-${pad(NOW.getDate())}`;
  const path = join(daily, `${day}.md`);
  try {
    const hook = app as ElectronApplication;
    await expect
      .poll(() => hook.evaluate(() => (globalThis as Recording).anotacaiRecording !== undefined))
      .toBe(true);
    await expect
      .poll(() => (existsSync(path) ? readFileSync(path, 'utf8') : ''), { timeout: 15_000 })
      .toContain('Weekly Plan');
    const before = readFileSync(path, 'utf8');
    expect(before.match(/^- \d\d:\d\d /gm)).toHaveLength(1);

    expect(await hook.evaluate(() => (globalThis as Recording).anotacaiRecording?.control.start())).toEqual({
      ok: true,
    });
    await expect
      .poll(async () =>
        hook.evaluate(() => (globalThis as Recording).anotacaiRecording?.service.status().state),
      )
      .toBe('recording');
    await new Promise((r) => setTimeout(r, 3000));
    expect(await stopAsTask(hook)).toBe(true);
    await expect
      .poll(() => readFileSync(path, 'utf8').match(/^- \d\d:\d\d /gm)?.length ?? 0, { timeout: 20_000 })
      .toBe(2);
    const recorded = readdirSync(meetings).find((n) => n.endsWith('.md') && n !== 'weekly plan.md') ?? '';
    const title = /^title: "?(.+?)"?$/m.exec(readFileSync(join(meetings, recorded), 'utf8'))?.[1] ?? 'none';
    expect(readFileSync(path, 'utf8')).toContain(title);
  } finally {
    await app.close();
  }
});

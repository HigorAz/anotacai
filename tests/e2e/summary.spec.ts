import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { stopAsTask } from './pauseResume.ts';

// The test build, made by `npm run dist:e2e`. With ANOTACAI_E2E_UNPACKED=1, the one electron-vite makes in
// out-e2e (ANOTACAI_BUILD_E2E=1 electron-vite build), run by the Electron of node_modules. Claude is a fake
// Messages API on 127.0.0.1 in this process; the test build sends nowhere else and has no real key or Claude Code.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const UNPACKED = process.env.ANOTACAI_E2E_UNPACKED === '1';
const NOW = new Date(2026, 10, 24, 10, 0, 0);
const ANSWER = { summary: 'We agreed on the plan.', actionItems: '- [ ] Send the plan (Ana Souza)' };

type Hook = {
  anotacaiTray?: { emit(event: string): void };
  anotacaiRecording?: {
    control: { start(): Promise<{ ok: boolean }> };
    service: { status(): { state: string }; stop(): boolean };
  };
  anotacaiSummaries?: { items(): { id: string; state: string }[]; settled(): Promise<void> };
};

/** The Messages API as it streams. Counts the calls. */
async function fakeApi(): Promise<{ server: Server; base: string; calls: () => number }> {
  let calls = 0;
  const sse = (events: object[]) =>
    events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      calls++;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        sse([
          {
            type: 'message_start',
            message: {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              model: 'claude-opus-5-5',
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: JSON.stringify(ANSWER) },
          },
          { type: 'content_block_stop', index: 0 },
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn', stop_sequence: null },
            usage: { output_tokens: 9 },
          },
          { type: 'message_stop' },
        ]),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (typeof address !== 'object' || address === null) throw new Error('no port');
  return { server, base: `http://127.0.0.1:${address.port}`, calls: () => calls };
}

/**
 * `again`: the app is opened once more on the folders of a launch before, as they were left, at a later time of
 * the test clock (which starts anew with each launch, so what was recorded before would lie in the future).
 */
async function launch(
  api: string,
  settings: Record<string, unknown> = {},
  again?: { root: string; now: Date },
) {
  const root = again?.root ?? mkdtempSync(join(tmpdir(), 'anotacai-e2e-summary-'));
  const dir = join(root, 'data');
  const meetings = join(root, 'meetings');
  const events = join(dir, 'events.json');
  if (!again) {
    for (const d of [dir, meetings]) mkdirSync(d);
    writeFileSync(events, '[]');
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({
        meetingsFolder: meetings,
        summaryBackend: 'api',
        briefs: false,
        digest: false,
        ...settings,
      }),
    );
  }
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: events,
    ANOTACAI_E2E_NOW: (again?.now ?? NOW).toISOString(),
    ANOTACAI_E2E_FAKE_STT: '1',
    ANOTACAI_E2E_CLAUDE_API: api,
    // The in-memory secrets of the test build, with a made-up key.
    ANOTACAI_E2E_FEEDS: JSON.stringify({ 'claude-api-key': 'sk-ant-e2e-not-a-key' }),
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
  return { app, meetings, root };
}

async function popover(app: ElectronApplication): Promise<Page> {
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
  let found: Page | undefined;
  await expect
    .poll(() => {
      found = app.windows().find((p) => p.url().endsWith('/popover/index.html'));
      return found !== undefined;
    })
    .toBe(true);
  return found as Page;
}

const meetingFile = (meetings: string): string | undefined => {
  const name = readdirSync(meetings).find((n) => n.endsWith('.md'));
  return name === undefined ? undefined : join(meetings, name);
};

/** A short recording, started and stopped through the test hook. */
async function recordOnce(app: ElectronApplication): Promise<void> {
  await expect
    .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording !== undefined))
    .toBe(true);
  expect(await app.evaluate(() => (globalThis as Hook).anotacaiRecording?.control.start())).toEqual({
    ok: true,
  });
  await expect
    .poll(() => app.evaluate(() => (globalThis as Hook).anotacaiRecording?.service.status().state))
    .toBe('recording');
  await new Promise((r) => setTimeout(r, 1000));
  expect(await stopAsTask(app)).toBe(true);
}

test('with summaries off, the default, a recording that ends sends nothing and asks nothing', async () => {
  const api = await fakeApi();
  // No summaries key: a new install, and an old one that never changed it.
  const { app, meetings } = await launch(api.base);
  try {
    await recordOnce(app);
    const page = await popover(app);
    // Decided: the file says off and the meeting is only offered, with its Summarize button.
    const offer = page.locator('.summary').getByRole('button', { name: 'Summarize', exact: true });
    await expect(offer).toBeVisible({ timeout: 20_000 });
    const path = meetingFile(meetings) as string;
    expect(readFileSync(path, 'utf8')).toMatch(/^summary: off$/m);
    await expect(page.locator('.summary', { hasText: /^Summarize .+\?/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Yes' })).toHaveCount(0);
    expect(api.calls()).toBe(0);
  } finally {
    await app.close();
    api.server.close();
  }
});

test('with summaries off, a Not this one to the offer is final: it is not offered when the app is opened again', async () => {
  const api = await fakeApi();
  const first = await launch(api.base);
  let second: ElectronApplication | undefined;
  try {
    await recordOnce(first.app);
    const page = await popover(first.app);
    const row = page.locator('.summary');
    await expect(row.getByRole('button', { name: 'Summarize', exact: true })).toBeVisible({
      timeout: 20_000,
    });
    const path = meetingFile(first.meetings) as string;
    expect(readFileSync(path, 'utf8')).toMatch(/^summary: off$/m);
    await row.getByRole('button', { name: 'Not this one' }).click();
    await expect(row).toHaveCount(0);
    await expect.poll(() => readFileSync(path, 'utf8')).toMatch(/^summary: declined$/m);
    await first.app.close();

    // A second meeting in the folder that nobody answered, the same file but for its id, title and key: its
    // offer at the next start is the proof that the start looked at that time of the folder.
    const unanswered = readFileSync(path, 'utf8')
      .replace(/^summary: declined$/m, 'summary: off')
      .replace(/^id: .*$/m, 'id: 20261124-093000-0a0a0a')
      .replace(/^title: .*$/m, 'title: Unanswered');
    expect(unanswered).toMatch(/^summary: off$/m);
    writeFileSync(join(first.meetings, 'unanswered.md'), unanswered);

    second = (await launch(api.base, {}, { root: first.root, now: new Date(NOW.getTime() + 3_600_000) })).app;
    const reopened = second;
    const items = () => reopened.evaluate(() => (globalThis as Hook).anotacaiSummaries?.items() ?? []);
    await expect
      .poll(async () => (await items()).map((i) => i.id), { timeout: 20_000 })
      .toContain('20261124-093000-0a0a0a');
    await reopened.evaluate(() => (globalThis as Hook).anotacaiSummaries?.settled());
    expect(await items()).toEqual([
      expect.objectContaining({ id: '20261124-093000-0a0a0a', state: 'offer' }),
    ]);
    const again = await popover(reopened);
    await expect(again.locator('.summary')).toHaveCount(1);
    await expect(again.locator('.summary .title')).toHaveText(/Unanswered/);
    expect(readFileSync(path, 'utf8')).toMatch(/^summary: declined$/m);
    expect(api.calls()).toBe(0);
  } finally {
    await first.app.close().catch(() => {});
    await second?.close();
    api.server.close();
  }
});

test('a recording ends, the ask appears, and Yes writes the two sections from the fake backend', async () => {
  const api = await fakeApi();
  const { app, meetings } = await launch(api.base, { summaries: 'ask' });
  try {
    await recordOnce(app);

    const page = await popover(app);
    const ask = page.locator('.summary', { hasText: /^Summarize .+\?/ });
    await expect(ask).toBeVisible({ timeout: 20_000 });
    // Nothing went out before the click.
    expect(api.calls()).toBe(0);
    const path = meetingFile(meetings) as string;
    expect(readFileSync(path, 'utf8')).toMatch(/^summary: pending$/m);

    await ask.getByRole('button', { name: 'Yes' }).click();
    await expect.poll(() => readFileSync(path, 'utf8'), { timeout: 15_000 }).toMatch(/^summary: done$/m);
    const text = readFileSync(path, 'utf8');
    expect(text).toContain(`<!-- anotacai:summary -->\n${ANSWER.summary}\n<!-- /anotacai:summary -->`);
    expect(text).toContain(
      `<!-- anotacai:action-items -->\n${ANSWER.actionItems}\n<!-- /anotacai:action-items -->`,
    );
    expect(api.calls()).toBe(1);
    await expect(page.locator('.summary')).toHaveCount(0);
  } finally {
    await app.close();
    api.server.close();
  }
});

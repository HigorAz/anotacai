import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { type Asset, releaseServer } from '../unit/stt/server.ts';
import { orUnpacked } from './unpacked.ts';

// The test build, made by `npm run dist:e2e`. Its model is a small file of this test, under the real GitHub
// addresses, served from 127.0.0.1: the real model is never downloaded, and the app data is a new folder.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const NAME = 'first-run-model.bin';
const BODY = randomBytes(2_000_000);
// The speech detector, which the setup installs first.
const VAD = 'first-run-vad.onnx';
const VAD_BODY = randomBytes(1000);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const DAMAGED = 'The download was damaged, so it was deleted. Try again to download it fresh.';

type Hook = {
  anotacaiTray?: Electron.Tray;
  anotacaiMenu?: () => Electron.Menu | undefined;
  anotacaiMicAsks?: () => number;
};

async function launch(asset: Partial<Asset> = {}, opts: { digest?: string; settings?: unknown } = {}) {
  const server = await releaseServer({ [NAME]: { body: BODY, ...asset }, [VAD]: { body: VAD_BODY } });
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-'));
  const model = {
    url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/test/${NAME}`,
    bytes: BODY.length,
    sha256: opts.digest ?? sha(BODY),
    files: [{ name: NAME, bytes: BODY.length, sha256: opts.digest ?? sha(BODY) }],
  };
  const vad = {
    url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/test/${VAD}`,
    bytes: VAD_BODY.length,
    sha256: sha(VAD_BODY),
    files: [{ name: VAD, bytes: VAD_BODY.length, sha256: sha(VAD_BODY) }],
  };
  const models = { 'parakeet-v3': model, vad };
  writeFileSync(join(dir, 'model.json'), JSON.stringify({ port: server.port, models }));
  writeFileSync(join(dir, 'events.json'), '[]');
  if (opts.settings !== undefined) writeFileSync(join(dir, 'settings.json'), JSON.stringify(opts.settings));
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: join(dir, 'events.json'),
    ANOTACAI_E2E_MODEL: join(dir, 'model.json'),
  };
  const app = await _electron.launch({ ...orUnpacked(executablePath), env: env as Record<string, string> });
  // Ranges asked of the model, in order: undefined for the whole file.
  const ranges = () =>
    server.requests
      .filter((r) => r.address === `release-assets.githubusercontent.com/${NAME}`)
      .map((r) => r.range);
  return { app, dir, server, ranges, models: join(dir, 'models') };
}

async function firstRunPage(app: ElectronApplication): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(() => {
      found = app.windows().find((p) => p.url().endsWith('/firstrun/index.html'));
      return found !== undefined;
    })
    .toBe(true);
  return found as Page;
}

const menuLabels = (app: ElectronApplication) =>
  app.evaluate(() => ((globalThis as Hook).anotacaiMenu?.()?.items ?? []).map((i) => i.label));

test('the first-run window shows at the first start and asks for nothing until a click', async () => {
  const { app, server } = await launch();
  try {
    const page = await firstRunPage(app);
    await expect(page.getByRole('heading', { name: 'Welcome to Anotaçaí' })).toBeVisible();
    await expect(page.getByText('487 MB download, 671 MB on disk')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Download' })).toBeVisible();
    expect(await app.evaluate(() => (globalThis as Hook).anotacaiMicAsks?.())).toBe(0);
    expect(server.requests).toEqual([]);
    expect(await menuLabels(app)).toContain('Set up Anotaçaí...');
    if (process.platform === 'win32') {
      // Windows has no prompt an app can show, so there is no button to ask with.
      await expect(page.getByRole('button', { name: 'Allow microphone' })).toHaveCount(0);
    } else {
      await page.getByRole('button', { name: 'Allow microphone' }).click();
      await expect(page.getByText('The microphone is allowed.')).toBeVisible();
      expect(await app.evaluate(() => (globalThis as Hook).anotacaiMicAsks?.())).toBe(1);
    }
  } finally {
    await app.close();
    await server.close();
  }
});

test('a start that is not the first shows no first-run window', async () => {
  const { app, server } = await launch({}, { settings: {} });
  try {
    await expect.poll(() => menuLabels(app)).toContain('Set up Anotaçaí...');
    expect(app.windows().filter((p) => p.url().endsWith('/firstrun/index.html'))).toEqual([]);
  } finally {
    await app.close();
    await server.close();
  }
});

test('the download runs against the local server to the end', async () => {
  const { app, server, models, ranges } = await launch({ pauseMs: 40 });
  try {
    const page = await firstRunPage(app);
    await page.getByRole('button', { name: 'Download' }).click();
    await expect(page.getByRole('progressbar', { name: 'Model download' })).toBeVisible();
    // The whole download and its check: 2 to 3 s alone, and past the 5 s this wait had once in a loaded gate
    // (2026-11-30, while other builds ran on the machine).
    await expect(page.getByText('The speech model is ready.')).toBeVisible({ timeout: 30_000 });
    expect(readFileSync(join(models, 'parakeet-v3', NAME)).equals(BODY)).toBe(true);
    expect(readFileSync(join(models, 'vad', VAD)).equals(VAD_BODY)).toBe(true);
    expect(ranges()).toEqual([undefined]);
    await expect.poll(() => menuLabels(app)).not.toContain('Set up Anotaçaí...');
  } finally {
    await app.close();
    await server.close();
  }
});

test('a wrong checksum shows the sentence and keeps nothing', async () => {
  const { app, server, models } = await launch({}, { digest: sha(Buffer.from('another model')) });
  try {
    const page = await firstRunPage(app);
    await page.getByRole('button', { name: 'Download' }).click();
    await expect(page.getByRole('alert')).toHaveText(DAMAGED);
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    // Of the model nothing; the detector, which was right, stays installed.
    expect(readdirSync(models)).toEqual(['vad']);
  } finally {
    await app.close();
    await server.close();
  }
});

test('a pause and a resume continue from where it was', async () => {
  const { app, server, models, ranges } = await launch({ pauseMs: 150 });
  const part = join(models, `${NAME}.part`);
  try {
    const page = await firstRunPage(app);
    await page.getByRole('button', { name: 'Download' }).click();
    await expect.poll(() => (existsSync(part) ? statSync(part).size : 0)).toBeGreaterThan(0);
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(page.getByText(/^Paused at \d+ of 2 MB$/)).toBeVisible();
    // The answer of the stopped download comes once its files are closed.
    await expect.poll(() => server.open.size).toBe(0);
    const kept = statSync(part).size;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(BODY.length);
    await page.getByRole('button', { name: 'Resume' }).click();
    await expect(page.getByText('The speech model is ready.')).toBeVisible({ timeout: 30_000 });
    expect(ranges()).toEqual([undefined, `bytes=${kept}-`]);
    expect(readFileSync(join(models, 'parakeet-v3', NAME)).equals(BODY)).toBe(true);
  } finally {
    await app.close();
    await server.close();
  }
});

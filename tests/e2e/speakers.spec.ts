import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, type ElectronApplication, expect, type Page, test } from '@playwright/test';
import { renderTranscript } from '../../src/core/meetingFile/format.ts';
import type { Phrase } from '../../src/shared/types.ts';

// The Speakers page of the settings, over a meeting whose voices were diarized in an earlier run: the session
// folder and the meeting file are made here as the app makes them. The test build, or with ANOTACAI_E2E_UNPACKED=1
// the one electron-vite makes in out-e2e (ANOTACAI_BUILD_E2E=1 electron-vite build).
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const UNPACKED = process.env.ANOTACAI_E2E_UNPACKED === '1';
const NOW = new Date(2026, 10, 24, 10, 0, 0);
const ID = '20261124-090000-abcdef';
const START = '2026-11-24T09:00:00-03:00';

type Hook = { anotacaiTray?: { emit(event: string): void } };

const PHRASES: Phrase[] = [
  { channel: 'me', start: 1, end: 2, text: 'bom dia' },
  { channel: 'others', start: 3, end: 5, text: 'hello there' },
  { channel: 'others', start: 8, end: 9, text: 'and me too' },
];
/** The Transcript the app writes when the voices of the two Others phrases are these. */
const transcript = (first: string, second: string): string =>
  renderTranscript(START, [
    PHRASES[0] as Phrase,
    { ...(PHRASES[1] as Phrase), speaker: first },
    { ...(PHRASES[2] as Phrase), speaker: second },
  ]);

const MEETING = `---
id: ${ID}
title: Weekly
start: ${START}
recording_start: ${START}
source: calendar
attendees: [{name: Ana Souza, email: ana@example.com}]
languages: [en]
speakers: [Me, Speaker 1, Speaker 2]
summary: off
---

## Summary
<!-- anotacai:summary -->
<!-- /anotacai:summary -->

## Action items
<!-- anotacai:action-items -->
<!-- /anotacai:action-items -->

## My notes

S1 said it first.

## Transcript
<!-- anotacai:transcript -->
${transcript('Speaker 1', 'Speaker 2')}
<!-- /anotacai:transcript -->
`;

function place() {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-e2e-speakers-'));
  const dir = join(root, 'data');
  const meetings = join(root, 'meetings');
  const session = join(dir, 'sessions', ID);
  for (const d of [dir, meetings, session]) mkdirSync(d, { recursive: true });
  writeFileSync(join(dir, 'events.json'), '[]');
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({ meetingsFolder: meetings, briefs: false, digest: false }),
  );
  writeFileSync(
    join(session, 'session.json'),
    JSON.stringify({
      sessionId: ID,
      startedAt: START,
      title: 'Weekly',
      source: 'calendar',
      finished: true,
      transcribed: true,
      samples: { me: 0, others: 0 },
    }),
  );
  writeFileSync(join(session, 'transcript.jsonl'), PHRASES.map((p) => `${JSON.stringify(p)}\n`).join(''));
  const front = {
    id: ID,
    title: 'Weekly',
    start: START,
    recording_start: START,
    source: 'calendar',
    attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }],
    languages: ['en'],
    speakers: ['Me', 'Speaker 1', 'Speaker 2'],
    summary: 'off',
  };
  writeFileSync(join(session, 'front.json'), JSON.stringify({ front, made: true }));
  const turns = [
    { start: 2.5, end: 6, speaker: 'S1' },
    { start: 7, end: 10, speaker: 'S2' },
  ];
  writeFileSync(join(session, 'speakers.json'), JSON.stringify({ turns, names: {} }));
  const file = join(meetings, '2026-11-24 Weekly.md');
  writeFileSync(file, MEETING);
  return { dir, file };
}

async function launch(dir: string): Promise<ElectronApplication> {
  const env = {
    ...process.env,
    ANOTACAI_E2E_DIR: dir,
    ANOTACAI_E2E_EVENTS: join(dir, 'events.json'),
    ANOTACAI_E2E_NOW: NOW.toISOString(),
    ANOTACAI_E2E_FAKE_STT: '1',
  };
  if (UNPACKED)
    return _electron.launch({
      executablePath: createRequire(import.meta.url)('electron') as unknown as string,
      args: [join(process.cwd(), 'out-e2e/main/index.js')],
      env: env as Record<string, string>,
    });
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
  return _electron.launch({ executablePath, env: env as Record<string, string> });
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

async function openSettings(app: ElectronApplication): Promise<Page> {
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
  const popover = await pageOf(app, 'popover');
  await popover.getByRole('button', { name: 'Settings' }).click();
  return pageOf(app, 'settings');
}

test('the owner names a voice from the invite list, and only the transcript and speakers change', async () => {
  const { dir, file } = place();
  const app = await launch(dir);
  try {
    const settings = await openSettings(app);
    await settings.getByRole('button', { name: 'Speakers' }).click();
    await expect(settings.getByRole('heading', { name: 'Weekly' })).toBeVisible();
    await expect(settings.locator(`#invitees-${ID} option`)).toHaveCount(1);
    // A voice without a name is called on the page what the file calls it.
    const s1 = settings.getByLabel('Speaker 1', { exact: true });
    await expect(s1).toHaveValue('');
    await s1.fill('Ana Souza');
    await settings.locator('form.speaker', { has: s1 }).getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => readFileSync(file, 'utf8')).toContain(transcript('Ana Souza', 'Speaker 2'));
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('speakers: [Me, Ana Souza, Speaker 2]');
    expect(text).toContain('[00:00:08] Speaker 2: and me too');
    // The owner's notes keep the label as they wrote it.
    expect(text).toContain('\nS1 said it first.\n');
    expect(
      text
        .replace('Ana Souza: hello', 'Speaker 1: hello')
        .replace('Me, Ana Souza, Speaker 2', 'Me, Speaker 1, Speaker 2'),
    ).toBe(MEETING);
    await expect(settings.getByLabel('Speaker 1', { exact: true })).toHaveValue('Ana Souza');
  } finally {
    await app.close();
  }
});

test('Open People in the call for two minutes by itself: on until turned off, kept in the settings, and of no use without the reading', async () => {
  // The card is offered where the window of a call can be read.
  test.skip(process.platform !== 'darwin', 'names from the call window are read on macOS');
  const { dir } = place();
  const app = await launch(dir);
  const kept = () => JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8'));
  try {
    const settings = await openSettings(app);
    await settings.getByRole('button', { name: 'Speakers' }).click();
    const reads = settings.getByRole('checkbox', { name: /read who Teams shows as speaking/ });
    const opens = settings.getByRole('checkbox', {
      name: 'Open People in the call for two minutes by itself',
    });
    await expect(reads).toBeChecked();
    await expect(opens).toBeChecked();
    await expect(settings.getByText('It presses nothing else in Teams.')).toBeVisible();
    await opens.click();
    await expect(opens).not.toBeChecked();
    await expect.poll(() => kept().callWindowOpensPeople).toBe(false);
    // The reading itself is untouched by it.
    await expect(reads).toBeChecked();
    expect(kept().callWindowNames).not.toBe(false);
    await opens.click();
    await expect(opens).toBeChecked();
    await expect.poll(() => kept().callWindowOpensPeople).toBe(true);
    // With the reading off there is nothing to open People for: the switch shows off and cannot be turned.
    await reads.click();
    await expect(reads).not.toBeChecked();
    await expect(opens).not.toBeChecked();
    await expect(opens).toBeDisabled();
    await expect.poll(() => kept().callWindowNames).toBe(false);
    // What was chosen for it is kept, and is back with the reading.
    expect(kept().callWindowOpensPeople).toBe(true);
    await reads.click();
    await expect(opens).toBeEnabled();
    await expect(opens).toBeChecked();
  } finally {
    await app.close();
  }
});

test('voice memory is off until switched on, and delete-all removes a print it kept', async () => {
  const { dir, file } = place();
  const app = await launch(dir);
  try {
    const settings = await openSettings(app);
    await settings.getByRole('button', { name: 'Speakers' }).click();
    const memory = settings.getByRole('checkbox', { name: /Remember the voices I name/ });
    await expect(memory).not.toBeChecked();
    await settings.getByLabel('Speaker 2', { exact: true }).fill('Bruno Lima');
    await settings
      .locator('form.speaker', { has: settings.getByLabel('Speaker 2', { exact: true }) })
      .getByRole('button')
      .click();
    // Once the name is in the file, nothing of a voice was kept while it is off.
    await expect.poll(() => readFileSync(file, 'utf8')).toContain(transcript('Speaker 1', 'Bruno Lima'));
    expect(readdirSync(dir)).not.toContain('voices');
    await memory.click();
    await expect(memory).toBeChecked();
    await expect(settings.getByText('0 voices are remembered.')).toBeVisible();
    expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).voiceMemory).toBe(true);
  } finally {
    await app.close();
  }
  // A print voice memory kept in an earlier run, as the app writes it.
  mkdirSync(join(dir, 'voices'), { mode: 0o700 });
  const print = Array.from({ length: 192 }, (_, i) => Math.sin(i) / 10);
  writeFileSync(
    join(dir, 'voices', 'voices.json'),
    JSON.stringify({ version: 1, voices: [{ name: 'Bruno Lima', print, heard: 1 }] }),
    { mode: 0o600 },
  );
  const again = await launch(dir);
  try {
    const settings = await openSettings(again);
    await settings.getByRole('button', { name: 'Speakers' }).click();
    await expect(settings.getByText('1 voice is remembered.')).toBeVisible();
    await settings.getByRole('button', { name: 'Delete all voice prints' }).click();
    await settings.getByRole('button', { name: 'Delete them now' }).click();
    await expect.poll(() => readdirSync(dir).includes('voices')).toBe(false);
    await expect(settings.getByText('0 voices are remembered.')).toBeVisible();
  } finally {
    await again.close();
  }
});

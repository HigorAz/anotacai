import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron, expect, test } from '@playwright/test';
import { orUnpacked } from './unpacked.ts';

// The notes an install under the earlier name left (core/migration). The data folder's own move is not reached
// by the test build, which gets its folder from the test; what follows the move is: the state file says the
// notes are pending, and the app rewrites their markers before it starts anything else.
const BUILT: Record<string, string> = {
  darwin: 'dist-e2e/mac-arm64/Anotacai.app/Contents/MacOS/Anotacai',
  win32: 'dist-e2e/win-unpacked/Anotacai.exe',
};
const OLD = readFileSync(
  join(process.cwd(), 'tests/unit/core/migration/written-at-b768029/meeting.md'),
  'utf8',
);

test('notes with the earlier name’s markers are rewritten at the start, with the originals kept', async () => {
  const executablePath = join(process.cwd(), BUILT[process.platform] ?? 'unsupported');
  expect(existsSync(executablePath), `build first: ${executablePath}`).toBe(true);
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-e2e-migration-'));
  const meetings = join(dir, 'meetings');
  const daily = join(dir, 'daily');
  mkdirSync(meetings);
  mkdirSync(daily);
  const note = join(meetings, '2026-11-24 1500 Client Cadence.md');
  writeFileSync(note, OLD);
  writeFileSync(join(dir, 'events.json'), '[]');
  writeFileSync(
    join(dir, 'settings.json'),
    // Summaries on, as the default was when this note was written: with them off (the default now) a note whose
    // summary is pending is turned to off at the start, which is another change than the one tested here.
    JSON.stringify({
      meetingsFolder: meetings,
      dailyFolder: daily,
      briefs: false,
      digest: false,
      summaries: 'ask',
    }),
  );
  writeFileSync(join(dir, 'brand-migration.json'), '{"from":"Resenha","notes":"pending"}\n');
  const env = { ...process.env, ANOTACAI_E2E_DIR: dir, ANOTACAI_E2E_EVENTS: join(dir, 'events.json') };
  const app = await _electron.launch({ ...orUnpacked(executablePath), env: env as Record<string, string> });
  try {
    await expect.poll(() => readFileSync(join(dir, 'brand-migration.json'), 'utf8')).toContain('"done"');
    const now = readFileSync(note, 'utf8');
    expect(now).toBe(OLD.replaceAll('resenha:', 'anotacai:'));
    expect(now.match(/anotacai:/g)).toHaveLength(6);
    expect(
      readFileSync(join(dir, 'migration-backup', 'meetings', '2026-11-24 1500 Client Cadence.md'), 'utf8'),
    ).toBe(OLD);
  } finally {
    await app.close();
  }
});

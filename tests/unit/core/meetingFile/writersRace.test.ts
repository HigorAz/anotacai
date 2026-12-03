import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { MeetingWriter } from '../../../../src/core/meetingFile/writer.ts';
import type { MeetingFront } from '../../../../src/shared/types.ts';

// Several writers of one meetings folder in one process: the meeting files of the recordings, the summaries, the
// speaker names. Each reads a file, changes it and puts it back. None may put back over what another just wrote.

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const front: MeetingFront = {
  id: 'rec-1',
  title: 'Weekly',
  start: '2026-11-24T15:00:00-03:00',
  source: 'adhoc',
  attendees: [],
  languages: [],
  speakers: [],
  summary: 'off',
};

// About two seconds alone. Beside the 300 other files of the suite on a loaded Mac it passed ten: it timed out in
// the gate three times on 2026-11-30 and passed alone each time, so it has a minute.
test('three writers of one file, 40 rounds at once: no edit is lost', { timeout: 60_000 }, async () => {
  const folder = mkdtempSync(join(tmpdir(), 'anotacai-writers-'));
  made.push(folder);
  const writers = [new MeetingWriter(folder), new MeetingWriter(folder), new MeetingWriter(folder)];
  expect((await writers[0]?.create(front, { 'My notes': 'start' }))?.ok).toBe(true);
  const results = [];
  for (let round = 0; round < 40; round++) {
    results.push(
      ...(await Promise.all(writers.map((w, i) => w.edit(front.id, (text) => `${text}w${i}-${round}\n`)))),
    );
  }
  expect(results.every((r) => r.ok)).toBe(true);
  const [name] = readdirSync(folder).filter((n) => n.endsWith('.md'));
  const text = readFileSync(join(folder, name ?? ''), 'utf8');
  const lost = writers.flatMap((_, i) =>
    Array.from({ length: 40 }, (_, round) => `w${i}-${round}\n`).filter((line) => !text.includes(line)),
  );
  expect(lost).toEqual([]);
});

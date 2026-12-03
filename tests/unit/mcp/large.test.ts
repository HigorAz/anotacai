import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { serializeMeeting } from '../../../src/core/meetingFile/format.ts';
import { createTools, type Tools } from '../../../src/mcp/tools.ts';
import { FRONT } from '../core/meetingFile/samples.ts';
import { type Folder, notesFolder } from './folder.ts';

// The full size with ANOTACAI_SEEDS, as for other long tests.
const COUNT = process.env.ANOTACAI_SEEDS === undefined ? 800 : 5000;
const WORDS =
  'plan review budget contract harbour team launch question answer decision risk owner date number report'.split(
    ' ',
  );

let at: Folder;
let tools: Tools;
beforeAll(() => {
  at = notesFolder();
  for (let i = 0; i < COUNT; i++) {
    const day = new Date(Date.UTC(2020, 0, 1) + i * 8 * 3600_000).toISOString();
    const dir = join(at.folder, day.slice(0, 7));
    mkdirSync(dir, { recursive: true });
    const words = (n: number) =>
      Array.from({ length: n }, (_, k) => `${WORDS[(i * 7 + k * 13) % WORDS.length]}${(i + k) % 40}`).join(
        ' ',
      );
    writeFileSync(
      join(dir, `${day.slice(0, 10)} ${i}.md`),
      serializeMeeting(
        {
          ...FRONT,
          id: `m${i}`,
          title: i === 17 ? 'Unicorn meeting' : `Weekly ${words(3)}`,
          start: day,
          end: day,
        },
        {
          Summary: words(150),
          'My notes': words(150),
          'Action items': i % 100 === 0 ? '- [ ] send it' : '',
          Transcript: Array.from(
            { length: 40 },
            (_, k) => `[10:00:${String(k).padStart(2, '0')}] Me: ${words(8)}`,
          ).join('\n'),
        },
      ),
    );
  }
  tools = createTools({ folder: at.folder, now: () => new Date('2026-11-24T18:00:00Z'), clock: processor });
}, 120_000);
afterAll(() => at.remove(), 120_000);

/** Milliseconds of processor time, which other programs and a computer that sleeps do not change. */
const processor = (): number => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};
const timed = async (name: string, args: object): Promise<{ ms: number; text: string }> => {
  const start = processor();
  const { text, isError } = await tools.call(name, args);
  expect(isError).toBe(false);
  return { ms: Math.round(processor() - start), text };
};

test('many meetings: each call ends soon, and the oldest is found when all were read', async () => {
  const before = process.memoryUsage().heapUsed;
  const took: Record<string, number> = {};
  const first = await timed('search_meetings', { query: 'unicorn' });
  took.first = first.ms;
  let last = first;
  let calls = 1;
  while (last.text.includes('not searched') && calls < 60) {
    last = await timed('search_meetings', { query: 'unicorn' });
    calls++;
  }
  expect(last.text).toContain('id: m17');
  took.warm = (await timed('search_meetings', { query: 'plan review' })).ms;
  took.quoted = (await timed('search_meetings', { query: '"unicorn meeting"', to: '2020-03-01' })).ms;
  took.quotedAll = (await timed('search_meetings', { query: '"no such words"' })).ms;
  took.list = (await timed('search_meetings', {})).ms;
  took.get = (await timed('get_meeting', { id: 'm17', include_transcript: true })).ms;
  const items = await timed('list_action_items', {});
  took.items = items.ms;
  expect(items.text).toContain(`${COUNT / 100} open action items`);
  const heap = Math.round((process.memoryUsage().heapUsed - before) / 1e6);
  // Wide limits, for slow computers. The time limit itself is tested with a clock of its own.
  for (const ms of Object.values(took)) expect(ms).toBeLessThan(15_000);
  expect(heap).toBeLessThan(500);
}, 240_000);

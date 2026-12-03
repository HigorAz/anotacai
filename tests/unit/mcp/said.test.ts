import { expect, test } from 'vitest';
import { saidWith } from '../../../src/mcp/said.ts';

const transcript = Array.from(
  { length: 2000 },
  (_, i) => `[10:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:00] Speaker ${i % 2}: zebra number ${i}`,
).join('\n');

test('what is shown of a transcript is looked for only while there is time, and it is told', async () => {
  let looks = 0;
  const part = await saidWith(transcript, 'zebra', 3, 300, () => ++looks < 2);
  expect(part.whole).toBe(false);
  expect(looks).toBe(2);
  expect(part.count).toBeLessThan(2000);
  expect(part.lines).toHaveLength(3);
  const all = await saidWith(transcript, 'zebra', 3, 300);
  expect(all).toMatchObject({ whole: true, count: 2000 });
});

test('a word far into a long chunk is shown with the words around it, also in a script without spaces', async () => {
  const ja = `[10:00:00] Me: ${'あ'.repeat(400)}会議${'い'.repeat(400)}`;
  const [shown] = (await saidWith(ja, '会議', 3, 300)).lines;
  expect(shown).toContain('会議');
  expect(shown?.startsWith('[10:00:00] Me: …')).toBe(true);
  expect(shown?.length).toBeLessThanOrEqual(300);
  const en = `[10:00:00] Me: ${'word '.repeat(300)}harbour ${'more '.repeat(300)}`;
  const [line] = (await saidWith(en, 'harbour', 3, 300)).lines;
  expect(line).toMatch(/^\[10:00:00\] Me: ….* harbour .*…$/);
  expect(line?.length).toBeLessThanOrEqual(300);
});

import { dirname } from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { expect, test } from 'vitest';
import { createTools } from '../../../src/mcp/tools.ts';
import { notesFolder } from './folder.ts';

setFlagsFromString('--expose-gc');
const collect = runInNewContext('gc') as () => void;
const heap = async (): Promise<number> => {
  for (let i = 0; i < 4; i++) {
    await turn();
    collect();
  }
  return process.memoryUsage().heapUsed / 1e6;
};

test('transcripts are not kept between calls', async () => {
  const at = notesFolder();
  // With characters of two bytes, as any file may have.
  const line = '[15:00:01] Me: words that are said in this meeting \u2713\n';
  for (let i = 0; i < 50; i++) {
    at.meeting(
      `identifier-of-meeting-${i}`,
      { title: `A title that is long enough ${i}` },
      {
        Summary: `${i * 7919}averylongwordthatisnotcopied and more`,
        'Action items': `- [ ] send the document that is needed ${i} (Ana Souza da Silva)`,
        'My notes': 'a note',
        Transcript: line.repeat(4000),
      },
    );
  }
  const before = await heap();
  const tools = createTools({
    folder: at.folder,
    now: () => new Date('2026-11-24T18:00:00Z'),
    clock: () => 0,
  });
  for (const query of ['document', '"words that are said"']) await tools.call('search_meetings', { query });
  await tools.call('list_action_items', {});
  const kept = (await heap()) - before;
  expect((await tools.call('search_meetings', { query: `${5 * 7919}averylongword` })).text).toContain(
    'id: identifier',
  );
  expect(kept).toBeLessThan(2.5); // the files are 10 MB of text, in characters of two bytes
  at.remove();
}, 120_000);

test('the index does not keep the starts of the files it reads', async () => {
  const at = notesFolder();
  for (let i = 0; i < 400; i++) {
    at.meeting(
      `identifier-of-meeting-${i}`,
      { title: `A title that is long enough ${i}` },
      { 'My notes': 'x \n'.repeat(8000) },
    );
  }
  const tools = createTools({ folder: at.folder, now: () => new Date('2026-11-24T18:00:00Z') });
  await createTools({ folder: dirname(at.agendaPath), now: () => new Date() }).call('get_meeting', {
    id: 'none',
  }); // loads the code
  const before = await heap();
  await tools.call('get_meeting', { id: 'none' });
  expect((await heap()) - before).toBeLessThan(3); // they are 6.5 MB
  at.remove();
}, 120_000);

test('briefs are not kept between calls', async () => {
  const at = notesFolder();
  for (let i = 0; i < 300; i++) {
    at.put(
      `briefs/b${i}.md`,
      `---\nbrief_for: "identifier-of-event-${i}"\n---\n${'words of a brief\n'.repeat(2500)}`,
    );
  }
  const tools = createTools({ folder: at.folder, now: () => new Date('2026-11-24T18:00:00Z') });
  const other = createTools({ folder: dirname(at.agendaPath), now: () => new Date() });
  await other.call('get_brief', { id: 'none' }); // loads the code
  const before = await heap();
  expect((await tools.call('get_brief', { id: 'identifier-of-event-7' })).isError).toBe(false);
  expect((await heap()) - before).toBeLessThan(3); // they are 13 MB
  at.remove();
}, 120_000);

test('words, action items and all there is of them are kept only up to a size', async () => {
  const at = notesFolder();
  for (let i = 0; i < 30; i++) {
    const words = Array.from({ length: 4000 }, (_, k) => `w${i.toString(36)}q${k.toString(36)}`).join(' ');
    at.meeting(
      `m${i}`,
      {},
      { 'My notes': words, 'Action items': '- [ ] an action item that is long enough\n'.repeat(4000) },
    );
  }
  const tools = createTools({
    folder: at.folder,
    now: () => new Date('2026-11-24T18:00:00Z'),
    clock: () => 0,
    maxMemory: 10_000_000,
  });
  await createTools({ folder: dirname(at.agendaPath), now: () => new Date() }).call('search_meetings', {
    query: 'x',
  });
  const before = await heap();
  const { text } = await tools.call('search_meetings', { query: 'nothing' });
  expect(text).toMatch(/Not searched: 2\d older notes/);
  // 10 MB for words and 50,000 items, where all of it would be 80 MB and 120,000.
  expect((await heap()) - before).toBeLessThan(30);
  at.remove();
}, 120_000);

import { expect, test } from 'vitest';
import { renderTranscript, serializeMeeting } from '../../../../src/core/meetingFile/format.ts';
import { readOwnedSection } from '../../../../src/core/meetingFile/sections.ts';
import { type ChunkWork, transcriptChunks } from '../../../../src/core/meetingFile/transcriptChunks.ts';
import type { Phrase } from '../../../../src/shared/types.ts';
import { FRONT } from './samples.ts';

const said = (
  start: number,
  text: string,
  speaker = 'Ana Souza',
  channel: Phrase['channel'] = 'others',
): Phrase => ({
  channel,
  speaker,
  start,
  end: start + 2,
  text,
});
/** A Transcript section as the app writes it and reads it back. */
const section = (phrases: Phrase[]): string =>
  readOwnedSection(
    serializeMeeting(FRONT, { Transcript: renderTranscript('2026-11-24T15:00:00-03:00', phrases) }),
    'Transcript',
  );

test('lines of one speaker that follow each other are one chunk, with the time of the first', () => {
  const chunks = transcriptChunks(
    section([
      said(1, 'bom dia a todos'),
      said(4, 'vamos falar do orçamento'),
      said(9, 'I have the numbers', 'Me', 'me'),
      said(70, 'e o contrato?'),
    ]),
  );
  expect(chunks).toEqual([
    { time: '00:00:01', speaker: 'Ana Souza', said: 'bom dia a todos vamos falar do orçamento' },
    { time: '00:00:09', speaker: 'Me', said: 'I have the numbers' },
    { time: '00:01:10', speaker: 'Ana Souza', said: 'e o contrato?' },
  ]);
});

test('lines of one speaker with pauses between them are cut into chunks of a few lines', () => {
  // 5 s apart: a pause of 3 s between phrases, so each is a line (paragraphs.ts).
  const phrases = Array.from({ length: 20 }, (_, i) => said(i * 5, `frase número ${i}`));
  const chunks = transcriptChunks(section(phrases));
  expect(chunks.map((c) => c.time)).toEqual(['00:00:00', '00:00:30', '00:01:00', '00:01:30']);
  expect(chunks.map((c) => c.said).join(' ')).toBe(phrases.map((p) => p.text).join(' '));
});

test('a paragraph is one chunk, whole, also when it is long', () => {
  // Four phrases one after the other: one line of some 1,900 characters (paragraphs.ts).
  const text = section(Array.from({ length: 4 }, (_, i) => said(i * 3, 'palavra '.repeat(60))));
  expect(text.split('\n')).toHaveLength(1);
  const chunks = transcriptChunks(text);
  expect(chunks).toHaveLength(1);
  expect(chunks[0]?.said).toBe(Array.from({ length: 4 }, () => 'palavra '.repeat(60).trim()).join(' '));
  // Two such paragraphs of one speaker, after a pause: two chunks, since two do not fit in one.
  const two = section([
    ...Array.from({ length: 2 }, (_, i) => said(i * 3, 'palavra '.repeat(60))),
    said(20, 'outra '.repeat(80)),
  ]);
  expect(transcriptChunks(two).map((c) => c.time)).toEqual(['00:00:00', '00:00:20']);
});

test('paragraphs: a blank line ends a chunk, and a line without a time goes on the one before', () => {
  const text = [
    '[10:00:01] Ana Souza: first part',
    'that goes on here',
    '',
    '[10:00:30] Ana Souza: another paragraph',
    '',
    '',
    '[10:01:00] Me: mine',
  ].join('\n');
  expect(transcriptChunks(text)).toEqual([
    { time: '10:00:01', speaker: 'Ana Souza', said: 'first part that goes on here' },
    { time: '10:00:30', speaker: 'Ana Souza', said: 'another paragraph' },
    { time: '10:01:00', speaker: 'Me', said: 'mine' },
  ]);
  // A line with no time before it has no place to be told.
  expect(transcriptChunks('no time here\n[10:00:01] Me: yes')).toEqual([
    { time: '10:00:01', speaker: 'Me', said: 'yes' },
  ]);
  expect(transcriptChunks('')).toEqual([]);
});

test('a line past a day of recording keeps its time and speaker out of what is said', () => {
  const chunks = transcriptChunks(section([said(25 * 3600 + 5, 'still here', 'Ana Souza')]));
  expect(chunks).toEqual([{ time: '25:00:05', speaker: 'Ana Souza', said: 'still here' }]);
});

test('a name with a colon in it is cut where renderTranscript ends it', () => {
  const chunks = transcriptChunks(section([said(5, 'what: is said', 'Speaker: 3')]));
  expect(chunks).toEqual([{ time: '00:00:05', speaker: 'Speaker 3', said: 'what: is said' }]);
});

test('text pasted into the section costs work as its length, not more: what goes on a chunk is kept to its room', () => {
  const pasted = `[10:00:01] Me: the start\n${'a line of plain text that is not a transcript line\n'.repeat(200_000)}`;
  const start = performance.now();
  const chunks = transcriptChunks(pasted);
  const took = performance.now() - start;
  expect(chunks).toHaveLength(1);
  expect(chunks[0]?.said.startsWith('the start a line of plain text')).toBe(true);
  expect(chunks[0]?.said.length).toBeLessThanOrEqual(700);
  // Measured some 30 ms; copying the chunk again for each line took minutes.
  expect(took).toBeLessThan(5000);
});

test('chunks stop once they hold as much as was asked for, and one long line is kept to its room', () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `[10:00:00] Speaker ${i % 2}: ${'w'.repeat(99)}`);
  const some = transcriptChunks(lines.join('\n'), 5000);
  expect(some.length).toBeGreaterThanOrEqual(50);
  expect(some.length).toBeLessThanOrEqual(51);
  const [one] = transcriptChunks(`[10:00:00] Me: ${'word '.repeat(200_000)}`);
  expect(one?.said.length).toBeLessThanOrEqual(2400);
});

test('the work of chunking grows with the lines, not with what was taken before: each line is looked at once', () => {
  const untimed = 'a line of plain text that is not a transcript line';
  for (const count of [1000, 100_000]) {
    const work: ChunkWork = { lines: 0, taken: 0 };
    const chunks = transcriptChunks(
      `[10:00:01] Me: the start\n${`${untimed}\n`.repeat(count)}`,
      undefined,
      work,
    );
    expect(chunks).toHaveLength(1);
    expect(work.lines).toBe(count + 1); // the timed line and the others
    // What was taken is the chunk's room, whatever the number of lines after it.
    expect(work.taken).toBeLessThanOrEqual(700);
  }
});

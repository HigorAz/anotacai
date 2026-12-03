import { transcriptLine } from './sections.ts';

/** A stretch of talk of one speaker, with the time of its first line. */
export type Chunk = { time: string; speaker: string; said: string };

/** Lines of one speaker that are one chunk at most, and characters, after which the next line starts another. */
const MAX_CHUNK_LINES = 6;
const MAX_CHUNK = 700;
/** Characters of one line that are kept: a paragraph of one speaker is some 1,800 at most. */
const MAX_LINE = 2400;
/** Characters of a speaker's name that are kept. */
const MAX_SPEAKER = 200;

type Open = { time: string; speaker: string; parts: string[]; length: number; lines: number };

/**
 * The chunks of a Transcript section as readMeeting gives it, until they hold `max` characters of what was said. A
 * chunk is one paragraph (lines between blank lines), or a few lines of one speaker that follow each other,
 * whichever ends first. A line that is not a transcript line (one that goes on from the line before it, or text the
 * owner put there) belongs to the chunk it follows, as far as there is room in it (MAX_CHUNK); before any
 * transcript line it is left out, since it has no time. Each line is looked at once, so the work grows with the
 * text, whatever is in it.
 */
/** What chunking did: lines looked at, and characters taken into chunks. For tests of how the work grows. */
export type ChunkWork = { lines: number; taken: number };

export function transcriptChunks(
  transcript: string,
  max = Number.POSITIVE_INFINITY,
  work: ChunkWork = { lines: 0, taken: 0 },
): Chunk[] {
  const chunks: Chunk[] = [];
  let total = 0;
  let open: Open | undefined;
  const close = (): void => {
    if (open !== undefined && open.length > 0) {
      chunks.push({ time: open.time, speaker: open.speaker, said: open.parts.join(' ') });
      total += open.length;
    }
    open = undefined;
  };
  for (let from = 0; from < transcript.length && total < max; ) {
    const end = transcript.indexOf('\n', from);
    const to = end === -1 ? transcript.length : end;
    const line = transcript.slice(from, Math.min(to, from + MAX_LINE + MAX_SPEAKER + 20));
    from = to + 1;
    work.lines++;
    if (line.trim() === '') {
      close();
      continue;
    }
    const read = transcriptLine(line);
    if (read === undefined) {
      const room = open === undefined ? 0 : Math.max(0, MAX_CHUNK - open.length);
      const more = line.trim().slice(0, room);
      if (open !== undefined && more !== '') {
        open.parts.push(more);
        open.length += more.length + 1;
        work.taken += more.length;
      }
      continue;
    }
    const said = read.said.trim().slice(0, MAX_LINE);
    work.taken += said.length;
    const fits =
      open !== undefined &&
      open.speaker === read.speaker.slice(0, MAX_SPEAKER) &&
      open.lines < MAX_CHUNK_LINES &&
      open.length + said.length <= MAX_CHUNK;
    if (open !== undefined && fits) {
      open.parts.push(said);
      open.length += said.length + 1;
      open.lines++;
    } else {
      close();
      open = {
        time: read.time,
        speaker: read.speaker.slice(0, MAX_SPEAKER),
        parts: [said],
        length: said.length + 1,
        lines: 1,
      };
    }
  }
  close();
  return chunks;
}

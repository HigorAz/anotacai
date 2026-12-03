import { closeSync, fstatSync, readSync } from 'node:fs';
import { join } from 'node:path';
import type { Channel } from '../../shared/types.ts';
import { type DiskIo, onDisk, realDisk, retryBusy, writeAll } from './disk.ts';

// gaps.jsonl, in a session's folder: where the recording does not follow real time or a channel has none of its
// own audio. One JSON line for each mark. A gap is marked when it begins, so that a crash in it leaves something,
// and again when it ends, with the same number: the later line holds all of it and counts. One that was over
// when it was noticed has one line.
//
// channel: 'both' when the session clock did not follow real time: a pause, a sleep, a stall of the app.
// Otherwise the channel that has silence of ours there: lost, late, or not up yet (start). Marks may overlap.
// offset: the place on the session clock, in samples. start and end: wall times. realMs: how long it really was,
// which does not depend on the wall clock. written: how many samples of it are in the session's time.
//
// The time of a place on the session clock is the session's start, plus the place, plus for each earlier mark of
// 'both' what was real and not written.

const REASONS = ['pause', 'sleep', 'stall', 'lost', 'late', 'start'] as const;
export type GapReason = (typeof REASONS)[number];
export type GapMark = {
  gap: number;
  channel: Channel | 'both';
  reason: GapReason;
  offset: number;
  start: string;
  end?: string;
  realMs?: number;
  written?: number;
};
export type Moment = { wall: number; mono: number }; // the same moment on both clocks, in milliseconds

export const GAPS = 'gaps.jsonl';

// The gaps of one session. Each channel, and both together, has one open at most.
export class GapLog {
  readonly #open = new Map<GapMark['channel'], { mark: GapMark; mono: number }>();
  #count = 0;

  isOpen(channel: GapMark['channel']): boolean {
    return this.#open.has(channel);
  }

  open(
    channel: GapMark['channel'],
    reason: GapReason,
    offset: number,
    { wall, mono }: Moment,
  ): GapMark | undefined {
    if (this.isOpen(channel)) return undefined;
    const mark: GapMark = { gap: ++this.#count, channel, reason, offset, start: iso(wall) };
    this.#open.set(channel, { mark, mono });
    return mark;
  }

  // offset: where the session clock is when it ends.
  close(channel: GapMark['channel'], offset: number, { wall, mono }: Moment): GapMark | undefined {
    const open = this.#open.get(channel);
    if (!open) return undefined;
    this.#open.delete(channel);
    const written = Math.max(0, offset - open.mark.offset);
    return { ...open.mark, end: iso(wall), realMs: Math.max(0, Math.round(mono - open.mono)), written };
  }
}

// Adds a line for each mark and flushes them. When it throws, none of them counts and they can be added again.
export function appendGaps(dir: string, marks: readonly GapMark[], io: DiskIo = realDisk): void {
  if (marks.length === 0) return;
  onDisk('noting a gap', () => {
    const fd = retryBusy(io, () => io.openEnd(join(dir, GAPS)));
    try {
      const { size } = fstatSync(fd);
      const text = marks.map((m) => `${JSON.stringify(m)}\n`).join('');
      try {
        writeAll(io, fd, Buffer.from(endsLine(fd, size) ? text : `\n${text}`), size);
      } catch (e) {
        try {
          io.truncate(fd, size);
        } catch {
          // a broken line stays; reading skips it
        }
        throw e;
      }
    } finally {
      closeSync(fd);
    }
  });
}

// The newest mark of each gap, in the order they began. Lines that are none are skipped; a file that cannot be
// read has none.
export function readGaps(dir: string, io: DiskIo = realDisk): GapMark[] {
  const marks = new Map<number, GapMark>();
  for (const line of textOf(dir, io).split('\n')) {
    const mark = parse(line);
    if (mark) marks.set(mark.gap, mark);
  }
  return [...marks.values()];
}

function textOf(dir: string, io: DiskIo): string {
  try {
    return retryBusy(io, () => io.read(join(dir, GAPS)));
  } catch {
    return '';
  }
}

function endsLine(fd: number, size: number): boolean {
  const last = Buffer.alloc(1);
  return size === 0 || (readSync(fd, last, 0, 1, size - 1) === 1 && last[0] === 10);
}

function parse(line: string): GapMark | undefined {
  try {
    const m: unknown = JSON.parse(line);
    return isMark(m) ? m : undefined;
  } catch {
    return undefined;
  }
}

function isMark(value: unknown): value is GapMark {
  if (typeof value !== 'object' || value === null) return false;
  const m = value as Record<string, unknown>;
  const count = (v: unknown, from: number) => Number.isSafeInteger(v) && (v as number) >= from;
  return (
    count(m.gap, 1) &&
    ['me', 'others', 'both'].includes(m.channel as string) &&
    (REASONS as readonly unknown[]).includes(m.reason) &&
    count(m.offset, 0) &&
    typeof m.start === 'string' &&
    (m.end === undefined || typeof m.end === 'string') &&
    (m.realMs === undefined || count(m.realMs, 0)) &&
    (m.written === undefined || count(m.written, 0))
  );
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

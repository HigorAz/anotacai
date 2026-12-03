import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { BriefWriter, readBriefId } from '../../../../src/core/claude/brief.ts';
import { MeetingFileError } from '../../../../src/core/meetingFile/errors.ts';
import {
  parseMeeting,
  readId,
  serializeMeeting,
  updateFront,
} from '../../../../src/core/meetingFile/format.ts';
import { MAX_FRONT_BYTES, parseYaml } from '../../../../src/core/meetingFile/frontmatter.ts';
import { buildIndex, readMeeting } from '../../../../src/core/meetingFile/index.ts';
import { MeetingWriter } from '../../../../src/core/meetingFile/writer.ts';
import { PACE } from '../../pace.ts';
import { event } from '../calendar/make.ts';
import { processorTime } from '../claude/nasty.ts';
import { FRONT } from './samples.ts';

const LONG = 'frontmatter-too-long';
const code = (work: () => unknown): string => {
  try {
    work();
  } catch (e) {
    if (e instanceof MeetingFileError) return e.code;
    throw e;
  }
  return 'no error';
};

/** A meeting file whose frontmatter, with both lines of dashes, has this many bytes. */
function sized(bytes: number, eol = '\n'): string {
  const of = (title: string) => serializeMeeting({ ...FRONT, title }, {}).replaceAll('\n', eol);
  const front = (text: string) =>
    Buffer.byteLength(text.slice(0, text.indexOf(`${eol}---${eol}`) + 3 + 2 * eol.length));
  const text = of('x').replace('title: x', () => `title: ${'x'.repeat(1 + bytes - front(of('x')))}`);
  expect(front(text)).toBe(bytes);
  return text;
}
const hostile = `---\nid: ${FRONT.id}\n${']'.repeat(100_000)}\n---\nbody\n`;

test('frontmatter of 64 KB is parsed on every path, one byte more on none', () => {
  expect(MAX_FRONT_BYTES).toBe(64 * 1024);
  for (const eol of ['\n', '\r\n']) {
    const fits = sized(MAX_FRONT_BYTES, eol);
    expect(parseMeeting(fits).front.id).toBe(FRONT.id);
    expect(readId(fits)).toEqual({ id: FRONT.id, broken: false });
    expect(updateFront(fits, { summary: 'off' })).toBe(fits.replace('summary: pending', 'summary: off'));
    const long = sized(MAX_FRONT_BYTES + 1, eol);
    expect(code(() => parseMeeting(long))).toBe(LONG);
    expect(code(() => updateFront(long, { summary: 'off' }))).toBe(LONG);
    expect(readId(long)).toEqual({ id: FRONT.id, broken: true, tooLong: true });
  }
  expect(code(() => parseYaml('x'.repeat(MAX_FRONT_BYTES + 1)))).toBe(LONG);
});

test('the limit is in bytes, not characters', () => {
  const text = sized(MAX_FRONT_BYTES).replace('title: x', 'title: \u00e3');
  expect(code(() => parseMeeting(text))).toBe(LONG);
});

test('a change for which the owner left no room is refused', () => {
  const text = sized(MAX_FRONT_BYTES - 3);
  expect(updateFront(text, { summary: 'off' }).length).toBeLessThan(text.length);
  expect(code(() => updateFront(text, { speakers: [...FRONT.speakers, 'Bruno Lima'] }))).toBe(LONG);
  expect(
    code(() =>
      updateFront(sized(MAX_FRONT_BYTES - 1), { join_url: `https://example.com/${'y'.repeat(1400)}` }),
    ),
  ).toBe(LONG);
  // Only the lines of dashes make these too long.
  expect(code(() => updateFront(text, { languages: ['pt', 'en123'] }))).toBe('no error');
  expect(code(() => updateFront(text, { languages: ['pt', 'en1234'] }))).toBe(LONG);
});

test('hostile frontmatter takes little time on every path', () => {
  const inside = `---\nid: a\n${']'.repeat(60_000)}\n---\n`;
  for (const text of [hostile, inside]) {
    for (const work of [parseMeeting, readId, readBriefId, (t: string) => updateFront(t, { title: 'x' })]) {
      const time = processorTime(() => {
        try {
          work(text);
        } catch {}
      });
      expect(time).toBeLessThan((text === hostile ? 200 : 1500) * PACE);
    }
  }
});

test('the event of a brief is still known when its frontmatter is too long', () => {
  const front = (more: string) => `---\nbrief_for: "a"\nmine: ${more}\n---\n`;
  expect(readBriefId(front('x'.repeat(70_000)))).toBe('a');
  expect(readBriefId(front(']'.repeat(100_000)))).toBe('a');
  expect(readBriefId(`---\nbrief_for: "${'x'.repeat(70_000)}"\n---\n`)).toBeUndefined();
});

let folder: string;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'anotacai-cap-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test('the writer, the index and the reader of one meeting give the same reason', async () => {
  const path = join(folder, 'a.md');
  const text = sized(MAX_FRONT_BYTES + 1);
  writeFileSync(path, text);
  const reason =
    'The block between the two --- lines at the top is longer than 64 KB. Such a file is left as it is: it is not read, and nothing is written to it.';
  expect(await new MeetingWriter(folder).update(FRONT.id, { front: { summary: 'off' } })).toEqual({
    ok: false,
    code: LONG,
    path,
    warning: reason,
  });
  expect(await new MeetingWriter(folder).writeTranscript(FRONT.id, [], FRONT.start)).toMatchObject({
    code: LONG,
  });
  expect(await buildIndex(folder)).toEqual({ meetings: [], skipped: [{ path, reason }] });
  expect(await readMeeting(path)).toEqual({ ok: false, reason });
  expect(readFileSync(path, 'utf8')).toBe(text);
});

test('one file that is too long does not stop the others', async () => {
  writeFileSync(join(folder, 'long.md'), hostile.replace(FRONT.id, 'other'));
  writeFileSync(join(folder, 'a.md'), serializeMeeting(FRONT, {}));
  expect(await new MeetingWriter(folder).update(FRONT.id, { sections: { Summary: 'x' } })).toMatchObject({
    ok: true,
  });
  mkdirSync(join(folder, 'briefs'));
  writeFileSync(join(folder, 'briefs', 'b.md'), hostile);
  const e = event('A', '2026-11-24T15:00:00Z', '2026-11-24T16:00:00Z');
  expect(await new BriefWriter(folder).write(e, 'x', 'UTC')).toMatchObject({ ok: true, changed: true });
});

import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { saveImage } from '../../../src/core/meetingFile/imageFiles.ts';
import { imageLine, MAX_IMAGES } from '../../../src/core/meetingFile/images.ts';
import {
  MAX_READ_BYTES,
  MAX_SENT_BASE64,
  MAX_SENT_IMAGE_BASE64,
  MAX_SENT_IMAGES,
  MAX_SENT_SIDE,
} from '../../../src/mcp/pictures.ts';
import { png } from '../core/meetingFile/png.ts';
import { blockOf, type Client, type Content, connect } from './client.ts';
import { type Folder, notesFolder } from './folder.ts';

// get_meeting with include_images: the pictures pasted into the live notes, made here by the app's own writer
// (saveImage) and pointed at by the app's own line (imageLine), as a recording makes them.

const onWindows = process.platform === 'win32';
const ID = '20261124-150000-a1b2c3';
const MB = 1024 * 1024;

let at: Folder;
let client: Client;
beforeEach(async () => {
  at = notesFolder();
  client = await connect({ folder: at.folder, agendaPath: at.agendaPath, random: () => 'f'.repeat(32) });
});
afterEach(async () => {
  await client.close();
  at.remove();
});

/** Saves an image of meeting `id` as the live window does, and gives its line of the notes. */
async function paste(
  seconds: number,
  bytes: Buffer = png(4, 3),
  id = ID,
): Promise<{ name: string; line: string }> {
  const saved = await saveImage(at.folder, id, seconds, bytes);
  if (!saved.ok) throw new Error(saved.code);
  return { name: saved.name, line: imageLine(id, saved.name, seconds) };
}

const withNotes = (notes: string, id = ID): string =>
  at.meeting(id, { title: 'Budget review' }, { Summary: 'the summary', 'My notes': notes });

const texts = (content: Content[]): string[] => content.flatMap((c) => (c.type === 'text' ? [c.text] : []));
const images = (content: Content[]): Extract<Content, { type: 'image' }>[] =>
  content.flatMap((c) => (c.type === 'image' ? [c] : []));
/** The names of the images in a result, by the line before each. */
const sentNames = (content: Content[]): string[] =>
  content.flatMap((c, i) => {
    const next = content[i + 1];
    if (c.type !== 'text' || next?.type !== 'image') return [];
    return [/^Image \d+ of \d+: (\S+),/.exec(c.text)?.[1] ?? '?'];
  });
const asked = async (args: object) => {
  const got = await client.content('get_meeting', { id: ID, include_images: true, ...args });
  expect(got.isError).toBe(false);
  return got.content;
};
/** The line that says what was sent and what was left out. */
const summary = (content: Content[]): string => texts(content)[1] ?? '';

test('without include_images, or with it false, the result is its one text as before', async () => {
  const first = await paste(790);
  withNotes(`before\n${first.line}\nafter`);
  const before = await client.call('get_meeting', { id: ID });
  for (const args of [{ id: ID }, { id: ID, include_images: false }]) {
    const got = await client.content('get_meeting', args);
    expect(got).toEqual({ content: [{ type: 'text', text: before.text }], isError: false });
  }
  // What today's server answers for this meeting: the same text, with the line as text.
  expect(blockOf(before.text).inside).toContain(`## My notes\nbefore\n${first.line}\nafter`);
  // And asked for, the text is still the same first, with the images after it.
  const content = await asked({});
  expect(content[0]).toEqual({ type: 'text', text: before.text });
});

test('the images the notes point at are sent as PNG, in the order of the lines, each after its name and time', async () => {
  const early = await paste(790, png(4, 3));
  const late = await paste(3725, png(2, 5));
  // The owner moved the later one up: the order of the lines counts, not of the names.
  withNotes(`${late.line}\nsome words\n${early.line}`);
  const content = await asked({});
  expect(content.map((c) => c.type)).toEqual(['text', 'text', 'text', 'image', 'text', 'image']);
  expect(summary(content)).toBe('2 images are sent, in the order of the notes.');
  expect(texts(content)[2]).toBe(
    `Image 1 of 2: ${late.name}, pasted at 01:02:05 of the recording; its line in My notes ends with this name.`,
  );
  expect(texts(content)[3]).toContain(`Image 2 of 2: ${early.name}, pasted at 00:13:10 of the recording`);
  const sent = images(content);
  expect(sent.map((i) => i.mimeType)).toEqual(['image/png', 'image/png']);
  expect(sent.map((i) => Buffer.from(i.data, 'base64'))).toEqual([png(2, 5), png(4, 3)]);
});

test('a picture whose line was deleted from the notes is not sent, nor named', async () => {
  const kept = await paste(10);
  const gone = await paste(20);
  withNotes(`${kept.line}\nthe other line was taken away`);
  const content = await asked({});
  expect(sentNames(content)).toEqual([kept.name]);
  expect(JSON.stringify(content)).not.toContain(gone.name);
});

test('a line typed by hand that points elsewhere is never read', async () => {
  // A real image of another meeting, and files beside the notes folder and in it.
  const other = await paste(1, png(3, 3), 'other-meeting');
  writeFileSync(join(at.root, 'outside.png'), png(2, 2));
  at.put('inside.png', png(2, 2));
  withNotes(
    [
      `![x](images/other-meeting/${other.name})`,
      `![x](images/${ID}/../other-meeting/${other.name})`,
      '![x](../outside.png)',
      `![x](${join(at.root, 'outside.png')})`,
      '![x](inside.png)',
      `![x](file://${join(at.root, 'outside.png')})`,
      `![x](images/${ID}/../../inside.png)`,
      `![x](images/${ID}/000001-1.png/../../../outside.png)`,
      `see images/${ID}/000001-1.png`, // not a line of the app's form
    ].join('\n'),
  );
  const content = await asked({});
  expect(content).toHaveLength(2);
  expect(summary(content)).toBe('The notes point at no images of this meeting.');
});

test('the id is the meeting own, by the app rule: an id that cannot name a folder reads no image', async () => {
  for (const id of ['con', 'a.b', '-lead']) {
    mkdirSync(join(at.folder, 'images', id), { recursive: true });
    writeFileSync(join(at.folder, 'images', id, '000001-1.png'), png(2, 2));
    withNotes(`[00:00:01] ![screenshot](images/${id}/000001-1.png)`, id);
    const got = await client.content('get_meeting', { id, include_images: true });
    expect(got.isError, id).toBe(false);
    expect(images(got.content), id).toEqual([]);
    expect(summary(got.content), id).toBe('The notes point at no images of this meeting.');
  }
});

test.skipIf(onWindows)(
  'a link, a folder, a pipe and a file over 15 MB under the name of an image are not read; they are named',
  async () => {
    const real = await paste(1);
    const folder = join(at.folder, 'images', ID);
    writeFileSync(join(at.root, 'secret.png'), png(2, 2));
    symlinkSync(join(at.root, 'secret.png'), join(folder, '000002-1.png'));
    mkdirSync(join(folder, '000003-1.png'));
    execFileSync('mkfifo', [join(folder, '000004-1.png')]);
    writeFileSync(join(folder, '000005-1.png'), png(2, 2));
    truncateSync(join(folder, '000005-1.png'), 16 * MB);
    const names = ['000002-1.png', '000003-1.png', '000004-1.png', '000005-1.png', '000006-1.png'];
    withNotes(
      [real.line, ...names.map((n, i) => `[00:00:0${i + 2}] ![screenshot](images/${ID}/${n})`)].join('\n'),
    );
    const content = await asked({});
    expect(sentNames(content)).toEqual([real.name]);
    expect(summary(content)).toBe(
      `1 image is sent, in the order of the notes. Left out, missing, empty, not a plain file, or larger than 15 MB: ${names.join(', ')}.`,
    );
  },
);

test.skipIf(onWindows)('an images folder that is a link is not read through', async () => {
  const real = await paste(1);
  const away = join(at.root, 'away');
  renameSync(join(at.folder, 'images'), away);
  symlinkSync(away, join(at.folder, 'images'));
  withNotes(real.line);
  const content = await asked({});
  expect(images(content)).toEqual([]);
  expect(summary(content)).toContain(`missing, empty, not a plain file, or larger than 15 MB: ${real.name}.`);
});

test('a file that is not a PNG by its header, or says a size past the limits, is not sent', async () => {
  const text = await paste(1, Buffer.from('not a picture at all, but long enough to have a header'));
  const huge = await paste(2, png(2, 2, { width: 100_000, height: 100_000 }));
  const good = await paste(3);
  withNotes([text.line, huge.line, good.line].join('\n'));
  const content = await asked({});
  expect(sentNames(content)).toEqual([good.name]);
  expect(summary(content)).toContain(
    `Left out, not a PNG the app could have saved: ${text.name}, ${huge.name}.`,
  );
});

test(`at most ${MAX_SENT_IMAGES} images are sent; the others are named`, async () => {
  const all = [];
  for (let i = 0; i < MAX_SENT_IMAGES + 2; i++) all.push(await paste(i * 60));
  withNotes(all.map((p) => p.line).join('\n'));
  const content = await asked({});
  expect(sentNames(content)).toEqual(all.slice(0, MAX_SENT_IMAGES).map((p) => p.name));
  expect(summary(content)).toBe(
    `${MAX_SENT_IMAGES} images are sent, in the order of the notes. Left out, past the limit of ${MAX_SENT_IMAGES} images in one result: ${all
      .slice(MAX_SENT_IMAGES)
      .map((p) => p.name)
      .join(', ')}.`,
  );
});

/** A PNG of exactly `bytes` bytes: a small picture and data after its end, as a file may have. */
const sized = (bytes: number): Buffer =>
  Buffer.concat([png(2, 2), Buffer.alloc(bytes - png(2, 2).length, 7)]);

test('the count of one result stays at most 20, past which a stricter limit applies to every image', () => {
  expect(MAX_SENT_IMAGES).toBeLessThanOrEqual(20);
});

test('one image is at most 5,000,000 characters of base64, the smaller reading of 5 MB: 3,750,000 bytes of PNG and not one more', async () => {
  expect(MAX_SENT_IMAGE_BASE64).toBe(5_000_000);
  const over = await paste(1, sized(3_750_001)); // 5,000,004 characters of base64
  const under = await paste(2, sized(3_750_000)); // 5,000,000, the limit itself
  withNotes([over, under].map((p) => p.line).join('\n'));
  const content = await asked({});
  expect(sentNames(content)).toEqual([under.name]);
  expect(images(content)[0]?.data).toHaveLength(5_000_000);
  expect(summary(content)).toBe(
    `1 image is sent, in the order of the notes. Left out, past the limit of 5,000,000 characters of base64 for one image, 8 MB of base64 for all, or 24 MB read for one result: ${over.name}.`,
  );
});

test('the images of one result are at most 8 MB of base64 in all; one byte more is left out and named', async () => {
  expect(MAX_SENT_BASE64).toBe(8 * MB);
  const a = await paste(1, sized(3_000_000)); // 4,000,000 characters
  const over = await paste(2, sized(3_291_457)); // 4,388,612: one byte past what is left
  const exact = await paste(3, sized(3_291_456)); // 4,388,608: all of 8,388,608 with a
  const small = await paste(4, png(2, 2)); // nothing is left for it
  withNotes([a, over, exact, small].map((p) => p.line).join('\n'));
  const content = await asked({});
  expect(sentNames(content)).toEqual([a.name, exact.name]);
  expect(images(content).reduce((sum, i) => sum + i.data.length, 0)).toBe(8 * MB);
  expect(summary(content)).toContain(`for one result: ${over.name}, ${small.name}.`);
});

test('a picture with a side above 8000 pixels is left out by its own kind', async () => {
  expect(MAX_SENT_SIDE).toBe(8000);
  const wide = await paste(1, png(8001, 1));
  const tall = await paste(2, png(1, 8001));
  const edge = await paste(3, png(8000, 1));
  withNotes([wide, tall, edge].map((p) => p.line).join('\n'));
  const content = await asked({});
  expect(sentNames(content)).toEqual([edge.name]);
  expect(summary(content)).toContain(`Left out, a side above 8000 pixels: ${wide.name}, ${tall.name}.`);
});

test('a large file that is not a PNG is said to be no PNG, not too large', async () => {
  const junk = await paste(1, Buffer.alloc(4 * MB, 7));
  withNotes(junk.line);
  expect(summary(await asked({}))).toBe(
    `No image is sent. Left out, not a PNG the app could have saved: ${junk.name}.`,
  );
});

test('files read and not sent count too: a folder of large ones is read only so far', async () => {
  const large = [];
  // Each is too large to send, and reading them all would take more than MAX_READ_BYTES.
  const each = 3_750_001;
  const count = Math.ceil(MAX_READ_BYTES / each) + 1;
  for (let i = 0; i < count; i++) large.push(await paste(i + 1, sized(each)));
  const last = await paste(count + 10);
  withNotes([...large, last].map((p) => p.line).join('\n'));
  const content = await asked({});
  expect(images(content)).toEqual([]);
  expect(summary(content)).toContain(last.name); // not read: named as left out by the bytes
  expect(summary(content)).toMatch(/^No image is sent\. Left out, past the limit of 5,000,000 characters/);
});

const lineOf = (i: number): string =>
  `[00:00:01] ![screenshot](images/${ID}/${String(i).padStart(6, '0')}-1.png)`;
const MORE = `The notes point at more than ${MAX_IMAGES} images; those after the first ${MAX_IMAGES} were not looked at.`;

test('hostile notes, thousands of image lines and near misses, cost bounded time and say what was not looked at', async () => {
  const real = await paste(1);
  const lines = [real.line];
  for (let i = 0; i < 5000; i++) {
    lines.push(lineOf(i));
    lines.push(`[00:00:01] ![${'['.repeat(150)}](images/${ID}/${'0'.repeat(150)}-1.png`);
    lines.push(`![screenshot](images/${ID}/000001-1.png) and more`);
  }
  withNotes(lines.join('\n'));
  const started = performance.now();
  const content = await asked({});
  expect(performance.now() - started).toBeLessThan(10_000);
  expect(sentNames(content)).toEqual([real.name]);
  expect(summary(content)).toContain(MORE);
});

test(`exactly ${MAX_IMAGES} image lines say nothing of more; one more does`, async () => {
  const lines = Array.from({ length: MAX_IMAGES }, (_, i) => lineOf(i + 1));
  withNotes(lines.join('\n'));
  expect(summary(await asked({}))).not.toContain('more than');
  withNotes([...lines, lineOf(MAX_IMAGES + 1)].join('\n'));
  expect(summary(await asked({}))).toContain(MORE);
});

const longTalk = Array.from({ length: 3000 }, (_, i) => `[00:00:01] Me: words ${i} of a long talk`).join(
  '\n',
);

test('a long meeting sends its images with part 1 only', async () => {
  const real = await paste(1);
  at.meeting(ID, { title: 'Long' }, { 'My notes': real.line, Transcript: longTalk });
  const first = await asked({ include_transcript: true });
  expect(sentNames(first)).toEqual([real.name]);
  const second = await asked({ include_transcript: true, part: 2 });
  expect(second.map((c) => c.type)).toEqual(['text', 'text']);
  expect(texts(second)[1]).toBe('The images come with part 1.');
});

test('a later part of a meeting whose notes point at no image says nothing of images', async () => {
  at.meeting(ID, { title: 'Long' }, { 'My notes': 'only words', Transcript: longTalk });
  const second = await asked({ include_transcript: true, part: 2 });
  const plain = await client.call('get_meeting', { id: ID, include_transcript: true, part: 2 });
  expect(second).toEqual([{ type: 'text', text: plain.text }]);
});

test('include_images must be true or false', async () => {
  const got = await client.call('get_meeting', { id: ID, include_images: 'yes' });
  expect(got).toEqual({ text: '"include_images" must be true or false.', isError: true });
});

test('the tool says that pictures are sent only when asked, and may show the screen', async () => {
  const { result } = await client.request('tools/list');
  const tool = ((result?.tools ?? []) as { name: string; description: string }[]).find(
    (t) => t.name === 'get_meeting',
  );
  expect(tool?.description).toContain('include_images');
  expect(tool?.description).toContain('sent only when asked for');
  expect(tool?.description).toContain("what was on the owner's screen");
  const schema = (
    (result?.tools ?? []) as {
      name: string;
      inputSchema: { properties: Record<string, { description?: string }> };
    }[]
  ).find((t) => t.name === 'get_meeting')?.inputSchema.properties.include_images;
  expect(schema?.description).toBe(
    'true sends the screenshots that My notes points at, as images, with part 1.',
  );
});

import { crc32, inflateSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { renderTrayIcon } from '../../../../src/core/display/trayIcon.ts';

const SIZE = 32;
type Rgba = [number, number, number, number];
type Pixels = Rgba[][];

/** A strict reader for 8-bit RGBA PNGs, apart from the code under test. */
function decode(png: Buffer): Pixels {
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const chunks: [string, Buffer][] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const body = png.subarray(at + 4, at + 8 + length);
    expect(png.readUInt32BE(at + 8 + length)).toBe(crc32(body));
    chunks.push([body.toString('latin1', 0, 4), body.subarray(4)]);
    at += 12 + length;
  }
  expect(chunks.map(([type]) => type)).toEqual(['IHDR', 'IDAT', 'IEND']);
  const [head, data, end] = chunks.map(([, body]) => body);
  if (!head || !data || !end) throw new Error('missing chunk');
  expect([head.readUInt32BE(0), head.readUInt32BE(4), ...head.subarray(8)]).toEqual([
    SIZE,
    SIZE,
    8,
    6,
    0,
    0,
    0,
  ]);
  expect(end).toHaveLength(0);
  const { buffer, engine } = inflateSync(data, { info: true }) as unknown as {
    buffer: Buffer;
    engine: { bytesWritten: number };
  };
  expect(engine.bytesWritten).toBe(data.length); // nothing after the stream
  const raw = Buffer.from(buffer);
  const line = 1 + SIZE * 4;
  expect(raw).toHaveLength(SIZE * line);
  return Array.from({ length: SIZE }, (_, y) => {
    expect(raw[y * line]).toBe(0); // no filter
    return Array.from(
      { length: SIZE },
      (_, x) => [...raw.subarray(y * line + 1 + x * 4).subarray(0, 4)] as Rgba,
    );
  });
}

const icon = (n: number | undefined, recording = false) => decode(renderTrayIcon(n, recording));
const isFill = ([r, g, b, a]: Rgba) => a === 255 && r === 255 && g === 255 && b === 255;
const isRed = ([r, g, b, a]: Rgba) => a === 255 && r > 180 && g < 90 && b < 90;
const art = (pixels: Pixels) =>
  pixels.map((row) => row.map((p) => (isFill(p) ? '#' : isRed(p) ? 'o' : p[3] ? '.' : ' ')).join(''));
const count = (pixels: Pixels, test: (p: Rgba) => boolean) => pixels.flat().filter(test).length;

/** The digits as a person would draw them, 4 wide and 7 high. */
const DIGITS = [
  '####|#  #|#  #|#  #|#  #|#  #|####',
  '  # | ## |  # |  # |  # |  # | ###',
  '####|   #|   #|####|#   |#   |####',
  '####|   #|   #| ###|   #|   #|####',
  '#  #|#  #|#  #|####|   #|   #|   #',
  '####|#   |#   |####|   #|   #|####',
  '####|#   |#   |####|#  #|#  #|####',
  '####|   #|   #|  # |  # | #  | #  ',
  '####|#  #|#  #|####|#  #|#  #|####',
  '####|#  #|#  #|####|   #|   #|####',
].map((d) => d.split('|'));

/** The digits in an icon, read back by comparing every 3 by 3 dot of each cell. */
function read(pixels: Pixels): string {
  const rows = pixels.map((row, y) => (row.some(isFill) ? y : -1)).filter((y) => y >= 0);
  const top = Math.min(...rows);
  const cell = (left: number) =>
    Array.from({ length: 7 }, (_, dy) =>
      Array.from({ length: 4 }, (_, dx) => {
        const dots = Array.from({ length: 9 }, (_, i) =>
          isFill(pixels[top + dy * 3 + Math.floor(i / 3)]?.[left + dx * 3 + (i % 3)] ?? [0, 0, 0, 0]),
        );
        return dots.every(Boolean) ? '#' : dots.some(Boolean) ? '?' : ' ';
      }).join(''),
    );
  const digit = (left: number) => DIGITS.findIndex((d) => d.join('|') === cell(left).join('|'));
  const one = digit(10);
  return one >= 0 ? String(one) : `${digit(2)}${digit(17)}`;
}

describe('the picture', () => {
  test('icon differs for 5, 12 and recording', () => {
    const icons = [renderTrayIcon(5, false), renderTrayIcon(12, false), renderTrayIcon(5, true)];
    expect(new Set(icons.map((b) => b.toString('hex'))).size).toBe(3);
    // And by their pixels: the digits read back, and only recording has the red mark.
    const [five, twelve, recording] = icons.map(decode);
    expect([five, twelve, recording].map((p) => read(p as Pixels))).toEqual(['5', '12', '5']);
    expect([five, twelve, recording].map((p) => count(p as Pixels, isRed) > 0)).toEqual([false, false, true]);
  });

  test.each([false, true])('every number from 0 to 99 reads back, recording %s', (recording) => {
    for (let n = 0; n <= 99; n++) expect(read(icon(n, recording)), String(n)).toBe(String(n));
  });

  test.each([
    [100, '99'],
    [1e9, '99'],
    [Number.POSITIVE_INFINITY, '99'],
    [-3, '0'],
    [Number.NEGATIVE_INFINITY, '0'],
    [-0.5, '0'],
    [4.9, '4'],
    [99.9, '99'],
  ])('%d shows %s', (n, shown) => {
    expect(read(icon(n))).toBe(shown);
  });

  test('undefined, or no number, gives the plain ring', () => {
    const ring = icon(undefined);
    expect(icon(Number.NaN)).toEqual(ring);
    expect(count(ring, isRed)).toBe(0);
    // Straight through the middle: outside, the ring, a hole, the dot, a hole, the ring, outside.
    const middle = art(ring)[16]?.replace(/(.)\1*/g, '$1');
    expect(middle).toBe(' .#. .#. .#. ');
    expect(art(ring).map((row) => [...row].reverse().join(''))).toEqual(art(ring)); // symmetric
    expect(art(ring).toReversed()).toEqual(art(ring));
  });

  test('digits stand in the middle', () => {
    for (const n of [8, 88]) {
      const pixels = icon(n);
      const columns = pixels[0]?.map((_, x) => pixels.some((row) => isFill(row[x] ?? [0, 0, 0, 0]))) ?? [];
      const left = columns.indexOf(true);
      const right = SIZE - 1 - columns.lastIndexOf(true);
      const rows = pixels.map((row) => row.some(isFill));
      const above = rows.indexOf(true);
      const below = SIZE - 1 - rows.lastIndexOf(true);
      expect(Math.abs(left - right), String(n)).toBeLessThanOrEqual(1);
      expect(Math.abs(above - below), String(n)).toBeLessThanOrEqual(1);
    }
  });

  test.each([undefined, 5, 12, 88])('recording adds a red dot in the corner: %s', (n) => {
    expect(count(icon(n), isRed)).toBe(0);
    const pixels = icon(n, true);
    const red = pixels.flatMap((row, y) => row.flatMap((p, x) => (isRed(p) ? [[x, y] as const] : [])));
    expect(red.length).toBeGreaterThanOrEqual(45);
    const [xs, ys] = [red.map(([x]) => x), red.map(([, y]) => y)];
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(22);
    expect(Math.max(...ys)).toBeLessThanOrEqual(9);
    expect(Math.max(...xs) - Math.min(...xs)).toBe(Math.max(...ys) - Math.min(...ys)); // round
  });

  test('12 as drawn', () => {
    expect(
      art(icon(12))
        .map((row) => row.trimEnd())
        .join('\n'),
    ).toMatchInlineSnapshot(`
      "


            .......  ................
            .......  ................
            ..###..  ..############..
         .....###..  ..############..
         .....###..  ..############..
         ..######..  ...........###..
         ..######..  ...........###..
         ..######..           ..###..
         .....###..           ..###..
         .....###..  ...........###..
            ..###..  ...........###..
            ..###..  ..############..
            ..###..  ..############..
            ..###..  ..############..
            ..###..  ..###...........
            ..###..  ..###...........
            ..###..  ..###..
            ..###..  ..###..
         .....###......###...........
         .....###......###...........
         ..#########...############..
         ..#########...############..
         ..#########...############..
         ............................
         ............................



      "
    `);
  });
});

describe('readable on dark and light taskbars', () => {
  /** WCAG contrast of a pixel laid over a background. */
  function contrast(p: Rgba, on: Rgba): number {
    const light = (c: Rgba) => {
      const [r, g, b] = c.map((v) =>
        v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4,
      );
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
    };
    const [x, y] = [light(p), light(on)].sort((a, b) => b - a) as [number, number];
    return (x + 0.05) / (y + 0.05);
  }

  test.each<[string, number | undefined, boolean]>([
    ['ring', undefined, false],
    ['recording ring', undefined, true],
    ['5', 5, false],
    ['48 recording', 48, true],
    ['88', 88, false],
  ])('%s: every drawn pixel is opaque and framed by an outline it stands out from', (_, n, recording) => {
    const pixels = icon(n, recording);
    const near = [-1, 0, 1].flatMap((dy) => [-1, 0, 1].map((dx) => [dx, dy] as const));
    for (const [y, row] of pixels.entries()) {
      for (const [x, p] of row.entries()) {
        expect([0, 255]).toContain(p[3]);
        if (!isFill(p) && !isRed(p)) continue;
        for (const [dx, dy] of near) {
          const q = pixels[y + dy]?.[x + dx];
          expect(q?.[3], `${x},${y}`).toBe(255); // never straight onto the taskbar or the edge
          if (q && !isFill(q) && !isRed(q)) expect(contrast(p, q)).toBeGreaterThan(3);
          if (isFill(p) && q) expect(isRed(q), `${x},${y} touches the dot`).toBe(false);
        }
      }
    }
  });

  test.each([
    ['dark', [32, 32, 32, 255]],
    ['light', [243, 243, 243, 255]],
  ] as [string, Rgba][])('on a %s taskbar the shape stands out', (_, taskbar) => {
    for (const n of [undefined, 1, 88]) {
      const drawn = icon(n)
        .flat()
        .filter((p) => p[3] === 255);
      const strong = drawn.filter((p) => contrast(p, taskbar) > 7).length;
      expect(strong / drawn.length).toBeGreaterThan(0.25);
    }
  });
});

test('the bytes are the same each time, and a fresh buffer', () => {
  const first = renderTrayIcon(12, true);
  first.fill(0);
  expect(decode(renderTrayIcon(12, true))).toBeDefined();
  expect(renderTrayIcon(12, true).equals(renderTrayIcon(12, true))).toBe(true);
});

test('all 202 icons differ', () => {
  const all = [undefined, ...Array.from({ length: 100 }, (_, n) => n)].flatMap((n) => [
    renderTrayIcon(n, false).toString('base64'),
    renderTrayIcon(n, true).toString('base64'),
  ]);
  expect(new Set(all).size).toBe(202);
});

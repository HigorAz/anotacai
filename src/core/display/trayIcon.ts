import { crc32 } from 'node:zlib';

const SIZE = 32;

// 0 to 9, each 7 rows of 4 dots: one hex digit per row, its highest bit on the left.
const DIGITS = [
  'f99999f',
  '2622227',
  'f11f88f',
  'f11711f',
  '999f111',
  'f88f11f',
  'f88f99f',
  'f112244',
  'f99f99f',
  'f99f11f',
];
const COLUMNS = 4;
const ROWS = 7;
const DOT = 3; // pixels per dot
const GAP = 3; // pixels between digits

type Shape = (x: number, y: number) => boolean;

/** The number in the middle, or low enough to leave room for the dot above it. */
function digits(n: number, recording: boolean): Shape {
  const text = String(n);
  const step = COLUMNS * DOT + GAP;
  const left = Math.floor((SIZE - (text.length * step - GAP)) / 2);
  const top = recording ? 10 : Math.floor((SIZE - ROWS * DOT) / 2);
  return (x, y) => {
    const column = Math.floor(((x - left) % step) / DOT);
    const digit = DIGITS[Number(text[Math.floor((x - left) / step)])];
    const row = Number.parseInt(digit?.[Math.floor((y - top) / DOT)] ?? '0', 16);
    return column < COLUMNS && ((row >> (COLUMNS - 1 - column)) & 1) === 1;
  };
}

// Distances are counted in half pixels, so they stay whole numbers and every machine draws the same.
const disc =
  (cx: number, cy: number, r: number): Shape =>
  (x, y) =>
    (2 * x - cx) ** 2 + (2 * y - cy) ** 2 < r * r;

const MIDDLE = SIZE - 1;
const ringOuter = disc(MIDDLE, MIDDLE, 27);
const ringHole = disc(MIDDLE, MIDDLE, 20);
const ringDot = disc(MIDDLE, MIDDLE, 10);
const ring: Shape = (x, y) => (ringOuter(x, y) && !ringHole(x, y)) || ringDot(x, y);

const recordingDot = disc(53, 9, 8);

/** Whether a pixel is within `reach` of a shape, diagonals included. */
function near(shape: Shape, reach: number): Shape {
  return (x, y) => {
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) if (shape(x + dx, y + dy)) return true;
    }
    return false;
  };
}

const WHITE = [255, 255, 255, 255];
const BLACK = [0, 0, 0, 255];
const RED = [220, 38, 38, 255];
const CLEAR = [0, 0, 0, 0];

/** White with a black outline shows on a dark and on a light taskbar. */
function draw(shape: Shape, recording: boolean): Buffer {
  const outline = near(shape, 2);
  const dotOutline = near(recordingDot, 1);
  const rows = Array.from({ length: SIZE }, (_, y) => [
    0, // PNG: this row is not filtered
    ...Array.from({ length: SIZE }, (_, x) => {
      if (recording && recordingDot(x, y)) return RED;
      if (recording && dotOutline(x, y)) return BLACK;
      if (shape(x, y)) return WHITE;
      return outline(x, y) ? BLACK : CLEAR;
    }).flat(),
  ]);
  return Buffer.from(rows.flat());
}

// ---- PNG ----

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function adler32(data: Buffer): number {
  let a = 1;
  let b = 0;
  for (const byte of data) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return b * 65536 + a;
}

/** A zlib stream with one stored block. Not compressed, so it does not depend on the zlib of the machine. */
function stored(data: Buffer): Buffer {
  const out = Buffer.alloc(data.length + 11);
  out.set([0x78, 0x01, 0x01], 0);
  out.writeUInt16LE(data.length, 3);
  out.writeUInt16LE(~data.length & 0xffff, 5);
  data.copy(out, 7);
  out.writeUInt32BE(adler32(data), data.length + 7);
  return out;
}

function png(pixels: Buffer): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(SIZE, 0);
  head.writeUInt32BE(SIZE, 4);
  head.set([8, 6], 8); // 8 bits per channel, RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('IDAT', stored(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * The tray icon as a 32 by 32 PNG: a number from 0 to 99, where more shows 99, or the plain ring when
 * there is none. Recording adds a red dot.
 */
export function renderTrayIcon(n: number | undefined, recording: boolean): Buffer {
  const isNumber = n !== undefined && !Number.isNaN(n);
  const shape = isNumber ? digits(Math.trunc(Math.min(99, Math.max(0, n))), recording) : ring;
  return png(draw(shape, recording));
}

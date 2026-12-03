// `node scripts/make-icons.ts`: draws build/icon.svg into the files the builder takes, build/icon.icns (macOS)
// and build/icon.ico (Windows). Run by hand when the drawing changes; the results are committed, so a build
// needs none of this. macOS only: it uses sips and iconutil, which come with the system.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMain } from './is-main.ts';

const SOURCE = 'build/icon.svg';
/** macOS draws app icons inside a margin: the shape takes 824 of 1024 points. Windows takes the whole square. */
const MAC_INSET = 100 / 1024;
const MAC_SIZES = [16, 32, 64, 128, 256, 512, 1024];
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

/** The drawing on a square canvas of `size`, with `inset` (a share of the side) left empty around it. */
export function framed(svg: string, size: number, inset: number): string {
  const inner = /<svg[^>]*>([\s\S]*)<\/svg>/.exec(svg)?.[1];
  const box = /viewBox="0 0 (\d+(?:\.\d+)?) (\d+(?:\.\d+)?)"/.exec(svg);
  if (inner === undefined || !box || box[1] !== box[2])
    throw new Error(`${SOURCE} must be a square SVG with a viewBox`);
  const side = Number(box[1]);
  const pad = side * inset;
  const scale = (side - 2 * pad) / side;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${side} ${side}">` +
    `<g transform="translate(${pad} ${pad}) scale(${scale})">${inner}</g></svg>`
  );
}

/** An .ico that holds each PNG as it is, which Windows has read since Vista. */
export function ico(images: { size: number; png: Buffer }[]): Buffer {
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2); // an icon
  head.writeUInt16LE(images.length, 4);
  let at = head.length;
  images.forEach(({ size, png }, i) => {
    const entry = 6 + 16 * i;
    head.writeUInt8(size === 256 ? 0 : size, entry); // 0 stands for 256
    head.writeUInt8(size === 256 ? 0 : size, entry + 1);
    head.writeUInt16LE(1, entry + 4); // colour planes
    head.writeUInt16LE(32, entry + 6); // bits per pixel
    head.writeUInt32LE(png.length, entry + 8);
    head.writeUInt32LE(at, entry + 12);
    at += png.length;
  });
  return Buffer.concat([head, ...images.map((image) => image.png)]);
}

function png(svg: string, size: number, inset: number, dir: string, name: string): Buffer {
  const from = join(dir, `${name}.svg`);
  const to = join(dir, `${name}.png`);
  writeFileSync(from, framed(svg, size, inset));
  execFileSync('/usr/bin/sips', ['-s', 'format', 'png', from, '--out', to], { stdio: 'ignore' });
  return readFileSync(to);
}

if (isMain(import.meta.url)) {
  const svg = readFileSync(SOURCE, 'utf8');
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-icons-'));
  try {
    const set = join(dir, 'icon.iconset');
    mkdirSync(set);
    for (const size of MAC_SIZES) {
      const bytes = png(svg, size, MAC_INSET, dir, `mac-${size}`);
      if (size <= 512) writeFileSync(join(set, `icon_${size}x${size}.png`), bytes);
      if (size >= 32) writeFileSync(join(set, `icon_${size / 2}x${size / 2}@2x.png`), bytes);
    }
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', set, '-o', 'build/icon.icns']);
    writeFileSync(
      'build/icon.ico',
      ico(ICO_SIZES.map((size) => ({ size, png: png(svg, size, 0, dir, `win-${size}`) }))),
    );
    console.log('wrote build/icon.icns and build/icon.ico');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

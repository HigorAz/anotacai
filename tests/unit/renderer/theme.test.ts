import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { framed, ico } from '../../../scripts/make-icons.ts';
import { WINDOW_BACKGROUND, windowOptions } from '../../../src/core/windows.ts';

// Tigela: one dark palette, kept as tokens in one place.
const root = join(import.meta.dirname, '../../..');
const css = readFileSync(join(root, 'src/renderer/shared/style.css'), 'utf8');
const rootBlock = /:root \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
const token = (name: string): string => {
  const value = new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(rootBlock)?.[1];
  if (!value) throw new Error(`no --${name}`);
  return value;
};

/** Relative luminance and contrast as WCAG 2 defines them. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

test('there is one palette, dark, with no light variant', () => {
  expect(css).not.toContain('prefers-color-scheme');
  expect(rootBlock).toContain('color-scheme: dark;');
  expect(css.match(/:root/g)).toHaveLength(1);
});

test('every colour is a token: no colour value is written outside the palette', () => {
  const outside = css.replace(rootBlock, '');
  expect(outside.match(/#[0-9a-f]{3,8}\b/gi)).toBeNull();
});

test('a window is created on the page’s own background, on both systems', () => {
  expect(token('bg')).toBe(WINDOW_BACKGROUND);
  for (const platform of ['darwin', 'win32']) {
    const options = windowOptions('settings', { preload: '/p.cjs', platform, devTools: false });
    expect(options.backgroundColor).toBe(WINDOW_BACKGROUND);
  }
});

test.each([
  ['fg', 'bg', 7],
  ['fg', 'surface', 7],
  ['fg', 'raised', 7],
  ['muted', 'bg', 4.5],
  ['muted', 'surface', 4.5],
  ['muted', 'raised', 4.5],
  ['accent', 'bg', 4.5],
  ['accent', 'surface', 4.5],
  ['on-accent', 'accent', 7],
  ['warn', 'bg', 4.5],
  ['warn', 'surface', 4.5],
  ['rec', 'bg', 4.5],
  ['rec', 'surface', 4.5],
  ['voice', 'surface', 7],
])('--%s on --%s reads with a contrast of at least %d', (text, ground, least) => {
  expect(contrast(token(text), token(ground))).toBeGreaterThanOrEqual(least);
});

test('the icon files the builder takes are there, made from the drawing', () => {
  const yml = parse(readFileSync(join(root, 'electron-builder.yml'), 'utf8'));
  expect(yml.mac.icon).toBe('build/icon.icns');
  expect(yml.win.icon).toBe('build/icon.ico');
  expect(existsSync(join(root, 'build/icon.svg'))).toBe(true);
  const icns = readFileSync(join(root, 'build/icon.icns'));
  expect(icns.subarray(0, 4).toString('latin1')).toBe('icns');
  expect(icns.readUInt32BE(4)).toBe(icns.length);
  const icoFile = readFileSync(join(root, 'build/icon.ico'));
  expect([icoFile.readUInt16LE(0), icoFile.readUInt16LE(2), icoFile.readUInt16LE(4)]).toEqual([0, 1, 7]);
  // Each image is a PNG, where its entry says it is.
  for (let i = 0; i < 7; i++) {
    const at = icoFile.readUInt32LE(6 + 16 * i + 12);
    expect(icoFile.subarray(at, at + 8).toString('latin1')).toBe('\u0089PNG\r\n\u001a\n');
  }
});

test('the drawing is framed with the margin macOS expects, and whole for Windows', () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80"/></svg>';
  expect(framed(svg, 1024, 0)).toBe(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 80 80">' +
      '<g transform="translate(0 0) scale(1)"><rect width="80" height="80"/></g></svg>',
  );
  expect(framed(svg, 64, 0.125)).toContain('<g transform="translate(10 10) scale(0.75)">');
  expect(() => framed('<svg viewBox="0 0 80 40"></svg>', 16, 0)).toThrow(/square/);
});

test('an .ico lists each image with its size and where its bytes start', () => {
  const a = Buffer.from('first');
  const b = Buffer.from('second!');
  const file = ico([
    { size: 16, png: a },
    { size: 256, png: b },
  ]);
  expect(file.length).toBe(6 + 32 + a.length + b.length);
  expect([file.readUInt8(6), file.readUInt32LE(6 + 8), file.readUInt32LE(6 + 12)]).toEqual([
    16,
    a.length,
    38,
  ]);
  expect([file.readUInt8(22), file.readUInt32LE(22 + 8), file.readUInt32LE(22 + 12)]).toEqual([
    0,
    b.length,
    38 + a.length,
  ]);
  expect(file.subarray(38).toString()).toBe('firstsecond!');
});

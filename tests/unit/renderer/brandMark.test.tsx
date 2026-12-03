import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { BrandMark } from '../../../src/renderer/shared/BrandMark.tsx';

const icon = readFileSync(join(import.meta.dirname, '../../../build/icon.svg'), 'utf8');
/** The shapes of a drawing, each as its tag and attributes in one order, without the gradient's name. */
const shapes = (svg: string): string[] =>
  [...svg.matchAll(/<(rect|path|ellipse|stop|g)\b([^>]*?)\/?>/g)].map(([, tag, attrs]) => {
    const pairs = [...(attrs ?? '').matchAll(/([a-zA-Z-]+)="([^"]*)"/g)].map(
      ([, name, value]) => `${name}=${(value ?? '').replace(/url\(#[^)]*\)/, 'url(#gradient)')}`,
    );
    return `${tag} ${pairs.sort().join(' ')}`;
  });

test('the mark on the pages is the drawing of the app icon, shape for shape', () => {
  const mark = renderToStaticMarkup(<BrandMark size={32} />);
  expect(shapes(mark)).toEqual(shapes(icon));
  // Ten shapes and the group that gives the bars their gold.
  expect(shapes(icon)).toHaveLength(11);
  expect(shapes(icon)).toContain('g fill=#f0b648');
});

test('the mark takes the size it is given, is hidden from screen readers and carries no inline style', () => {
  const mark = renderToStaticMarkup(<BrandMark size={56} />);
  expect(mark).toMatch(
    /^<svg class="brand-mark" width="56" height="56" viewBox="0 0 80 80" aria-hidden="true">/,
  );
  expect(mark).not.toContain('style=');
});

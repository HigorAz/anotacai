import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

// The Content-Security-Policy of every page, as written in its index.html. The live page alone takes images from
// blob: URLs, which it makes itself of the small pictures under its notes (renderer/live/main.tsx); never file:,
// and no other page's rule is wider.

const WINDOW =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; " +
  "object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";
const RULES: Record<string, string> = {
  alert: WINDOW,
  ask: WINDOW,
  card: WINDOW,
  dictation: WINDOW,
  firstrun: WINDOW,
  live: WINDOW.replace("img-src 'self';", "img-src 'self' blob:;"),
  name: WINDOW,
  pill: WINDOW,
  popover: WINDOW,
  settings: WINDOW,
  capture:
    "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'none'; img-src 'none'; style-src 'none'; " +
    "media-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
  decode:
    "default-src 'none'; script-src 'self'; connect-src 'none'; img-src 'none'; style-src 'none'; media-src 'none'; " +
    "object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'",
};

const ROOT = 'src/renderer';
const pages = readdirSync(ROOT, { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name !== 'shared')
  .map((e) => e.name)
  .toSorted();

const ruleOf = (page: string): string[] => {
  const html = readFileSync(join(ROOT, page, 'index.html'), 'utf8');
  return [...html.matchAll(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/g)].map(
    (m) => m[1] ?? '',
  );
};

test('every page has a rule pinned here', () => {
  expect(pages).toEqual(Object.keys(RULES).toSorted());
});

test.each(pages)('the rule of the %s page, exactly, once', (page) => {
  expect(ruleOf(page)).toEqual([RULES[page]]);
});

test('only the live page takes blob: images, and no page takes file:', () => {
  const blob = pages.filter((p) => ruleOf(p).some((r) => r.includes('blob:')));
  expect(blob).toEqual(['live']);
  expect(pages.filter((p) => ruleOf(p).some((r) => /file:|data:|\*/.test(r)))).toEqual([]);
  expect(RULES.live).toMatch(/img-src 'self' blob:;/);
});

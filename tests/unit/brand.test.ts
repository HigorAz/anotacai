import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { parse } from 'yaml';
import { BRAND_FILE, BRAND_NAME, BRAND_SLUG } from '../../src/shared/brand.ts';

// The files that cannot import src/shared/brand.ts say the same as it does.
const root = join(import.meta.dirname, '../..');
const text = (path: string) => readFileSync(join(root, path), 'utf8');

test('the name people read has its accents, and the other two have none', () => {
  expect(BRAND_NAME).toBe('Anotaçaí');
  expect(BRAND_NAME.normalize('NFC')).toBe(BRAND_NAME);
  expect(BRAND_SLUG).toMatch(/^[a-z]+$/);
  expect(BRAND_FILE).toMatch(/^[A-Za-z]+$/);
  expect(BRAND_FILE.toLowerCase()).toBe(BRAND_SLUG);
});

test('package.json and the builder name the files without accents and show the name with them', () => {
  const pkg = JSON.parse(text('package.json'));
  expect(pkg.name).toBe(BRAND_SLUG);
  expect(pkg.productName).toBe(BRAND_FILE);
  const yml = parse(text('electron-builder.yml'));
  expect(yml.productName).toBe(BRAND_FILE);
  expect(yml.appId).toBe(`app.${BRAND_SLUG}.desktop`);
  expect(yml.protocols).toEqual([{ name: BRAND_FILE, schemes: [BRAND_SLUG] }]);
  // Electron finds its helper apps by CFBundleName, which the builder takes from productName: only the display
  // name may carry the accents.
  expect(yml.mac.extendInfo.CFBundleDisplayName).toBe(BRAND_NAME);
  expect(yml.mac.extendInfo.CFBundleName).toBeUndefined();
  expect(yml.nsis.artifactName).toBe(`${BRAND_FILE}-Setup-\${version}.exe`);
});

test('the helper is built and shipped under the slug', () => {
  expect(text('helper/Package.swift')).toContain(`"${BRAND_SLUG}-helper"`);
  expect(readdirSync(join(root, 'helper/Sources'))).toEqual([`${BRAND_SLUG}-helper`]);
  expect(text('helper/Info.plist')).toContain(`app.${BRAND_SLUG}.helper`);
});

test('every Raycast link opens the scheme and is named with the name people read', () => {
  const links = readdirSync(join(root, 'raycast')).filter((f) => f.endsWith('.json'));
  expect(links).toHaveLength(5);
  for (const file of links) {
    const raw = text(`raycast/${file}`);
    expect(raw).toContain(`"${BRAND_SLUG}://`);
    expect(raw).toContain(`"${BRAND_NAME}: `);
  }
});

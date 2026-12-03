import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { packageRows, renderNotices, TO_VERIFY } from '../../../scripts/lib/notices.ts';
import { currentNotices, NOTICES_FILE } from '../../../scripts/third-party-notices.ts';
import { MODEL_IDS } from '../../../src/core/models/catalog.ts';

test('THIRD_PARTY_NOTICES.md is what the lock and the model catalog make now', () => {
  expect(
    readFileSync(NOTICES_FILE, 'utf8'),
    'run `node scripts/third-party-notices.ts` to make it again',
  ).toBe(currentNotices());
});

test('a package that declares no licence is to verify, never guessed', () => {
  const lock = {
    packages: {
      '': { version: '1.0.0' },
      'node_modules/declared': { version: '1.0.0', license: 'MIT' },
      'node_modules/silent': { version: '2.0.0' },
      'node_modules/old-style': { version: '3.0.0', license: { type: 'BSD-3-Clause' } },
    },
  };
  expect(packageRows(lock).shipped).toEqual([
    { name: 'declared', version: '1.0.0', licence: 'MIT' },
    { name: 'old-style', version: '3.0.0', licence: 'BSD-3-Clause' },
    { name: 'silent', version: '2.0.0', licence: TO_VERIFY },
  ]);
});

test('development packages are apart, except those the build puts into the app', () => {
  const lock = {
    packages: {
      'node_modules/react': { version: '19.0.0', license: 'MIT', dev: true },
      'node_modules/vitest': { version: '5.0.0', license: 'MIT', dev: true },
      'node_modules/a/node_modules/zod': { version: '4.0.0', license: 'MIT' },
      'node_modules/zod': { version: '4.0.0', license: 'MIT', dev: true },
    },
  };
  const rows = packageRows(lock);
  expect(rows.shipped.map((r) => r.name)).toEqual(['react', 'zod']);
  expect(rows.build.map((r) => r.name)).toEqual(['vitest']);
});

test('the speech model is listed with the licence and the credit its archive states', () => {
  const text = renderNotices({ packages: {} }, [
    { id: 'parakeet-v3', url: 'https://example.com/m/model.tar.bz2' },
  ]);
  expect(text).toContain(
    '| parakeet-v3 | model.tar.bz2 | CC BY 4.0 (Parakeet Ultra by Moondream, a fine-tune of NVIDIA Parakeet TDT 0.6b v3) |',
  );
});

test('a model whose licence was not read at its source is to verify, never guessed', () => {
  const text = renderNotices({ packages: {} }, [
    { id: 'a-new-model', url: 'https://example.com/m/new.onnx' },
  ]);
  expect(text).toContain(`| a-new-model | new.onnx | ${TO_VERIFY} |`);
});

test('every model of the catalog has a licence that was read, and the data files in the source are named', () => {
  const text = currentNotices();
  for (const id of MODEL_IDS) {
    const row = text.split('\n').find((line) => line.startsWith(`| ${id} |`));
    expect(row, id).toBeDefined();
    expect(row, id).not.toContain(TO_VERIFY);
  }
  expect(text).toContain('| src/core/calendar/windowsZones.ts |');
  expect(text).toContain('| src/core/meetingFile/lookAlike.ts |');
});

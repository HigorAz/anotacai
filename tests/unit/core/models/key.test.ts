import { expect, test } from 'vitest';
import { folderKey } from '../../../../src/core/models/key.ts';

const one = { dev: 1n, ino: 2n };

test.each([
  ['darwin', true],
  ['win32', true],
  ['linux', false],
])('two spellings of one folder on %s share a key: %s', (platform, shared) => {
  const key = (root: string) => folderKey(root, 'vad', one, platform);
  expect(key('/a/Models') === key('/a/models')).toBe(shared);
  expect(key('/a/models')).toBe(key('/a/models'));
  expect(key('/a/models')).not.toBe(key('/b/models'));
});

test.each(['darwin', 'win32', 'linux'])('two folders on %s never share a key', (platform) => {
  const key = (at: { dev: bigint; ino: bigint }) => folderKey('/a/models', 'vad', at, platform);
  expect(key(one)).not.toBe(key({ dev: 1n, ino: 3n }));
  expect(key(one)).not.toBe(key({ dev: 3n, ino: 2n }));
  expect(key({ dev: 1n, ino: 23n })).not.toBe(key({ dev: 12n, ino: 3n }));
  expect(folderKey('/a', 'vad', one, platform)).not.toBe(folderKey('/a', 'embedding', one, platform));
});

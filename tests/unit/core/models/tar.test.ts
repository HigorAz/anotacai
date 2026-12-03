import { expect, test } from 'vitest';
import { readTar } from '../../../../src/core/models/tar.ts';
import { type Member, tarball } from './tarball.ts';

async function* pieces(bytes: Uint8Array, size: number) {
  for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
}

async function read(bytes: Uint8Array, size = 4096) {
  const files: { name: string; bytes: number; body: string }[] = [];
  for await (const part of readTar(pieces(bytes, size))) {
    if (part.type === 'file') files.push({ name: part.name, bytes: part.bytes, body: '' });
    else {
      const last = files.at(-1);
      if (last) last.body += Buffer.from(part.data).toString('latin1');
    }
  }
  return files;
}

const good: Member[] = [
  { name: 'demo/', type: '5' },
  { name: 'demo/tokens.txt', body: 'a 0\nb 1\n' },
  { name: 'demo/empty.txt', body: '' },
  { name: 'demo/exact.bin', body: 'x'.repeat(512) },
  { name: 'demo/long.bin', body: 'y'.repeat(1300), type: '\0' },
];

test.each([1, 7, 511, 512, 513, 4096, 100000])('reads files in pieces of %i bytes', async (size) => {
  expect(await read(tarball(good), size)).toEqual([
    { name: 'demo/tokens.txt', bytes: 8, body: 'a 0\nb 1\n' },
    { name: 'demo/empty.txt', bytes: 0, body: '' },
    { name: 'demo/exact.bin', bytes: 512, body: 'x'.repeat(512) },
    { name: 'demo/long.bin', bytes: 1300, body: 'y'.repeat(1300) },
  ]);
});

test('joins the prefix field to the name', async () => {
  const files = await read(tarball([{ name: 'tokens.txt', prefix: 'demo/deep', body: 'z' }]));
  expect(files.map((f) => f.name)).toEqual(['demo/deep/tokens.txt']);
});

test.each<[string, Member]>([
  ['a symbolic link', { name: 'demo/a', type: '2', link: '/etc/hosts' }],
  ['a hard link', { name: 'demo/a', type: '1', link: 'demo/b' }],
  ['a device', { name: 'demo/a', type: '3' }],
  ['a pipe', { name: 'demo/a', type: '6' }],
  ['an extended header', { name: 'demo/a', type: 'x', body: '20 path=../../evil\n' }],
  ['a GNU long name', { name: '././@LongLink', type: 'L', body: 'evil' }],
  ['an absolute path', { name: '/demo/a', body: 'x' }],
  ['a path going up', { name: 'demo/../../a', body: 'x' }],
  ['a path ending in ..', { name: 'demo/..', type: '5' }],
  ['a prefix going up', { name: 'a', prefix: '..', body: 'x' }],
  ['an absolute prefix', { name: 'a', prefix: '/demo', body: 'x' }],
  ['a dot in the path', { name: './demo/a', body: 'x' }],
  ['an empty path part', { name: 'demo//a', body: 'x' }],
  ['a backslash', { name: 'demo\\..\\a', body: 'x' }],
  ['a drive letter', { name: 'C:a', body: 'x' }],
  ['a control character', { name: 'demo/a\n', body: 'x' }],
  ['a name outside ASCII', { name: 'demo/á', body: 'x' }],
  ['an empty name', { name: '', body: 'x' }],
  ['a file whose name ends in a slash', { name: 'demo/', body: 'x' }],
  ['a folder with content', { name: 'demo/', type: '5', body: 'x' }],
  ['a wrong checksum', { name: 'demo/a', body: 'x', checksum: 1 }],
  ['another format', { name: 'demo/a', body: 'x', magic: 'ustar  \0' }],
  ['a size that is not octal', { name: 'demo/a', size: '0000000000x\0' }],
  ['a size in base 256', { name: 'demo/a', size: '\x80\0\0\0\0\0\0\0\0\0\0\x01' }],
  ['an empty size', { name: 'demo/a', size: '\0\0\0\0\0\0\0\0\0\0\0\0' }],
])('refuses %s', async (_what, bad) => {
  await expect(read(tarball([{ name: 'demo/ok', body: 'fine' }, bad]))).rejects.toMatchObject({
    name: 'ModelError',
    code: 'archive',
  });
});

test.each([
  ['in the header', 300],
  ['in the content', 520],
  ['in the padding', 600],
  ['before the end marker', 1024],
  ['in the end marker', 1536],
])('refuses a file cut %s', async (_where, length) => {
  const whole = tarball([{ name: 'demo/ok', body: 'fine, more or less' }]);
  await expect(read(whole.subarray(0, length))).rejects.toMatchObject({ code: 'archive' });
});

test('refuses content after the end marker', async () => {
  const two = Buffer.concat([tarball([{ name: 'a', body: 'x' }]), tarball([{ name: 'b', body: 'x' }])]);
  await expect(read(two)).rejects.toMatchObject({ code: 'archive' });
});

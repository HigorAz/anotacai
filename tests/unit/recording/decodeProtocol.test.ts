import { expect, test } from 'vitest';
import {
  DECODE_PIECE,
  isDecodeRequest,
  parseDecodeMessage,
  piecesTo,
} from '../../../src/core/recording/decodeProtocol.ts';

test('the decode window may say ready, a piece of whole samples, done with its count, or failed; nothing else', () => {
  const pcm = new Int16Array([1, -2, 3]).buffer;
  expect(parseDecodeMessage({ type: 'ready' })).toEqual({ type: 'ready' });
  expect(parseDecodeMessage({ type: 'pcm', id: 1, pcm })).toEqual({ type: 'pcm', id: 1, pcm });
  expect(parseDecodeMessage({ type: 'pcm', id: 2, pcm: Buffer.from([1, 0, 2, 0]) })).toEqual({
    type: 'pcm',
    id: 2,
    pcm: new Uint8Array([1, 0, 2, 0]).buffer,
  });
  expect(parseDecodeMessage({ type: 'done', id: 1, samples: 3 })).toEqual({
    type: 'done',
    id: 1,
    samples: 3,
  });
  expect(parseDecodeMessage({ type: 'failed', id: 1 })).toEqual({ type: 'failed', id: 1 });
  expect(parseDecodeMessage({ type: 'length', id: 1, samples: 9 })).toEqual({
    type: 'length',
    id: 1,
    samples: 9,
  });
  expect(parseDecodeMessage({ type: 'length', id: 1, samples: -9 })).toBeUndefined();
  for (const bad of [
    null,
    'ready',
    { type: 'pcm', id: 1, pcm: new ArrayBuffer(3) },
    { type: 'pcm', id: 1, pcm: new ArrayBuffer(DECODE_PIECE * 2 + 2) },
    { type: 'pcm', id: 1, pcm: [1, 2] },
    { type: 'pcm', id: 1.5, pcm },
    { type: 'done', id: 1, samples: -1 },
    { type: 'done', id: 1 },
    { type: 'failed' },
    { type: 'other', id: 1 },
  ])
    expect(parseDecodeMessage(bad)).toBeUndefined();
});

test('each piece goes on as it comes, in order, and a count at the end that does not match is a failure', () => {
  const got: number[][] = [];
  const c = piecesTo((pcm) => got.push([...pcm]));
  expect(c.add({ type: 'pcm', id: 1, pcm: new Int16Array([1, 2]).buffer })).toBe('more');
  expect(got).toEqual([[1, 2]]);
  expect(c.add({ type: 'pcm', id: 1, pcm: new Int16Array([3]).buffer })).toBe('more');
  expect(c.add({ type: 'done', id: 1, samples: 3 })).toBe('done');
  expect(got).toEqual([[1, 2], [3]]);
  const short = piecesTo(() => {});
  short.add({ type: 'pcm', id: 1, pcm: new Int16Array([1]).buffer });
  expect(short.add({ type: 'done', id: 1, samples: 2 })).toBe('failed');
  expect(piecesTo(() => {}).add({ type: 'failed', id: 1 })).toBe('failed');
  // What takes the pieces may refuse them, or their length before them: the decode fails with that cause.
  const cause = new Error('too long');
  const full = piecesTo(() => {
    throw cause;
  });
  expect(full.add({ type: 'pcm', id: 1, pcm: new Int16Array([1]).buffer })).toBe('failed');
  expect(full.error()).toBe(cause);
  const lengths: number[] = [];
  const long = piecesTo(
    () => {},
    (n) => {
      lengths.push(n);
      if (n > 5) throw cause;
    },
  );
  expect(long.add({ type: 'length', id: 1, samples: 6 })).toBe('failed');
  expect(long.error()).toBe(cause);
  expect(lengths).toEqual([6]);
  expect(piecesTo(() => {}).error()).toBeUndefined();
});

test('the decode window may load its page and the built assets beside it, nothing else', () => {
  const page = 'file:///Applications/Anotacai.app/Contents/Resources/app/out/renderer/decode/index.html';
  const assets = 'file:///Applications/Anotacai.app/Contents/Resources/app/out/renderer/assets';
  expect(isDecodeRequest(page, page)).toBe(true);
  expect(isDecodeRequest(`${assets}/decode-Bja4JeWy.js`, page)).toBe(true);
  for (const url of [
    'file:///etc/passwd',
    'file:///Users/ana/Music/call.m4a',
    'file:///Applications/Anotacai.app/Contents/Resources/app/out/renderer/popover/index.html',
    `${assets}/../../../../../../../etc/passwd`,
    `${assets}/sub/x.js`.replace('file:///', 'file://server/'),
    `${assets}/sub/x.js`,
    `${assets}/..%2F..%2Fsecret`,
    `${assets}/a%2Fb.js`,
    'https://example.com/x.js',
    'blob:file:///x',
    'not a url',
  ])
    expect(isDecodeRequest(url, page)).toBe(false);
  const win = 'file:///C:/Program%20Files/Anotacai/resources/app/out/renderer/decode/index.html';
  expect(
    isDecodeRequest('file:///C:/Program%20Files/Anotacai/resources/app/out/renderer/assets/a.js', win),
  ).toBe(true);
  expect(isDecodeRequest('file:///D:/other/assets/a.js', win)).toBe(false);
});

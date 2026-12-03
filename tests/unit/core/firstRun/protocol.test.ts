import { expect, test } from 'vitest';
import { failureCode, parseModelEvent, parseModelRequest } from '../../../../src/core/firstRun/protocol.ts';

test.each([
  { type: 'progress', n: 1, phase: 'download', done: 10, total: 20 },
  { type: 'progress', n: 2, phase: 'unpack', done: 0, total: 0 },
  { type: 'done', n: 1, dir: '/Users/ana/Library/Application Support/Anotacai/models' },
  { type: 'done', n: 1, dir: 'C:\\Users\\ana\\AppData\\Roaming\\Anotacai\\models' },
  { type: 'failed', n: 1, code: 'checksum' },
  { type: 'failed', n: 1, code: 'no-space' },
])('the main process takes %j', (event) => {
  expect(parseModelEvent(event)).toEqual(event);
});

test.each([
  ['nothing', undefined],
  ['no number', { type: 'done' }],
  ['a number below 1', { type: 'done', n: 0 }],
  ['a phase it does not know', { type: 'progress', n: 1, phase: 'delete', done: 1, total: 1 }],
  ['bytes below 0', { type: 'progress', n: 1, phase: 'download', done: -1, total: 1 }],
  ['bytes that are no whole number', { type: 'progress', n: 1, phase: 'download', done: 0.5, total: 1 }],
  ['a code with words', { type: 'failed', n: 1, code: 'The file /Users/x could not be read' }],
  ['an answer without its folder', { type: 'done', n: 1 }],
  ['a folder that is not absolute', { type: 'done', n: 1, dir: 'models' }],
  ['a folder too long', { type: 'done', n: 1, dir: `/${'x'.repeat(5000)}` }],
  ['a key it does not know', { type: 'done', n: 1, dir: '/m', path: '/Users/x/models' }],
])('the main process refuses %s', (_what, event) => {
  expect(parseModelEvent(event)).toBeUndefined();
});

test('the model process takes start and cancel with a number, and nothing else', () => {
  expect(parseModelRequest({ type: 'start', n: 1 })).toEqual({ type: 'start', n: 1 });
  expect(parseModelRequest({ type: 'cancel', n: 9 })).toEqual({ type: 'cancel', n: 9 });
  expect(parseModelRequest({ type: 'start', n: 1, catalog: {} })).toBeUndefined();
  expect(parseModelRequest({ type: 'start', n: -1 })).toBeUndefined();
});

test('a failure says its code only when it is a plain code', () => {
  expect(failureCode(Object.assign(new Error('x'), { code: 'checksum' }))).toBe('checksum');
  expect(failureCode(Object.assign(new Error('x'), { code: 'ENOENT' }))).toBe('worker');
  expect(failureCode(new Error('x'))).toBe('worker');
  expect(failureCode(null)).toBe('worker');
  expect(failureCode({ code: 'a'.repeat(41) })).toBe('worker');
});

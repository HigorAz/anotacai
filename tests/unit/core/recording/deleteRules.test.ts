import { expect, test } from 'vitest';
import type { LiveView } from '../../../../src/core/liveLines.ts';
import type { WriteFailure } from '../../../../src/core/meetingFile/writer.ts';
import {
  anyRunning,
  deleteAllowedOn,
  fileThere,
  fileTrashResult,
  finishingNow,
  offeredBy,
  recentRows,
  runningNow,
} from '../../../../src/core/recording/deleteRules.ts';

// The small decisions of a delete, as tables (N7 fix round 1, item 12).

const ID = '20261128-101500-a1b2c3';
const OTHER = '20261128-111500-d4e5f6';

test('offered and accepted on macOS only', () => {
  expect(
    [
      ['darwin', true],
      ['win32', false],
      ['linux', false],
    ].map(([p]) => [p, deleteAllowedOn(p as string)]),
  ).toEqual([
    ['darwin', true],
    ['win32', false],
    ['linux', false],
  ]);
});

test('running is recording or paused; stopping and idle are not', () => {
  const table = ['idle', 'recording', 'paused', 'stopping'].map((state) => [
    state,
    anyRunning({ state, sessionId: ID }),
    runningNow({ state, sessionId: ID }, ID),
    runningNow({ state, sessionId: OTHER }, ID),
  ]);
  expect(table).toEqual([
    ['idle', false, false, false],
    ['recording', true, true, false],
    ['paused', true, true, false],
    ['stopping', false, false, false],
  ]);
});

test('finishing is an open session, Transcribe again, or its voices', () => {
  const none = { open: [], redo: [], voices: [] };
  expect(finishingNow(none, ID)).toBe(false);
  expect(finishingNow({ ...none, open: [ID] }, ID)).toBe(true);
  expect(finishingNow({ ...none, redo: [ID] }, ID)).toBe(true);
  expect(finishingNow({ ...none, voices: [ID] }, ID)).toBe(true);
  expect(finishingNow({ open: [OTHER], redo: [OTHER], voices: [OTHER] }, ID)).toBe(false);
});

test('each place offers only what it shows', () => {
  const over: LiveView = {
    phase: 'over',
    text: '',
    revision: 1,
    saved: 'saved',
    meetingId: ID,
    deletable: true,
  };
  const shown = { live: over, asking: ID, recent: [ID] };
  expect(offeredBy('live', ID, shown)).toBe(true);
  expect(offeredBy('live', OTHER, shown)).toBe(false);
  expect(offeredBy('live', ID, { ...shown, live: { ...over, deletable: undefined } as LiveView })).toBe(
    false,
  );
  expect(offeredBy('live', ID, { ...shown, live: { phase: 'none' } })).toBe(false);
  expect(offeredBy('name', ID, shown)).toBe(true);
  expect(offeredBy('name', ID, { ...shown, asking: undefined })).toBe(false);
  expect(offeredBy('recent', ID, shown)).toBe(true);
  expect(offeredBy('recent', ID, { ...shown, recent: [OTHER] })).toBe(false);
});

test('what the move of the file means: only not-found goes on, a folder away stops', () => {
  const codes: WriteFailure[] = [
    'not-found',
    'folder-missing',
    'folder-not-writable',
    'duplicate-id',
    'broken-frontmatter',
    'not-utf8',
    'locked',
    'changed-on-disk',
    'not-a-file',
    'io',
  ];
  const table = codes.map((code) => [code, fileTrashResult({ ok: false, code, warning: '' })]);
  expect(table).toEqual([
    ['not-found', { ok: true, found: false }],
    ['folder-missing', { ok: false, why: 'folder-missing' }],
    ['folder-not-writable', { ok: false, why: 'folder-not-writable' }],
    ['duplicate-id', { ok: false, why: 'duplicate-id' }],
    ['broken-frontmatter', { ok: false, why: 'unreadable' }],
    ['not-utf8', { ok: false, why: 'unreadable' }],
    ['locked', { ok: false, why: 'unreadable' }],
    ['changed-on-disk', { ok: false, why: 'changed' }],
    ['not-a-file', { ok: false, why: 'changed' }],
    ['io', { ok: false, why: 'trash-refused' }],
  ]);
  expect(fileTrashResult({ ok: true, path: 'x.md', changed: true })).toEqual({ ok: true, found: true });
  expect(fileThere({ ok: true, path: 'x.md', changed: false })).toBe('there');
  expect(fileThere({ ok: false, code: 'not-found', warning: '' })).toBe('absent');
  expect(fileThere({ ok: false, code: 'folder-missing', warning: '' })).toBe('unknown');
});

test('the rows of the recent recordings: deleted ones go at once, waiting ones say so, Delete only where offered', () => {
  const recent = [{ id: ID }, { id: OTHER }, { id: '20261128-121500-aaaaaa' }];
  const views: Record<string, { state: 'waiting' | 'deleted' | 'failed'; text: string }> = {
    [ID]: { state: 'deleted', text: 'gone' },
    [OTHER]: { state: 'waiting', text: 'waits' },
  };
  expect(
    recentRows(
      recent,
      (id) => views[id],
      () => true,
    ),
  ).toEqual([
    { id: OTHER, deleting: 'waits' },
    { id: '20261128-121500-aaaaaa', deletable: true },
  ]);
  expect(
    recentRows(
      [{ id: ID }],
      () => undefined,
      () => false,
    ),
  ).toEqual([{ id: ID }]);
  expect(
    recentRows(
      [{ id: ID }],
      () => ({ state: 'failed', text: 'why' }),
      () => true,
    ),
  ).toEqual([{ id: ID, deletable: true }]);
});

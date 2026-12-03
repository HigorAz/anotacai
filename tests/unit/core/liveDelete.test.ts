import { expect, test } from 'vitest';
import { createLiveDesk, type LinesPush, type LiveView } from '../../../src/core/liveWindow.ts';
import { serializeMeeting } from '../../../src/core/meetingFile/format.ts';
import {
  DELETE_BUTTONS,
  type DeletionView,
  deleteQuestion,
} from '../../../src/core/recording/deleteRecording.ts';
import { liveModel } from '../../../src/renderer/live/model.ts';
import type { Phrase } from '../../../src/shared/types.ts';

// N7 in the live window: "Delete this recording" is offered in the bar once the recording is over (or stopping),
// never while it records and never for a held one; once asked, the window says what became of it, and a recording
// that was deleted shows no notes and no lines.

const STARTED = '2026-11-28T10:15:00-03:00';
const ID = '20261128-101500-a1b2c3';
const PHRASES: Phrase[] = [{ channel: 'me', start: 1, end: 3, text: 'bom dia' }];
const FRESH = serializeMeeting(
  {
    id: ID,
    title: 'Ad hoc meeting',
    start: STARTED,
    source: 'adhoc',
    attendees: [],
    languages: [],
    speakers: [],
    summary: 'pending',
  },
  {},
);

function desk(mayDelete = true) {
  const views: LiveView[] = [];
  const pushes: LinesPush[] = [];
  const deletions = new Map<string, DeletionView>();
  const writes: string[] = [];
  let file = FRESH;
  const d = createLiveDesk({
    journal: () => PHRASES,
    vocabulary: () => [],
    after: () => () => {},
    async edit(_id, change) {
      file = change(file);
      writes.push(`file ${file}`);
      return { ok: true, path: 'x.md', changed: true };
    },
    keepNotes: (_dir, kept) => void writes.push(`app data ${kept.text}`),
    mayDelete: () => mayDelete,
    openOnStart: () => false,
    open: () => d.made(),
    tellView: (v) => views.push(v),
    tellLines: (p) => pushes.push(p),
    deletion: (id) => deletions.get(id),
  });
  d.started({ sessionId: ID, dir: `/sessions/${ID}`, startedAt: STARTED });
  return { d, views, pushes, deletions, writes };
}

const offered = (v: LiveView): boolean => v.phase !== 'none' && v.deletable === true;

test('not while it records; offered while it stops and once it is over', async () => {
  const w = desk();
  expect(offered(w.d.view())).toBe(false);
  w.d.stopping(ID);
  expect(offered(w.d.view())).toBe(true);
  await w.d.ended(ID, false);
  expect(w.d.view()).toMatchObject({ phase: 'over', deletable: true, meetingId: ID });
});

test('never for a held one: it has its own Keep or Delete', async () => {
  const w = desk();
  w.d.held(ID);
  w.d.stopping(ID);
  expect(offered(w.d.view())).toBe(false);
  await w.d.ended(ID, true);
  expect(offered(w.d.view())).toBe(false);
});

test('asked: the bar no longer offers it and says it waits; deleted: no notes, no lines', async () => {
  const w = desk();
  w.d.stopping(ID);
  w.deletions.set(ID, { state: 'waiting', text: 'It is deleted as soon as its transcript is written.' });
  w.d.deletionChanged();
  const waiting = w.views.at(-1) as LiveView;
  expect(offered(waiting)).toBe(false);
  expect(liveModel(waiting, []).deleteNotice).toContain('as soon as its transcript is written');
  await w.d.ended(ID, false);
  w.deletions.set(ID, { state: 'deleted', text: 'The recording was deleted.' });
  w.d.deletionChanged();
  const deleted = w.views.at(-1) as LiveView;
  expect(deleted).toMatchObject({ phase: 'over', text: '', deletion: { state: 'deleted' } });
  expect(offered(deleted)).toBe(false);
  expect(w.pushes.at(-1)).toEqual({ from: 0, total: 0, lines: [] });
  const model = liveModel(deleted, [{ time: '00:00:01', who: 'Me', me: true, echo: false, text: 'bom dia' }]);
  expect(model).toMatchObject({
    deleted: true,
    lines: [],
    readOnly: true,
    status: 'The recording was deleted.',
  });
});

test('one that failed is offered again', async () => {
  const w = desk();
  await w.d.ended(ID, false);
  w.deletions.set(ID, { state: 'failed', text: 'The recording was not deleted: why.' });
  w.d.deletionChanged();
  expect(w.d.view()).toMatchObject({ deletable: true, deletion: { state: 'failed' } });
});

test('the confirmation names the recording and what goes, and its default is Cancel', () => {
  const q = deleteQuestion({ id: ID, title: 'Revisão do contrato', startedAt: '2026-11-28T10:15:00-03:00' });
  expect(q.message).toBe('Delete this recording?');
  expect(q.detail).toContain('Revisão do contrato, started 2026-11-28 10:15.');
  expect(q.detail).toContain('removed for good');
  expect(q.detail).toContain('go to the Trash, where you can put them back');
  expect(DELETE_BUTTONS[0]).toBe('Cancel');
  expect(DELETE_BUTTONS).toEqual(['Cancel', 'Delete']);
});

test('not offered when the rule says no (a recording runs, another system, held)', async () => {
  const w = desk(false);
  await w.d.ended(ID, false);
  expect(offered(w.d.view())).toBe(false);
});

test('once a delete runs, nothing of the notes is written anywhere; while it only waits they are saved as usual', async () => {
  const w = desk();
  w.d.stopping(ID);
  w.deletions.set(ID, { state: 'deleting', text: 'Deleting this recording...' });
  w.d.deletionChanged();
  const count = w.writes.length;
  await w.d.save();
  await w.d.ended(ID, false);
  expect(w.writes.slice(count)).toEqual([]);
});

test('a note typed before a delete that waits and then does not happen is in the file of the recording kept', async () => {
  const w = desk();
  const at = (w.d.view() as { revision: number }).revision;
  w.d.type(at, 'typed before the delete');
  w.d.stopping(ID);
  w.deletions.set(ID, { state: 'waiting', text: 'waits' });
  w.d.deletionChanged();
  // The box takes no more text from the confirmation on.
  w.d.type((w.d.view() as { revision: number }).revision, 'typed while it waits');
  expect(liveModel(w.d.view(), []).readOnly).toBe(true);
  await w.d.ended(ID, false);
  w.deletions.set(ID, {
    state: 'failed',
    text: 'The recording was not deleted: it changed while it waited.',
  });
  w.d.deletionChanged();
  const file = w.writes.filter((x) => x.startsWith('file '));
  expect(file.at(-1)).toContain('typed before the delete');
  expect(w.writes.join('\n')).not.toContain('typed while it waits');
});

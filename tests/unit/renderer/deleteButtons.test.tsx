import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { LiveView } from '../../../src/core/liveLines.ts';
import { Live } from '../../../src/renderer/live/Live.tsx';
import { liveModel } from '../../../src/renderer/live/model.ts';
import { NamePrompt } from '../../../src/renderer/name/NamePrompt.tsx';
import type { PopoverModel } from '../../../src/renderer/popover/model.ts';
import { Popover } from '../../../src/renderer/popover/Popover.tsx';

// The three buttons of "Delete this recording" (N7): each shows only where the main process offers it, and what
// became of a delete is said in one line.

const ID = '20261128-101500-a1b2c3';
const over = (more: Partial<LiveView> = {}): LiveView =>
  ({ phase: 'over', text: 'my note', revision: 3, saved: 'saved', meetingId: ID, ...more }) as LiveView;
const live = (view: LiveView) =>
  renderToStaticMarkup(
    <Live model={liveModel(view, [])} text="my note" onType={() => {}} onDelete={() => {}} />,
  );

test('the live bar: the button once offered, a waiting delete in its place, the panes kept but hidden once deleted', () => {
  expect(live(over({ deletable: true }))).toContain('Delete this recording</button>');
  expect(live(over())).not.toContain('Delete this recording');
  const waiting = live(
    over({ deletion: { state: 'waiting', text: 'It is deleted as soon as its transcript is written.' } }),
  );
  expect(waiting).not.toContain('Delete this recording');
  expect(waiting).toContain('It is deleted as soon as its transcript is written.');
  expect(waiting).toMatch(/<textarea[^>]*readOnly=""/);
  const deleted = live(
    over({ text: '', deletion: { state: 'deleted', text: 'The recording was deleted: gone.' } }),
  );
  expect(deleted).toContain('The recording was deleted: gone.');
  // Still in the page, so the next recording in this window finds the same elements.
  expect(deleted).toMatch(/<div class="panes" hidden="">/);
  expect(deleted).toContain('<textarea');
  // The next recording: the panes are shown again, with the same elements.
  const next = live({
    phase: 'live',
    text: '',
    revision: 4,
    saved: 'saved',
    meetingId: '20261128-111500-d4e5f6',
    stampFrom: '2026-11-28T11:15:00-03:00',
  } as LiveView);
  expect(next).toMatch(/<div class="panes">/);
  expect(next).not.toContain('readOnly');
});

test('the name question: Delete beside Save and Keep only when it is offered', () => {
  const view = { id: ID, stamp: '2026-11-28 1015', title: '', placeholder: 'Ad hoc meeting' };
  const withDelete = renderToStaticMarkup(
    <NamePrompt view={view} onSave={() => {}} onKeep={() => {}} onDelete={() => {}} />,
  );
  expect(withDelete).toContain('Delete this recording</button>');
  const without = renderToStaticMarkup(<NamePrompt view={view} onSave={() => {}} onKeep={() => {}} />);
  expect(without).not.toContain('Delete this recording');
});

test('the menu bar list: Delete only on rows that offer it, a waiting one says so, a refusal is one line', () => {
  const model: PopoverModel = {
    summaries: [],
    recent: [
      { id: ID, title: 'Call A', stamp: '2026-11-28 1015', deletable: true },
      { id: '20261128-111500-d4e5f6', title: 'Call B', stamp: '2026-11-28 1115' },
      { id: '20261128-121500-aaaaaa', title: 'Call C', stamp: '2026-11-28 1215', deleting: 'It waits.' },
    ],
    today: [],
    tomorrow: [],
    deleteNotice: 'Nothing can be deleted while a recording runs or is paused.',
  };
  const html = renderToStaticMarkup(
    <Popover
      model={model}
      onJoin={() => {}}
      onRecord={() => {}}
      onSettings={() => {}}
      onSummary={() => {}}
      onLive={() => {}}
      onStop={() => {}}
      onPause={() => {}}
      onNever={() => {}}
      onRename={() => {}}
      onDelete={() => {}}
    />,
  );
  expect(html.match(/aria-label="Delete the recording [^"]+"/g)).toEqual([
    'aria-label="Delete the recording 2026-11-28 1015"',
  ]);
  expect(html).toContain('It waits.');
  expect(html).toContain('Nothing can be deleted while a recording runs or is paused.');
});

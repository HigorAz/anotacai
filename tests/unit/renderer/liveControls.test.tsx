import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { LiveControls } from '../../../src/core/display/liveControls.ts';
import type { NotesView } from '../../../src/core/meetingFile/notes.ts';
import { controlButtons, RecordingControls, takesPress } from '../../../src/renderer/live/Controls.tsx';
import { Live } from '../../../src/renderer/live/Live.tsx';
import { liveModel } from '../../../src/renderer/live/model.ts';

const notes = (over: Partial<NotesView> = {}): NotesView => ({
  text: '',
  revision: 1,
  phase: 'live',
  saved: 'saved',
  ...over,
});
const shown = (controls: LiveControls | undefined) =>
  renderToStaticMarkup(
    <RecordingControls
      controls={controls}
      timeZone="America/Sao_Paulo"
      onPress={() => {}}
      onAnnounce={() => {}}
    />,
  );
const labels = (page: string) => [...page.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1]);

test('while it records: Pause and Stop; paused: Resume and Stop; being finished or not told yet: nothing', () => {
  expect(controlButtons({ state: 'recording' })).toEqual(['pause', 'stop']);
  expect(controlButtons({ state: 'paused' })).toEqual(['resume', 'stop']);
  expect(controlButtons({ state: 'stopping' })).toEqual([]);
  expect(controlButtons(undefined)).toEqual([]);
  expect(shown({ state: 'stopping' })).toBe('');
  expect(shown(undefined)).toBe('');
});

test('with no recording: Start recording, only where one can be made', () => {
  expect(controlButtons({ state: 'idle', start: true })).toEqual(['start']);
  expect(controlButtons({ state: 'idle' })).toEqual([]);
  expect(labels(shown({ state: 'idle', start: true }))).toEqual(['Start recording']);
});

test('the buttons say what they do, the notice to copy first and Stop last', () => {
  const page = shown({
    state: 'recording',
    announce: [
      { language: 'pt', label: 'Copy notice PT' },
      { language: 'en', label: 'Copied' },
    ],
  });
  expect(labels(page)).toEqual(['Copy notice PT', 'Copied', 'Pause', 'Stop']);
  expect(page).toContain('data-control="pause"');
  expect(page).toContain('data-control="stop"');
  expect(page).toContain('data-announce="pt"');
  expect(labels(shown({ state: 'paused' }))).toEqual(['Resume', 'Stop']);
});

test('a press tells which button it was, and a notice its language', () => {
  // Rendered to a string here, so the handlers are read off the element tree instead of clicked.
  const pressed: string[] = [];
  const tree = RecordingControls({
    controls: { state: 'paused', announce: [{ language: 'en', label: 'Copy notice' }] },
    timeZone: 'UTC',
    onPress: (action) => pressed.push(action),
    onAnnounce: (language) => pressed.push(`notice ${language}`),
  });
  const buttons: { props: { onClick(): void } }[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const el = node as { type?: unknown; props?: { children?: unknown; onClick?: () => void } };
    if (el.type === 'button') buttons.push(el as never);
    walk(el.props?.children);
  };
  walk(tree);
  for (const b of buttons) b.props.onClick();
  expect(pressed).toEqual(['notice en', 'resume', 'stop']);
});

test('the bar says Paused, and Finishing, in place of Recording, and is red only while it records', () => {
  const live = notes();
  expect(liveModel(live, [], 'recording')).toMatchObject({
    recording: true,
    status: 'Recording. Your notes are saved into My notes in the meeting file.',
  });
  expect(liveModel(live, [], 'paused')).toMatchObject({
    recording: false,
    status: 'Paused. Your notes are still saved into My notes in the meeting file.',
  });
  expect(liveModel(live, [], 'stopping')).toMatchObject({
    recording: false,
    status: 'Finishing the recording. Your notes are saved into My notes in the meeting file.',
  });
  // Not told yet, or told of none while the window still shows one that runs: as the window has it.
  expect(liveModel(live, []).status).toMatch(/^Recording\./);
  // Told that none runs while the window still shows one that does: it has just ended (or did not start), and
  // its end is being written. Never Recording, in red, beside a recording that is not one.
  expect(liveModel(live, [], 'idle')).toMatchObject({
    recording: false,
    status: 'Finishing the recording. Your notes are saved into My notes in the meeting file.',
  });
  // The notes can be typed all the while.
  expect(liveModel(live, [], 'paused').readOnly).toBe(false);
});

test('what the window says of a recording that is over or held is not changed by the buttons', () => {
  const over = notes({ phase: 'over' });
  expect(liveModel(over, [], 'recording').status).toBe(liveModel(over, []).status);
  const held = { ...notes(), held: true as const };
  expect(liveModel(held, [], 'paused').status).toBe(liveModel(held, []).status);
});

test('the buttons are in the bar at the top, after what it says, and outside the status', () => {
  const page = renderToStaticMarkup(
    <Live
      model={liveModel(notes(), [], 'recording')}
      text=""
      onType={() => {}}
      controls={
        <RecordingControls
          controls={{ state: 'recording' }}
          timeZone="UTC"
          onPress={() => {}}
          onAnnounce={() => {}}
        />
      }
    />,
  );
  expect(page).toMatch(
    /<header class="top recording"><p class="status recording" role="status">[^<]*<\/p><div class="controls">.*?<\/div><\/header>/,
  );
});

test('since when it records, in the time of the place, while it records, is paused or is being finished', () => {
  const since = '2026-11-30T17:05:00.000Z';
  expect(shown({ state: 'recording', since })).toContain('<span class="since">since 14:05</span>');
  expect(shown({ state: 'paused', since })).toContain('<span class="since">since 14:05</span>');
  // Being finished: nothing to press, and still since when.
  expect(shown({ state: 'stopping', since })).toBe(
    '<div class="controls"><span class="since">since 14:05</span></div>',
  );
  // A start that is no time says nothing.
  expect(shown({ state: 'recording', since: 'yesterday' })).not.toContain('since');
});

test('the hotkey is shown on the button it presses: Pause and Resume, or Start', () => {
  expect(shown({ state: 'recording', hotkey: '⌃⌥P' })).toContain(
    '<button type="button" data-control="pause" aria-label="Pause">Pause<kbd>⌃⌥P</kbd></button>',
  );
  expect(shown({ state: 'paused', hotkey: '⌃⌥P' })).toContain(
    '<button type="button" data-control="resume" aria-label="Resume">Resume<kbd>⌃⌥P</kbd></button>',
  );
  expect(shown({ state: 'idle', start: true, hotkey: '⌃⌥R' })).toContain(
    '<button type="button" data-control="start" aria-label="Start recording">Start recording<kbd>⌃⌥R</kbd></button>',
  );
  // Stop has none of its own, and a button without a hotkey has no empty key.
  expect(shown({ state: 'recording', hotkey: '⌃⌥P' })).toContain(
    '<button type="button" data-control="stop" aria-label="Stop">Stop</button>',
  );
  expect(shown({ state: 'recording' })).not.toContain('<kbd');
});

test('Start is not offered while the window still shows a recording that runs, whatever it is told', () => {
  // After Stop the window is told that none runs a moment before its own recording is over.
  expect(controlButtons({ state: 'idle', start: true }, true)).toEqual([]);
  expect(controlButtons({ state: 'idle', start: true }, false)).toEqual(['start']);
  expect(controlButtons({ state: 'recording' }, true)).toEqual(['pause', 'stop']);
  const page = renderToStaticMarkup(
    <RecordingControls
      controls={{ state: 'idle', start: true, hotkey: '⌃⌥R' }}
      running
      timeZone="UTC"
      onPress={() => {}}
      onAnnounce={() => {}}
    />,
  );
  expect(page).toBe('');
});

test('a double click on Pause pauses once, and a press of Pause is never the one that is dropped', () => {
  // The second click of a double click on Pause lands on Resume once the button is drawn again: not taken.
  expect(takesPress('resume', { action: 'pause', at: 1000 }, 1300)).toBe(false);
  expect(takesPress('resume', { action: 'pause', at: 1000 }, 1500)).toBe(true);
  // Resume pressed by mistake and Pause right after it: the Pause counts, or it would go on recording.
  expect(takesPress('pause', { action: 'resume', at: 1000 }, 1100)).toBe(true);
  expect(takesPress('pause', { action: 'pause', at: 1000 }, 1100)).toBe(true);
  // Stop and Start are never held back, and neither is a first press.
  expect(takesPress('stop', { action: 'pause', at: 1000 }, 1001)).toBe(true);
  expect(takesPress('start', { action: 'pause', at: 1000 }, 1001)).toBe(true);
  expect(takesPress('resume', undefined, 5)).toBe(true);
});

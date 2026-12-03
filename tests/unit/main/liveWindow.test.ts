import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { serializeMeeting } from '../../../src/core/meetingFile/format.ts';
import { readMyNotes } from '../../../src/core/meetingFile/notes.ts';
import { changeList } from '../../../src/core/settings/lists.ts';
import { defaultSettings } from '../../../src/core/settings/schema.ts';
import { createSettingsService } from '../../../src/core/settings/service.ts';
import { Journal } from '../../../src/core/stt/journal.ts';

// No word is corrected in these tests (core/transcript/correction.test.ts has them).
const vocabulary = {
  read: () => ({ settings: defaultSettings(), problems: [], revision: '' }),
  change: () => ({ settings: defaultSettings(), problems: ['not-saved'], revision: '' }),
};
const electron = vi.hoisted(() => ({
  quitListeners: [] as ((event: { preventDefault(): void }) => void)[],
  quits: 0,
}));
vi.mock('electron', () => ({
  app: {
    on: (name: string, fn: (event: { preventDefault(): void }) => void) => {
      if (name === 'before-quit') electron.quitListeners.push(fn);
    },
    quit: () => {
      electron.quits++;
    },
    focus() {},
  },
  BrowserWindow: { getAllWindows: () => [] },
  shell: { openPath: async () => '' },
  clipboard: {},
  nativeImage: {},
}));
const { LIVE_KEEP_AFTER_MS, startLiveWindow } = await import('../../../src/main/liveWindow.ts');

/** No image is pasted in these tests. */
const images = {
  folder: () => '/meetings',
  clipboard: () => ({ hasText: async () => true, imageBytes: async () => undefined }),
};

const settle = () => new Promise((r) => setTimeout(r, 30));

test('quit with unsaved notes saves them first, once', async () => {
  let file = serializeMeeting(
    {
      id: 's1',
      title: 'Client Cadence',
      start: '2026-11-24T15:00:00-03:00',
      source: 'adhoc',
      attendees: [],
      languages: [],
      speakers: [],
      summary: 'pending',
    },
    {},
  );
  const live = startLiveWindow({
    rendererDir: '/app/renderer',
    windows: { get: () => undefined, open: () => ({ show() {}, focus() {} }) } as never,
    settings: defaultSettings,
    images,
    vocabulary,
    async edit(_id, change) {
      file = change(file);
      return { ok: true, path: 'x.md', changed: true };
    },
  });
  const quit = () => {
    let prevented = false;
    for (const fn of electron.quitListeners) fn({ preventDefault: () => (prevented = true) });
    return prevented;
  };
  // Nothing unsaved: the quit goes on.
  expect(quit()).toBe(false);
  live.recording.started({
    sessionId: 's1',
    dir: '/sessions/s1',
    startedAt: '2026-11-24T15:00:00-03:00',
    title: 'Client Cadence',
    source: 'adhoc',
    finished: false,
    transcribed: false,
  });
  live.handlers['live:notes'](0, 'typed right before the quit');
  expect(quit()).toBe(true);
  expect(readMyNotes(file)).toBe('');
  await settle();
  expect(readMyNotes(file)).toBe('typed right before the quit');
  expect(electron.quits).toBe(1);
  // The quit it asked for again is not held a second time.
  live.handlers['live:notes'](0, 'more');
  expect(quit()).toBe(false);
});

// A window as the app's windows hand it out: what the live window asks of it, and its events.
function fakeWindow(at: { x: number; y: number; width: number; height: number }) {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const window = {
    bounds: at,
    set: [] as (typeof at)[],
    destroyed: false,
    setBounds(b: typeof at) {
      window.set.push(b);
      window.bounds = b;
    },
    getNormalBounds: () => window.bounds,
    getBounds: () => window.bounds,
    isDestroyed: () => window.destroyed,
    on(name: string, fn: (...args: unknown[]) => void) {
      listeners.set(name, [...(listeners.get(name) ?? []), fn]);
    },
    emit(name: string, ...args: unknown[]) {
      for (const fn of listeners.get(name) ?? []) fn(...args);
    },
    listening: (name: string) => (listeners.get(name) ?? []).length,
    show() {},
    focus() {},
  };
  return window;
}

function liveWith(bounds?: {
  place(): { x: number; y: number; width: number; height: number };
  moved(b: { x: number; y: number; width: number; height: number }): void;
  traced?(step: string, b: { x: number; y: number; width: number; height: number }): void;
}) {
  let window: ReturnType<typeof fakeWindow> | undefined;
  const made: ReturnType<typeof fakeWindow>[] = [];
  const live = startLiveWindow({
    rendererDir: '/app/renderer',
    windows: {
      get: (kind: string) => (kind === 'live' ? window : undefined),
      open() {
        if (!window) {
          window = fakeWindow({ x: 0, y: 0, width: 760, height: 560 });
          made.push(window);
        }
        return window;
      },
    } as never,
    settings: defaultSettings,
    images,
    vocabulary,
    edit: async () => ({ ok: true, path: 'x.md', changed: false }),
    ...(bounds && { bounds }),
  });
  return {
    live,
    made,
    /** The owner closed it: the next open makes another. */
    close() {
      window?.emit('close');
      if (window) window.destroyed = true;
      window = undefined;
    },
  };
}

const PLACE = { x: 190, y: 49, width: 900, height: 759 };

test('a live window that is made opens where it is told to; one that is there already is left where it is', () => {
  const places: number[] = [];
  const { live, made } = liveWith({
    place() {
      places.push(1);
      return PLACE;
    },
    moved() {},
  });
  live.open();
  expect(made[0]?.set).toEqual([PLACE]);
  // The owner dragged it; opening it again (the tray line, the popover) does not put it back.
  if (made[0]) made[0].bounds = { x: 5, y: 60, width: 1000, height: 700 };
  live.open();
  expect(made).toHaveLength(1);
  expect(made[0]?.set).toEqual([PLACE]);
  expect(places).toHaveLength(1);
});

test('every step of a drag is told for the log, once each: what is about to be, with the edge, and what is', () => {
  const steps: string[] = [];
  const { live, made } = liveWith({
    place: () => PLACE,
    moved() {},
    traced: (step, b) => steps.push(`${step} ${b.x},${b.y} ${b.width}x${b.height}`),
  });
  live.open();
  const window = made[0];
  if (!window) throw new Error('no window');
  // The bottom edge is dragged down by 10: the system says what will be, then that it is, many times over.
  const lower = { ...PLACE, height: PLACE.height + 10 };
  window.emit('will-resize', {}, lower, { edge: 'bottom' });
  window.emit('will-resize', {}, lower, { edge: 'bottom' });
  window.bounds = lower;
  window.emit('resize');
  window.emit('resize');
  // The fault the owner saw: during that drag the window is somewhere else.
  const jumped = { ...lower, x: lower.x + 300 };
  window.emit('will-move', {}, jumped);
  window.bounds = jumped;
  window.emit('move');
  window.emit('resized');
  window.emit('moved');
  expect(steps).toEqual([
    'will-resize bottom 190,49 900x769',
    'resize 190,49 900x769',
    'will-move 490,49 900x769',
    'move 490,49 900x769',
    'resized 490,49 900x769',
    'moved 490,49 900x769',
  ]);
  // What is no place is not told, nor anything of a window that is gone.
  window.emit('will-resize', {}, { x: 1, y: 2, width: Number.NaN, height: 4 }, {});
  window.emit('will-move', {}, undefined);
  window.emit('will-resize', {}, PLACE);
  expect(steps.at(-1)).toBe('will-resize 190,49 900x759');
  window.destroyed = true;
  window.emit('resize');
  expect(steps).toHaveLength(7);
});

test('without a log to tell, no step of a drag is listened for', () => {
  const { live, made } = liveWith({ place: () => PLACE, moved() {} });
  live.open();
  expect(made[0]?.listening('will-resize')).toBe(0);
  expect(made[0]?.listening('resize')).toBe(0);
  expect(made[0]?.listening('resized')).toBe(1);
});

test('what the owner made of it is told once it has rested; a window never moved is not', () => {
  vi.useFakeTimers();
  try {
    const kept: unknown[] = [];
    const { live, made, close } = liveWith({ place: () => PLACE, moved: (b) => kept.push(b) });
    live.open();
    const window = made[0];
    if (!window) throw new Error('no window');
    // The system says "moved" of the place the app itself put it at: nothing to remember.
    window.emit('moved');
    window.emit('resized');
    vi.advanceTimersByTime(LIVE_KEEP_AFTER_MS);
    expect(kept).toEqual([]);

    // A drag: "moved" for every step of it. Nothing is told (each telling is a file written) until it rests.
    for (let step = 1; step <= 30; step++) {
      window.bounds = { x: 190 + step * 5, y: 49 + step, width: 900, height: 759 };
      window.emit('moved');
      vi.advanceTimersByTime(16);
    }
    expect(kept).toEqual([]);
    vi.advanceTimersByTime(LIVE_KEEP_AFTER_MS - 17);
    expect(kept).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(kept).toEqual([{ x: 340, y: 79, width: 900, height: 759 }]);

    // The same again (a zoom and back: the size before the zoom is what counts) tells nothing more.
    window.emit('resized');
    vi.advanceTimersByTime(LIVE_KEEP_AFTER_MS);
    expect(kept).toHaveLength(1);

    // Resized and closed before it has rested: told at once, and once.
    window.bounds = { x: 340, y: 79, width: 1200, height: 700 };
    window.emit('resized');
    close();
    expect(kept).toEqual([
      { x: 340, y: 79, width: 900, height: 759 },
      { x: 340, y: 79, width: 1200, height: 700 },
    ]);
    vi.advanceTimersByTime(LIVE_KEEP_AFTER_MS * 2);
    expect(kept).toHaveLength(2);

    // Opened, never touched, closed: nothing is told, so it opens on the pointer's screen the next time too.
    live.open();
    expect(made).toHaveLength(2);
    close();
    vi.advanceTimersByTime(LIVE_KEEP_AFTER_MS);
    expect(kept).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

test('without a place to open at, the window is left as the system made it', () => {
  const { live, made } = liveWith();
  live.open();
  expect(made[0]?.set).toEqual([]);
});

test('a word corrected with no recording that runs saves nothing, and the log has only the code', () => {
  const logs = vi.spyOn(console, 'info').mockImplementation(() => {});
  const { live } = liveWith();
  expect(live.handlers['live:correct']('meeting', 'Kickoff')).toEqual({ ok: false, code: 'over' });
  expect(live.handlers['live:terms']()).toEqual([]);
  expect(logs.mock.calls.map((c) => c.join(' '))).toEqual(['live: a correction was refused over']);
  logs.mockRestore();
});

describe('a word corrected in a recording that runs', () => {
  const STARTED = '2026-11-24T15:00:00-03:00';
  function running() {
    const root = mkdtempSync(join(tmpdir(), 'anotacai-live-correct-'));
    const dir = join(root, 's1');
    mkdirSync(dir);
    new Journal(dir).append({ channel: 'others', start: 1, end: 3, text: 'we can start the meeting now' });
    const settingsDir = join(root, 'settings');
    mkdirSync(settingsDir);
    writeFileSync(
      join(settingsDir, 'settings.json'),
      JSON.stringify({ vocabulary: [{ term: 'Ana Souza', mishearings: ['ana sousa'] }] }),
    );
    const service = createSettingsService({
      dir: settingsDir,
      loginItem: undefined,
      onChange: () => live.settingsChanged(),
      onError: () => {},
      now: () => new Date(5_000_000),
    });
    let listener: ((e: unknown) => void) | undefined;
    const live = startLiveWindow({
      rendererDir: '/app/renderer',
      windows: { get: () => undefined, open: () => ({ show() {}, focus() {} }) } as never,
      settings: service.current,
      images,
      vocabulary: { read: service.get, change: (change) => changeList(service, change) },
      edit: async () => ({ ok: true, path: 'x.md', changed: false }),
    });
    live.listen({
      on: (l: (e: unknown) => void) => {
        listener = l;
      },
    } as never);
    live.recording.started({
      sessionId: 's1',
      dir,
      startedAt: STARTED,
      title: 'Weekly',
      source: 'adhoc',
      finished: false,
      transcribed: false,
    });
    const status = (state: string, held: string[] = []) =>
      listener?.({ type: 'change', status: { state, sessionId: 's1', held } });
    return { live, service, status };
  }
  const WORDS = ['meeting', 'Kickoff', 'ana sousa', 'Ana Souza', 'Anna'];

  test('the log says that it was corrected or why not, never the text or the term', () => {
    const logs = vi.spyOn(console, 'info').mockImplementation(() => {});
    const { live, service } = running();
    expect(live.handlers['live:correct']('meeting', 'Kickoff')).toEqual({ ok: true });
    expect(service.current().vocabulary).toEqual([
      { term: 'Ana Souza', mishearings: ['ana sousa'] },
      { term: 'Kickoff', mishearings: ['meeting'] },
    ]);
    // A refusal that names a term goes back to the window with it, not to the log.
    expect(live.handlers['live:correct']('ana sousa', 'Anna')).toEqual({
      ok: false,
      code: 'other-term',
      term: 'Ana Souza',
    });
    const lines = logs.mock.calls.map((c) => c.join(' '));
    expect(lines).toEqual(['live: a word was corrected', 'live: a correction was refused other-term']);
    for (const line of lines)
      for (const word of WORDS) expect(line.toLowerCase()).not.toContain(word.toLowerCase());
    logs.mockRestore();
  });

  test('the terms, and no mishearing, while a correction can be made; nothing once it is stopping or held', () => {
    const one = running();
    expect(one.live.handlers['live:terms']()).toEqual(['Ana Souza']);
    one.status('stopping');
    expect(one.live.handlers['live:terms']()).toEqual([]);
    expect(one.live.handlers['live:correct']('meeting', 'Kickoff')).toEqual({ ok: false, code: 'over' });
    const two = running();
    two.status('recording', ['s1']);
    expect(two.live.handlers['live:terms']()).toEqual([]);
    expect(two.live.handlers['live:correct']('meeting', 'Kickoff')).toEqual({ ok: false, code: 'over' });
    expect(two.service.current().vocabulary).toHaveLength(1);
  });
});

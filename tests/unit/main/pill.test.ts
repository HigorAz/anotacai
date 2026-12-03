import { expect, test } from 'vitest';
import { trayText } from '../../../src/core/display/countdown.ts';
import { PILL_HIDE } from '../../../src/core/display/pill.ts';
import { createPill, type PillWindow } from '../../../src/main/pill.ts';
import type { Agenda, CalendarEvent } from '../../../src/shared/types.ts';

const NOW = new Date('2026-11-24T13:00:00Z');

function event(title: string, inMin: number): CalendarEvent {
  const start = new Date(NOW.getTime() + inMin * 60_000);
  return {
    id: title,
    providerId: 'ics',
    calendarId: 'c',
    title,
    start: start.toISOString(),
    end: new Date(start.getTime() + 30 * 60_000).toISOString(),
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    attendees: [],
    attendeesKnown: true,
  } as CalendarEvent;
}

function setUp(on = true, platform = 'win32') {
  const state = {
    on,
    opened: 0,
    closed: 0,
    hidden: 0,
    pushed: [] as string[],
    shown: 0,
    calls: [] as unknown[][],
  };
  let window: (PillWindow & { bounds?: unknown; visible: boolean }) | undefined;
  const make = () => {
    const w = {
      visible: false,
      bounds: undefined as unknown,
      isVisible: () => w.visible,
      setBounds(b: unknown) {
        w.bounds = b;
      },
      showInactive() {
        w.visible = true;
        state.shown++;
      },
      setAlwaysOnTop(...args: unknown[]) {
        state.calls.push(['setAlwaysOnTop', ...args]);
      },
      setVisibleOnAllWorkspaces(...args: unknown[]) {
        state.calls.push(['setVisibleOnAllWorkspaces', ...args]);
      },
    };
    return w;
  };
  const pill = createPill({
    windows: {
      open() {
        state.opened++;
        window ??= make();
        return window;
      },
      get: () => window,
      close() {
        state.closed++;
        window = undefined;
      },
    },
    on: () => state.on,
    bounds: () => ({ x: 1, y: 2, width: 320, height: 32 }),
    push: (view) => state.pushed.push(view.text),
    hide: () => state.hidden++,
    platform,
  });
  return { pill, state, window: () => window };
}

test('its menu (a right click on it) has one line, which hides it through the setting', () => {
  const { pill, state } = setUp();
  const items = pill.menu();
  expect(items.map((i) => i.label)).toEqual([PILL_HIDE]);
  items[0]?.click();
  expect(state.hidden).toBe(1);
});

test('the pill shows the same text as trayText, for the same agenda', () => {
  const { pill } = setUp();
  const agenda: Agenda = { current: [], next: [event('Standup', 12)], today: [], tomorrow: [], stale: false };
  const text = trayText(agenda, { state: 'idle' }, NOW, { maxTitle: 30 });
  pill.setText(text);
  expect(pill.get()).toEqual({ text: 'Standup in 12m' });
  expect(pill.get().text).toBe(text);
});

test('on, it opens at its place without taking the focus; off, it closes', () => {
  const { pill, state, window } = setUp();
  pill.sync();
  expect(state.opened).toBe(1);
  expect(window()?.bounds).toEqual({ x: 1, y: 2, width: 320, height: 32 });
  expect(window()?.visible).toBe(true);
  pill.sync();
  expect(state.shown).toBe(1); // already shown: left where the owner put it
  state.on = false;
  pill.sync();
  expect(state.closed).toBe(1);
  expect(window()).toBeUndefined();
});

test('off from the start, no window is made', () => {
  const { pill, state } = setUp(false);
  pill.sync();
  pill.setText('Standup in 12m');
  expect(state.opened).toBe(0);
  expect(state.pushed).toEqual([]);
});

test('a new text goes to an open pill once; the same text is not sent again', () => {
  const { pill, state } = setUp();
  pill.sync();
  pill.setText('Standup in 12m');
  pill.setText('Standup in 12m');
  pill.setText('Standup in 11m');
  expect(state.pushed).toEqual(['Standup in 12m', 'Standup in 11m']);
});

test('before the first tick it says Anotaçaí, as the tray does', () => {
  expect(setUp().pill.get()).toEqual({ text: 'Anotaçaí' });
});

test('on macOS it floats over every space and full-screen app without becoming a dock app; elsewhere none of that', () => {
  const mac = setUp(true, 'darwin');
  mac.pill.sync();
  expect(mac.state.calls).toEqual([
    ['setAlwaysOnTop', true, 'floating'],
    ['setVisibleOnAllWorkspaces', true, { visibleOnFullScreen: true, skipTransformProcessType: true }],
  ]);
  const pc = setUp(true, 'win32');
  pc.pill.sync();
  expect(pc.state.calls).toEqual([]);
});

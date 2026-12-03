import { beforeEach, expect, test, vi } from 'vitest';
import type { MenuAction, MenuLine } from '../../../src/core/calendar/menu.ts';

type Item = { label?: string; enabled?: boolean; click?: (...args: unknown[]) => void };
const electron = vi.hoisted(() => ({
  menus: [] as { label?: string; enabled?: boolean; click?: (...args: unknown[]) => void }[][],
  heard: new Map<string, () => void>(),
  set: [] as unknown[],
  popped: [] as unknown[],
  images: [] as { png: Buffer; scaleFactor?: number }[],
  setImages: [] as unknown[],
  tips: [] as string[],
}));
vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0' },
  // Every menu that is made is the one shown: by the system on Windows, on a right click on macOS.
  Menu: {
    buildFromTemplate: (items: Item[]) => {
      electron.menus.push(items);
      return items;
    },
  },
  nativeImage: {
    createFromBuffer: (png: Buffer, opts?: { scaleFactor?: number }) => {
      const image = { png, scaleFactor: opts?.scaleFactor };
      electron.images.push(image);
      return image;
    },
  },
  Tray: class {
    setImage = (image: unknown) => electron.setImages.push(image);
    setToolTip = (text: string) => electron.tips.push(text);
    setTitle = () => {};
    setContextMenu = (items: Item[]) => electron.set.push(items);
    popUpContextMenu = (items: Item[]) => electron.popped.push(items);
    on = (event: string, fn: () => void) => electron.heard.set(event, fn);
  },
}));
vi.mock('../../../src/main/trayImage.ts', () => ({ trayImage: () => undefined }));
const { createTray } = await import('../../../src/main/tray.ts');
const { renderTrayIcon } = await import('../../../src/core/display/trayIcon.ts');
const { tooltipText } = await import('../../../src/core/display/tooltip.ts');
const { PILL_HIDE } = await import('../../../src/core/display/pill.ts');

const LINE = 'a line about the settings';
const labels = () => (electron.menus.at(-1) ?? []).map((item) => item.label).filter((l) => l !== undefined);

beforeEach(() => {
  electron.menus.length = 0;
  electron.set.length = 0;
  electron.popped.length = 0;
  electron.heard.clear();
  electron.images.length = 0;
  electron.setImages.length = 0;
});

function setUp(first?: string, platform = process.platform) {
  const now = {
    notice: first,
    login: false,
    fresh: 0,
    reads: 0,
    lines: [] as MenuLine[],
    clicks: [] as MenuAction[],
    popovers: 0,
  };
  const view = createTray({
    commit: '0123456789',
    launchAtLogin: () => {
      now.reads++;
      return now.login;
    },
    setLaunchAtLogin: () => {},
    notice: () => now.notice,
    startFresh: () => now.fresh++,
    calendar: () => now.lines,
    click: (action) => now.clicks.push(action),
    openPopover: () => now.popovers++,
    platform,
  });
  return { now, view };
}

test('closed settings show one line that cannot be clicked, and start fresh under it', () => {
  const { now, view } = setUp(LINE);
  expect(labels()).toEqual(['Anotaçaí 1.0.0 (0123456)', LINE, 'Start fresh...', 'Launch at login', 'Quit']);
  expect(view.menu()).toBe(electron.menus.at(-1));
  const [, line, fresh] = electron.menus.at(-1) ?? [];
  expect(line?.enabled).toBe(false);
  expect(fresh?.enabled).toBeUndefined();
  fresh?.click?.();
  expect(now.fresh).toBe(1);
});

test('without a line there is nothing to start fresh', () => {
  setUp();
  expect(labels()).toEqual(['Anotaçaí 1.0.0 (0123456)', 'Launch at login', 'Quit']);
});

test('while the model is missing the menu opens the first-run window, and the line goes once it is in', () => {
  let missing = true;
  let opened = 0;
  const view = createTray({
    commit: '0123456789',
    setup: () => (missing ? { label: 'Set up Anotaçaí...', click: () => opened++ } : undefined),
    launchAtLogin: () => false,
    setLaunchAtLogin: () => {},
    notice: () => undefined,
    startFresh: () => {},
    calendar: () => [],
    click: () => {},
    openPopover: () => {},
  });
  expect(labels()).toEqual(['Anotaçaí 1.0.0 (0123456)', 'Set up Anotaçaí...', 'Launch at login', 'Quit']);
  (electron.menus.at(-1) ?? []).find((i) => i.label === 'Set up Anotaçaí...')?.click?.();
  expect(opened).toBe(1);
  missing = false;
  view.rebuildMenu();
  expect(labels()).toEqual(['Anotaçaí 1.0.0 (0123456)', 'Launch at login', 'Quit']);
});

test('while the floating window shows, the menu can hide it, and the line goes once it is hidden', () => {
  let shown = true;
  let hidden = 0;
  const view = createTray({
    commit: '0123456789',
    pill: () => (shown ? { label: PILL_HIDE, click: () => hidden++ } : undefined),
    launchAtLogin: () => false,
    setLaunchAtLogin: () => {},
    notice: () => undefined,
    startFresh: () => {},
    calendar: () => [],
    click: () => {},
    openPopover: () => {},
  });
  expect(labels()).toEqual(['Anotaçaí 1.0.0 (0123456)', PILL_HIDE, 'Launch at login', 'Quit']);
  (electron.menus.at(-1) ?? []).find((i) => i.label === PILL_HIDE)?.click?.();
  expect(hidden).toBe(1);
  shown = false;
  view.rebuildMenu();
  expect(labels()).toEqual(['Anotaçaí 1.0.0 (0123456)', 'Launch at login', 'Quit']);
});

test('a display tick rebuilds the menu only when the line changed', () => {
  const { now, view } = setUp();
  view.refreshLines();
  expect(electron.menus).toHaveLength(1);
  now.notice = LINE;
  view.refreshLines();
  view.refreshLines();
  expect(electron.menus).toHaveLength(2);
  expect(labels()).toContain(LINE);
  now.notice = undefined;
  view.refreshLines();
  expect(labels()).not.toContain(LINE);
});

test.each([
  ['the line', (now: ReturnType<typeof setUp>['now']) => Object.assign(now, { notice: LINE })],
  ['the login item', (now: ReturnType<typeof setUp>['now']) => Object.assign(now, { login: true })],
])('the pointer shows %s as it is now', (_, change) => {
  const { now } = setUp();
  const enter = electron.heard.get('mouse-enter');
  enter?.();
  expect(electron.menus).toHaveLength(1);
  change(now);
  enter?.();
  expect(electron.menus).toHaveLength(2);
});

test('the lines about the calendars are above the switch, and one with an action can be clicked', () => {
  const { now, view } = setUp();
  now.lines = [
    { label: '15:00  Standup', action: { type: 'join', eventId: 'e1' } },
    { label: 'Calendar links: Work: HTTP 404' },
    { label: 'Refresh now', action: { type: 'refresh' } },
  ];
  view.refreshLines();
  expect(labels()).toEqual([
    'Anotaçaí 1.0.0 (0123456)',
    '15:00  Standup',
    'Calendar links: Work: HTTP 404',
    'Refresh now',
    'Launch at login',
    'Quit',
  ]);
  const items = (electron.menus.at(-1) ?? []).filter((item) => item.label);
  items[1]?.click?.();
  items[3]?.click?.();
  expect(now.clicks).toEqual([{ type: 'join', eventId: 'e1' }, { type: 'refresh' }]);
  expect(items[2]).toEqual({ label: 'Calendar links: Work: HTTP 404', enabled: false });
});

test('a display tick leaves the menu alone while its lines are the same', () => {
  const { now, view } = setUp();
  now.lines = [{ label: '15:00  Standup' }];
  view.refreshLines();
  expect(electron.menus).toHaveLength(2);
  now.lines = [{ label: '15:00  Standup' }];
  view.refreshLines();
  expect(electron.menus).toHaveLength(2);
  now.lines = [{ label: '15:00  Standup', action: { type: 'join', eventId: 'e1' } }];
  view.refreshLines();
  expect(electron.menus).toHaveLength(3);
});

test('stop, pause and resume show while a recording runs, and the menu follows them', () => {
  const lines: { label: string; click: () => void }[] = [];
  let clicked = '';
  createTray({
    commit: '0123456789',
    launchAtLogin: () => false,
    setLaunchAtLogin: () => {},
    notice: () => undefined,
    startFresh: () => {},
    calendar: () => [],
    click: () => {},
    openPopover: () => {},
    recording: () => lines,
  });
  expect(labels()).toEqual(['Anotaçaí 1.0.0 (0123456)', 'Launch at login', 'Quit']);
  lines.push({ label: 'Stop recording', click: () => (clicked = 'stop') });
  electron.heard.get('mouse-enter')?.();
  expect(labels()).toEqual(['Anotaçaí 1.0.0 (0123456)', 'Stop recording', 'Launch at login', 'Quit']);
  (electron.menus.at(-1) ?? []).find((i) => i.label === 'Stop recording')?.click?.();
  expect(clicked).toBe('stop');
});

test('a line that cannot be clicked and a submenu show, and a change of either makes the menu again', () => {
  type Line = {
    label: string;
    click?: () => void;
    enabled?: boolean;
    submenu?: { label: string; click: () => void }[];
  };
  let lines: Line[] = [{ label: 'Recovering a recording that was cut off...', enabled: false }];
  createTray({
    commit: '0123456789',
    launchAtLogin: () => false,
    setLaunchAtLogin: () => {},
    notice: () => undefined,
    startFresh: () => {},
    calendar: () => [],
    click: () => {},
    openPopover: () => {},
    recording: () => lines,
  });
  const line = (electron.menus.at(-1) ?? []).find(
    (i) => i.label === 'Recovering a recording that was cut off...',
  );
  expect(line?.enabled).toBe(false);
  const built = electron.menus.length;
  lines = [{ label: 'Transcribe again', submenu: [{ label: 'Weekly sync (2026-11-24)', click: () => {} }] }];
  electron.heard.get('mouse-enter')?.();
  expect(electron.menus.length).toBe(built + 1);
  lines = [{ label: 'Transcribe again', submenu: [{ label: 'Planning (2026-11-25)', click: () => {} }] }];
  electron.heard.get('mouse-enter')?.();
  expect(electron.menus.length).toBe(built + 2);
  electron.heard.get('mouse-enter')?.();
  expect(electron.menus.length).toBe(built + 2);
});

test('a click opens the popover; on macOS the menu comes with a right click, elsewhere the system shows it', () => {
  const mac = setUp(undefined, 'darwin');
  electron.heard.get('click')?.();
  expect(mac.now.popovers).toBe(1);
  expect(electron.set).toEqual([]);
  electron.heard.get('right-click')?.();
  expect(electron.popped).toEqual([mac.view.menu()]);
  electron.heard.clear();
  const pc = setUp(undefined, 'win32');
  electron.heard.get('click')?.();
  expect(pc.now.popovers).toBe(1);
  expect(electron.set.at(-1)).toBe(pc.view.menu());
  expect(electron.heard.has('right-click')).toBe(false);
});

test('on Windows the icon carries the minutes and the recording mark, drawn by renderTrayIcon', () => {
  const { view } = setUp(undefined, 'win32');
  view.setIcon(12, false);
  view.setIcon(12, false); // the same picture is not set again
  view.setIcon(12, true);
  view.setIcon(5, true);
  view.setIcon(undefined, false);
  expect(electron.images.map((i) => i.png)).toEqual([
    renderTrayIcon(12, false),
    renderTrayIcon(12, true),
    renderTrayIcon(5, true),
    renderTrayIcon(undefined, false),
  ]);
  // 32 pixels for 16 points: sharp on a screen at 200 percent, scaled down at 100.
  expect(electron.images.every((i) => i.scaleFactor === 2)).toBe(true);
  expect(electron.setImages).toEqual(electron.images);
});

test('on macOS the icon stays the template ring: the minutes are in the text beside it', () => {
  const { view } = setUp(undefined, 'darwin');
  view.setIcon(12, true);
  expect(electron.images).toEqual([]);
  expect(electron.setImages).toEqual([]);
});

test('the tooltip carries the line, cut to what Windows shows on a character edge', () => {
  const { view } = setUp(undefined, 'win32');
  view.setText('Standup in 12m');
  const long = `${'a'.repeat(120)}👨‍👩‍👧‍👦 in 12m`;
  view.setText(long);
  expect(electron.tips.slice(-2)).toEqual(['Standup in 12m', tooltipText(long)]);
  expect(electron.tips.at(-1)?.length).toBeLessThanOrEqual(127);
});

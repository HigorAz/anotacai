import { app, Menu, nativeImage, Tray } from 'electron';
import type { MenuAction, MenuLine } from '../core/calendar/menu.ts';
import { tooltipText } from '../core/display/tooltip.ts';
import { renderTrayIcon } from '../core/display/trayIcon.ts';
import { START_FRESH } from '../core/settings/closed.ts';
import { trayImage } from './trayImage.ts';

export type TrayView = {
  tray: Tray;
  text(): string;
  menu(): Menu | undefined;
  loginChecked(): boolean;
  setText(text: string): void;
  /** Windows: the minutes to the meeting (trayIconNumber) and the recording mark, drawn into the icon. */
  setIcon(minutes: number | undefined, recording: boolean): void;
  rebuildMenu(): void;
  /** Rebuilds the menu when a line about the settings or the calendars is another one now. */
  refreshLines(): void;
};

export function createTray(deps: {
  commit: string;
  /** The first-run window, while the speech model is missing. */
  setup?: () => { label: string; click: () => void } | undefined;
  /** Hides the floating window (the pill), while it shows. */
  pill?: () => { label: string; click: () => void } | undefined;
  launchAtLogin: () => boolean;
  setLaunchAtLogin: (on: boolean) => void;
  notice: () => string | undefined;
  startFresh: () => void;
  calendar: () => MenuLine[];
  click: (action: MenuAction) => void;
  /** Stop, pause and resume while a recording runs; recovery, import and transcribing again. */
  recording?: () => {
    label: string;
    click?: () => void;
    enabled?: boolean;
    submenu?: { label: string; click: () => void }[];
  }[];
  /** A click on the icon. */
  openPopover: () => void;
  platform?: string;
}): TrayView {
  const mac = (deps.platform ?? process.platform) === 'darwin';
  const tray = new Tray(trayImage());
  let shown = '';
  let drawn = '';
  let checked = false;
  let notice: string | undefined;
  let calendar = '';
  let recording = '';
  const recordingLines = () => deps.recording?.() ?? [];
  // A line that changes its text, its state or its submenu makes the menu again.
  const linesKey = (lines: ReturnType<typeof recordingLines>) =>
    JSON.stringify(lines.map((l) => [l.label, l.enabled, l.submenu?.map((m) => m.label)]));
  let menu: Menu | undefined;

  function rebuildMenu(): void {
    checked = deps.launchAtLogin();
    notice = deps.notice();
    const lines = deps.calendar();
    calendar = JSON.stringify(lines);
    const rec = recordingLines();
    recording = linesKey(rec);
    menu = Menu.buildFromTemplate([
      { label: `Anotaçaí ${app.getVersion()} (${deps.commit.slice(0, 7)})`, enabled: false },
      ...[deps.setup?.()].filter((line) => line !== undefined),
      ...(notice === undefined
        ? []
        : [
            { label: notice, enabled: false },
            { label: START_FRESH, click: deps.startFresh },
          ]),
      ...(rec.length === 0 ? [] : [{ type: 'separator' as const }, ...rec]),
      { type: 'separator' },
      ...lines.map(({ label, action }) =>
        action ? { label, click: () => deps.click(action) } : { label, enabled: false },
      ),
      { type: 'separator' },
      ...[deps.pill?.()].filter((line) => line !== undefined),
      {
        label: 'Launch at login',
        type: 'checkbox',
        checked,
        click(item) {
          deps.setLaunchAtLogin(item.checked);
          // Shows what is true now, also when the change was refused.
          rebuildMenu();
        },
      },
      { type: 'separator' },
      { label: 'Quit', role: 'quit' },
    ]);
    // On macOS a menu set on the icon would take its click, which opens the popover.
    if (!mac) tray.setContextMenu(menu);
  }

  function refreshLines(): void {
    const rec = linesKey(recordingLines());
    if (deps.notice() !== notice || JSON.stringify(deps.calendar()) !== calendar || rec !== recording)
      rebuildMenu();
  }

  rebuildMenu();
  tray.on('click', () => deps.openPopover());
  if (mac) tray.on('right-click', () => menu && tray.popUpContextMenu(menu));
  // The owner can change it in the system settings, and the pointer arrives before the menu opens.
  tray.on('mouse-enter', () => {
    if (deps.launchAtLogin() !== checked) rebuildMenu();
    refreshLines();
  });
  return {
    tray,
    text: () => shown,
    menu: () => menu,
    loginChecked: () => checked,
    setText(text) {
      if (text === shown) return;
      shown = text;
      // Text beside the icon exists on macOS only; elsewhere the tooltip carries the same line.
      if (process.platform === 'darwin') tray.setTitle(text, { fontType: 'monospacedDigit' });
      tray.setToolTip(tooltipText(text));
    },
    setIcon(minutes, recording) {
      // macOS keeps its template ring: the minutes are in the text beside it.
      if (mac) return;
      const key = `${minutes}:${recording}`;
      if (key === drawn) return;
      drawn = key;
      // 32 pixels for 16 points: sharp at 200 percent, scaled down by the system at 100.
      tray.setImage(nativeImage.createFromBuffer(renderTrayIcon(minutes, recording), { scaleFactor: 2 }));
    },
    rebuildMenu,
    refreshLines,
  };
}

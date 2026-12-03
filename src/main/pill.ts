import { PILL_HIDE } from '../core/display/pill.ts';
import type { Rect } from '../core/display/placement.ts';
import type { PillView } from '../shared/ipc.ts';

// The pill in the app (core/display/pill.ts): each display tick gives it the tray's line, which goes to the window
// when it changed; the setting opens or closes it. It is shown without taking the focus and stays where the owner
// drags it until it closes. A right click on it shows its menu, whose one line turns the setting off.

/** What the pill needs of its BrowserWindow. */
export type PillWindow = {
  isVisible(): boolean;
  setBounds(bounds: Rect): void;
  showInactive(): void;
  setAlwaysOnTop(flag: boolean, level?: 'floating'): void;
  setVisibleOnAllWorkspaces(
    flag: boolean,
    options?: { visibleOnFullScreen?: boolean; skipTransformProcessType?: boolean },
  ): void;
};

export function createPill(deps: {
  windows: {
    open(kind: 'pill'): PillWindow;
    get(kind: 'pill'): PillWindow | undefined;
    close(kind: 'pill'): void;
  };
  /** pillOn for the settings now. */
  on(): boolean;
  bounds(): Rect;
  push(view: PillView): void;
  /** Turns the setting off, which closes it (sync). */
  hide(): void;
  platform: string;
}) {
  // As the tray says before the first tick.
  let text = 'Anotaçaí';

  return {
    get: (): PillView => ({ text }),
    /** The lines of its menu. */
    menu: () => [{ label: PILL_HIDE, click: () => deps.hide() }],
    setText(next: string): void {
      if (next === text) return;
      text = next;
      if (deps.windows.get('pill')) deps.push({ text });
    },
    /** The setting may have changed: open or close it. */
    sync(): void {
      if (!deps.on()) {
        if (deps.windows.get('pill')) deps.windows.close('pill');
        return;
      }
      const window = deps.windows.open('pill');
      if (window.isVisible()) return;
      window.setBounds(deps.bounds());
      if (deps.platform === 'darwin') {
        window.setAlwaysOnTop(true, 'floating');
        // Not a dock app because of it: Anotaçaí stays a menu bar app.
        window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      }
      window.showInactive();
    },
  };
}

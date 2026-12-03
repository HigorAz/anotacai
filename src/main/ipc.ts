import { pathToFileURL } from 'node:url';
import { BrowserWindow, ipcMain, type WebContents } from 'electron';
import { argsOf } from '../core/ipcArgs.ts';
import { windowKindOf } from '../core/windows.ts';
import {
  INVOKE_CHANNELS,
  type Invoke,
  mayHear,
  mayInvoke,
  mayInvokeFromPreload,
  type Push,
} from '../shared/ipc.ts';

export type Handlers = {
  [C in keyof Invoke]: (...args: Invoke[C]['args']) => Invoke[C]['result'] | Promise<Invoke[C]['result']>;
};

/**
 * Answers the main frame of a window the app made, on the channels of that window, with arguments of the right
 * shape. Everything else is refused before a handler sees it.
 */
export function registerIpc(deps: {
  rendererDir: string;
  handlers: Handlers;
  isOurs: (sender: WebContents) => boolean;
  /** Only the channel: what was sent may be anything. */
  onRefused: (channel: string) => void;
}): void {
  const root = pathToFileURL(deps.rendererDir).href;
  for (const channel of INVOKE_CHANNELS) {
    ipcMain.handle(channel, (event, ...args) => {
      const frame = event.senderFrame;
      const kind =
        frame && frame.parent === null && frame === event.sender.mainFrame && deps.isOurs(event.sender)
          ? windowKindOf(frame.url, root)
          : undefined;
      const may = kind !== undefined && (mayInvoke(kind, channel) || mayInvokeFromPreload(kind, channel));
      const checked = may ? argsOf(channel, args) : undefined;
      if (checked === undefined) {
        deps.onRefused(channel);
        throw new Error('refused');
      }
      return (deps.handlers[channel] as (...a: unknown[]) => unknown)(...checked);
    });
  }
}

function listening(rendererDir: string, channel: keyof Push): BrowserWindow[] {
  const root = pathToFileURL(rendererDir).href;
  return BrowserWindow.getAllWindows().filter((w) => {
    if (w.isDestroyed()) return false;
    const kind = windowKindOf(w.webContents.getURL(), root);
    return kind !== undefined && mayHear(kind, channel);
  });
}

/** Whether a window that hears this channel is open, so that what it would be told is worth making. */
export function hasWindows(rendererDir: string, channel: keyof Push): boolean {
  return listening(rendererDir, channel).length > 0;
}

/** Tells the windows of the app that hear this channel. */
export function pushToWindows<C extends keyof Push>(rendererDir: string, channel: C, value: Push[C]): void {
  for (const window of listening(rendererDir, channel)) window.webContents.send(channel, value);
}

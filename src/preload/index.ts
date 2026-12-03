import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { WINDOW_ARG, WINDOW_KINDS, type WindowKind } from '../core/windows.ts';
import { takeDrop } from '../shared/drop.ts';
import { type Bridge, mayHear, mayInvoke } from '../shared/ipc.ts';

/** The window the main process made this page for, from its arguments. One name exactly, or none. */
function kindOf(argv: readonly string[]): WindowKind | undefined {
  const named = argv.filter((a) => a.startsWith(WINDOW_ARG)).map((a) => a.slice(WINDOW_ARG.length));
  return named.length === 1 ? WINDOW_KINDS.find((k) => k === named[0]) : undefined;
}

const kind = kindOf(process.argv);

// The main process checks every message again; this keeps a page from even trying another window's channels.
const bridge: Bridge<WindowKind> = {
  invoke(channel, ...args) {
    if (!kind || !mayInvoke(kind, channel)) return Promise.reject(new Error('unknown channel'));
    return ipcRenderer.invoke(channel, ...args);
  },
  on(channel, listener) {
    if (!kind || !mayHear(kind, channel)) throw new Error('unknown channel');
    const wrapped = (_: unknown, value: Parameters<typeof listener>[0]) => listener(value);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.off(channel, wrapped);
  },
};

contextBridge.exposeInMainWorld('anotacai', bridge);

// A file dropped on the popover: only here is its path known. One goes to be imported; the page shows the rest.
if (kind === 'popover' && typeof window !== 'undefined')
  window.addEventListener('drop', (event) => {
    const files = [...(event.dataTransfer?.files ?? [])];
    takeDrop(
      files,
      (f) => webUtils.getPathForFile(f),
      (path) => {
        void ipcRenderer.invoke('popover:import', path).catch(() => {});
      },
    );
  });

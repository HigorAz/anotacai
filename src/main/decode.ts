import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, type IpcMainEvent, ipcMain, session } from 'electron';
import { isCapturePage } from '../core/recording/capturePermission.ts';
import {
  DECODE_INPUT,
  DECODE_OUTPUT,
  type DecodeMessage,
  isDecodeRequest,
  parseDecodeMessage,
  piecesTo,
} from '../core/recording/decodeProtocol.ts';

// The hidden decode window of an import: a local page in a session of its own (in memory, `decode`) that refuses
// every permission and every request but its page and the built assets beside it (isDecodeRequest), sandboxed, without Node. The main process
// reads the file and gives the page its bytes; the page answers with 16 kHz mono samples (src/renderer/decode). One
// window per file, destroyed when it is done. A file it cannot decode, or a window that goes, is a failure.

export const DECODE_PARTITION = 'decode';
const TIMEOUT_MS = 10 * 60_000;

const prepared = new WeakSet<Electron.Session>();

function decodeSession(page: string): Electron.Session {
  const s = session.fromPartition(DECODE_PARTITION);
  if (prepared.has(s)) return s;
  prepared.add(s);
  s.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  s.setPermissionCheckHandler(() => false);
  s.setDevicePermissionHandler(() => false);
  s.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  s.webRequest.onBeforeRequest((details, callback) =>
    callback({ cancel: !isDecodeRequest(details.url, page) }),
  );
  return s;
}

export function createDecoder(options: {
  page: string;
  preload: string;
}): (path: string, piece: (pcm: Int16Array) => void, length?: (samples: number) => void) => Promise<void> {
  const url = pathToFileURL(options.page).href;
  let next = 0;
  return async (path, piece, length) => {
    const bytes = await readFile(path);
    const id = ++next;
    const w = new BrowserWindow({
      show: false,
      width: 100,
      height: 100,
      skipTaskbar: true,
      webPreferences: {
        session: decodeSession(url),
        preload: options.preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        spellcheck: false,
        backgroundThrottling: false,
        devTools: false,
      },
    });
    const contents = w.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (e) => e.preventDefault());
    return new Promise<void>((resolve, reject) => {
      const pieces = piecesTo(piece, length);
      let over = false;
      const finish = (ok: boolean) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        ipcMain.removeListener(DECODE_OUTPUT, heard);
        if (!w.isDestroyed()) w.destroy();
        if (ok) resolve();
        // What the caller's piece or length threw (an import too long) reaches it as it was.
        else reject(pieces.error() ?? new Error('decode failed'));
      };
      const heard = (event: IpcMainEvent, raw: unknown) => {
        const frame = event.senderFrame;
        if (event.sender !== contents || !frame || frame.parent !== null || !isCapturePage(frame.url, url))
          return;
        const message: DecodeMessage | undefined = parseDecodeMessage(raw);
        if (!message) return finish(false);
        if (message.type === 'ready') {
          contents.send(DECODE_INPUT, { id, bytes });
          return;
        }
        if (message.id !== id) return finish(false);
        const state = pieces.add(message);
        if (state === 'done') finish(true);
        if (state === 'failed') finish(false);
      };
      const timer = setTimeout(() => finish(false), TIMEOUT_MS);
      ipcMain.on(DECODE_OUTPUT, heard);
      contents.on('render-process-gone', () => finish(false));
      w.on('closed', () => finish(false));
      w.loadFile(options.page).catch(() => finish(false));
    });
  };
}

/** The decode windows that are open now, for the test build. */
export function decodeWindows(page: string): BrowserWindow[] {
  const url = pathToFileURL(page).href;
  return BrowserWindow.getAllWindows().filter(
    (w) => !w.isDestroyed() && isCapturePage(w.webContents.getURL(), url),
  );
}

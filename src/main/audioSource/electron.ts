import { pathToFileURL } from 'node:url';
import { BrowserWindow, type IpcMainEvent, ipcMain, type Session, session } from 'electron';
import { allowCapturePermission, isCapturePage } from '../../core/recording/capturePermission.ts';
import { CAPTURE_CHANNEL, CAPTURE_COMMAND } from '../../core/recording/captureProtocol.ts';
import type { Timers } from '../../core/recording/captures.ts';
import { askMicrophones, oneLookAtATime } from '../../core/recording/deviceList.ts';
import {
  type CapturePort,
  type ChosenMicrophone,
  createWindowSource,
} from '../../core/recording/windowSource.ts';

// The capture window: hidden, sandboxed, a local page only, in a session of its own (in memory, `capture`) whose
// handlers give that page the microphone and the system audio, as loopback with no video, and nothing else to
// anyone. The system audio passes two steps: the permission handler allows `display-capture` to the capture page
// (capturePermission.ts), then the display media handler gives loopback. The default session of the app is left
// as it is (it refuses everything).

export const CAPTURE_PARTITION = 'capture';

export type CaptureOptions = {
  page: string; // index.html of the capture page
  preload: string;
  timers: Timers;
  /** Test build only: both channels are tones of the page. */
  tone?: boolean;
  /** Test build only, with `tone`: the tones stop after this many seconds. */
  tonesForSec?: number;
  /** A stream may be open, until the window is gone. */
  lit?: (on: boolean) => void;
  /** The microphone the owner chose, and what the window says of the one it opened. */
  microphone?: ChosenMicrophone;
};

export const captureWebPreferences = (preload: string, partition: Session) => ({
  session: partition,
  preload,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  spellcheck: false,
  backgroundThrottling: false,
  // A hidden window never gets a click, and its AudioContext must run all the same.
  autoplayPolicy: 'no-user-gesture-required' as const,
  devTools: false,
});

const prepared = new WeakSet<Session>();

/** The handlers of the capture session, once. */
export function captureSession(page: string): Session {
  const s = session.fromPartition(CAPTURE_PARTITION);
  if (prepared.has(s)) return s;
  prepared.add(s);
  const url = pathToFileURL(page).href;
  s.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const d = details as { requestingUrl?: string; mediaTypes?: string[]; isMainFrame?: boolean };
    const ask = {
      permission,
      url: d.requestingUrl ?? '',
      mediaTypes: d.mediaTypes ?? [],
      mainFrame: d.isMainFrame === true,
    };
    callback(allowCapturePermission(ask, url));
  });
  s.setPermissionCheckHandler((_wc, permission, _origin, details) =>
    allowCapturePermission(
      {
        permission,
        url: details.requestingUrl ?? '',
        ...(details.mediaType !== undefined && { mediaType: details.mediaType }),
        mainFrame: details.isMainFrame === true,
      },
      url,
    ),
  );
  s.setDevicePermissionHandler(() => false);
  s.setDisplayMediaRequestHandler((request, callback) => {
    const frame = request.frame;
    if (frame && frame.parent === null && isCapturePage(frame.url, url) && request.audioRequested)
      callback({ audio: 'loopback' });
    else callback({});
  });
  // Local files of the page, nothing else.
  s.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith('file:') && !details.url.startsWith('blob:') });
  });
  return s;
}

function port(options: CaptureOptions): CapturePort {
  let win: BrowserWindow | undefined;
  let detach = () => {};
  const url = pathToFileURL(options.page).href;
  return {
    open(listen, gone) {
      const partition = captureSession(options.page);
      const w = new BrowserWindow({
        show: false,
        width: 200,
        height: 100,
        skipTaskbar: true,
        webPreferences: captureWebPreferences(options.preload, partition),
      });
      win = w;
      const contents = w.webContents;
      const heard = (event: IpcMainEvent, message: unknown) => {
        const frame = event.senderFrame;
        if (event.sender !== contents || !frame || frame.parent !== null || !isCapturePage(frame.url, url))
          return;
        listen(message);
      };
      const lost = () => {
        detach();
        gone();
      };
      ipcMain.on(CAPTURE_CHANNEL, heard);
      contents.on('render-process-gone', lost);
      w.on('closed', lost);
      contents.setWindowOpenHandler(() => ({ action: 'deny' }));
      contents.on('will-navigate', (e) => e.preventDefault());
      detach = () => {
        ipcMain.removeListener(CAPTURE_CHANNEL, heard);
        contents.removeListener('render-process-gone', lost);
        w.removeListener('closed', lost);
      };
      w.loadFile(
        options.page,
        options.tone
          ? {
              query: {
                audio: 'tone',
                ...(options.tonesForSec !== undefined && { tones: String(options.tonesForSec) }),
              },
            }
          : {},
      ).catch(lost);
    },
    send(command) {
      if (win && !win.isDestroyed()) win.webContents.send(CAPTURE_COMMAND, command);
    },
    close() {
      detach();
      if (win && !win.isDestroyed()) win.destroy();
      win = undefined;
    },
  };
}

/** A new source for each session, with a window of its own. */
export function createCaptureSource(options: CaptureOptions) {
  return createWindowSource(port(options), options.timers, options.lit, options.microphone);
}

/**
 * The names of the microphones, from a capture window opened for the question. One look at a time, and at most
 * one more waiting (oneLookAtATime). hold: the owner asked, so the window may hold the system's microphone for
 * the look.
 */
export function microphoneLister(options: CaptureOptions): (hold: boolean) => Promise<string[]> {
  return oneLookAtATime((hold) => askMicrophones(port(options), options.timers, hold));
}

/** The capture windows that are open now, for the test build. */
export function captureWindows(page: string): BrowserWindow[] {
  const url = pathToFileURL(page).href;
  return BrowserWindow.getAllWindows().filter(
    (w) => !w.isDestroyed() && isCapturePage(w.webContents.getURL(), url),
  );
}

// What the capture window's own session may be given, and only to the capture page itself: the microphone
// (`media`, audio and nothing else) and the system audio (`display-capture` of audio alone, see below). Any other
// page, frame or kind of request is refused. The default session of the app refuses everything and is not touched
// here.
//
// System audio: the page calls getDisplayMedia(SYSTEM_AUDIO_REQUEST), which Electron 45 asks for here as
// `display-capture` with the kinds the page named. Only once that is allowed does the display media handler run, and
// it answers the capture page only, with loopback audio and no video (decision G1, route (a)). Two faults left the
// Others channel silent until 2026-11-26: `display-capture` was refused here, then the page asked for video too,
// which Electron refuses when the answer has none. Video is never allowed: the old desktop capture of getUserMedia,
// which skips the display media handler, needs it to get the screen.

/** What the capture page asks getDisplayMedia for: the system audio, never a video. */
export const SYSTEM_AUDIO_REQUEST = { audio: true, video: false } as const;

export type PermissionAsk = {
  permission: string;
  url: string; // of the frame that asks
  mediaTypes?: readonly string[]; // of a request; empty or absent when unknown
  mediaType?: string; // of a check
  mainFrame: boolean;
};

const withoutTail = (url: string): string | undefined => {
  try {
    const u = new URL(url);
    if (u.protocol !== 'file:') return undefined;
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return undefined;
  }
};

/** Whether the page is the capture page, by its file address without query or fragment. */
export function isCapturePage(url: string, page: string): boolean {
  const a = withoutTail(url);
  return a !== undefined && a === withoutTail(page);
}

export function allowCapturePermission(ask: PermissionAsk, page: string): boolean {
  if (!ask.mainFrame || !isCapturePage(ask.url, page)) return false;
  if (ask.permission === 'display-capture')
    return ask.mediaTypes?.length === 1 && ask.mediaTypes[0] === 'audio';
  if (ask.permission !== 'media') return false;
  if (ask.mediaTypes !== undefined)
    return ask.mediaTypes.length > 0 && ask.mediaTypes.every((t) => t === 'audio');
  return ask.mediaType === 'audio';
}

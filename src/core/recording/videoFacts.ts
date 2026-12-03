// What a recording of a video's sound is called, and the page and app it came from: the macOS helper's
// `front-window` at the moment the owner pressed the video hotkey (helper/Sources/anotacai-helper/FrontWindow.swift).
// Anotaçaí itself in front (its popover or a menu of its own) tells nothing of the video. The address is kept only
// in the session's facts and its meeting file, never logged, and without its query and fragment, which can carry
// tokens, private ids and tracking (the owner, 2026-11-26): only YouTube's v stays, since without it the link says
// nothing of which video it was. A name and password in the address go too.

export const VIDEO_TITLE = 'Video';
const ANOTACAI_IDS = new Set(['app.anotacai.desktop', 'app.anotacai.helper']);
const MAX_TITLE = 200;
const MAX_APP = 100;
const MAX_URL = 2048;

export type VideoFacts = { title: string; link?: string; app?: string };

const YOUTUBE = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const VIDEO_ID = /^[A-Za-z0-9_-]{6,20}$/;

/** The page of an http or https address, as the meeting file keeps it; undefined for anything else. */
export function linkOf(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  const v = url.searchParams.get('v');
  const keep = YOUTUBE.has(url.hostname) && url.pathname === '/watch' && v !== null && VIDEO_ID.test(v);
  url.search = keep ? `?v=${v}` : '';
  url.hash = '';
  url.username = '';
  url.password = '';
  return url.toString();
}

/** The facts of the answer of `front-window`; only the title when it says nothing usable. */
export function videoFactsOf(answer: string | undefined): VideoFacts {
  let value: unknown;
  try {
    value = answer === undefined ? undefined : JSON.parse(answer);
  } catch {
    value = undefined;
  }
  if (typeof value !== 'object' || value === null) return { title: VIDEO_TITLE };
  const { title, url, app, bundleId } = value as Record<string, unknown>;
  if (typeof bundleId === 'string' && ANOTACAI_IDS.has(bundleId)) return { title: VIDEO_TITLE };
  const text = (v: unknown, max: number) =>
    typeof v === 'string' && v.trim() !== '' && v.length <= max ? v.trim() : undefined;
  const raw = text(url, MAX_URL);
  const link = raw === undefined ? undefined : linkOf(raw);
  const kept = text(app, MAX_APP);
  return {
    title: text(title, MAX_TITLE) ?? VIDEO_TITLE,
    ...(link !== undefined && { link }),
    ...(kept !== undefined && { app: kept }),
  };
}

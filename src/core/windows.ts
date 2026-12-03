import { BRAND_SLUG } from '../shared/brand.ts';
import { STRIP_SIZE } from './dictation/strip.ts';
import { ASK_SIZE } from './display/ask.ts';
import { LIVE_MIN } from './display/liveBounds.ts';
import { NAME_SIZE } from './display/namePrompt.ts';
import { PILL_SIZE } from './display/pill.ts';
import { isAppPage } from './settings/pageUrl.ts';

/** The windows of the app. Each has one page, `<kind>/index.html` in the renderer folder, and its own channels. */
export const WINDOW_KINDS = [
  'popover',
  'card',
  'alert',
  'settings',
  'firstrun',
  'live',
  'pill',
  'name',
  'dictation',
  'ask',
] as const;
export type WindowKind = (typeof WINDOW_KINDS)[number];

/** Every page carries it as a meta tag: the app's own files only, no inline script, no frames, nothing remote. */
export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; " +
  "object-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'";

/**
 * The live window's page alone also takes images from blob: URLs, which it makes itself of the small pictures under
 * its notes (renderer/live/main.tsx). Never file:, and no other page.
 */
export const LIVE_CSP = CSP.replace("img-src 'self';", "img-src 'self' blob:;");

/** The policy of a window's page. */
export const cspOf = (kind: WindowKind): string => (kind === 'live' ? LIVE_CSP : CSP);

/** The dark purple every page is drawn on. tests/unit/renderer/theme.test.ts holds the stylesheet to it. */
export const WINDOW_BACKGROUND = '#191023';

/** What the preload reads to know which channels the window has. */
export const WINDOW_ARG = `--${BRAND_SLUG}-window=`;

/** The plain options of a window, as Electron's BrowserWindow takes them. */
export type WindowOptions = {
  width: number;
  height: number;
  show: false;
  frame: boolean;
  resizable: boolean;
  /** The least size the owner can make it. */
  minWidth?: number;
  minHeight?: number;
  title?: string;
  alwaysOnTop?: true;
  skipTaskbar?: true;
  focusable?: false;
  /** macOS: a click on the window while another app is in front presses what is under it. */
  acceptFirstMouse?: true;
  transparent?: false;
  fullscreenable: boolean;
  minimizable: boolean;
  maximizable: boolean;
  backgroundColor: string;
  webPreferences: {
    preload: string;
    contextIsolation: true;
    sandbox: true;
    nodeIntegration: false;
    nodeIntegrationInWorker: false;
    nodeIntegrationInSubFrames: false;
    webviewTag: false;
    webSecurity: true;
    allowRunningInsecureContent: false;
    experimentalFeatures: false;
    navigateOnDragDrop: false;
    spellcheck: false;
    devTools: boolean;
    /** The test build's live window only: false. */
    backgroundThrottling?: false;
    additionalArguments: string[];
  };
};

const SIZES: Record<WindowKind, { width: number; height: number }> = {
  popover: { width: 380, height: 460 },
  card: { width: 380, height: 150 },
  alert: { width: 800, height: 600 },
  settings: { width: 680, height: 600 },
  firstrun: { width: 560, height: 680 },
  live: { width: 760, height: 560 },
  pill: PILL_SIZE,
  name: NAME_SIZE,
  dictation: STRIP_SIZE,
  ask: ASK_SIZE,
};

/** The windows with a frame and a title, which the owner moves and closes like any other. */
const TITLES: Partial<Record<WindowKind, string>> = {
  settings: 'Anotaçaí Settings',
  firstrun: 'Welcome to Anotaçaí',
  live: 'Anotaçaí Live',
};

/** `devTools`: only for a build that is not packaged. */
export function windowOptions(
  kind: WindowKind,
  opts: { preload: string; platform: string; devTools: boolean; test?: boolean },
): WindowOptions {
  const floating =
    kind === 'card' ||
    kind === 'alert' ||
    kind === 'pill' ||
    kind === 'name' ||
    kind === 'dictation' ||
    kind === 'ask';
  const title = TITLES[kind];
  const framed = title !== undefined;
  return {
    ...SIZES[kind],
    show: false,
    frame: framed,
    resizable: kind === 'settings' || kind === 'live',
    // The live window is sized by the owner: no smaller than where its two panes still work.
    ...(kind === 'live' && { minWidth: LIVE_MIN.width, minHeight: LIVE_MIN.height }),
    ...(framed && { title }),
    ...(floating && { alwaysOnTop: true as const }),
    ...(!framed && { skipTaskbar: true as const }),
    // The pill only shows a line: a click on it never takes the focus from the call. The strip of a dictation
    // shows the words: the focus stays where they will be typed.
    ...((kind === 'pill' || kind === 'dictation') && { focusable: false as const }),
    // The ask window comes while another app is in front: one click on a button answers, where a first click
    // would only have brought the window forward.
    ...(kind === 'ask' && { acceptFirstMouse: true as const }),
    fullscreenable: false,
    minimizable: framed,
    // The live window can be zoomed to the screen: a transcript is read large. No other window has a use for it.
    maximizable: kind === 'live',
    // The page's own background (--bg in renderer/shared/style.css), so a window never flashes another colour.
    backgroundColor: WINDOW_BACKGROUND,
    webPreferences: {
      preload: opts.preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: opts.devTools,
      // The test build only: its live window keeps making frames while another window covers it, so the pane's
      // follow (core/liveFollow.ts, told by a ResizeObserver) runs in the end-to-end tests whatever is in front.
      // The app that ships keeps Chromium's throttling of a hidden window.
      ...(opts.test && kind === 'live' && { backgroundThrottling: false as const }),
      additionalArguments: [`${WINDOW_ARG}${kind}`],
    },
  };
}

/** Which window a page is, by its address: only the page of a window inside the renderer folder is one. */
export function windowKindOf(url: string, rendererUrl: string): WindowKind | undefined {
  if (!isAppPage(url, rendererUrl)) return undefined;
  const root = new URL(rendererUrl.endsWith('/') ? rendererUrl : `${rendererUrl}/`);
  const page = new URL(url);
  if (/%/.test(page.pathname)) return undefined;
  const rest = page.pathname.slice(root.pathname.length);
  return WINDOW_KINDS.find((kind) => rest === `${kind}/index.html`);
}

/**
 * The menu of the app, in place of Electron's own, which has the developer tools and reload. Quit, and the edit
 * keys that fields in the settings need on macOS.
 */
export const APP_MENU = [
  { label: 'Anotaçaí', submenu: [{ role: 'quit' }] },
  {
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
    ],
  },
] as const;

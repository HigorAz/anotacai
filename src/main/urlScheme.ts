import { app } from 'electron';
import type { UrlEffect } from '../core/urlScheme.ts';
import { BRAND_SLUG } from '../shared/brand.ts';

// anotacai:// links, from Raycast or anything else on the computer. What they may do is decided in core
// (urlEffect, createUrlInbox); this only takes them from the system.

const SCHEME = BRAND_SLUG;
const isOurs = (arg: string): boolean => arg.toLowerCase().startsWith(`${SCHEME}://`);

/**
 * Called before the app is ready: macOS may hand over the link that started it before then. macOS gives links
 * by open-url; Windows starts the program again with the link as an argument, which the first one is told of.
 */
export function listenForUrls(deps: {
  platform: NodeJS.Platform;
  argv: readonly string[];
  /** Windows only: the installer registers it too; the app does again, so a moved copy still opens links. */
  register: boolean;
  receive: (url: unknown) => void;
  log: (line: string) => void;
}): void {
  // On every system, so that the test build can send one the same way.
  app.on('open-url', (event, url) => {
    event.preventDefault();
    deps.receive(url);
  });
  const fromArgs = (argv: readonly string[]): boolean => {
    const urls = argv.slice(1).filter(isOurs);
    for (const url of urls) deps.receive(url);
    return urls.length > 0;
  };
  app.on('second-instance', (_event, argv) => {
    if (!(deps.platform === 'win32' && fromArgs(argv)))
      deps.log('a second start was ignored: Anotaçaí is already running');
  });
  if (deps.platform !== 'win32') return;
  // Registered as "Anotacai.exe" "--" "%1": after --, a link is never read as a switch of the app.
  if (deps.register) app.setAsDefaultProtocolClient(SCHEME, process.execPath, ['--']);
  fromArgs(deps.argv);
}

/** What the app has for each effect. There is no way to record here: record-start shows Rec to click. */
export type UrlEffectDeps = {
  join(eventId: string): void;
  showPopover(): void;
  stop(): void;
  pause(): void;
  notice(text: string): void;
};

export function runUrlEffect(effect: UrlEffect, deps: UrlEffectDeps): void {
  if (effect.type === 'join') deps.join(effect.eventId);
  else if (effect.type === 'show-popover') deps.showPopover();
  else if (effect.type === 'stop') deps.stop();
  else if (effect.type === 'pause') deps.pause();
  else if (effect.type === 'notice') deps.notice(effect.text);
}

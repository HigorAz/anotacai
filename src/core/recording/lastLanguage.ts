import { type Language, lastLanguageText, readLastLanguage } from './language.ts';

// The last main language used (language.ts), kept in app data for a recording with nothing to go by. Read once
// and kept in memory, so the popover can ask it for every meeting it shows; a change is written once, this long
// after the last of the changes that come together, and at once by flush, which the app calls when it quits
// (at the end of a recording the timer writes it 300 ms later; nothing else is needed).

export const LAST_LANGUAGE_WRITE_MS = 300;

export function createLastLanguage(deps: {
  /** The text of the file; may throw, as when there is none yet. */
  read(): string;
  /** May throw: what is in memory still holds. */
  write(text: string): void;
  after(ms: number, then: () => void): () => void;
}) {
  let loaded = false;
  let known: Language | undefined;
  let cancel: (() => void) | undefined;

  function flush(): void {
    if (!cancel || known === undefined) return;
    cancel();
    cancel = undefined;
    try {
      deps.write(lastLanguageText(known));
    } catch {
      // tried again with the next change
    }
  }

  return {
    get(): Language | undefined {
      if (!loaded) {
        loaded = true;
        try {
          known = readLastLanguage(deps.read());
        } catch {
          known = undefined;
        }
      }
      return known;
    },
    set(language: Language): void {
      loaded = true;
      if (known === language && !cancel) return;
      known = language;
      cancel?.();
      cancel = deps.after(LAST_LANGUAGE_WRITE_MS, flush);
    },
    flush,
  };
}

import { LANGUAGE_NAMES, LANGUAGE_SHORT, type Language } from './language.ts';

// A short text that tells the others on a call that the owner records it, for the owner to paste where they like.
// The app never types, pastes or sends it into a meeting app: a press of Copy a recording notice, in the tray menu
// or the popover's recording bar, puts exactly one of the two fixed texts on the clipboard, and that is all.
// A page names only the language, one of the two below (core/ipcArgs.ts): never the text.
//
// The entry follows the main language of the recording (language.ts): Português copies the Portuguese text,
// English the English one, Automático offers both. After a press the entry says Copied for a moment.
//
// Pure, but for the clipboard, which the main process gives (write).

export const ANNOUNCE_LANGUAGES = ['pt', 'en'] as const;
export type AnnounceLanguage = (typeof ANNOUNCE_LANGUAGES)[number];

/** The texts, fixed: not a setting. Neutral and short, in the first person, as the owner would write it. */
export const ANNOUNCE_TEXTS: Record<AnnounceLanguage, string> = {
  pt: 'Estou gravando esta reunião para as minhas anotações.',
  en: 'I am recording this meeting for my own notes.',
};

/** How long an entry says Copied after a press. */
export const COPIED_MS = 2_000;

export const isAnnounceLanguage = (value: unknown): value is AnnounceLanguage =>
  typeof value === 'string' && (ANNOUNCE_LANGUAGES as readonly string[]).includes(value);

/** One entry to press: its language, and what it says. */
export type AnnounceEntry = { language: AnnounceLanguage; label: string };

const LABEL = 'Copy a recording notice';
const SHORT = 'Copy notice';
export const COPIED = 'Copied';

/**
 * The entries for a recording of this main language: one for Português or English, both for Automático or none
 * known. `short` for the popover's recording bar, which has little room. `copied`: the one pressed a moment ago.
 */
export function announceEntries(
  language: Language | undefined,
  copied?: AnnounceLanguage,
  short = false,
): AnnounceEntry[] {
  const offered: AnnounceLanguage[] = language === 'pt' || language === 'en' ? [language] : ['pt', 'en'];
  return offered.map((l) => {
    const which = short ? ` ${LANGUAGE_SHORT[l]}` : ` in ${LANGUAGE_NAMES[l]}`;
    const label = copied === l ? COPIED : `${short ? SHORT : LABEL}${offered.length > 1 ? which : ''}`;
    return { language: l, label };
  });
}

/**
 * The press of an entry, and what the entries say. `running`: a recording runs or is paused, the only time the
 * entries are offered; a press at another time writes nothing. `changed`: what the entries say changed, so the
 * tray and the popover draw them again. `later` runs a function after a time (setTimeout in the app).
 */
export function createAnnouncer(deps: {
  write: (text: string) => void;
  running: () => boolean;
  changed: () => void;
  later: (ms: number, run: () => void) => void;
}) {
  let copied: AnnounceLanguage | undefined;
  let presses = 0;
  return {
    /** A press, from a page or the tray. True when the text was put on the clipboard. */
    copy(language: unknown): boolean {
      if (!isAnnounceLanguage(language) || !deps.running()) return false;
      deps.write(ANNOUNCE_TEXTS[language]);
      copied = language;
      const press = ++presses;
      deps.changed();
      deps.later(COPIED_MS, () => {
        if (press !== presses) return; // a later press holds Copied for its own moment
        copied = undefined;
        deps.changed();
      });
      return true;
    },
    entries: (language: Language | undefined, short = false): AnnounceEntry[] =>
      deps.running() ? announceEntries(language, copied, short) : [],
  };
}

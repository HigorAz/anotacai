import type { Reach } from '../rules/reach.ts';

// The main language of a recording: what is spoken most, as the owner says it. Chosen where a recording starts
// (the ask window, Rec in the menu bar window, Join and record on the reminder card), shown and changeable in the
// live window, kept with the session (SessionMeta) and in the meeting file (main_language). A change applies from
// then on: the session keeps when each one came, on the session clock, for what reads the transcript by time.
//
// The default follows the meeting (the owner's decision of 2026-11-27): English when someone on the invite is
// outside the owner's domains, Português when everyone is inside (rules/reach.ts). A recording with no list to
// go by (made by hand, a meeting whose attendees are not known, a video, no own domains set) starts with the
// last language used, kept in app data; the very first one is Automático.
//
// Pure: the pages draw the choice with it.

export const LANGUAGES = ['pt', 'en', 'auto'] as const;
export type Language = (typeof LANGUAGES)[number];

/** What the owner reads. Each in its own language; Automático is the app's word for "let the text decide". */
export const LANGUAGE_NAMES: Record<Language, string> = {
  pt: 'Português',
  en: 'English',
  auto: 'Automático',
};
/** For a place with little room (a row of the menu bar window, the reminder card). */
export const LANGUAGE_SHORT: Record<Language, string> = { pt: 'PT', en: 'EN', auto: 'Auto' };

/** Before any recording had one. */
export const FIRST_LANGUAGE: Language = 'auto';

export const isLanguage = (value: unknown): value is Language =>
  typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);

/** The options of the choice, in the order the owner decided. */
export function languageChoices(short = false): { value: Language; label: string }[] {
  return LANGUAGES.map((value) => ({ value, label: (short ? LANGUAGE_SHORT : LANGUAGE_NAMES)[value] }));
}

/** What a recording starts with: by who is on the invite, or else the last one used. */
export function defaultLanguage(reach: Reach, last: unknown): Language {
  if (reach === 'external') return 'en';
  if (reach === 'internal') return 'pt';
  return isLanguage(last) ? last : FIRST_LANGUAGE;
}

/** A change of the main language during a recording, which holds on the session clock at and after `atSec`. */
export type LanguageChange = { atSec: number; language: Language };

/**
 * The main language at a place of the session clock: the one it started with, or the last change at or before
 * that place. Changes that cannot be read are left out.
 */
export function languageAt(
  meta: { language?: unknown; languageChanges?: unknown },
  atSec: number,
): Language | undefined {
  let found = isLanguage(meta.language) ? meta.language : undefined;
  const changes = Array.isArray(meta.languageChanges) ? (meta.languageChanges as unknown[]) : [];
  let from = Number.NEGATIVE_INFINITY;
  for (const c of changes) {
    if (typeof c !== 'object' || c === null) continue;
    const { atSec: at, language } = c as Partial<LanguageChange>;
    if (typeof at !== 'number' || !Number.isFinite(at) || !isLanguage(language)) continue;
    if (at <= atSec && at >= from) {
      from = at;
      found = language;
    }
  }
  return found;
}

/** The last language used, as app data keeps it (`{"language":"pt"}`): undefined when it cannot be read. */
export function readLastLanguage(text: string | undefined): Language | undefined {
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    const language =
      typeof value === 'object' && value !== null ? (value as { language?: unknown }).language : undefined;
    return isLanguage(language) ? language : undefined;
  } catch {
    return undefined;
  }
}

export const lastLanguageText = (language: Language): string => `${JSON.stringify({ language })}\n`;

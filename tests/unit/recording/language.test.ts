import { expect, test } from 'vitest';
import {
  defaultLanguage,
  FIRST_LANGUAGE,
  isLanguage,
  LANGUAGE_NAMES,
  LANGUAGES,
  languageAt,
  languageChoices,
  lastLanguageText,
  readLastLanguage,
} from '../../../src/core/recording/language.ts';

// The main language of a recording (core/recording/language.ts). The rule by the invite is tested with events
// from the calendar providers in tests/unit/rules/reach.test.ts.

test('three languages, in the order the owner decided, each with its name', () => {
  expect(LANGUAGES).toEqual(['pt', 'en', 'auto']);
  expect(languageChoices().map((c) => c.label)).toEqual(['Português', 'English', 'Automático']);
  expect(languageChoices(true).map((c) => c.label)).toEqual(['PT', 'EN', 'Auto']);
  expect(LANGUAGE_NAMES.pt).toBe('Português');
  expect([...LANGUAGES, 'fr', 'PT', '', undefined, 1].map(isLanguage)).toEqual([
    true,
    true,
    true,
    false,
    false,
    false,
    false,
    false,
  ]);
});

test('the default: English for a meeting with someone from outside, Português for one among the own people', () => {
  expect(defaultLanguage('external', 'pt')).toBe('en');
  expect(defaultLanguage('internal', 'en')).toBe('pt');
});

test('with nothing to go by: the last one used, and Automático before any', () => {
  expect(defaultLanguage('unknown', 'en')).toBe('en');
  expect(defaultLanguage('unknown', 'auto')).toBe('auto');
  expect(defaultLanguage('unknown', undefined)).toBe(FIRST_LANGUAGE);
  expect(FIRST_LANGUAGE).toBe('auto');
  expect(defaultLanguage('unknown', 'fr')).toBe('auto');
});

test('the last one used, as app data keeps it, and what cannot be read', () => {
  expect(readLastLanguage(lastLanguageText('en'))).toBe('en');
  expect(lastLanguageText('pt')).toBe('{"language":"pt"}\n');
  for (const bad of [undefined, '', '{', 'null', '"pt"', '{"language":"fr"}', '[]'])
    expect(readLastLanguage(bad)).toBeUndefined();
});

test('the language at a place of the recording: the start one, then each change from its place on', () => {
  const meta = {
    language: 'pt',
    languageChanges: [
      { atSec: 120, language: 'en' },
      { atSec: 300.5, language: 'auto' },
    ],
  };
  expect(languageAt(meta, 0)).toBe('pt');
  expect(languageAt(meta, 119.9)).toBe('pt');
  expect(languageAt(meta, 120)).toBe('en');
  expect(languageAt(meta, 300)).toBe('en');
  expect(languageAt(meta, Number.POSITIVE_INFINITY)).toBe('auto');
  // A session of an older version has none; a change that cannot be read is left out.
  expect(languageAt({}, 10)).toBeUndefined();
  expect(
    languageAt({ language: 'pt', languageChanges: [{ atSec: 'x', language: 'en' }, null, { atSec: 1 }] }, 9),
  ).toBe('pt');
  expect(languageAt({ language: 'pt', languageChanges: 'en' }, 9)).toBe('pt');
});

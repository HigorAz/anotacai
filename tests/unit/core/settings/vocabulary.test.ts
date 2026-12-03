import { expect, test } from 'vitest';
import { defaultSettings, SettingsSchema } from '../../../../src/core/settings/schema.ts';

test('the vocabulary is empty by default and keeps terms with their mishearings', () => {
  expect(defaultSettings().vocabulary).toEqual([]);
  const vocabulary = [{ term: 'Anotaçaí', mishearings: ['anotassai', 'anotasai'] }];
  expect(SettingsSchema.parse({ vocabulary }).vocabulary).toEqual(vocabulary);
});

test('a vocabulary entry without a term, or with text that is not a list, is refused', () => {
  expect(SettingsSchema.safeParse({ vocabulary: [{ term: '', mishearings: [] }] }).success).toBe(false);
  expect(
    SettingsSchema.safeParse({ vocabulary: [{ term: 'Anotaçaí', mishearings: 'anotassai' }] }).success,
  ).toBe(false);
  expect(SettingsSchema.safeParse({ vocabulary: [{ term: 'x'.repeat(201), mishearings: [] }] }).success).toBe(
    false,
  );
});

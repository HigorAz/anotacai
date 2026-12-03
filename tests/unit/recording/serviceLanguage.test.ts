import { expect, test, vi } from 'vitest';
import { LANGUAGE_WRITE_MS, MAX_LANGUAGE_CHANGES } from '../../../src/core/recording/service.ts';
import { REQUEST, settled, World } from './fakes.ts';

// The main language of a recording in the recording service (core/recording/language.ts): what it starts with,
// a change from the place the recording is at, and what the status says.

vi.setConfig({ testTimeout: 60_000 });

test('the language a recording starts with is in its session, and the status says it while it runs', async () => {
  const w = new World();
  expect(await w.service.start({ ...REQUEST, language: 'en' })).toMatchObject({ ok: true });
  await settled();
  expect(w.sessions[0]?.meta.language).toBe('en');
  expect(w.service.status().language).toBe('en');
  w.service.stop();
  await w.pass(0);
  expect(w.service.status().language).toBeUndefined();
});

test('a start without one, or with one that is none of the three, keeps none', async () => {
  const w = new World();
  await w.service.start({ ...REQUEST, language: 'fr' as never });
  await settled();
  expect(w.sessions[0]?.meta).not.toHaveProperty('language');
  expect(w.service.status()).not.toHaveProperty('language');
});

test('a change applies from the place the recording is at, is kept with the session, and a second one too', async () => {
  const w = new World();
  await w.service.start({ ...REQUEST, language: 'pt' });
  await settled();
  await w.record(3000);
  const at = w.service.status().recordedMs / 1000;
  expect(at).toBeGreaterThan(2);
  expect(w.service.setLanguage('en')).toBe(true);
  expect(w.service.status().language).toBe('en');
  const first = { atSec: at, language: 'en' };
  await w.pass(LANGUAGE_WRITE_MS);
  expect(w.sessions[0]?.marks.at(-1)).toEqual({ languageChanges: [first] });
  // The same language again changes nothing.
  const marks = w.sessions[0]?.marks.length;
  expect(w.service.setLanguage('en')).toBe(true);
  expect(w.sessions[0]?.marks.length).toBe(marks);
  await w.record(1000);
  expect(w.service.setLanguage('auto')).toBe(true);
  const second = { atSec: w.service.status().recordedMs / 1000, language: 'auto' };
  await w.pass(LANGUAGE_WRITE_MS);
  expect(w.sessions[0]?.marks.at(-1)).toEqual({ languageChanges: [first, second] });
  expect(w.service.status().language).toBe('auto');
  // What the transcription is given at the end has them, for what reads the transcript by time.
  w.service.stop();
  await w.pass(60_000);
  expect(w.stt.map((x) => [x.meta.language, x.meta.languageChanges])).toEqual([['pt', [first, second]]]);
});

test('also while paused; never when nothing records, and never a value that is none of the three', async () => {
  const w = new World();
  expect(w.service.setLanguage('en')).toBe(false);
  await w.service.start({ ...REQUEST, language: 'pt' });
  await settled();
  await w.record(1000);
  expect(w.service.pause()).toBe(true);
  expect(w.service.setLanguage('en')).toBe(true);
  expect(w.service.status().language).toBe('en');
  expect(w.service.setLanguage('xx' as never)).toBe(false);
  expect(w.service.status().language).toBe('en');
});

test('a change that cannot be written stays in memory and is told as a code', async () => {
  const w = new World();
  await w.service.start({ ...REQUEST, language: 'pt' });
  await settled();
  w.failing.push({ on: 'mark', code: 'EIO', times: 1 });
  expect(w.service.setLanguage('en')).toBe(true);
  await w.pass(LANGUAGE_WRITE_MS);
  expect(w.service.status().language).toBe('en');
  expect(w.warnings).toContainEqual({ code: 'notMarked', sessionId: 's1' });
});

test('a page that sends changes without end: at most 100 are kept, written a few times, and the last one holds', async () => {
  const w = new World();
  await w.service.start({ ...REQUEST, language: 'pt' });
  await settled();
  await w.record(1000);
  const marks = () => w.sessions[0]?.marks.filter((m) => 'languageChanges' in m).length ?? 0;
  // They end on en, not on the pt it started with: the values checked are the ones the changes made.
  for (let i = 0; i <= 1000; i++) expect(w.service.setLanguage(i % 2 === 0 ? 'en' : 'pt')).toBe(true);
  expect(w.service.status().language).toBe('en');
  // Nothing is written while they keep coming.
  expect(marks()).toBe(0);
  await w.pass(LANGUAGE_WRITE_MS);
  expect(marks()).toBe(1);
  const written = w.sessions[0]?.marks.at(-1) as { languageChanges: { language: string }[] };
  expect(written.languageChanges).toHaveLength(MAX_LANGUAGE_CHANGES);
  expect(written.languageChanges.at(-1)?.language).toBe('en');
});

test('a change right before the stop is written with the stop, and the end has it', async () => {
  const w = new World();
  await w.service.start({ ...REQUEST, language: 'pt' });
  await settled();
  await w.record(2000);
  w.service.setLanguage('en');
  w.service.stop();
  await settled();
  expect(w.sessions[0]?.marks[0]).toEqual({
    languageChanges: [{ atSec: expect.any(Number), language: 'en' }],
  });
  await w.pass(60_000);
  expect(w.stt.map((x) => x.meta.languageChanges?.map((c) => c.language))).toEqual([['en']]);
});

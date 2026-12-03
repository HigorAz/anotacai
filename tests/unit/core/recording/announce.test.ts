import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  ANNOUNCE_TEXTS,
  announceEntries,
  COPIED_MS,
  createAnnouncer,
} from '../../../../src/core/recording/announce.ts';

// Copy a recording notice: a press puts exactly one fixed text on the clipboard, and nothing else happens.

/** Every call the announcer makes, in order, and its timers to run by hand. */
function setUp(running = true) {
  const calls: unknown[][] = [];
  const timers: { ms: number; run: () => void }[] = [];
  let on = running;
  const deps = {
    write: (text: string) => void calls.push(['write', text]),
    running: () => on,
    changed: () => void calls.push(['changed']),
    later: (ms: number, run: () => void) => void timers.push({ ms, run }),
  };
  // Whatever else the announcer would reach for on its deps (a paste, a key event, a send) is seen here.
  const touched: string[] = [];
  const watched = new Proxy(deps, {
    get(target, key: string) {
      touched.push(key);
      return target[key as keyof typeof target];
    },
  });
  return {
    announce: createAnnouncer(watched),
    calls,
    timers,
    touched,
    stop: () => {
      on = false;
    },
  };
}

describe('the texts', () => {
  test('short, plain and in their language', () => {
    expect(ANNOUNCE_TEXTS).toEqual({
      pt: 'Estou gravando esta reunião para as minhas anotações.',
      en: 'I am recording this meeting for my own notes.',
    });
    for (const text of Object.values(ANNOUNCE_TEXTS)) expect(text.length).toBeLessThan(80);
  });
});

describe('a press', () => {
  test.each(['pt', 'en'] as const)('%s writes exactly its text to the clipboard, once', (language) => {
    const { announce, calls } = setUp();
    expect(announce.copy(language)).toBe(true);
    expect(calls.filter((c) => c[0] === 'write')).toEqual([['write', ANNOUNCE_TEXTS[language]]]);
  });

  test('nothing else is called: no paste, no key event, no send; only the clipboard and a redraw', () => {
    const { announce, calls, touched, timers } = setUp();
    announce.copy('pt');
    for (const t of timers) t.run();
    expect(new Set(touched)).toEqual(new Set(['write', 'running', 'changed', 'later']));
    expect(calls).toEqual([['write', ANNOUNCE_TEXTS.pt], ['changed'], ['changed']]);
  });

  test('a language that is not one of the two, or a text, writes nothing', () => {
    const { announce, calls } = setUp();
    for (const bad of ['auto', 'fr', '', 'I am recording this meeting.', undefined, 1, { language: 'pt' }])
      expect(announce.copy(bad)).toBe(false);
    expect(calls).toEqual([]);
  });

  test('while no recording runs, nothing is written and nothing is offered', () => {
    const { announce, calls, stop } = setUp();
    stop();
    expect(announce.copy('en')).toBe(false);
    expect(announce.entries('en')).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe('the entries', () => {
  test('one click in the main language: Português or English is one entry, Automático both', () => {
    expect(announceEntries('pt')).toEqual([{ language: 'pt', label: 'Copy a recording notice' }]);
    expect(announceEntries('en')).toEqual([{ language: 'en', label: 'Copy a recording notice' }]);
    expect(announceEntries('auto')).toEqual([
      { language: 'pt', label: 'Copy a recording notice in Português' },
      { language: 'en', label: 'Copy a recording notice in English' },
    ]);
    expect(announceEntries(undefined).map((e) => e.language)).toEqual(['pt', 'en']);
    expect(announceEntries('auto', undefined, true).map((e) => e.label)).toEqual([
      'Copy notice PT',
      'Copy notice EN',
    ]);
    expect(announceEntries('pt', undefined, true)).toEqual([{ language: 'pt', label: 'Copy notice' }]);
  });

  test('after a press the entry says Copied for a moment, then what it said', () => {
    const { announce, timers } = setUp();
    announce.copy('en');
    expect(announce.entries('auto').map((e) => e.label)).toEqual([
      'Copy a recording notice in Português',
      'Copied',
    ]);
    expect(timers.map((t) => t.ms)).toEqual([COPIED_MS]);
    timers[0]?.run();
    expect(announce.entries('auto').map((e) => e.label)).not.toContain('Copied');
  });

  test('a second press holds Copied for its own moment', () => {
    const { announce, timers } = setUp();
    announce.copy('pt');
    announce.copy('pt');
    timers[0]?.run();
    expect(announce.entries('pt', true)).toEqual([{ language: 'pt', label: 'Copied' }]);
    timers[1]?.run();
    expect(announce.entries('pt', true)).toEqual([{ language: 'pt', label: 'Copy notice' }]);
  });
});

test('the module reaches nothing but the main language: not the paste of dictation', () => {
  const source = readFileSync(
    join(import.meta.dirname, '../../../../src/core/recording/announce.ts'),
    'utf8',
  );
  expect([...source.matchAll(/from '([^']+)'/g)].map((m) => m[1])).toEqual(['./language.ts']);
});

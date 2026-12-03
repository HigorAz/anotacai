import { expect, test } from 'vitest';
import { createLastLanguage, LAST_LANGUAGE_WRITE_MS } from '../../../src/core/recording/lastLanguage.ts';

function setUp(text?: string) {
  const writes: string[] = [];
  let reads = 0;
  const timers: { at: number; then: () => void; live: boolean }[] = [];
  let now = 0;
  const last = createLastLanguage({
    read() {
      reads++;
      if (text === undefined) throw Object.assign(new Error('none'), { code: 'ENOENT' });
      return text;
    },
    write: (t) => void writes.push(t),
    after(ms, then) {
      const timer = { at: now + ms, then, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  });
  const pass = (ms: number) => {
    now += ms;
    for (const t of timers.filter((x) => x.live && x.at <= now)) {
      t.live = false;
      t.then();
    }
  };
  return { last, writes, reads: () => reads, pass };
}

test('read once and kept in memory, however often it is asked', () => {
  const { last, reads } = setUp('{"language":"en"}\n');
  for (let i = 0; i < 50; i++) expect(last.get()).toBe('en');
  expect(reads()).toBe(1);
  expect(setUp().last.get()).toBeUndefined();
});

test('changes that come together are written once, after the last; flush writes what waits at once', () => {
  const { last, writes, pass } = setUp();
  for (let i = 0; i < 1000; i++) last.set(i % 2 === 0 ? 'en' : 'pt');
  expect(last.get()).toBe('pt');
  expect(writes).toEqual([]);
  pass(LAST_LANGUAGE_WRITE_MS);
  expect(writes).toEqual(['{"language":"pt"}\n']);
  last.set('auto');
  last.flush();
  last.flush();
  pass(LAST_LANGUAGE_WRITE_MS);
  expect(writes).toEqual(['{"language":"pt"}\n', '{"language":"auto"}\n']);
  // The same again writes nothing.
  last.set('auto');
  pass(LAST_LANGUAGE_WRITE_MS);
  expect(writes).toHaveLength(2);
});

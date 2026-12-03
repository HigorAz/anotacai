import { chmodSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  JOURNAL,
  Journal,
  type JournalDisk,
  readJournal,
  realJournalDisk,
} from '../../../src/core/stt/journal.ts';
import { parsePhrase } from '../../../src/core/stt/protocol.ts';
import type { Phrase } from '../../../src/shared/types.ts';

const folder = () => mkdtempSync(join(tmpdir(), 'anotacai-journal-'));
const R = 16_000;
const phrase = (channel: 'me' | 'others', start: number, text = 'Bom dia, tudo certo?'): Phrase => ({
  channel,
  start,
  end: start + 1.5,
  text,
  lang: 'pt',
});
const posix = process.platform === 'win32' ? test.skip : test;

test('a phrase is a line of its own and nothing that was there is changed', () => {
  const dir = folder();
  const journal = new Journal(dir);
  const all = [phrase('me', 0), phrase('others', 0.5, 'Olá \n"aspas"'), phrase('me', 3)];
  let before = '';
  for (const p of all) {
    journal.append(p);
    const now = readFileSync(join(dir, JOURNAL), 'utf8');
    expect(now.startsWith(before)).toBe(true);
    expect(now.slice(before.length)).toBe(`${JSON.stringify(p)}\n`);
    before = now;
  }
  expect(readJournal(dir)).toEqual(all);
  expect(journal.phrases).toEqual(all);
});

test('a phrase keeps the start of each of its words, and one without them reads as before', () => {
  const dir = folder();
  const journal = new Journal(dir);
  const timed: Phrase = {
    ...phrase('others', 0, 'Good morning, all.'),
    lang: 'en',
    words: [0.08, 0.4, 1.12],
  };
  const plain = phrase('me', 2);
  journal.append(timed);
  journal.append(plain);
  expect(readJournal(dir)).toEqual([timed, plain]);
  // Word times that do not fit the words are no phrase: nothing of it is written.
  const one = { ...phrase('me', 5, 'one'), words: [0.1] };
  expect(() => journal.append({ ...one, text: 'two words' })).toThrow(
    /ERR_NOT_A_PHRASE|keeping the transcript/,
  );
  // The same phrase with a time for its one word is a phrase, so it was the word times that were refused.
  expect(parsePhrase(one)).toEqual(one);
  expect(parsePhrase({ ...one, text: 'two words' })).toBeUndefined();
  expect(readJournal(dir)).toEqual([timed, plain]);
});

test('where each channel goes on is the end of its last phrase, in samples', () => {
  const dir = folder();
  expect(new Journal(dir).places).toEqual({ me: 0, others: 0 });
  const journal = new Journal(dir);
  journal.append({ channel: 'me', start: 1, end: 12_345 / R + 1, text: 'a' });
  expect(journal.places).toEqual({ me: 12_345 + R, others: 0 });
  expect(new Journal(dir).places).toEqual({ me: 12_345 + R, others: 0 });
});

test.each([
  ['before the end of the one before', phrase('me', 1)],
  ['without text', phrase('me', 9, '')],
  ['that ends before it starts', { ...phrase('me', 9), end: 8 }],
  ['with an echo mark', { ...phrase('me', 9), echo: true as const }],
])('a phrase %s is not taken', (_name, p) => {
  const dir = folder();
  const journal = new Journal(dir);
  journal.append(phrase('me', 0));
  expect(() => journal.append(p)).toThrow('ERR_NOT_A_PHRASE');
  expect(journal.phrases).toHaveLength(1);
  expect(readJournal(dir)).toHaveLength(1);
  journal.append(phrase('others', 0)); // the other channel has its own time
});

test('a crash at every byte of a line loses that line at most', () => {
  const first = phrase('me', 0, 'Reunião às dez');
  const second = phrase('others', 2, 'Não, às onze ☕');
  const line = Buffer.from(`${JSON.stringify(second)}\n`);
  for (let cut = 0; cut <= line.length; cut++) {
    const dir = folder();
    new Journal(dir).append(first);
    writeFileSync(join(dir, JOURNAL), line.subarray(0, cut), { flag: 'a' });
    const there = cut >= line.length - 1; // without its line feed it is whole
    const journal = new Journal(dir);
    expect(journal.phrases).toEqual(there ? [first, second] : [first]);
    const next = there ? phrase('others', 9, 'depois') : second;
    journal.append(next);
    expect(readJournal(dir)).toEqual(there ? [first, second, next] : [first, second]);
  }
});

test('lines that are no phrases are left out', () => {
  const dir = folder();
  const good = JSON.stringify(phrase('me', 0));
  writeFileSync(join(dir, JOURNAL), `{}\n\n\0\0\0\nnull\n[1]\n${good}\n{"channel":"me","start":0}\n`);
  expect(readJournal(dir)).toEqual([phrase('me', 0)]);
});

test.each([
  ['only lines that are none', '{}\nnull\n\0\n'],
  ['bytes that are no text', '\xff\xfe\0A\n{'],
  ['a whole line that is no phrase of ours', '{"channel":"me","start":0,"end":1}\n'],
  ['a line of another file', 'id,title\n'],
])('a file with %s is an error, not an empty journal', (_name, text) => {
  const dir = folder();
  writeFileSync(join(dir, JOURNAL), Buffer.from(text, 'latin1'));
  expect(() => readJournal(dir)).toThrow('ERR_NOT_A_JOURNAL');
});

test.each([
  '',
  '\n\n',
  '{"channel":"me","sta',
  '{"channel":"me","sta\n{"chan',
  '{"channel":"others","start":1,"end":2,"te\n{\n\0\0\0\n{"channel":"me"',
])('%j is an empty journal: nothing, or lines that crashes cut short', (text) => {
  const dir = folder();
  writeFileSync(join(dir, JOURNAL), text);
  expect(readJournal(dir)).toEqual([]);
});

test('a file that is busy for a moment is read and written all the same', () => {
  const dir = folder();
  let busy = 2;
  const later =
    <A extends unknown[], R>(real: (...a: A) => R) =>
    (...a: A): R => {
      if (busy-- > 0) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return real(...a);
    };
  const disk: JournalDisk = {
    ...realJournalDisk,
    open: later(realJournalDisk.open),
    read: later(realJournalDisk.read),
  };
  new Journal(dir).append(phrase('me', 0));
  const journal = new Journal(dir, disk);
  expect(journal.phrases).toHaveLength(1);
  busy = 2;
  journal.append(phrase('me', 5));
  expect(readJournal(dir)).toHaveLength(2);
  busy = 9;
  expect(() => new Journal(dir, disk)).toThrow('busy');
});

test('no file is no phrases, and a file that cannot be read is not', () => {
  expect(readJournal(folder())).toEqual([]);
  const broken: JournalDisk = {
    ...realJournalDisk,
    read: () => {
      throw Object.assign(new Error('EIO'), { code: 'EIO' });
    },
  };
  expect(() => new Journal(folder(), broken)).toThrow('EIO');
});

posix('only the owner can read it, also one that everybody could', () => {
  const dir = folder();
  new Journal(dir).append(phrase('me', 0));
  expect(statSync(join(dir, JOURNAL)).mode & 0o777).toBe(0o600);
  chmodSync(join(dir, JOURNAL), 0o644);
  new Journal(dir).append(phrase('me', 5));
  expect(statSync(join(dir, JOURNAL)).mode & 0o777).toBe(0o600);
});

posix('a link in its place is not followed', () => {
  const dir = folder();
  const target = join(folder(), 'other.txt');
  writeFileSync(target, '');
  symlinkSync(target, join(dir, JOURNAL));
  const journal = new Journal(dir);
  expect(() => journal.append(phrase('me', 0))).toThrow('ELOOP');
  expect(readFileSync(target, 'utf8')).toBe('');
  writeFileSync(target, 'x\n'); // a file of something else is no journal at all
  expect(() => new Journal(dir)).toThrow('ERR_NOT_A_JOURNAL');
});

describe('when the disk fails', () => {
  const failing = (over: Partial<JournalDisk>): JournalDisk => ({ ...realJournalDisk, ...over });
  const full = () => {
    throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
  };

  test('a phrase that was written in part is cut off again and can be added again', () => {
    const dir = folder();
    let broken = true;
    const disk = failing({
      write: (fd, bytes, offset, length, position) => {
        if (broken && offset > 0) return full();
        return realJournalDisk.write(fd, bytes, offset, broken ? 7 : length, position);
      },
    });
    const journal = new Journal(dir, disk);
    expect(() => journal.append(phrase('me', 0))).toThrow('Disk full while keeping the transcript (ENOSPC).');
    expect(readFileSync(join(dir, JOURNAL), 'utf8')).toBe('');
    expect(journal.phrases).toEqual([]);
    expect(journal.places).toEqual({ me: 0, others: 0 });
    broken = false;
    journal.append(phrase('me', 0));
    expect(readJournal(dir)).toEqual([phrase('me', 0)]);
  });

  test('a phrase that could not be flushed does not count', () => {
    const dir = folder();
    const journal = new Journal(dir, failing({ flush: full }));
    expect(() => journal.append(phrase('me', 0))).toThrow('ENOSPC');
    expect(journal.phrases).toEqual([]);
    expect(readJournal(dir)).toEqual([]);
  });

  test('what could not be cut off again makes it take no more, so that no phrase is there twice', () => {
    const dir = folder();
    let broken = true;
    const when = <T>(real: T, fail: T): T =>
      ((...a: never[]) => ((broken ? fail : real) as never as (...x: never[]) => unknown)(...a)) as never;
    const journal = new Journal(
      dir,
      failing({ flush: when(realJournalDisk.flush, full), truncate: when(realJournalDisk.truncate, full) }),
    );
    expect(() => journal.append(phrase('me', 0))).toThrow('ENOSPC');
    broken = false;
    expect(() => journal.append(phrase('me', 0))).toThrow('ERR_UNSURE');
    const again = new Journal(dir);
    expect(again.phrases).toEqual([phrase('me', 0)]);
    expect(() => again.append(phrase('me', 0))).toThrow('ERR_NOT_A_PHRASE');
  });

  test('a disk that takes nothing is an error and not a loop', () => {
    const dir = folder();
    let writes = 0;
    const write = () => {
      if (++writes > 100) throw new Error('no end');
      return 0;
    };
    expect(() => new Journal(dir, failing({ write })).append(phrase('me', 0))).toThrow('ERR_NO_PROGRESS');
    expect(writes).toBe(1);
  });

  test('the file is closed each time', () => {
    const dir = folder();
    let open = 0;
    const disk = failing({
      open: (p) => {
        open++;
        return realJournalDisk.open(p);
      },
      close: (fd) => {
        open--;
        realJournalDisk.close(fd);
      },
      flush: full,
    });
    expect(() => new Journal(dir, disk).append(phrase('me', 0))).toThrow();
    expect(open).toBe(0);
  });

  test('a line is flushed before the phrase counts', () => {
    const dir = folder();
    const order: string[] = [];
    const journal: Journal = new Journal(
      dir,
      failing({
        flush: () =>
          order.push(`flush ${readFileSync(join(dir, JOURNAL), 'utf8').length} ${journal.phrases.length}`),
      }),
    );
    journal.append(phrase('me', 0));
    expect(order).toEqual([`flush ${JSON.stringify(phrase('me', 0)).length + 1} 0`]);
  });
});

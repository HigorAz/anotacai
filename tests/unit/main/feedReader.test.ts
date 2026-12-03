import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { IcsProvider, inProcess } from '../../../src/core/calendar/providers/ics.ts';
import { createFeedReader } from '../../../src/main/services/feedReader.ts';
import { day, event, feed, NOW } from '../core/calendar/providers/feeds.ts';
import { BIG } from './bigAnswers.ts';

const REAL = new URL('../../../src/main/services/feedWorker.ts', import.meta.url);
const ODD = new URL('./workers/odd.mjs', import.meta.url);
const READER = new URL('../../../src/main/services/feedReader.ts', import.meta.url);
const SLOW = 60_000; // starting a worker takes long on a busy machine

const [from, to] = day('2026-11-24');
const options = {
  calendarId: 'cal1',
  from,
  to,
  keepFrom: new Date(from.getTime() - 86_400_000),
  keepTo: new Date(to.getTime() + 14 * 86_400_000),
  now: new Date(NOW),
  timeZone: 'America/Sao_Paulo',
};
const never = () => new AbortController().signal;

// Node says when a worker starts. None may be left when a test ends.
const started: { gone: boolean }[] = [];
let most = 0;
let memory: (number | undefined)[] = [];
const note = (worker: Worker) => {
  memory.push(worker.resourceLimits?.maxOldGenerationSizeMb);
  const entry = { gone: false };
  started.push(entry);
  most = Math.max(most, started.filter((w) => !w.gone).length);
  worker.once('exit', () => {
    entry.gone = true;
  });
};
beforeEach(() => {
  started.length = 0;
  most = 0;
  memory = [];
  process.on('worker', note);
});
afterEach(() => {
  process.off('worker', note);
  expect(started.filter((w) => !w.gone)).toEqual([]);
});

const odd = (text: string, more: { wallMs?: number; memoryMb?: number } = {}, signal = never()) =>
  createFeedReader({ worker: ODD, wallMs: 30_000, ...more })(text, options, signal);

describe('the real worker', { timeout: SLOW }, () => {
  const text = feed(
    event(
      'DTSTART;TZID=America/Sao_Paulo:20261101T100000',
      'DURATION:PT1H',
      'RRULE:FREQ=DAILY',
      'ATTENDEE;CN=Ana Souza:mailto:ana@example.com',
      'DESCRIPTION:Join https://zoom.us/j/123',
    ),
    event('UID:day@example.com', 'DTSTART;VALUE=DATE:20261124'),
    event('UID:bad@example.com', 'DTSTART:soon'),
  );

  test('reads what is read in this process', async () => {
    const there = await createFeedReader({ worker: REAL, wallMs: SLOW })(text, options, never());
    expect(there).toEqual(await inProcess(() => 0)(text, options, never()));
    expect(there.events).toHaveLength(2);
    expect(there.later.length).toBeGreaterThan(10);
    expect(there.bad).toBe(1);
    expect(started).toHaveLength(1);
  });

  test('says in a sentence what is wrong with a feed', async () => {
    const deep = feed(Array(30).fill('BEGIN:A'));
    await expect(createFeedReader({ worker: REAL, wallMs: SLOW })(deep, options, never())).rejects.toThrow(
      /^the calendar is nested too deep$/,
    );
  });

  test('is what a provider can read with', async () => {
    const ics = new IcsProvider({
      urls: [
        'https://cal1.example.com/a.ics',
        'https://cal2.example.com/a.ics',
        'https://cal3.example.com/a.ics',
      ],
      fetch: (async () => new Response(text)) as typeof fetch,
      now: () => new Date(NOW),
      timeZone: 'America/Sao_Paulo',
      read: createFeedReader({ worker: REAL, wallMs: SLOW }),
    });
    expect(await ics.listEvents(from, to)).toHaveLength(6);
    expect(await ics.status()).toMatchObject({ state: 'ok', attendeesKnown: true });
    expect(started).toHaveLength(3);
    expect(most).toBeLessThanOrEqual(2);
  });
});

describe('a worker that misbehaves', { timeout: SLOW }, () => {
  test.each(['hang', 'wait'])('is killed when its time is over: %s', async (text) => {
    const before = performance.now();
    await expect(odd(text, { wallMs: 500 })).rejects.toThrow(/^took too long to read$/);
    expect(performance.now() - before).toBeGreaterThan(490);
  });

  test('has 5 seconds and 512 MB', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const reading = createFeedReader({ worker: ODD })('wait', options, never());
      const failing = expect(reading).rejects.toThrow(/^took too long to read$/);
      await new Promise((resolve) => setImmediate(resolve)); // Node says so a little later
      expect(memory).toEqual([512]);
      await vi.advanceTimersByTimeAsync(4999);
      expect(vi.getTimerCount()).toBe(1); // it has not run out
      await vi.advanceTimersByTimeAsync(1);
      await failing;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test('is stopped when it takes too much memory, and the app goes on', async () => {
    await expect(odd('memory', { memoryMb: 32 })).rejects.toThrow(/^needs too much memory$/);
    await expect(odd('fine')).resolves.toMatchObject({ bad: 0 });
  });

  test.each([
    'throw',
    'exit',
    'throw null',
    'throw nothing',
    'throw odd',
    'reject',
    'answer null',
    'answer nothing',
    'answer events',
    'answer too much',
  ])('is a feed that could not be read: %s', async (text) => {
    await expect(odd(text)).rejects.toThrow(/^could not be read$/);
  });

  test('may fail right after its answer without harm to the app', async () => {
    const failures: unknown[] = [];
    const note = (error: unknown) => failures.push(error);
    process.on('uncaughtException', note);
    // Which of the two arrives first is up to Node.
    const outcome = await odd('late').catch((error: unknown) => error);
    if (outcome instanceof Error) expect(outcome.message).toBe('could not be read');
    else expect(outcome).toMatchObject({ bad: 0 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    process.off('uncaughtException', note);
    expect(failures).toEqual([]);
  });

  test('is not heard on the output of the app', () => {
    const script = `
      const { createFeedReader } = await import(${JSON.stringify(READER.href)});
      const read = createFeedReader({ worker: new URL(${JSON.stringify(ODD.href)}), wallMs: 30000 });
      await read('noise', {}, new AbortController().signal);
      console.log('done');`;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    expect(run.stdout).toBe('done\n');
    expect(run.stderr).not.toContain('noise');
  });

  test('is told nothing of this process but its task', async () => {
    process.env.ANOTACAI_SECRET = 'secret-9f8e7d';
    const { bad } = await odd('look');
    delete process.env.ANOTACAI_SECRET;
    expect(bad).toBe(0);
  });

  test('does not cost the other feeds', async () => {
    const ics = new IcsProvider({
      urls: ['throw null', 'answer null', 'fine', 'throw odd'].map((t) => `https://cal1.example.com/${t}`),
      fetch: (async () => new Response(feed(event('DTSTART:20261124T130000Z')))) as typeof fetch,
      now: () => new Date(NOW),
      timeZone: 'UTC',
      read: (() => {
        const read = createFeedReader({ worker: ODD, wallMs: 30_000 });
        const texts = ['throw null', 'answer null', 'fine', 'throw odd'];
        return (_: string, o, signal) => read(texts.shift() ?? '', o, signal);
      })(),
    });
    expect(await ics.listEvents(from, to)).toEqual([]);
    expect((await ics.status()).detail).toBe(
      [1, 2, 4].map((i) => `feed ${i} (cal1.example.com): could not be read`).join('; '),
    );
  });

  test('is heard once', async () => {
    await expect(odd('answer twice')).resolves.toMatchObject({ bad: 1 });
  });

  test('passes on the sentence of an error only', async () => {
    await expect(odd('sentence')).rejects.toThrow(/^a plain sentence$/);
    await expect(odd('secret')).rejects.toThrow(/^could not be read$/);
  });
});

describe('a reader', { timeout: SLOW }, () => {
  test('reads two feeds at once and the others after them', async () => {
    const read = createFeedReader({ worker: ODD, wallMs: SLOW });
    const all = await Promise.all(Array.from({ length: 5 }, () => read('fine', options, never())));
    expect(all).toHaveLength(5);
    expect(started).toHaveLength(5);
    expect(most).toBe(2);
  });

  test('takes no more than two when feeds come while others wait', async () => {
    const read = createFeedReader({ worker: ODD, wallMs: SLOW });
    const one = () => read('fine', options, never());
    const first = Array.from({ length: 4 }, one);
    await Promise.race(first);
    const then = Array.from({ length: 4 }, one);
    await Promise.all([...first, ...then]);
    await Promise.all([one(), one(), one()]);
    expect(started).toHaveLength(11);
    expect(most).toBe(2);
  });

  test('leaves no timer behind when the answer comes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await odd('fine');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test('goes on with the next feeds when one fails', async () => {
    const read = createFeedReader({ worker: ODD, wallMs: SLOW });
    const texts = ['throw', 'exit', 'fine', 'throw', 'fine'];
    const all = await Promise.allSettled(texts.map((t) => read(t, options, never())));
    expect(all.map((a) => a.status)).toEqual(['rejected', 'rejected', 'fulfilled', 'rejected', 'fulfilled']);
    expect(most).toBe(2);
  });

  test('stops its workers when the signal says so, and starts no more', async () => {
    const read = createFeedReader({ worker: ODD, wallMs: SLOW });
    const stop = new AbortController();
    const all = Promise.allSettled(Array.from({ length: 4 }, () => read('hang', options, stop.signal)));
    await vi.waitFor(() => expect(started).toHaveLength(2), SLOW);
    stop.abort();
    for (const a of await all)
      expect(a).toMatchObject({ status: 'rejected', reason: { message: 'was stopped' } });
    expect(started).toHaveLength(2);
    await expect(read('fine', options, never())).resolves.toMatchObject({ bad: 0 });
  });

  test('shows the last copy of a feed whose worker was killed', async () => {
    let text = feed(event('DTSTART:20261124T130000Z'));
    const real = createFeedReader({ worker: REAL, wallMs: SLOW });
    const killed = createFeedReader({ worker: ODD, wallMs: 300 });
    const ics = new IcsProvider({
      urls: ['https://cal1.example.com/a.ics'],
      fetch: (async () => new Response(text)) as typeof fetch,
      now: () => new Date(NOW),
      timeZone: 'UTC',
      read: (given, o, signal) =>
        given.includes('X-HANG') ? killed('hang', o, signal) : real(given, o, signal),
    });
    expect(await ics.listEvents(from, to)).toHaveLength(1);
    text = feed(['X-HANG:1']);
    expect(await ics.listEvents(from, to)).toHaveLength(1);
    expect((await ics.status()).detail).toBe(
      'feed 1 (cal1.example.com): took too long to read, showing its last copy, from 2026-11-24T12:00:00.000Z',
    );
  });
});

// The answers of these were gigabytes. Limits as ruled, on this thread, whatever the worker does.
describe('a feed with a large answer', { timeout: SLOW }, () => {
  test.each(Object.keys(BIG))('costs the app little: %s', async (name) => {
    const text = BIG[name]?.() ?? '';
    const ics = new IcsProvider({
      urls: ['https://cal1.example.com/a.ics'],
      fetch: (async () => new Response(text)) as typeof fetch,
      now: () => new Date(NOW),
      timeZone: 'UTC',
      read: createFeedReader({ worker: REAL, wallMs: SLOW }),
    });
    const thread = () => {
      const used = process.threadCpuUsage();
      return (used.user + used.system) / 1000;
    };
    const heap = process.memoryUsage().heapUsed;
    let [last, blocked, grown, on] = [thread(), 0, 0, true];
    const look = () => {
      const at = thread();
      blocked = Math.max(blocked, at - last);
      grown = Math.max(grown, process.memoryUsage().heapUsed - heap);
      last = at;
    };
    const beat = () => {
      look();
      if (on) setImmediate(beat);
    };
    beat();
    const events = await ics.listEvents(from, to);
    on = false;
    look();
    // A slow machine may give up a part of it, which is right for a hostile feed. It then says so.
    if (events.length <= 200)
      expect((await ics.status()).detail).toMatch(
        /^feed 1 \(cal1\.example\.com\): (?:took too long to read|\d+ events? could not be read)/,
      );
    expect(grown).toBeLessThan(100_000_000);
    expect(blocked).toBeLessThan(250);
  });
});

test('the reader and its worker do not need Electron', () => {
  for (const name of ['feedReader', 'feedWorker']) {
    const source = readFileSync(`src/main/services/${name}.ts`, 'utf8');
    expect(source).not.toMatch(/electron/i);
  }
});

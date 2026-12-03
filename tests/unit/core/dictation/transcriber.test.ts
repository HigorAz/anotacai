import { describe, expect, test } from 'vitest';
import { ANSWER_MS, createTranscriber, IDLE_MS } from '../../../../src/core/dictation/transcriber.ts';
import type { WorkerRequest } from '../../../../src/core/stt/protocol.ts';

function world() {
  let now = 0;
  const timers = new Map<number, { at: number; action: () => void }>();
  let t = 0;
  const posted: WorkerRequest[] = [];
  const logs: string[] = [];
  let kills = 0;
  let spawns = 0;
  let handlers: { message(m: unknown): void; exit(): void } | undefined;
  const said: { done: string; open: string }[] = [];
  const tr = createTranscriber({
    said: (heard) => said.push(heard),
    spawn: (h) => {
      spawns++;
      handlers = h;
      return { post: (m) => posted.push(m), kill: () => void kills++ };
    },
    timers: {
      set: (action, ms) => {
        timers.set(++t, { at: now + ms, action });
        return t;
      },
      clear: (x) => void timers.delete(x as number),
    },
    log: (c) => logs.push(c),
  });
  const pass = (ms: number) => {
    now += ms;
    for (const [k, x] of [...timers]) {
      if (x.at > now) continue;
      timers.delete(k);
      x.action();
    }
  };
  const say = (m: unknown) => handlers?.message(m);
  return {
    tr,
    said,
    posted,
    logs,
    pass,
    say,
    kills: () => kills,
    spawns: () => spawns,
    exit: () => handlers?.exit(),
  };
}

const phrase = (sessionId: string, start: number, end: number, text: string) => ({
  type: 'phrase',
  sessionId,
  phrase: { channel: 'me', start, end, text },
});

describe('the text of a dictation', () => {
  test('the model loads at the first press; audio goes as it comes, in pieces of at most 10 s, then a flush', async () => {
    const w = world();
    w.tr.begin();
    w.tr.audio(new Int16Array(16_000 * 12));
    w.tr.audio(new Int16Array(16_000));
    const text = w.tr.finish();
    expect(w.posted.map((m) => m.type)).toEqual(['load', 'audio', 'audio', 'audio', 'flush']);
    const audio = w.posted.filter((m) => m.type === 'audio');
    expect(audio.map((m) => [m.pcm.length, m.offsetSec, m.channel, m.sessionId])).toEqual([
      [160_000, 0, 'me', 'dictation-1'],
      [32_000, 10, 'me', 'dictation-1'],
      [16_000, 12, 'me', 'dictation-1'],
    ]);
    w.say(phrase('dictation-1', 5, 8, 'e aviso no Slack.'));
    w.say(phrase('dictation-1', 0, 4, ' Pessoal, abri o pull request '));
    w.say(phrase('another', 0, 1, 'not mine'));
    w.say({ type: 'done', sessionId: 'dictation-1' });
    expect(await text).toBe('Pessoal, abri o pull request e aviso no Slack.');
  });

  test('one process for every dictation, ended after a while without one', async () => {
    const w = world();
    w.tr.begin();
    w.tr.audio(new Int16Array(100));
    const a = w.tr.finish();
    w.say({ type: 'done', sessionId: 'dictation-1' });
    expect(await a).toBe('');
    w.tr.begin();
    w.tr.audio(new Int16Array(100));
    const b = w.tr.finish();
    w.say({ type: 'done', sessionId: 'dictation-2' });
    await b;
    expect(w.spawns()).toBe(1);
    w.pass(IDLE_MS - 1);
    expect(w.kills()).toBe(0);
    w.pass(1);
    expect(w.kills()).toBe(1);
    expect(w.tr.running()).toBe(false);
  });

  test('a dropped dictation tells the worker and makes nothing', async () => {
    const w = world();
    w.tr.begin();
    w.tr.audio(new Int16Array(100));
    w.tr.drop();
    expect(w.posted.at(-1)).toEqual({ type: 'drop', sessionId: 'dictation-1' });
    await expect(w.tr.finish()).rejects.toThrow();
  });

  test('a worker that fails, refuses, ends or does not answer rejects, and only codes are logged', async () => {
    const refused = world();
    refused.tr.begin();
    refused.tr.audio(new Int16Array(100));
    const r = refused.tr.finish();
    refused.say({ type: 'error', sessionId: 'dictation-1', message: 'decode-failed' });
    await expect(r).rejects.toThrow();
    expect(refused.logs).toEqual(['dictation-decode-failed']);

    const gone = world();
    gone.tr.begin();
    const g = gone.tr.finish();
    gone.exit();
    await expect(g).rejects.toThrow();
    expect(gone.tr.running()).toBe(false);

    const hung = world();
    hung.tr.begin();
    const h = hung.tr.finish();
    hung.pass(ANSWER_MS);
    await expect(h).rejects.toThrow();
    expect(hung.kills()).toBe(1);
    expect(hung.logs).toEqual(['dictation-timeout']);

    const noModel = world();
    noModel.tr.begin();
    const m = noModel.tr.finish();
    noModel.say({ type: 'error', message: 'load-failed' });
    await expect(m).rejects.toThrow();
  });

  test('close ends the process at once, as when a recording starts', () => {
    const w = world();
    w.tr.warm();
    w.tr.close();
    expect(w.kills()).toBe(1);
    expect(w.tr.running()).toBe(false);
  });
});

describe('the words while they are spoken', () => {
  const partial = (sessionId: string, start: number, text: string) => ({
    type: 'partial',
    sessionId,
    channel: 'me',
    start,
    text,
  });

  test('a dictation that shows them asks the worker for partials; another one does not', () => {
    const w = world();
    w.tr.begin(true);
    w.tr.audio(new Int16Array(1600));
    expect(w.posted.at(-1)).toMatchObject({ type: 'audio', partials: true });
    w.tr.drop();
    w.tr.begin();
    w.tr.audio(new Int16Array(1600));
    expect('partials' in (w.posted.at(-1) ?? {})).toBe(false);
  });

  test('what was said so far is told as it comes: the phrases that are done, and the open one after them', async () => {
    const w = world();
    w.tr.begin(true);
    w.tr.audio(new Int16Array(1600));
    w.say(partial('dictation-1', 0, 'Bom d'));
    w.say(partial('dictation-1', 0, 'Bom dia pess'));
    w.say(phrase('dictation-1', 0, 2, ' Bom dia, pessoal. '));
    w.say(partial('dictation-1', 2.5, 'Vamos com'));
    expect(w.said).toEqual([
      { done: '', open: 'Bom d' },
      { done: '', open: 'Bom dia pess' },
      { done: 'Bom dia, pessoal.', open: '' },
      { done: 'Bom dia, pessoal.', open: 'Vamos com' },
    ]);
    // The text at the end is what it always was: partials are no part of it.
    const text = w.tr.finish();
    w.say(phrase('dictation-1', 2.5, 4, 'Vamos começar.'));
    w.say({ type: 'done', sessionId: 'dictation-1' });
    expect(await text).toBe('Bom dia, pessoal. Vamos começar.');
    expect(w.said.at(-1)).toEqual({ done: 'Bom dia, pessoal. Vamos começar.', open: '' });
  });

  test('a partial of a phrase that is done, of another dictation, or of one that shows nothing is passed over', () => {
    const w = world();
    w.tr.begin(true);
    w.tr.audio(new Int16Array(1600));
    w.say(phrase('dictation-1', 0, 2, 'Bom dia.'));
    w.say(partial('dictation-1', 0, 'Bom di'));
    w.say(partial('dictation-9', 3, 'de outro'));
    w.say({ type: 'partial', sessionId: 'dictation-1', channel: 'me', start: 3, text: '' });
    expect(w.said).toEqual([{ done: 'Bom dia.', open: '' }]);
    w.tr.drop();
    w.tr.begin();
    w.tr.audio(new Int16Array(1600));
    w.say(partial('dictation-2', 0, 'Nada'));
    w.say(phrase('dictation-2', 0, 1, 'Nada.'));
    expect(w.said).toHaveLength(1);
  });

  test('told that the end is near, it asks for no more partials but still tells the phrases', () => {
    const w = world();
    w.tr.begin(true);
    w.tr.audio(new Int16Array(1600));
    w.tr.closing();
    w.tr.audio(new Int16Array(1600));
    expect('partials' in (w.posted.at(-1) ?? {})).toBe(false);
    w.say(partial('dictation-1', 0, 'tarde'));
    w.say(phrase('dictation-1', 0, 1, 'Pronto.'));
    expect(w.said).toEqual([{ done: 'Pronto.', open: '' }]);
  });
});

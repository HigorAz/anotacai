import { describe, expect, test } from 'vitest';
import type { PasteResult } from '../../../src/core/dictation/setup.ts';
import { type DictationStrip, STRIP_TAIL } from '../../../src/core/dictation/strip.ts';
import type { AudioSource, Position } from '../../../src/core/recording/audioSource.ts';
import type { WorkerRequest } from '../../../src/core/stt/protocol.ts';
import { createAppDictation, DICTATION_NOTICES, type DictationNotice } from '../../../src/main/dictation.ts';
import type { Channel } from '../../../src/shared/types.ts';

class Source implements AudioSource {
  started: { from: Position; channels?: readonly Channel[] }[] = [];
  stops = 0;
  failStart = false;
  #pcm: (c: Channel, pcm: Int16Array, at: Position) => void = () => {};
  #ended: (c: Channel) => void = () => {};
  on(ev: 'pcm' | 'ended' | 'health', cb: never): void {
    if (ev === 'pcm') this.#pcm = cb;
    else this.#ended = cb;
  }
  start(from: Position, channels?: readonly Channel[]) {
    this.started.push({ from, ...(channels && { channels }) });
    return this.failStart ? Promise.reject(new Error('denied')) : Promise.resolve();
  }
  stop() {
    this.stops++;
    return Promise.resolve();
  }
  pause() {}
  resume() {}
  reacquire() {
    return Promise.resolve();
  }
  say(samples: number, channel: Channel = 'me') {
    this.#pcm(channel, new Int16Array(samples).fill(100), { run: 1, offset: 0 });
  }
  end() {
    this.#ended('me');
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function world(
  over: {
    model?: boolean;
    recording?: boolean;
    paste?: PasteResult;
    said?: string;
    live?: boolean;
    showThrows?: boolean;
    /** Whether making the source throws, for each dictation in turn. */
    sourceThrows?: boolean[];
  } = {},
) {
  let now = 0;
  const sources: Source[] = [];
  const posted: WorkerRequest[] = [];
  const pasted: string[] = [];
  /** What was asked of what types the text, in order. */
  const ready: string[] = [];
  const notices: DictationNotice[] = [];
  const phases: string[] = [];
  const escapes: string[] = [];
  let sounds = 0;
  const shown: (DictationStrip | undefined)[] = [];
  const liveNow = { on: over.live ?? false };
  const recordingNow = { on: over.recording ?? false };
  const logged: string[] = [];
  const startedAtShow: number[] = []; // how often the microphone had been asked for at each show
  let cancelOnEscape: (() => void) | undefined;
  let handlers: { message(m: unknown): void; exit(): void } | undefined;
  const d = createAppDictation({
    timers: { set: (a, ms) => setTimeout(a, ms), clear: (t) => clearTimeout(t as NodeJS.Timeout) },
    now: () => now,
    modelReady: () => over.model ?? true,
    recording: () => recordingNow.on,
    createSource: () => {
      if (over.sourceThrows?.shift()) throw new Error('no window');
      const s = new Source();
      sources.push(s);
      return s;
    },
    spawnWorker: (h) => {
      handlers = h;
      return {
        post(m) {
          posted.push(m);
          if (m.type !== 'flush') return;
          setTimeout(() => {
            if (over.said)
              handlers?.message({
                type: 'phrase',
                sessionId: m.sessionId,
                phrase: { channel: 'me', start: 0, end: 1, text: over.said },
              });
            handlers?.message({ type: 'done', sessionId: m.sessionId });
          }, 0);
        },
        kill() {},
      };
    },
    vocabulary: (t) => t.replace('fixo', 'fix'),
    paste: async (t) => {
      pasted.push(t);
      ready.push('paste');
      return over.paste ?? 'pasted';
    },
    ready: { prepare: () => void ready.push('prepare'), drop: () => void ready.push('drop') },
    sound: () => void sounds++,
    escape: {
      on(cancel) {
        escapes.push('on');
        cancelOnEscape = cancel;
      },
      off: () => void escapes.push('off'),
    },
    notify: (n) => notices.push(n),
    live: () => liveNow.on,
    show(view) {
      startedAtShow.push(sources.at(-1)?.started.length ?? 0);
      shown.push(view);
      if (over.showThrows) throw new Error('no window');
    },
    changed: (p) => phases.push(p),
    log: (code) => void logged.push(code),
  });
  return {
    d,
    recordingNow,
    logged,
    sources,
    posted,
    pasted,
    ready,
    notices,
    phases,
    escapes,
    shown,
    liveNow,
    startedAtShow,
    worker: (m: unknown) => handlers?.message(m),
    sounds: () => sounds,
    pressEscape: () => cancelOnEscape?.(),
    hold: (ms: number) => {
      now += ms;
    },
  };
}

describe('dictation in the app', () => {
  test('held: the microphone alone, a sound at the first audio, then the text, corrected, is pasted', async () => {
    const w = world({ said: 'abri o pull request com o fixo' });
    w.d.down();
    expect(w.sources[0]?.started).toEqual([{ from: { run: 1, offset: 0 }, channels: ['me'] }]);
    w.sources[0]?.say(16_000);
    w.sources[0]?.say(16_000);
    expect(w.sounds()).toBe(1);
    w.hold(1500);
    w.d.up();
    await flush();
    await flush();
    expect(w.sources[0]?.stops).toBe(1);
    expect(w.posted.map((m) => m.type)).toEqual(['load', 'audio', 'audio', 'flush']);
    expect(w.pasted).toEqual(['abri o pull request com o fix']);
    expect(w.phases).toEqual(['listening', 'transcribing', 'idle']);
    expect(w.escapes).toEqual(['on', 'off']);
    expect(w.notices).toEqual([]);
  });

  test('a tap with nothing said types nothing', async () => {
    const w = world({ said: 'x' });
    w.d.down();
    w.d.up(); // a tap: it listens on
    w.d.down(); // the second tap ends it
    await flush();
    await flush();
    expect(w.pasted).toEqual([]);
    expect(w.posted.map((m) => m.type)).toEqual(['load']);
    expect(w.d.phase()).toBe('idle');
  });

  test('Escape drops it: nothing is typed and the worker is told', async () => {
    const w = world({ said: 'secret plans' });
    w.d.down();
    w.sources[0]?.say(16_000);
    w.pressEscape();
    await flush();
    expect(w.pasted).toEqual([]);
    expect(w.posted.at(-1)?.type).toBe('drop');
    expect(w.d.phase()).toBe('idle');
  });

  test('what types the text is made ready when a dictation begins, and dropped when nothing is typed', async () => {
    const typed = world({ said: 'olá' });
    typed.d.down();
    typed.sources[0]?.say(16_000);
    typed.hold(1000);
    typed.d.up();
    await flush();
    await flush();
    expect(typed.ready).toEqual(['prepare', 'paste']);
    // Escape, a tap with nothing heard, and a dictation that gave no text: each lets it go.
    const dropped = world({ said: 'olá' });
    dropped.d.down();
    dropped.d.cancel();
    expect(dropped.ready).toEqual(['prepare', 'drop']);
    const silent = world({ said: '' });
    silent.d.down();
    silent.sources[0]?.say(16_000);
    silent.hold(1000);
    silent.d.up();
    await flush();
    await flush();
    expect(silent.ready).toEqual(['prepare', 'drop']);
    expect(silent.pasted).toEqual([]);
  });

  test.each(['elevated', 'no-keys'] as const)(
    'on Windows a paste that ends in %s says so, with the text left on the clipboard',
    async (paste) => {
      const w = world({ said: 'olá', paste });
      w.d.down();
      w.sources[0]?.say(16_000);
      w.hold(1000);
      w.d.up();
      await flush();
      await flush();
      expect(w.notices).toEqual([paste]);
      expect(DICTATION_NOTICES[paste]).toContain('The text is on the clipboard.');
      expect(DICTATION_NOTICES[paste]).not.toContain('olá');
    },
  );

  test('a paste refused says so, never with the text', async () => {
    const w = world({ said: 'olá', paste: 'secure-input' });
    w.d.down();
    w.sources[0]?.say(16_000);
    w.hold(1000);
    w.d.up();
    await flush();
    await flush();
    expect(w.notices).toEqual(['secure-input']);
  });

  test('without the model, during a recording, or without a microphone, nothing is typed and the owner is told', async () => {
    const noModel = world({ model: false });
    noModel.d.down();
    expect(noModel.notices).toEqual(['no-model']);
    expect(noModel.sources).toEqual([]);

    const busy = world({ recording: true });
    busy.d.down();
    expect(busy.notices).toEqual(['recording']);
    expect(busy.sources).toEqual([]);

    const deaf = world();
    deaf.d.down();
    const s = deaf.sources[0];
    if (s) s.failStart = true;
    deaf.d.cancel();
    const again = world();
    again.d.down();
    again.sources[0]?.end();
    expect(again.notices).toEqual(['no-microphone']);
    expect(again.d.phase()).toBe('idle');
  });

  test('a recording that starts drops the dictation that listens', async () => {
    const w = world({ said: 'x' });
    w.d.down();
    w.sources[0]?.say(16_000);
    w.d.recordingStarted();
    await flush();
    expect(w.pasted).toEqual([]);
    expect(w.d.phase()).toBe('idle');
  });

  test('a paused recording lets it listen; when the recording goes on again the dictation that listens is dropped', async () => {
    const w = world({ said: 'x' });
    // Paused: the recording refuses nothing, and a change of it leaves the dictation alone.
    w.d.down();
    w.sources[0]?.say(16_000);
    w.d.recordingChanged();
    expect(w.d.phase()).toBe('listening');
    // Resumed.
    w.recordingNow.on = true;
    w.d.recordingChanged();
    await flush();
    expect(w.pasted).toEqual([]);
    expect(w.notices).toEqual([]);
    expect(w.d.phase()).toBe('idle');
    expect(w.sources[0]?.stops).toBe(1);
    expect(w.logged).toEqual(['dictation-dropped-resumed']);
  });

  test('a text already being made when the recording goes on is still typed', async () => {
    const w = world({ said: 'feito' });
    w.d.down();
    w.sources[0]?.say(16_000);
    w.hold(1500);
    w.d.up();
    w.recordingNow.on = true;
    w.d.recordingChanged();
    await flush();
    await flush();
    expect(w.pasted).toEqual(['feito']);
    expect(w.logged).toEqual([]);
  });
});

describe('the strip that shows the words while they are spoken', () => {
  const partial = (text: string, start = 0) => ({
    type: 'partial',
    sessionId: 'dictation-1',
    channel: 'me',
    start,
    text,
  });
  const done = (text: string, start = 0) => ({
    type: 'phrase',
    sessionId: 'dictation-1',
    phrase: { channel: 'me', start, end: start + 1, text },
  });

  test('it shows from the press, follows what is said with the vocabulary applied, and goes when the text is typed', async () => {
    const w = world({ live: true, said: 'e o fixo entra hoje' });
    w.d.down();
    expect(w.shown).toEqual([{ state: 'listening', done: '', open: '' }]);
    w.sources[0]?.say(16_000);
    expect(w.posted.at(-1)).toMatchObject({ type: 'audio', partials: true });
    w.worker(partial('abri o fixo'));
    w.worker(done('Abri o fixo.'));
    w.worker(partial('e o', 2));
    expect(w.shown.slice(1)).toEqual([
      { state: 'listening', done: '', open: 'abri o fix' },
      { state: 'listening', done: 'Abri o fix.', open: '' },
      { state: 'listening', done: 'Abri o fix.', open: 'e o' },
    ]);
    w.hold(1500);
    w.d.up();
    // Let go: the phrases that are done stay on it while the last one is made; what was not sure is taken off.
    expect(w.shown.at(-1)).toEqual({ state: 'typing', done: 'Abri o fix.', open: '' });
    await flush();
    await flush();
    expect(w.pasted).toHaveLength(1);
    expect(w.shown.at(-1)).toBeUndefined();
    expect(w.phases.at(-1)).toBe('idle');
  });

  test('Escape, a microphone that goes and a recording that starts take it away with nothing typed', async () => {
    for (const end of ['escape', 'ended', 'recording'] as const) {
      const w = world({ live: true, said: 'nada' });
      w.d.down();
      w.sources[0]?.say(16_000);
      w.worker(partial('isto nao'));
      if (end === 'escape') w.pressEscape();
      if (end === 'ended') w.sources[0]?.end();
      if (end === 'recording') w.d.recordingStarted();
      await flush();
      expect(w.shown.at(-1)).toBeUndefined();
      expect(w.pasted).toEqual([]);
      // What the worker still says of it shows nothing again.
      w.worker(partial('tarde demais'));
      expect(w.shown.at(-1)).toBeUndefined();
    }
  });

  test('a tap with nothing said, and a paste that fails, take it away too', async () => {
    const tap = world({ live: true });
    tap.d.down();
    tap.hold(100);
    tap.d.up();
    tap.d.down();
    await flush();
    await flush();
    expect(tap.shown.at(-1)).toBeUndefined();
    const refused = world({ live: true, said: 'texto', paste: 'not-trusted' });
    refused.d.down();
    refused.sources[0]?.say(16_000);
    refused.hold(1500);
    refused.d.up();
    await flush();
    await flush();
    expect(refused.shown.at(-1)).toBeUndefined();
    expect(refused.notices).toEqual(['not-trusted']);
  });

  test('with the setting off nothing is shown and the worker is not asked for partials', async () => {
    const w = world({ said: 'texto' });
    w.d.down();
    w.sources[0]?.say(16_000);
    expect('partials' in (w.posted.at(-1) ?? {})).toBe(false);
    w.worker(partial('texto'));
    w.hold(1500);
    w.d.up();
    await flush();
    await flush();
    expect(w.shown).toEqual([]);
    expect(w.pasted).toEqual(['texto']);
  });

  test('only the end of a long dictation goes to the strip', () => {
    const w = world({ live: true });
    w.d.down();
    w.sources[0]?.say(16_000);
    // Phrases as the worker makes them: none longer than a phrase may be.
    for (let i = 0; i < 5; i++) w.worker(done('palavra '.repeat(20).trim(), i));
    w.worker(done('E o fim.', 5));
    const view = w.shown.at(-1);
    expect(view?.done.length).toBeGreaterThan(300);
    expect(view?.done.length).toBeLessThanOrEqual(STRIP_TAIL);
    expect(view?.done.endsWith('E o fim.')).toBe(true);
  });

  test('the same words are not sent to the strip twice', () => {
    const w = world({ live: true });
    w.d.down();
    w.sources[0]?.say(16_000);
    w.worker(partial('bom dia'));
    w.worker(partial('bom dia'));
    w.worker(partial('bom dia'));
    expect(w.shown).toEqual([
      { state: 'listening', done: '', open: '' },
      { state: 'listening', done: '', open: 'bom dia' },
    ]);
  });

  test('once the key is let go, a partial that was still being made shows nothing more', async () => {
    const w = world({ live: true, said: 'texto' });
    w.d.down();
    w.sources[0]?.say(16_000);
    w.worker(partial('tex'));
    w.hold(1500);
    w.d.up();
    expect(w.shown.at(-1)).toEqual({ state: 'typing', done: '', open: '' });
    w.worker(partial('texto tarde'));
    expect(w.shown.at(-1)).toEqual({ state: 'typing', done: '', open: '' });
    await flush();
    await flush();
    expect(w.pasted).toEqual(['texto']);
  });

  test('a strip that cannot be shown costs nothing: the text is typed and the dictation ends', async () => {
    const w = world({ live: true, said: 'texto', showThrows: true });
    w.d.down();
    w.sources[0]?.say(16_000);
    w.worker(partial('tex'));
    w.hold(1500);
    w.d.up();
    await flush();
    await flush();
    expect(w.pasted).toEqual(['texto']);
    expect(w.phases.at(-1)).toBe('idle');
    const dropped = world({ live: true, showThrows: true });
    dropped.d.down();
    dropped.pressEscape();
    expect(dropped.phases.at(-1)).toBe('idle');
  });

  test('a worker that fails takes the strip away, and the next dictation starts with none of the words', async () => {
    const w = world({ live: true, said: 'segundo' });
    w.d.down();
    w.sources[0]?.say(16_000);
    w.worker(partial('primeiro'));
    w.worker({ type: 'error', sessionId: 'dictation-1', message: 'decode-failed' });
    w.hold(1500);
    w.d.up();
    await flush();
    await flush();
    expect(w.shown.at(-1)).toBeUndefined();
    expect(w.notices).toEqual(['failed']);
    w.d.down();
    expect(w.shown.at(-1)).toEqual({ state: 'listening', done: '', open: '' });
  });

  test('the microphone is asked for before the strip is made: showing never delays listening', () => {
    const w = world({ live: true });
    w.d.down();
    expect(w.shown).toEqual([{ state: 'listening', done: '', open: '' }]);
    expect(w.startedAtShow).toEqual([1]);
  });

  test('a dictation that could not begin leaves no strip behind for the next one', async () => {
    const w = world({ live: true, said: 'texto', sourceThrows: [true] });
    expect(() => w.d.down()).toThrow();
    expect(w.shown).toEqual([]);
    // The words are turned off, and the next dictation works: nothing of the failed one shows.
    w.liveNow.on = false;
    w.d.down();
    w.sources[0]?.say(16_000);
    w.hold(1500);
    w.d.up();
    await flush();
    await flush();
    expect(w.pasted).toEqual(['texto']);
    expect(w.shown).toEqual([]);
  });
});

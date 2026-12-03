import { describe, expect, test } from 'vitest';
import { type CaptureCommand, captureCodeOf } from '../../../src/core/recording/captureProtocol.ts';
import {
  type CapturePort,
  createWindowSource,
  STOP_ANSWER_MS,
} from '../../../src/core/recording/windowSource.ts';
import type { Channel } from '../../../src/shared/types.ts';

// A capture window that does what the test says, and timers the test moves.
class FakeWindow implements CapturePort {
  opened = 0;
  closed = 0;
  sent: CaptureCommand[] = [];
  openThrows = false;
  #listen?: (raw: unknown) => void;
  #gone?: () => void;
  timers = new Map<number, { at: number; action: () => void }>();
  now = 0;
  #n = 0;

  open(listen: (raw: unknown) => void, gone: () => void): void {
    if (this.openThrows) throw new Error('no window');
    this.opened++;
    this.#listen = listen;
    this.#gone = gone;
  }
  send(command: CaptureCommand): void {
    this.sent.push(command);
  }
  close(): void {
    this.closed++;
  }
  get listener() {
    return this.#listen;
  }
  say(raw: unknown): void {
    this.#listen?.(raw);
  }
  die(): void {
    this.#gone?.();
  }
  last<T extends CaptureCommand['type']>(type: T): Extract<CaptureCommand, { type: T }> {
    const found = this.sent.filter((c) => c.type === type).at(-1);
    if (!found) throw new Error(`no ${type} sent`);
    return found as Extract<CaptureCommand, { type: T }>;
  }
  answer(type: 'start' | 'pause' | 'stop' | 'reacquire' | 'sleep', ok = true): void {
    const { id } = this.last(type);
    this.say(ok ? { type: 'answer', id, ok } : { type: 'answer', id, ok, code: 'denied' });
  }
  readonly timerApi = {
    set: (action: () => void, ms: number) => {
      this.timers.set(++this.#n, { at: this.now + ms, action });
      return this.#n;
    },
    clear: (t: unknown) => void this.timers.delete(t as number),
  };
  move(ms: number): void {
    this.now += ms;
    for (const [k, t] of [...this.timers]) {
      if (t.at > this.now) continue;
      this.timers.delete(k);
      t.action();
    }
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const from = { run: 0, offset: 0 };

function setup() {
  const win = new FakeWindow();
  const source = createWindowSource(win, win.timerApi);
  const chunks: { c: Channel; pcm: number[]; at: { run: number; offset: number } }[] = [];
  const ended: Channel[] = [];
  source.on('pcm', (c, pcm, at) => chunks.push({ c, pcm: [...pcm], at }));
  source.on('ended', (c) => ended.push(c));
  return { win, source, chunks, ended };
}

async function started() {
  const s = setup();
  const start = s.source.start(from);
  s.win.say({ type: 'ready' });
  s.win.answer('start');
  await start;
  return s;
}

const pcm = (offset: number, channel: Channel = 'me', run = 0) => ({
  type: 'pcm',
  channel,
  at: { run, offset },
  pcm: new Int16Array([offset + 1, offset + 2]),
});

describe('start', () => {
  test('opens the window and asks it to start once it is ready', async () => {
    const { win, source } = setup();
    let done = false;
    const start = source.start({ run: 1, offset: 320 }).then(() => {
      done = true;
    });
    expect(win.opened).toBe(1);
    expect(win.sent).toEqual([]);
    win.say({ type: 'ready' });
    expect(win.sent).toEqual([{ type: 'start', id: expect.any(Number), at: { run: 1, offset: 320 } }]);
    await tick();
    expect(done).toBe(false);
    win.answer('start');
    await start;
    expect(done).toBe(true);
  });

  test('a refusal rejects with its code', async () => {
    const { win, source } = setup();
    const start = source.start(from);
    win.say({ type: 'ready' });
    win.answer('start', false);
    await expect(start).rejects.toThrow('denied');
  });

  test("a refusal keeps the window's code for the service, and other failures have none", async () => {
    const { win, source } = setup();
    const start = source.start(from);
    win.say({ type: 'ready' });
    win.answer('start', false);
    expect(captureCodeOf(await start.catch((e: unknown) => e))).toBe('denied');
    expect(captureCodeOf(new Error('capture denied'))).toBeUndefined();
    expect(captureCodeOf('denied')).toBeUndefined();
  });

  test('a window that cannot be made rejects', async () => {
    const { win, source } = setup();
    win.openThrows = true;
    await expect(source.start(from)).rejects.toThrow();
  });

  test('a window that goes before it answers rejects', async () => {
    const { win, source } = setup();
    const start = source.start(from);
    win.die();
    await expect(start).rejects.toThrow();
  });
});

describe('chunks', () => {
  test('carry the channel, the place and the samples', async () => {
    const { win, chunks } = await started();
    win.say(pcm(0));
    win.say(pcm(2, 'others', 0));
    expect(chunks).toEqual([
      { c: 'me', pcm: [1, 2], at: { run: 0, offset: 0 } },
      { c: 'others', pcm: [3, 4], at: { run: 0, offset: 2 } },
    ]);
  });

  test('of the wrong shape are dropped', async () => {
    const { win, chunks, ended } = await started();
    win.say({ type: 'pcm', channel: 'me', at: from, pcm: [1, 2] });
    win.say({ type: 'ended', channel: 'all' });
    win.say('hello');
    expect(chunks).toEqual([]);
    expect(ended).toEqual([]);
  });

  test('an ended stream is told', async () => {
    const { win, ended } = await started();
    win.say({ type: 'ended', channel: 'others' });
    expect(ended).toEqual(['others']);
  });

  test('a dead stream the window found is told with what it did; a wrong one is dropped', async () => {
    const { win, source } = await started();
    const heard: string[] = [];
    source.on('health', (c, fault, step) => heard.push(`${c} ${fault} ${step}`));
    win.say({ type: 'health', channel: 'others', fault: 'no-frames', step: 'rebuilt' });
    win.say({ type: 'health', channel: 'others', fault: 'ended', step: 'again' });
    win.say({ type: 'health', channel: 'others', fault: 'zeros', step: 'again' });
    win.say({ type: 'health', channel: 'others', fault: 'ended', step: 'retry' });
    win.say({ type: 'health', channel: 'all', fault: 'ended', step: 'again' });
    expect(heard).toEqual(['others no-frames rebuilt', 'others ended again']);
  });
});

describe('stop', () => {
  test('takes what comes before its answer, then closes the window and nothing follows', async () => {
    const { win, source, chunks } = await started();
    let done = false;
    const stop = source.stop().then(() => {
      done = true;
    });
    win.say(pcm(10));
    await tick();
    expect(done).toBe(false);
    win.answer('stop');
    await stop;
    expect(win.closed).toBe(1);
    win.say(pcm(20));
    win.say({ type: 'ended', channel: 'me' });
    expect(chunks.map((c) => c.at.offset)).toEqual([10]);
  });

  test('a window that does not answer is destroyed after a while, and the stop resolves', async () => {
    const { win, source } = await started();
    let done = false;
    const stop = source.stop().then(() => {
      done = true;
    });
    win.move(STOP_ANSWER_MS - 1);
    await tick();
    expect(done).toBe(false);
    expect(win.closed).toBe(0);
    win.move(1);
    await stop;
    expect(win.closed).toBe(1);
  });

  test('a failed stop destroys the window too', async () => {
    const { win, source } = await started();
    const stop = source.stop();
    win.answer('stop', false);
    await stop;
    expect(win.closed).toBe(1);
  });

  test('cancels a start that has not answered, which rejects', async () => {
    const { win, source } = setup();
    const start = source.start(from);
    win.say({ type: 'ready' });
    const stop = source.stop();
    await expect(start).rejects.toThrow('stopped');
    win.answer('stop');
    await stop;
    // A late answer to the start changes nothing.
    win.say({ type: 'answer', id: 1, ok: true });
    expect(win.closed).toBe(1);
  });

  test('of a window that is still loading closes it at once', async () => {
    const { win, source } = setup();
    const start = source.start(from);
    await source.stop();
    await expect(start).rejects.toThrow();
    expect(win.closed).toBe(1);
    expect(win.sent).toEqual([]);
  });

  test('may be called again, and a start after it rejects', async () => {
    const { win, source } = await started();
    const one = source.stop();
    const two = source.stop();
    win.answer('stop');
    await Promise.all([one, two]);
    await source.stop();
    expect(win.sent.filter((c) => c.type === 'stop')).toHaveLength(1);
    await expect(source.start(from)).rejects.toThrow();
    await expect(source.reacquire('me', from)).rejects.toThrow();
  });

  test('of a window that went resolves at once', async () => {
    const { win, source } = await started();
    win.die();
    await source.stop();
  });
});

describe('pause and resume', () => {
  test('pause resolves once the window gave what it had', async () => {
    const { win, source, chunks } = await started();
    const paused = source.pause();
    expect(paused).toBeInstanceOf(Promise);
    let done = false;
    void (paused as Promise<void>).then(() => {
      done = true;
    });
    win.say(pcm(4));
    await tick();
    expect(done).toBe(false);
    win.answer('pause');
    await paused;
    expect(chunks).toHaveLength(1);
  });

  test('pause before the window is ready is sent when it is, and resume carries the new run', async () => {
    const { win, source } = setup();
    const start = source.start(from);
    const paused = source.pause();
    source.resume({ run: 1, offset: 900 });
    win.say({ type: 'ready' });
    expect(win.sent.map((c) => c.type)).toEqual(['start', 'pause', 'resume']);
    expect(win.last('resume').at).toEqual({ run: 1, offset: 900 });
    win.answer('start');
    win.answer('pause');
    await Promise.all([start, paused]);
  });

  test('a pause resolves when the window goes', async () => {
    const { win, source } = await started();
    const paused = source.pause();
    win.die();
    await paused;
  });
});

describe('reacquire', () => {
  test('asks for the channel with its place, held while paused', async () => {
    const { win, source } = await started();
    const one = source.reacquire('me', { run: 0, offset: 5 });
    expect(win.last('reacquire')).toMatchObject({ channel: 'me', at: { run: 0, offset: 5 }, held: false });
    win.answer('reacquire');
    await one;
    void source.pause();
    const two = source.reacquire('others', { run: 0, offset: 7 });
    expect(win.last('reacquire')).toMatchObject({ channel: 'others', held: true });
    win.answer('reacquire', false);
    await expect(two).rejects.toThrow('denied');
  });

  test('a newer one for the same channel replaces the older, which rejects', async () => {
    const { win, source } = await started();
    const older = source.reacquire('me', from);
    const newer = source.reacquire('me', { run: 0, offset: 50 });
    await expect(older).rejects.toThrow('replaced');
    win.answer('reacquire');
    await newer;
  });

  test('after the window went opens a new one and asks there', async () => {
    const { win, source, ended } = await started();
    win.die();
    expect(ended.sort()).toEqual(['me', 'others']);
    const again = source.reacquire('others', { run: 0, offset: 80 });
    expect(win.opened).toBe(2);
    win.say({ type: 'ready' });
    expect(win.last('reacquire')).toMatchObject({ channel: 'others', at: { run: 0, offset: 80 } });
    win.answer('reacquire');
    await again;
  });

  test('a window that goes rejects what it had not answered, and tells the channels that were up', async () => {
    const { win, source, ended } = await started();
    win.say({ type: 'ended', channel: 'me' });
    const pending = source.reacquire('me', from);
    win.die();
    await expect(pending).rejects.toThrow();
    expect(ended).toEqual(['me', 'others']);
  });

  test('a window that went is not heard any more, also after a new one opened', async () => {
    const { win, source, chunks } = await started();
    const old = win.listener;
    win.die();
    void source.reacquire('me', from);
    old?.(pcm(3));
    expect(chunks).toEqual([]);
    win.say(pcm(4));
    expect(chunks).toHaveLength(1);
  });
});

describe('sleep', () => {
  test('asks the window to close both streams and tells no channel ended', async () => {
    const { win, source, ended, chunks } = await started();
    let done = false;
    const slept = source.sleep().then(() => {
      done = true;
    });
    expect(win.last('sleep')).toEqual({ type: 'sleep', id: expect.any(Number) });
    win.say(pcm(8));
    await tick();
    expect(done).toBe(false);
    win.answer('sleep');
    await slept;
    expect(chunks).toHaveLength(1);
    expect(ended).toEqual([]);
    expect(win.closed).toBe(0);
  });

  test('a window that does not answer is destroyed, still without an ended channel', async () => {
    const { win, source, ended } = await started();
    const slept = source.sleep();
    win.move(STOP_ANSWER_MS);
    await slept;
    expect(win.closed).toBe(1);
    win.die();
    expect(ended).toEqual([]);
  });

  test('a window that goes in a sleep tells no channel ended either', async () => {
    const { win, source, ended } = await started();
    const slept = source.sleep();
    win.answer('sleep');
    await slept;
    win.die();
    expect(ended).toEqual([]);
  });

  test('a reacquire after it opens the stream again, in a new window if the old one was destroyed', async () => {
    const { win, source } = await started();
    const slept = source.sleep();
    win.move(STOP_ANSWER_MS);
    await slept;
    const again = source.reacquire('me', { run: 1, offset: 100 });
    expect(win.opened).toBe(2);
    win.say({ type: 'ready' });
    win.answer('reacquire');
    await again;
  });

  test('without a window, or after a stop, there is nothing to close', async () => {
    const { source, win } = setup();
    await source.sleep();
    expect(win.sent).toEqual([]);
  });
});

describe('lit', () => {
  function litSetup() {
    const win = new FakeWindow();
    const lit: boolean[] = [];
    const source = createWindowSource(win, win.timerApi, (on) => lit.push(on));
    return { win, source, lit };
  }

  test('from the first open stream until the window is destroyed', async () => {
    const { win, source, lit } = litSetup();
    const start = source.start(from);
    win.say({ type: 'ready' });
    expect(lit).toEqual([]);
    win.answer('start');
    await start;
    expect(lit).toEqual([true]);
    const slept = source.sleep();
    win.answer('sleep');
    await slept;
    expect(lit).toEqual([true]);
    const stop = source.stop();
    win.answer('stop');
    await stop;
    expect(lit).toEqual([true, false]);
  });

  test('until a window that crashed is gone, and again with the next one', async () => {
    const { win, source, lit } = litSetup();
    const start = source.start(from);
    win.say({ type: 'ready' });
    win.answer('start');
    await start;
    win.die();
    expect(lit).toEqual([true, false]);
    const again = source.reacquire('me', from);
    win.say({ type: 'ready' });
    win.answer('reacquire');
    await again;
    expect(lit).toEqual([true, false, true]);
  });
});

describe("a video's sound", () => {
  test('the start names the channels, and a window that goes ends only those', async () => {
    const s = setup();
    const start = s.source.start(from, ['others']);
    s.win.say({ type: 'ready' });
    expect(s.win.last('start')).toEqual({ type: 'start', id: 1, at: from, channels: ['others'] });
    s.win.answer('start');
    await start;
    s.win.die();
    await tick();
    expect(s.ended).toEqual(['others']);
  });

  test('a start without channels says none, as before', async () => {
    const s = setup();
    void s.source.start(from);
    s.win.say({ type: 'ready' });
    expect(s.win.last('start')).toEqual({ type: 'start', id: 1, at: from });
  });
});

describe("a video's sound after a crash", () => {
  test("every reacquire tells the session's channels, so that a new window knows them without a start", async () => {
    const s = setup();
    const start = s.source.start(from, ['others']);
    s.win.say({ type: 'ready' });
    s.win.answer('start');
    await start;
    s.win.die();
    await tick();
    void s.source.reacquire('others', from).catch(() => undefined);
    s.win.say({ type: 'ready' });
    expect(s.win.last('reacquire')).toMatchObject({ channel: 'others', channels: ['others'] });
  });

  test('a recording of both tells both', async () => {
    const s = await started();
    void s.source.reacquire('me', from).catch(() => undefined);
    expect(s.win.last('reacquire')).toMatchObject({ channel: 'me', channels: ['me', 'others'] });
  });
});

describe('the chosen microphone', () => {
  test('its name, as it is when each is asked, goes with the start and with a reacquire', async () => {
    const w = new FakeWindow();
    let name = 'Jabra Evolve2 65';
    const source = createWindowSource(w, w.timerApi, undefined, { name: () => name });
    void source.start(from);
    w.say({ type: 'ready' });
    expect(w.last('start')).toMatchObject({ microphone: 'Jabra Evolve2 65' });
    w.answer('start');
    await tick();
    name = 'Studio Display Microphone';
    void source.reacquire('me', from).catch(() => {});
    expect(w.last('reacquire')).toMatchObject({ microphone: 'Studio Display Microphone' });
    name = '';
    void source.reacquire('me', from).catch(() => {});
    expect('microphone' in w.last('reacquire')).toBe(false);
  });

  test('no choice, or a source that is told of none: the commands are as they were', async () => {
    const w = new FakeWindow();
    const source = createWindowSource(w, w.timerApi);
    void source.start(from, ['me']);
    w.say({ type: 'ready' });
    expect(w.last('start')).toEqual({ type: 'start', id: 1, at: from, channels: ['me'] });
    const none = new FakeWindow();
    const other = createWindowSource(none, none.timerApi, undefined, { name: () => '' });
    void other.start(from);
    none.say({ type: 'ready' });
    expect(none.last('start')).toEqual({ type: 'start', id: 1, at: from });
  });

  test('what the window says of the microphone it opened is passed on, until the stop', async () => {
    const w = new FakeWindow();
    const said: boolean[] = [];
    const source = createWindowSource(w, w.timerApi, undefined, {
      name: () => 'Jabra',
      opened: (chosen) => said.push(chosen),
    });
    void source.start(from);
    w.say({ type: 'ready' });
    w.say({ type: 'microphone', chosen: false });
    w.answer('start');
    w.say({ type: 'microphone', chosen: true });
    expect(said).toEqual([false, true]);
    // From the stop on, also before the window answered it: a quick tap of dictation tells nothing.
    const stopped = source.stop();
    w.say({ type: 'microphone', chosen: false });
    expect(said).toEqual([false, true]);
    w.answer('stop');
    await stopped;
    w.say({ type: 'microphone', chosen: false });
    expect(said).toEqual([false, true]);
  });
});

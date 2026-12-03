import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { AudioSource, Position } from '../../../src/core/recording/audioSource.ts';
import { createCallWatch } from '../../../src/core/recording/callWatch.ts';
import type { Offer } from '../../../src/core/recording/prompt.ts';
import type { StartRequest } from '../../../src/core/recording/service.ts';
import { findUnfinishedSessions } from '../../../src/core/recording/sessionDir.ts';
import { matchRules } from '../../../src/core/rules/rules.ts';
import { neverRecordRule } from '../../../src/core/rules/switch.ts';
import { createHeld } from '../../../src/main/services/heldService.ts';
import {
  createAppRecording,
  modelArrivedFor,
  type SttPart,
  trayStatus,
  watchContext,
} from '../../../src/main/services/recordingService.ts';
import type { CalendarEvent, Channel, Rule, RuleDecision } from '../../../src/shared/types.ts';
import { tempRoot } from '../recording/helpers.ts';

const SEC = 16_000;
const ask: RuleDecision = {
  record: 'ask',
  alert: 'card',
  summary: 'ask',
  gongOnCall: false,
  uncheckedRules: [],
};

// A capture that gives a known ramp on both channels at the place the clock says.
class ToneSource implements AudioSource {
  #pcm: (c: Channel, pcm: Int16Array, at: Position) => void = () => {};
  base: Position = { run: 0, offset: 0 };
  baseMono = 0;
  given = 0;
  readonly clock: { mono: number };
  constructor(clock: { mono: number }) {
    this.clock = clock;
  }
  on(ev: 'pcm' | 'ended' | 'health', cb: never): void {
    if (ev === 'pcm') this.#pcm = cb;
  }
  async start(from: Position) {
    this.base = from;
    this.baseMono = this.clock.mono;
    this.given = 0;
  }
  async stop() {}
  pause() {}
  resume(from: Position) {
    this.start(from);
  }
  async reacquire() {}
  // Everything captured up to now.
  deliver(): void {
    const upTo = Math.round((this.clock.mono - this.baseMono) * 16);
    for (let at = this.given; at < upTo; at += SEC / 10) {
      const n = Math.min(SEC / 10, upTo - at);
      for (const c of ['me', 'others'] as const) {
        const pcm = Int16Array.from({ length: n }, (_, i) => ((at + i) % 1000) + (c === 'me' ? 1 : 2000));
        this.#pcm(c, pcm, { run: this.base.run, offset: this.base.offset + at });
      }
    }
    this.given = upTo;
  }
}

function world(
  sttReady = true,
  rules: { decide: (r: StartRequest) => RuleDecision } = { decide: () => ask },
  on: {
    current?: (wall: number) => CalendarEvent[];
    forbidden?: boolean;
    /** How the final write of the meeting file ends; on disk at once when not given. */
    written?: () => Promise<boolean>;
    /** What app data keeps of the meetings recorded today, shared by the launches of a test. */
    memory?: { value?: unknown };
  } = {},
) {
  const root = tempRoot();
  const clock = { mono: 10_000, wall: Date.parse('2026-11-24T18:00:00Z') };
  const timers = new Map<number, { at: number; action: () => void }>();
  let n = 0;
  const sources: ToneSource[] = [];
  const told: string[] = [];
  const notices: { code: string; eventId: string; rule?: string }[] = [];
  const fed: Record<Channel, number> = { me: 0, others: 0 };
  const meeting: string[] = []; // what the meeting files were told
  const stt: SttPart = {
    live: (s) => {
      told.push(`live ${s.sessionId}`);
      return 'started';
    },
    audio: (_, c, samples) => {
      fed[c] = samples;
    },
    finish: (id) => void told.push(`finish ${id}`),
    catchUp: (x) => {
      told.push(`catch up ${x.sessionId}`);
      return 'started';
    },
    forget: (id) => void told.push(`forget ${id}`),
  };
  const port = {
    set: (action: () => void, ms: number) => {
      timers.set(++n, { at: clock.mono + ms, action });
      return n;
    },
    clear: (t: unknown) => void timers.delete(t as number),
  };
  const app = createAppRecording({
    root,
    createSource: () => {
      const s = new ToneSource(clock);
      sources.push(s);
      return s;
    },
    stt,
    sttReady: () => sttReady,
    decide: (r) => rules.decide(r),
    notify: (n) => notices.push(n),
    callForbidden: () => on.forbidden ?? false,
    current: () => on.current?.(clock.wall) ?? [],
    ruleFor: (e) => (e.id === 'e2' ? 'no-board' : undefined),
    ...(on.memory && {
      recordedToday: {
        read: () => on.memory?.value,
        write: (value: unknown) => {
          if (on.memory) on.memory.value = structuredClone(value);
        },
      },
    }),
    started: (s) => void meeting.push(`started ${s.sessionId} ${s.dir === join(root, s.sessionId)}`),
    ended: (id, held) => void meeting.push(`ended ${id}${held ? ' held' : ''}`),
    transcribed: (id, phrases, dir) => {
      meeting.push(`transcribed ${id} ${phrases.length} ${dir}`);
      return on.written?.() ?? Promise.resolve(true);
    },
    indicator: () => {},
    warn: () => {},
    settings: () => ({}),
    newSessionId: () => `20261124-150000-s${++n}`,
    timeZone: 'America/Sao_Paulo',
    clock: { now: () => new Date(clock.wall), monotonic: () => clock.mono },
    timers: port,
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  // Moves both clocks, delivering and firing timers as it goes.
  async function move(ms: number) {
    const end = clock.mono + ms;
    while (clock.mono < end) {
      const step = Math.min(100, end - clock.mono);
      clock.mono += step;
      clock.wall += step;
      sources.at(-1)?.deliver();
      for (const [k, t] of [...timers]) {
        if (t.at > clock.mono) continue;
        timers.delete(k);
        t.action();
      }
      await settle();
    }
  }
  return {
    root,
    app,
    clock,
    timers: port,
    told,
    notices,
    meeting,
    fed,
    move,
    settle,
    sessionDir: () => join(root, readdirSync(root)[0] ?? ''),
  };
}

const samplesOf = (dir: string, c: Channel) => readFileSync(join(dir, `${c}.pcm`)).length / 2;

describe('the app recording service', () => {
  test('writes both channels and finalizes on stop, and the transcription is fed from the files', async () => {
    const w = world();
    const started = await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    expect(started.ok).toBe(true);
    await w.move(3000);
    expect(w.app.service.stop()).toBe(true);
    await w.move(6000);
    const dir = w.sessionDir();
    const me = samplesOf(dir, 'me');
    expect(me).toBeGreaterThanOrEqual(3 * SEC);
    expect(samplesOf(dir, 'others')).toBe(me);
    expect(w.fed).toEqual({ me, others: me });
    const id = started.ok ? started.sessionId : '';
    expect(w.told).toEqual([`live ${id}`, `finish ${id}`]);
    expect(JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))).toMatchObject({
      finished: true,
      transcribed: false,
    });
    w.app.sttEvent({ type: 'done', sessionId: id, phrases: [] });
    await w.move(500);
    expect(JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))).toMatchObject({ transcribed: true });
    expect(w.app.service.openSessions()).toEqual([]);
  });

  test('without a model the session is finished untranscribed at once, for a later catch up', async () => {
    const w = world(false);
    const started = await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    await w.move(1000);
    w.app.service.stop();
    await w.move(6000);
    const id = started.ok ? started.sessionId : '';
    expect(w.told).toEqual([`live ${id}`, `forget ${id}`]);
    expect(JSON.parse(readFileSync(join(w.sessionDir(), 'session.json'), 'utf8'))).toMatchObject({
      finished: true,
      transcribed: false,
    });
    expect(w.app.service.openSessions()).toEqual([]);
  });

  test('a failed transcription leaves the session untranscribed', async () => {
    const w = world();
    const started = await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    await w.move(1000);
    w.app.service.stop();
    await w.move(6000);
    const id = started.ok ? started.sessionId : '';
    w.app.sttEvent({ type: 'failed', sessionId: id, reason: 'worker', detail: 'ERR' });
    await w.move(500);
    expect(JSON.parse(readFileSync(join(w.sessionDir(), 'session.json'), 'utf8')).transcribed).toBe(false);
    expect(w.app.service.openSessions()).toEqual([]);
  });

  test('a recording that is cut off is a session recovery finds', async () => {
    const w = world();
    await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    await w.move(2000);
    // The app is gone here: nothing is stopped or marked.
    const found = findUnfinishedSessions(w.root, 'America/Sao_Paulo');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ finished: false, title: 'Planejamento' });
    expect(existsSync(join(w.sessionDir(), 'me.pcm'))).toBe(true);
  });

  test('a rule or a calendar change that makes the meeting never-record ends the recording and holds it', async () => {
    let record: RuleDecision['record'] = 'ask';
    const w = world(true, { decide: () => ({ ...ask, record }) });
    const started = await w.app.service.start({ title: 'Planejamento', source: 'calendar', eventId: 'e1' });
    await w.move(1000);
    w.app.contextChanged([]);
    expect(w.app.service.status().state).toBe('recording');
    record = 'never';
    w.app.contextChanged([]);
    await w.move(6000);
    expect(w.app.service.status().state).toBe('idle');
    expect(existsSync(join(w.sessionDir(), 'held'))).toBe(true);
    expect(w.app.service.status().held).toEqual([started.ok ? started.sessionId : '']);
  });

  test('a never-record meeting that comes on while another recording runs is told once, and nothing stops', async () => {
    const never = { id: 'e2', title: 'Conselho' } as CalendarEvent;
    const w = world(true, { decide: (r) => ({ ...ask, record: r.eventId === 'e2' ? 'never' : 'ask' }) });
    await w.app.service.start({ title: 'Planejamento', source: 'calendar', eventId: 'e1' });
    await w.move(1000);
    w.app.contextChanged([never]);
    w.app.contextChanged([never]);
    expect(w.notices).toEqual([{ code: 'neverRecordOn', eventId: 'e2' }]);
    expect(w.app.service.status().state).toBe('recording');
    w.app.service.stop();
    await w.move(6000);
    w.app.contextChanged([never]);
    expect(w.notices).toHaveLength(1);
  });

  test('the meeting that is being recorded is not told about itself', async () => {
    const own = { id: 'e1', title: 'Planejamento' } as CalendarEvent;
    const w = world(true, { decide: () => ask });
    await w.app.service.start({ title: 'Planejamento', source: 'calendar', eventId: 'e1' });
    await w.move(500);
    w.app.contextChanged([own]);
    expect(w.notices).toEqual([]);
  });

  test('the app may quit once the audio is written, without waiting for the transcription', async () => {
    const w = world();
    await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    await w.move(1000);
    expect(w.app.quitReady()).toBe(false);
    w.app.service.stop();
    expect(w.app.quitReady()).toBe(false); // still writing and closing
    await w.move(6000);
    expect(w.app.service.openSessions()).toHaveLength(1); // the transcription runs
    expect(w.app.quitReady()).toBe(true);
  });

  test('at launch, finished sessions without a transcript are caught up and marked when done', async () => {
    const w = world();
    const started = await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    await w.move(500);
    w.app.service.stop();
    await w.move(6000);
    const id = started.ok ? started.sessionId : '';
    w.app.sttEvent({ type: 'failed', sessionId: id, reason: 'worker', detail: 'ERR' });
    await w.move(500);
    // The next launch.
    const next = world();
    const found = next.app.catchUp(w.root);
    expect(found).toEqual([id]);
    expect(next.told).toEqual([`catch up ${id}`]);
    next.app.sttEvent({ type: 'done', sessionId: id, phrases: [] });
    await next.move(10); // marked once the meeting file is on disk
    expect(JSON.parse(readFileSync(join(w.sessionDir(), 'session.json'), 'utf8')).transcribed).toBe(true);
    expect(next.app.catchUp(w.root)).toEqual([]);
  });

  test('the meeting files hear of the start, of the transcript with its folder, and of the end', async () => {
    const w = world();
    const started = await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    const id = started.ok ? started.sessionId : '';
    expect(w.meeting).toEqual([`started ${id} true`]);
    await w.move(1000);
    w.app.service.stop();
    await w.move(6000);
    const phrase = { channel: 'me' as const, start: 0, end: 1, text: 'oi' };
    w.app.sttEvent({ type: 'done', sessionId: id, phrases: [phrase] });
    await w.move(500);
    expect(w.meeting).toEqual([`started ${id} true`, `transcribed ${id} 1 ${w.sessionDir()}`, `ended ${id}`]);
  });

  test('a held recording ends held for the meeting files, with no transcript', async () => {
    let record: RuleDecision['record'] = 'ask';
    const w = world(true, { decide: () => ({ ...ask, record }) });
    const started = await w.app.service.start({ title: 'Planejamento', source: 'calendar', eventId: 'e1' });
    const id = started.ok ? started.sessionId : '';
    await w.move(1000);
    record = 'never';
    w.app.contextChanged([]);
    await w.move(6000);
    expect(w.meeting).toEqual([`started ${id} true`, `ended ${id} held`]);
  });

  test('a held recording that the owner keeps is transcribed through the one finish path', async () => {
    let record: RuleDecision['record'] = 'ask';
    const w = world(true, { decide: () => ({ ...ask, record }) });
    const started = await w.app.service.start({ title: 'Planejamento', source: 'calendar', eventId: 'e1' });
    const id = started.ok ? started.sessionId : '';
    await w.move(1000);
    record = 'never';
    w.app.contextChanged([]);
    await w.move(6000);
    expect(w.app.service.status().held).toEqual([id]);
    expect(w.app.catchUp(w.root)).toEqual([]); // never by itself
    const held = createHeld({
      root: w.root,
      service: w.app.service,
      catchUp: () => void w.app.catchUp(w.root),
      emptyTranscript: async () => {},
      notify: () => {},
      changed: () => {},
      log: () => {},
    });
    expect(held.list().map((h) => h.sessionId)).toEqual([id]);
    expect(await held.decide(id, 'keep')).toBe(true);
    expect(w.app.service.status().held).toEqual([]);
    expect(w.told).toContain(`catch up ${id}`);
    w.app.sttEvent({ type: 'done', sessionId: id, phrases: [] });
    await w.move(10);
    expect(w.meeting.at(-1)).toBe(`transcribed ${id} 0 ${join(w.root, id)}`);
    expect(JSON.parse(readFileSync(join(w.root, id, 'session.json'), 'utf8')).transcribed).toBe(true);
  });

  test('a catch-up ends in the same call, with the folder of the earlier session', async () => {
    const w = world(false);
    const started = await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    const id = started.ok ? started.sessionId : '';
    await w.move(500);
    w.app.service.stop();
    await w.move(6000);
    const next = world();
    expect(next.app.catchUp(w.root)).toEqual([id]);
    next.app.sttEvent({ type: 'done', sessionId: id, phrases: [] });
    expect(next.meeting).toEqual([`transcribed ${id} 0 ${w.sessionDir()}`]);
  });

  test('a session counts as transcribed only once its meeting file is on disk', async () => {
    let write = (_: boolean) => {};
    const w = world(true, undefined, { written: () => new Promise<boolean>((r) => (write = r)) });
    const started = await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    const id = started.ok ? started.sessionId : '';
    await w.move(1000);
    w.app.service.stop();
    await w.move(6000);
    w.app.sttEvent({ type: 'done', sessionId: id, phrases: [] });
    await w.move(500);
    const manifest = () => JSON.parse(readFileSync(join(w.sessionDir(), 'session.json'), 'utf8'));
    expect(manifest().transcribed).toBe(false);
    expect(w.app.quitReady()).toBe(false); // the final write is in flight
    write(true);
    await w.move(500);
    expect(manifest().transcribed).toBe(true);
    expect(w.app.quitReady()).toBe(true);
  });

  test('a final write that fails leaves the session for a catch-up', async () => {
    const w = world(true, undefined, { written: async () => false });
    const started = await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    const id = started.ok ? started.sessionId : '';
    await w.move(1000);
    w.app.service.stop();
    await w.move(6000);
    w.app.sttEvent({ type: 'done', sessionId: id, phrases: [] });
    await w.move(500);
    expect(JSON.parse(readFileSync(join(w.sessionDir(), 'session.json'), 'utf8')).transcribed).toBe(false);
    expect(world().app.catchUp(w.root)).toEqual([id]);
  });

  test('quit waits for a final write for at most 10 s; a quit before it ends is caught up at the next launch', async () => {
    const w = world(true, undefined, { written: () => new Promise<boolean>(() => {}) });
    const started = await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    const id = started.ok ? started.sessionId : '';
    await w.move(1000);
    w.app.service.stop();
    await w.move(6000);
    w.app.sttEvent({ type: 'done', sessionId: id, phrases: [] });
    let waited = false;
    void w.app.finalsWritten().then(() => {
      waited = true;
    });
    await w.move(9000);
    expect([waited, w.app.quitReady()]).toEqual([false, false]);
    await w.move(1500);
    expect([waited, w.app.quitReady()]).toEqual([true, true]);
    // The app quits here. The next launch catches it up, and the meeting files get it whole from its journal.
    const next = world();
    expect(next.app.catchUp(w.root)).toEqual([id]);
    next.app.sttEvent({ type: 'done', sessionId: id, phrases: [] });
    await next.move(10);
    expect(next.meeting).toEqual([`transcribed ${id} 0 ${w.sessionDir()}`]);
    expect(JSON.parse(readFileSync(join(w.sessionDir(), 'session.json'), 'utf8')).transcribed).toBe(true);
  });

  test('a catch-up is marked only once its meeting file is on disk', async () => {
    const w = world(false);
    const started = await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    const id = started.ok ? started.sessionId : '';
    await w.move(500);
    w.app.service.stop();
    await w.move(6000);
    const next = world(true, undefined, { written: async () => false });
    expect(next.app.catchUp(w.root)).toEqual([id]);
    next.app.sttEvent({ type: 'done', sessionId: id, phrases: [] });
    await next.move(10);
    expect(JSON.parse(readFileSync(join(w.sessionDir(), 'session.json'), 'utf8')).transcribed).toBe(false);
    expect(next.app.catchUp(w.root)).toEqual([id]); // tried again
  });

  test('a session recorded in this run before the model arrived is caught up when it does', async () => {
    const w = world(false);
    const started = await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    await w.move(500);
    w.app.service.stop();
    await w.move(6000);
    const id = started.ok ? started.sessionId : '';
    expect(w.told.filter((t) => t.startsWith('catch up'))).toEqual([]);
    // recording.ts's modelArrived: load, then the same catch-up as at launch.
    const arrived = modelArrivedFor(w.app, w.root, {
      modelsAt: (dir) => void w.told.push(`models ${dir}`),
      load: (model) => void w.told.push(`load ${model}`),
    });
    arrived('/real/models');
    expect(w.told.at(-3)).toBe('models /real/models');
    expect(w.told.slice(-2)).toEqual(['load parakeet-v3', `catch up ${id}`]);
    w.app.sttEvent({ type: 'done', sessionId: id, phrases: [] });
    await w.move(10); // marked once the meeting file is on disk
    expect(w.meeting.at(-1)).toBe(`transcribed ${id} 0 ${w.sessionDir()}`); // the same end as any catch-up
    expect(JSON.parse(readFileSync(join(w.sessionDir(), 'session.json'), 'utf8')).transcribed).toBe(true);
    arrived('/real/models');
    expect(w.told.at(-1)).toBe('load parakeet-v3');
  });

  test('a recording that stops while the arrived model still loads is caught up once it is ready', async () => {
    const w = world(false);
    // The model arrived: load asked, nothing finished yet to catch up.
    modelArrivedFor(w.app, w.root, { modelsAt: () => {}, load: () => void w.told.push('load') })('/m');
    const started = await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    await w.move(500);
    w.app.service.stop(); // before the transcription says it is ready
    await w.move(6000);
    const id = started.ok ? started.sessionId : '';
    expect(w.told.filter((t) => t.startsWith('catch up'))).toEqual([]);
    w.app.sttEvent({ type: 'model', state: 'ready' });
    expect(w.told.filter((t) => t.startsWith('catch up'))).toEqual([`catch up ${id}`]);
    // Never twice.
    w.app.sttEvent({ type: 'model', state: 'ready' });
    expect(w.told.filter((t) => t.startsWith('catch up'))).toEqual([`catch up ${id}`]);
    w.app.sttEvent({ type: 'model', state: 'failed', detail: 'x' });
    expect(w.told.filter((t) => t.startsWith('catch up'))).toEqual([`catch up ${id}`]);
  });

  test('held and unfinished sessions are not caught up', async () => {
    const w = world();
    await w.app.service.start({ title: 'Planejamento', source: 'adhoc' });
    await w.move(500); // cut off: unfinished, for recovery (task 24)
    expect(world().app.catchUp(w.root)).toEqual([]);
  });
});

describe('what the tray shows', () => {
  test('a capture that is still lit shows as recording, also when the session is over', () => {
    expect(trayStatus({ state: 'idle' }, true)).toEqual({ state: 'recording' });
    expect(trayStatus({ state: 'idle' }, false)).toEqual({ state: 'idle' });
    const paused = { state: 'paused' as const, sessionId: 's1', title: 'Planejamento' };
    expect(trayStatus(paused, true)).toBe(paused);
  });
});

describe('a never-record meeting that is on by the calendar', () => {
  const board = (start: number) =>
    ({ id: 'e2', title: 'Conselho', start: new Date(start).toISOString() }) as unknown as CalendarEvent;
  const neverBoard = {
    decide: (r: StartRequest) => ({ ...ask, record: r.eventId === 'e2' ? 'never' : 'ask' }) as RuleDecision,
  };

  test('that comes on as time passes is told at the tick, once', async () => {
    const at = Date.parse('2026-11-24T18:01:00Z');
    const w = world(true, neverBoard, { current: (wall) => (wall >= at ? [board(at)] : []) });
    await w.app.service.start({ title: 'Planejamento', source: 'calendar', eventId: 'e1' });
    await w.move(1000);
    w.app.tick();
    expect(w.notices).toEqual([]);
    await w.move(60_000);
    w.app.tick();
    w.app.tick();
    expect(w.notices).toEqual([{ code: 'neverRecordOn', eventId: 'e2' }]);
    expect(w.app.service.status().state).toBe('recording');
  });

  test.each([
    ['where the microphone watch did not see the call (Windows)', false],
    ['where it did (macOS)', true],
  ])('refuses an ad hoc start %s, and says which rule', async (_, forbidden) => {
    const at = Date.parse('2026-11-24T17:59:00Z');
    const w = world(true, neverBoard, { current: () => [board(at)], forbidden });
    const result = await w.app.service.start({ title: 'Ad hoc meeting', source: 'adhoc' });
    expect(result).toMatchObject({ ok: false, reason: 'never-record' });
    expect(w.app.service.status().state).toBe('idle');
    expect(w.notices).toEqual([{ code: 'adhocRefused', eventId: 'e2', rule: 'no-board' }]);
  });

  test('Rec on another row while it is on is refused with the notice, as an ad hoc start is', async () => {
    const w = world(true, neverBoard, { current: () => [board(0)] });
    const result = await w.app.service.start({ title: 'Planejamento', source: 'calendar', eventId: 'e1' });
    expect(result).toMatchObject({ ok: false, reason: 'never-record' });
    expect(w.app.service.status().state).toBe('idle');
    expect(w.notices).toEqual([{ code: 'adhocRefused', eventId: 'e2', rule: 'no-board' }]);
  });

  test('Rec on a row records when no never-record meeting is on', async () => {
    const w = world(true, neverBoard, { current: () => [] });
    const result = await w.app.service.start({ title: 'Planejamento', source: 'calendar', eventId: 'e1' });
    expect(result.ok).toBe(true);
  });

  test('an ad hoc start with nothing forbidden on records', async () => {
    const w = world(true, neverBoard, { current: () => [] });
    expect((await w.app.service.start({ title: 'Ad hoc meeting', source: 'adhoc' })).ok).toBe(true);
  });
});

test('the never-record switch of the meeting that records stops it and holds it, as any never-record rule', async () => {
  const meeting = { id: 'e1', title: 'Conselho' } as CalendarEvent;
  const rules: unknown[] = [];
  const w = world(true, { decide: (r) => matchRules(r.event, rules as Rule[]) });
  const started = await w.app.service.start({
    title: 'Conselho',
    source: 'calendar',
    eventId: 'e1',
    event: meeting,
  });
  const id = started.ok ? started.sessionId : '';
  await w.move(1000);
  const rule = neverRecordRule(rules, meeting, 'meeting');
  if (rule) rules.push(rule);
  w.app.contextChanged([]);
  await w.move(6000);
  expect(w.app.service.status().held).toEqual([id]);
  expect(w.meeting.at(-1)).toBe(`ended ${id} held`);
  // And Rec on it is refused from then on.
  expect(
    await w.app.service.start({ title: 'Conselho', source: 'calendar', eventId: 'e1', event: meeting }),
  ).toMatchObject({
    ok: false,
    reason: 'never-record',
  });
});

describe('auto-record rules', () => {
  // A meeting that is on now, and rules of the settings as the matcher reads them.
  const standup = {
    id: 'e1',
    providerId: 'eventkit',
    calendarId: 'c',
    title: 'Daily Standup',
    start: '2026-11-24T18:00:00Z',
    end: '2026-11-24T18:15:00Z',
    isAllDay: false,
    status: 'confirmed',
    myResponse: 'accepted',
    attendees: [],
    attendeesKnown: true,
  } as CalendarEvent;
  const auto: Rule = { id: 'auto', effect: 'auto-record', match: { titlePattern: 'standup' } };
  const never: Rule = { id: 'never', effect: 'never-record', match: { titlePattern: 'daily' } };

  function watched(rules: Rule[], memory?: { value?: unknown }) {
    const decideOf = (event: CalendarEvent | undefined) => matchRules(event, rules);
    const w = world(
      true,
      { decide: (r) => decideOf(r.event) },
      { current: () => [standup], ...(memory && { memory }) },
    );
    const asked: Offer[] = [];
    const started: string[] = [];
    // The microphone watch of the app, with the context recording.ts gives it.
    const watch = createCallWatch({
      timers: w.timers,
      now: () => w.clock.mono,
      context: () => watchContext(w.app.service.status(), decideOf(standup), standup),
      offer: (o) =>
        void w.app.offered(o, {
          ask: (x) => void asked.push(x),
          started: (id) => void started.push(id),
        }),
    });
    w.app.service.on(() => watch.look());
    return { ...w, watch, asked, started };
  }

  test('a call that goes live during the meeting records by itself, once it has been live 5 s', async () => {
    const w = watched([auto]);
    await w.move(10_000);
    expect(w.app.service.status().state).toBe('idle'); // no call, nothing
    w.watch.mic(true);
    await w.move(4000);
    expect(w.app.service.status().state).toBe('idle');
    await w.move(1500);
    const status = w.app.service.status();
    expect(status.state).toBe('recording');
    expect(status.indicator).toBe(true);
    expect(w.started).toEqual([status.sessionId]);
    expect(w.asked).toEqual([]);
    const [dir] = readdirSync(w.root);
    expect(JSON.parse(readFileSync(join(w.root, dir ?? '', 'session.json'), 'utf8'))).toMatchObject({
      source: 'calendar',
      eventId: 'e1',
      title: 'Daily Standup',
    });
  });

  test('never twice for one meeting, and never after the owner stopped it: the call is offered instead', async () => {
    const w = watched([auto]);
    w.watch.mic(true);
    await w.move(6000);
    expect(w.app.service.status().state).toBe('recording');
    expect(w.app.service.stop()).toBe(true); // the owner stops it
    await w.move(10_000);
    w.watch.mic(false);
    await w.move(70_000);
    w.watch.mic(true); // a new call in the same meeting
    await w.move(6000);
    expect(w.app.service.status().state).not.toBe('recording');
    expect(readdirSync(w.root)).toHaveLength(1); // the transcription of the first one is still being finished
    expect(w.started).toHaveLength(1);
    expect(w.asked.map((o) => o.record)).toEqual(['ask']);
  });

  test('a relaunch during the meeting does not record it by itself again: the day is kept in app data', async () => {
    const memory: { value?: unknown } = {};
    const first = watched([auto], memory);
    first.watch.mic(true);
    await first.move(6000);
    expect(first.app.service.status().state).toBe('recording');
    first.app.service.stop();
    await first.move(6000);
    expect(memory.value).toEqual({ day: '2026-11-24', ids: ['e1'] });
    // The app is started again during the meeting, and the call is still live.
    const second = watched([auto], memory);
    second.watch.mic(true);
    await second.move(6000);
    expect(second.app.service.status().state).toBe('idle');
    expect(second.started).toEqual([]);
    expect(second.asked.map((o) => o.record)).toEqual(['ask']);
    // What was kept of another day counts for nothing.
    const later = watched([auto], { value: { day: '2026-11-23', ids: ['e1'] } });
    later.watch.mic(true);
    await later.move(6000);
    expect(later.app.service.status().state).toBe('recording');
    // Nor does what cannot be read.
    const odd = watched([auto], { value: 'not a record' });
    odd.watch.mic(true);
    await odd.move(6000);
    expect(odd.app.service.status().state).toBe('recording');
  });

  test('a meeting the owner recorded and stopped by hand is not recorded by itself', async () => {
    const w = watched([auto]);
    expect(
      (await w.app.service.start({ title: standup.title, source: 'calendar', eventId: 'e1', event: standup }))
        .ok,
    ).toBe(true);
    await w.move(2000);
    w.app.service.stop();
    await w.move(10_000);
    w.watch.mic(true);
    await w.move(6000);
    expect(w.app.service.status().state).not.toBe('recording');
    expect(readdirSync(w.root)).toHaveLength(1);
    expect(w.started).toEqual([]);
  });

  test('never when a never-record rule matches too: never wins, and nothing is offered', async () => {
    const w = watched([auto, never]);
    w.watch.mic(true);
    await w.move(10_000);
    expect(w.app.service.status().state).toBe('idle');
    expect(w.started).toEqual([]);
    expect(w.asked).toEqual([]);
    expect(readdirSync(w.root)).toEqual([]);
  });

  test('an offer without an auto-record rule is only asked', async () => {
    const w = watched([]);
    w.watch.mic(true);
    await w.move(6000);
    expect(w.app.service.status().state).toBe('idle');
    expect(w.asked.map((o) => o.record)).toEqual(['ask']);
  });
});

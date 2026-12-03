import type { AudioSource, Position } from '../../../src/core/recording/audioSource.ts';
import type { HealthFault } from '../../../src/core/recording/captureHealth.ts';
import type { HealthStepDone } from '../../../src/core/recording/captureProtocol.ts';
import { DiskFullError, DiskWriteError } from '../../../src/core/recording/disk.ts';
import type { GapMark } from '../../../src/core/recording/gaps.ts';
import { SinkBusyError } from '../../../src/core/recording/lock.ts';
import {
  createRecordingService,
  type RecordingDeps,
  type RecordingService,
  type ServiceEvent,
  type StartRequest,
  type Warning,
} from '../../../src/core/recording/service.ts';
import type { Sink } from '../../../src/core/recording/sessionAudio.ts';
import { SessionExistsError } from '../../../src/core/recording/sessionDir.ts';
import type { Channel, RuleDecision, SessionMeta } from '../../../src/shared/types.ts';

export const CHANNELS: readonly Channel[] = ['me', 'others'];
export const decision = (record: RuleDecision['record']): RuleDecision => ({
  record,
  alert: 'card',
  summary: 'ask',
  gongOnCall: false,
  uncheckedRules: [],
});

// The sample a source captures at a place of the session clock. Never 0, so silence can be told from audio.
// With a run, the same place in another run has another value.
export const sampleAt = (serial: number, c: Channel, place: number, run = 0): number =>
  1 + ((place * 31 + (c === 'me' ? 7 : 5000) + serial * 613 + run * 1709) % 30_000);

type Answer = { resolve(): void; reject(e: Error): void };
export type Range = { c: Channel; from: number; to: number };

// Keeps the contract of AudioSource, unless told not to.
export class FakeSource implements AudioSource {
  readonly world: World;
  readonly serial: number;
  calls: string[] = [];
  starting?: Answer;
  capturing = false;
  held = false;
  stopped = false;
  stoppedAt = 0;
  ignoresStop = false; // a late answer to start brings the capture up all the same
  positions: Position[] = [];
  up: Record<Channel, boolean> = { me: false, others: false };
  reacquiring: Partial<Record<Channel, Answer & { from: Position; at: number }>> = {};
  #run = 0;
  #runOf: Record<Channel, number> = { me: 0, others: 0 }; // what each stream was opened with
  #base = 0; // place and time the current run began
  #baseAt = 0;
  #next: Record<Channel, number> = { me: 0, others: 0 };
  #pcm: (c: Channel, pcm: Int16Array, at: Position) => void = () => {};
  #ended: (c: Channel) => void = () => {};
  #health: (c: Channel, fault: HealthFault, step: HealthStepDone) => void = () => {};

  constructor(world: World, serial: number) {
    this.world = world;
    this.serial = serial;
  }

  on(ev: 'pcm' | 'ended' | 'health', cb: never): void {
    if (ev === 'pcm') this.#pcm = cb;
    else if (ev === 'health') this.#health = cb;
    else this.#ended = cb;
  }

  /** The window found a stream dead and did step about it; after 'failed' and 'again' the stream ended. */
  health(c: Channel, fault: HealthFault, step: HealthStepDone): void {
    this.#health(c, fault, step);
    if (step !== 'rebuilt') this.lose(c);
  }

  /** What the last start asked for. */
  channels: readonly Channel[] = CHANNELS;

  start(from: Position, channels?: readonly Channel[]): Promise<void> {
    this.calls.push(channels ? `start ${channels.join(' ')}` : 'start');
    this.channels = channels ?? CHANNELS;
    this.#begin(from);
    const answer = new Promise<void>((resolve, reject) => {
      this.starting = { resolve, reject };
    });
    if (this.world.startAnswers === 'ok') this.startOk();
    if (this.world.startAnswers === 'fail') this.startFails();
    return answer;
  }

  startOk(): void {
    const { starting } = this;
    this.starting = undefined;
    if (!starting) return;
    if (!this.stopped || this.ignoresStop) {
      this.capturing = true;
      this.stopped = false;
      this.up = { me: this.channels.includes('me'), others: this.channels.includes('others') };
      const place = this.place();
      this.#next = { me: place, others: place };
      this.world.countCaptures();
    }
    starting.resolve();
  }

  startFails(reason = 'no microphone'): void {
    const { starting } = this;
    this.starting = undefined;
    starting?.reject(new Error(reason));
  }

  stop(): Promise<void> {
    this.calls.push('stop');
    this.#giveRest();
    if (this.world.stopAnswers === 'fail') return Promise.reject(new Error('no answer from the window'));
    if (this.world.stopAnswers === 'never') return new Promise(() => {});
    if (!this.stopped) this.stoppedAt = this.world.mono;
    this.stopped = true;
    this.capturing = false;
    this.up = { me: false, others: false };
    if (!this.ignoresStop) this.startFails('stopped');
    for (const c of CHANNELS) {
      this.reacquiring[c]?.reject(new Error('stopped'));
      delete this.reacquiring[c];
    }
    return Promise.resolve();
  }

  pause(): void | Promise<void> {
    this.calls.push('pause');
    if (this.world.pauseThrows) throw new Error('no window');
    const gives = this.world.tail && !this.held;
    if (gives) this.#giveRest();
    this.held = true;
    if (gives) return Promise.resolve();
  }

  resume(from: Position): void {
    this.calls.push('resume');
    this.held = false;
    this.#begin(from);
    this.#next = { me: from.offset, others: from.offset };
  }

  reacquire(channel: Channel, from: Position): Promise<void> {
    this.calls.push(`reacquire ${channel}`);
    this.positions.push(from);
    this.reacquiring[channel]?.reject(new Error('replaced'));
    this.up[channel] = false;
    const answer = new Promise<void>((resolve, reject) => {
      this.reacquiring[channel] = { resolve, reject, from, at: this.world.mono };
    });
    if (this.world.reacquireAnswers === 'ok') this.reacquireOk(channel);
    if (this.world.reacquireAnswers === 'fail') this.reacquireFails(channel);
    return answer;
  }

  reacquireOk(channel: Channel): void {
    const pending = this.reacquiring[channel];
    if (!pending) return;
    delete this.reacquiring[channel];
    if (this.capturing && pending.from.run >= this.#run) {
      this.up[channel] = true;
      this.#run = this.#runOf[channel] = pending.from.run;
      this.#next[channel] = pending.from.offset + Math.round((this.world.mono - pending.at) * 16);
      // From here the channel's own count is that stream's.
      this.#offsetOf[channel] = this.#next[channel] - this.place();
    } else if (this.capturing) {
      // Asked for before a pause and open only now: it counts with the run that goes on.
      this.up[channel] = true;
      this.#next[channel] = this.place();
      this.#offsetOf[channel] = 0;
    }
    pending.resolve();
  }

  reacquireFails(channel: Channel, error: Error = new Error('no device')): void {
    const pending = this.reacquiring[channel];
    delete this.reacquiring[channel];
    pending?.reject(error);
  }

  lose(channel: Channel): void {
    if (!this.up[channel]) return;
    this.up[channel] = false;
    this.#ended(channel);
  }

  // The place on the session clock that is being captured now.
  place(c?: Channel): number {
    const own = c === undefined ? 0 : this.#offsetOf[c];
    return this.#base + Math.round((this.world.mono - this.#baseAt) * 16) + own;
  }

  // Delivers what was captured since the last time. Returns where it lies.
  deliver(channel: Channel): Range | undefined {
    if (!this.capturing || this.held || !this.up[channel]) return undefined;
    const from = this.#next[channel];
    const to = this.place() + this.#offsetOf[channel];
    if (to <= from) return undefined;
    this.#next[channel] = to;
    this.send(channel, from, to - from);
    return { c: channel, from, to };
  }

  // Nothing was captured since the last delivery, as in sleep.
  skip(): void {
    for (const c of CHANNELS) this.#next[c] = this.place() + this.#offsetOf[c];
  }

  send(channel: Channel, from: number, n: number, run = this.#runOf[channel]): void {
    this.world.newTurn();
    const pcm = Int16Array.from({ length: n }, (_, i) =>
      sampleAt(this.serial, channel, from + i, this.world.salted ? run : 0),
    );
    this.#pcm(channel, pcm, { run, offset: from });
    pcm.fill(-1); // the receiver must have copied it
  }

  raw(channel: Channel, pcm: Int16Array, at: Position): void {
    this.#pcm(channel, pcm, at);
  }

  // What was captured before a stop or a pause and not delivered, if this source keeps it.
  #giveRest(): void {
    if (!this.world.tail) return;
    for (const c of CHANNELS) {
      const range = this.deliver(c);
      if (range) this.world.onTail(this, range);
    }
  }

  run(channel?: Channel): number {
    return channel ? this.#runOf[channel] : this.#run;
  }

  #offsetOf: Record<Channel, number> = { me: 0, others: 0 };

  #begin(from: Position): void {
    this.positions.push(from);
    this.#run = from.run;
    this.#runOf = { me: from.run, others: from.run };
    this.#base = from.offset;
    this.#baseAt = this.world.mono;
    this.#offsetOf = { me: 0, others: 0 };
  }
}

export class FakeSink implements Sink {
  readonly world: World;
  readonly c: Channel;
  parts: Int16Array[] = [];
  open = true;
  errors = 0;
  onAppend: (pcm: Int16Array) => void = () => {};
  #samples = 0;

  constructor(world: World, c: Channel) {
    this.world = world;
    this.c = c;
  }

  append(pcm: Int16Array): void {
    if (!this.open) throw new DiskWriteError('recording', 'ERR_SINK_CLOSED');
    try {
      this.world.disk('append');
      if (this.c === 'others') this.world.disk('append others');
    } catch (e) {
      this.errors++;
      throw e;
    }
    this.world.countAppend();
    this.onAppend(pcm);
    this.parts.push(pcm.slice());
    this.#samples += pcm.length;
  }

  samplesWritten(): number {
    return this.#samples;
  }

  close(): void {
    this.open = false;
    this.world.disk('close');
  }

  all(): Int16Array {
    const out = new Int16Array(this.#samples);
    let at = 0;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
}

export type Session = {
  meta: SessionMeta;
  sinks: Partial<Record<Channel, FakeSink>>;
  marks: object[];
  gaps: GapMark[]; // the lines of gaps.jsonl
  held: boolean;
  gapErrors: number;
};
type DiskAction = 'create' | 'open' | 'append' | 'append others' | 'close' | 'mark' | 'gaps' | 'hold';

// Everything the service touches.
export class World {
  mono = 5000;
  wall = Date.parse('2026-11-24T18:00:00Z');
  decision: RuleDecision = decision('ask');
  decideThrows = false;
  forbidden = false; // the call that is live went live under a never-record rule
  startAnswers: 'ok' | 'fail' | 'wait' = 'ok';
  stopAnswers: 'ok' | 'fail' | 'never' = 'ok';
  reacquireAnswers: 'ok' | 'fail' | 'wait' = 'ok';
  pauseThrows = false;
  indicatorThrows = false;
  sources: FakeSource[] = [];
  sessions: Session[] = [];
  warnings: Warning[] = [];
  events: ServiceEvent[] = [];
  indicator = false;
  indicatorLog: boolean[] = [];
  mostCaptures = 0;
  failing: { on: DiskAction; code: string; times: number }[] = [];
  taken = new Set<string>(); // session ids whose folder exists
  stt: { meta: SessionMeta; answer: Answer }[] = [];
  transcribed: string[] = []; // sessions that were given to the transcription
  settings: ReturnType<RecordingDeps['settings']> = {};
  ids = 0;
  salted = false;
  tail = false;
  onTail: (source: FakeSource, range: Range) => void = () => {};
  onDisk: (on: DiskAction) => void = () => {};
  onSource: (source: FakeSource) => void = () => {};
  onSink: (sink: FakeSink) => void = () => {};
  onMove: (ms: number) => void = () => {};
  service: RecordingService;
  #timers = new Map<number, { at: number; action: () => void }>();
  #timer = 0;

  constructor(over: Partial<RecordingDeps> = {}) {
    this.service = createRecordingService({
      createSource: () => {
        const source = new FakeSource(this, this.sources.length);
        this.sources.push(source);
        this.onSource(source);
        return source;
      },
      openSink: (dir, c) => {
        this.disk('open');
        const sink = new FakeSink(this, c);
        this.onSink(sink);
        this.session(dir).sinks[c] = sink;
        return sink;
      },
      sessions: {
        create: (meta) => {
          if (this.taken.has(meta.sessionId)) throw new SessionExistsError(new Error('EEXIST'));
          this.disk('create');
          this.taken.add(meta.sessionId);
          const dir = `/audio/${meta.sessionId}`;
          this.sessions.push({
            meta: { ...meta, dir },
            sinks: {},
            marks: [],
            gaps: [],
            held: false,
            gapErrors: 0,
          });
          return dir;
        },
        mark: (dir, change) => {
          this.disk('mark');
          this.session(dir).marks.push(change);
        },
        gaps: (dir, marks) => {
          try {
            this.disk('gaps');
          } catch (e) {
            this.session(dir).gapErrors++;
            throw e;
          }
          this.session(dir).gaps.push(...structuredClone(marks));
        },
        hold: (dir) => {
          this.disk('hold');
          this.session(dir).held = true;
        },
      },
      newSessionId: () => `s${++this.ids}`,
      callForbidden: () => this.forbidden,
      decide: () => {
        if (this.decideThrows) throw new Error('bad rules');
        return this.decision;
      },
      finalizeStt: (meta) =>
        new Promise((resolve, reject) => {
          this.transcribed.push(meta.sessionId);
          this.stt.push({ meta, answer: { resolve, reject } });
        }),
      clock: { now: () => new Date(this.wall), monotonic: () => this.mono },
      timers: {
        set: (action, ms) => {
          this.#timers.set(++this.#timer, { at: this.mono + ms, action });
          return this.#timer;
        },
        clear: (t) => {
          this.#timers.delete(t as number);
        },
      },
      indicator: (on) => {
        if (on && this.indicatorThrows) throw new Error('no tray');
        this.indicator = on;
        this.indicatorLog.push(on);
      },
      warn: (w) => {
        this.warnings.push(w);
      },
      settings: () => this.settings,
      timeZone: 'America/Sao_Paulo',
      ...over,
    });
    this.service.on((e) => this.events.push(e));
  }

  disk(on: DiskAction): void {
    this.onDisk(on);
    const f = this.failing.find((x) => x.on === on && x.times > 0);
    if (!f) return;
    f.times--;
    if (f.code === 'ERR_SINK_BUSY') throw new SinkBusyError();
    if (f.code === 'UNTYPED') throw new Error('not a disk error');
    throw ['ENOSPC', 'EDQUOT'].includes(f.code)
      ? new DiskFullError(on, f.code, undefined)
      : new DiskWriteError(on, f.code);
  }

  fail(on: DiskAction, code: string, times = 1): void {
    this.failing.push({ on, code, times });
  }

  session(dir: string): Session {
    const found = this.sessions.find((s) => s.meta.dir === dir);
    if (!found) throw new Error('no such session');
    return found;
  }

  get source(): FakeSource {
    return this.sources.at(-1) as FakeSource;
  }

  get last(): Session {
    return this.sessions.at(-1) as Session;
  }

  // Captures that run now, held or not.
  captures(): number {
    return this.sources.filter((s) => s.capturing).length;
  }

  // Appends without the event loop in between.
  mostInTurn = 0;
  #inTurn = 0;
  newTurn(): void {
    this.#inTurn = 0;
  }
  countAppend(): void {
    this.mostInTurn = Math.max(this.mostInTurn, ++this.#inTurn);
  }

  countCaptures(): void {
    this.mostCaptures = Math.max(this.mostCaptures, this.captures());
  }

  // The event loop turns until nothing of this moment is left and what has to be on disk is there.
  async quiet(): Promise<void> {
    await settled();
    while (this.service.status().writing.length > 0 && (await this.turn()) > 0);
  }

  async stop(): Promise<boolean> {
    const done = this.service.stop();
    await this.quiet();
    return done;
  }

  // When the next timer is due.
  next(): number {
    return Math.min(...[...this.#timers.values()].map((t) => t.at));
  }

  // Runs the timers that are due now, once each, without any time passing.
  async turn(): Promise<number> {
    const due = [...this.#timers].filter(([, t]) => t.at <= this.mono);
    for (const [id, t] of due) {
      if (!this.#timers.delete(id)) continue; // cleared by one before it
      this.newTurn();
      t.action();
    }
    await settled();
    return due.length;
  }

  openSinks(): number {
    return this.sessions.flatMap((s) => Object.values(s.sinks)).filter((s) => s.open).length;
  }

  timers(): number {
    return this.#timers.size;
  }

  // Runs what is due, in order, while the time passes. Both clocks move.
  async pass(ms: number): Promise<void> {
    const end = this.mono + ms;
    await settled();
    for (;;) {
      const due = [...this.#timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.#timers.delete(due[0]);
      this.#move(Math.max(this.mono, due[1].at));
      this.newTurn();
      due[1].action();
      await settled();
    }
    this.#move(end);
  }

  // Time passes and no timer runs, as in sleep or while the process is stopped.
  jump(ms: number): void {
    this.#move(this.mono + ms);
  }

  // Both channels deliver what they captured, every stepMs.
  async record(ms: number, stepMs = 100): Promise<void> {
    for (let t = 0; t < ms; t += stepMs) {
      await this.pass(stepMs);
      for (const c of CHANNELS) this.source.deliver(c);
    }
    await this.quiet();
  }

  #move(to: number): void {
    this.onMove(to - this.mono);
    this.wall += to - this.mono;
    this.mono = to;
  }
}

export async function settled(): Promise<void> {
  for (let i = 0; i < 8; i++) await undefined;
}

export const REQUEST: StartRequest = { title: 'Planning', source: 'calendar', eventId: 'e1' };

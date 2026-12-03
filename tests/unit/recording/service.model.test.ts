import { expect, test, vi } from 'vitest';
import type { Channel } from '../../../src/shared/types.ts';
import { FULL_SIZE, seedCount } from '../seeds.ts';
import {
  CHANNELS,
  decision,
  type FakeSource,
  REQUEST,
  type Session,
  sampleAt,
  settled,
  World,
} from './fakes.ts';

// Random sequences against what must always hold. ANOTACAI_SEEDS is how many, ANOTACAI_SEED the first one.
// 700 by default keeps it under 10 s in the full parallel suite (1,500 took 12.9 s there); full size unchanged.
const RUNS = seedCount(4000, 700);
const FIRST_SEED = Number(process.env.ANOTACAI_SEED ?? 1);
const EVENTS = 40;
const FOUND = [136, 178, 7945, 8426, 12_622, 30_600, 40_449]; // seeds that found a fault once, run every time

vi.setConfig({ testTimeout: 1_800_000 });

const TUNING = { block: 1600, append: 4000, late: 8000, longest: 480_000, mark: 1600, maxGapMs: 3000 };
type Range = { from: number; to: number; run: number };

function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const seen = new Map<string, number>(); // what the sequences reached
const note = (what: string) => seen.set(what, (seen.get(what) ?? 0) + 1);

class Run {
  readonly w = new World({ tuning: TUNING });
  readonly log: string[] = [];
  readonly accepted = new Map<Session, Record<Channel, Range[]>>();
  readonly elapsed = new Map<Session, number>(); // milliseconds each session should have
  readonly real = new Map<Session, number>(); // milliseconds from its start to its end
  readonly ends = new Map<Session, number>(); // samples both files must have in the end
  readonly forbidden = new Set<Session>(); // sessions that ended under a never-record rule
  readonly maybe = new Set<Session>(); // the rule came when they were over and not yet transcribed
  readonly owner = new Map<FakeSource, Session>();
  readonly #random: () => number;
  broken = ''; // seen inside the service, which would take a throw for a disk error
  paused = false; // pause said yes and resume has not
  asleep = false;
  slept = 0;
  readonly sleepPlace: Record<Channel, number> = { me: 0, others: 0 }; // when the last sleep began
  #taking: Session | undefined; // recorded when this event began
  late: {
    source: FakeSource;
    s: Session;
    c: Channel;
    from: number;
    to: number;
    run: number;
    before: boolean;
  }[] = [];
  suspended = false; // a sleep was announced, and neither a wake nor a click

  constructor(seed: number) {
    this.#random = random(seed);
    const { w } = this;
    w.salted = true;
    w.tail = seed % 2 === 0;
    w.onTail = (source, range) => {
      const s = this.owner.get(source);
      if (s && this.#taking === s && !this.asleep) this.#accept(s, range, source.run());
    };
    w.service.on((e) => {
      // Also the wake the service notices by itself.
      const woke = e.type === 'gap' && e.mark.reason === 'sleep' && e.mark.end !== undefined;
      if (woke && e.sessionId === this.current?.meta.sessionId) this.asleep = false;
    });
    w.onSource = (source) => this.owner.set(source, this.w.sessions.at(-1) as Session);
    w.onMove = (ms) => this.#pass(ms);
    w.onSink = (sink) => {
      sink.onAppend = (pcm) => {
        // Only what was captured before the pause and is still on its way; contents() sees the rest.
        if (!this.paused || pcm.every((x) => x === 0)) return;
        const of = w.sessions.find((s) => s.sinks[sink.c] === sink)?.meta.sessionId ?? '';
        if (!w.service.status().writing.includes(of)) this.broken = 'audio was written while paused';
        note('written in a pause');
      };
    };
  }

  #fail(why: string): never {
    throw new Error(`${why}\n${this.log.join('\n')}`);
  }

  #one<T>(...of: T[]): T {
    return of[Math.floor(this.#random() * of.length)] as T;
  }

  #below(n: number): number {
    return Math.floor(this.#random() * n);
  }

  get state() {
    return this.w.service.status().state;
  }

  // The session that records now.
  get current(): Session | undefined {
    const { state, sessionId } = this.w.service.status();
    if (state !== 'recording' && state !== 'paused') return undefined;
    return this.w.sessions.find((s) => s.meta.sessionId === sessionId);
  }

  #pass(ms: number): void {
    const s = this.current;
    if (!s || ms <= 0) return;
    this.real.set(s, (this.real.get(s) ?? 0) + ms);
    const counts = this.asleep ? Math.max(0, Math.min(ms, TUNING.maxGapMs - this.slept)) : ms;
    if (this.asleep) this.slept += ms;
    if (this.state === 'recording' || (this.asleep && !this.paused))
      this.elapsed.set(s, (this.elapsed.get(s) ?? 0) + counts);
  }

  #source(): FakeSource | undefined {
    const s = this.current;
    const source = this.w.sources.at(-1);
    if (!s || !source || source.stopped) return undefined;
    return this.owner.get(source) === s ? source : undefined;
  }

  #deliver(c: Channel): void {
    const source = this.#source();
    const s = this.current;
    if (!source || !s) return;
    if (this.asleep) {
      if (source.deliver(c)) note('dropped in a sleep');
      return;
    }
    const takes = this.state === 'recording';
    const range = source.deliver(c);
    if (range && takes) this.#accept(s, range, source.run());
  }

  #accept(s: Session, { c, from, to }: { c: Channel; from: number; to: number }, run: number): void {
    note('chunk');
    const ranges = this.accepted.get(s) ?? { me: [], others: [] };
    this.accepted.set(s, ranges);
    ranges[c].push({ from, to, run });
  }

  async #capture(ms: number): Promise<void> {
    await this.w.pass(ms);
    for (const c of CHANNELS) this.#deliver(c);
  }

  async event(): Promise<void> {
    const { w } = this;
    const { service } = w;
    w.newTurn();
    this.#taking = this.state === 'recording' && !this.asleep ? this.current : undefined;
    const closed = this.suspended;
    const opened = this.#opens();
    const hears = this.#hears();
    const idle = this.state === 'idle' || this.state === 'stopping';
    const pick = idle && this.#random() < 0.4 ? 30 : this.#below(100);
    const say = (text: string) => {
      this.log.push(`${this.log.length}. ${Math.round(w.mono)} ms, ${this.state}: ${text}`);
      note(text.split(',')[0] as string);
    };
    if (pick < 30) {
      const ms = 1 + this.#below(150);
      say(`capture, ${ms}`);
      await this.#capture(ms);
      // One channel may be behind, by less than the limit.
      if (this.#random() < 0.4) {
        await w.pass(1 + this.#below(200));
        this.#deliver(this.#one<Channel>('me', 'others'));
        await w.pass(1 + this.#below(100));
        for (const c of CHANNELS) this.#deliver(c);
      }
    } else if (pick < 38) {
      const auto = this.#random() < 0.3;
      const now = this.#one('ask', 'ask', 'ask', 'auto', 'auto', 'never') as 'ask';
      if (now !== w.decision.record) {
        this.#rule(now);
      }
      w.startAnswers = this.#one('ok', 'ok', 'ok', 'wait', 'fail');
      say(`${auto ? 'autoStart' : 'start'}, ${now}, capture will ${w.startAnswers}`);
      w.forbidden = this.#random() < 0.1;
      const before = w.sessions.length;
      if (!auto && this.suspended) note('click in a sleep');
      if (!auto) this.suspended = this.asleep = false;
      void (auto ? service.autoStart(REQUEST) : service.start(REQUEST));
      if (w.forbidden && w.sessions.length > before) this.#fail('a forbidden call is recorded');
      if (w.forbidden) note('forbidden call');
      w.forbidden = false;
      if (!auto && this.state === 'paused') this.paused = true; // a wake that the rules did not let go on
      const source = w.sources.at(-1);
      if (source?.starting && this.#random() < 0.5) source.ignoresStop = true;
    } else if (pick < 42) {
      say('stop');
      w.stopAnswers = this.#one('ok', 'ok', 'ok', 'fail', 'never');
      const s = this.current;
      service.stop();
      if (s) this.#whole(s, 'stop');
    } else if (pick < 49) {
      say('pause');
      const s = this.current;
      if (service.pause()) {
        this.paused = true;
        this.late = []; // a pause ends what a source still has
        if (s) this.#whole(s, 'pause');
      }
    } else if (pick < 57) {
      say('resume');
      if (this.suspended) note('click in a sleep');
      this.suspended = this.asleep = false;
      const result = service.resume();
      if (result.ok) this.paused = false;
      else if (this.state === 'paused') this.paused = true;
      else if (result.reason === 'never-record') note('resume refused');
    } else if (pick < 62) {
      say('lost channel');
      this.late = []; // its chunks would have come before
      w.reacquireAnswers = this.#one('ok', 'fail', 'wait');
      const c = this.#one<Channel>('me', 'others');
      for (const both of this.#random() < 0.3 ? CHANNELS : [c]) w.sources.at(-1)?.lose(both);
    } else if (pick < 66) {
      const c = this.#one<Channel>('me', 'others');
      const ok = this.#random() < 0.6;
      say(`answer, reacquire ${c} ${ok}`);
      if (ok) w.sources.at(-1)?.reacquireOk(c);
      else w.sources.at(-1)?.reacquireFails(c);
    } else if (pick < 70) {
      const ok = this.#random() < 0.7;
      say(`answer, start ${ok}`);
      const source = this.#one(...w.sources);
      // A source that breaks its word does so within the 5 s the service allows for it.
      const tooLate = source?.stopped && w.mono - source.stoppedAt >= 5000;
      if (source?.starting && source.stopped && !tooLate && ok) note('capture came up after stop');
      if (ok && !tooLate) source?.startOk();
      else source?.startFails();
    } else if (pick < 74) {
      const ms = this.#below(9000);
      say(`sleep, ${ms}`);
      this.#keep(this.#random() < 0.5, true);
      w.sources.at(-1)?.skip();
      if (!this.asleep) for (const c of CHANNELS) this.sleepPlace[c] = w.sources.at(-1)?.place(c) ?? 0;
      service.suspend();
      if (!this.asleep) this.slept = 0;
      this.asleep = this.current !== undefined;
      this.suspended = true;
      w.jump(ms);
      w.sources.at(-1)?.skip();
      // The machine runs now and then in its sleep, and sources may give what they hear.
      this.#keep(this.#random() < 0.5, false);
      for (let i = this.#below(4); i > 0; i--) {
        note('dark wake');
        await w.pass(1000);
        for (const c of CHANNELS) this.#deliver(c);
      }
    } else if (pick < 79) {
      say('wake');
      this.asleep = this.suspended = false;
      w.forbidden = this.#random() < 0.1;
      w.reacquireAnswers = this.#one('ok', 'ok', 'fail', 'wait');
      w.decideThrows = this.#random() < 0.15;
      service.wake();
      w.decideThrows = w.forbidden = false;
      if (this.state === 'paused') this.paused = true;
    } else if (pick < 83) {
      const on = this.#one(
        'append',
        'append others',
        'open',
        'close',
        'create',
        'mark',
        'gaps',
        'hold',
      ) as 'append';
      const code = this.#one('ENOSPC', 'EDQUOT', 'EIO', 'EPERM', 'ERR_SINK_BUSY');
      const times = this.#one(1, 1, 3, 99);
      say(`disk error, ${on} ${code} ${times}`);
      w.fail(on, code, times);
    } else if (pick < 86) {
      say('disk works');
      w.failing = [];
    } else if (pick < 90) {
      const ok = this.#random() < 0.7;
      say(`transcription, ${ok}`);
      const stt = w.stt.splice(this.#below(w.stt.length), 1)[0];
      if (ok) stt?.answer.resolve();
      else stt?.answer.reject(new Error('model'));
    } else if (pick < 92) {
      const ms = this.#one(-1, 1) * this.#below(400 * 86_400_000);
      say(`clock jump, ${ms}`);
      w.wall += ms;
    } else if (pick < 95) {
      const ms = this.#below(12_000);
      say(`time, ${ms}`);
      if (this.suspended) note('dark wake');
      for (const c of CHANNELS) this.#deliver(c);
      await w.pass(ms);
      w.sources.at(-1)?.skip();
    } else if (pick < 97) {
      const ms = this.#below(TUNING.maxGapMs);
      const captures = this.#random() < 0.5; // the app is blocked and the sources are not
      say(captures ? `blocked, ${ms}` : `stall, ${ms}`);
      for (const c of CHANNELS) this.#deliver(c);
      w.jump(ms);
      if (!captures) w.sources.at(-1)?.skip();
      else {
        w.newTurn();
        if (this.#random() < 0.5) await w.turn();
        for (const c of this.#random() < 0.5 ? CHANNELS : [...CHANNELS].reverse()) this.#deliver(c);
      }
    } else if (pick < 99) {
      say('rules');
      this.#rule(this.#one('ask', 'never', 'auto') as 'ask');
    } else {
      // A capture that does not keep to the pause, or delivers something old.
      say('stray chunk');
      const source = this.#one(...w.sources);
      if (source && (this.state !== 'recording' || source !== this.#source()))
        source.send('me', source.place(), 800);
      else source?.send('me', source.place(), 800, source.run() - 1);
    }
    this.#give(closed); // before the answer of a reacquire, as of an ended stream
    await settled();
    // One whose stop fails cannot be kept from coming up; the indicator says so.
    const heard = w.stopAnswers === 'ok' && this.#hears() > hears;
    if (closed && this.suspended && (this.#opens() > opened || heard))
      this.#fail('the microphone opened in a sleep');
    this.#check();
  }

  // Something is captured and delivered only after the next wake: just before the sleep, or in it.
  #keep(keep: boolean, before: boolean): void {
    const source = this.#source();
    const s = this.current;
    if (before) this.late = [];
    if (!keep || !source || !s || this.paused) return;
    if (before && (this.state !== 'recording' || this.asleep)) return;
    if (!before && !this.asleep) return;
    if (before) this.w.jump(100);
    for (const c of CHANNELS) {
      const to = source.place(c);
      const from = before ? to - 1600 : Math.max(to - 1600, this.sleepPlace[c]);
      if (source.up[c] && !source.held && to > from)
        this.late.push({ source, s, c, from, to, run: source.run(c), before });
    }
  }

  #give(closed: boolean): void {
    if (!closed || this.suspended) return;
    const given = this.late;
    this.late = [];
    for (const { source, s, c, from, to, run, before } of given) {
      if (s !== this.current || this.state !== 'recording' || source.stopped) continue;
      source.send(c, from, to - from, run);
      note(before ? 'late from before a sleep' : 'late from a sleep');
      if (before) this.#accept(s, { c, from, to }, run);
    }
  }

  // How many streams are up and not held, of the sources that keep their word.
  #hears(): number {
    return this.w.sources
      .filter((s) => !s.ignoresStop)
      .reduce((n, s) => n + CHANNELS.filter((c) => s.up[c] && !s.held).length, 0);
  }

  // How often a microphone was asked for.
  #opens(): number {
    const opens = (c: string) => c !== 'stop' && c !== 'pause';
    return this.w.sources.reduce((n, s) => n + s.calls.filter(opens).length, 0);
  }

  #rule(record: 'ask' | 'auto' | 'never'): void {
    const s = this.current;
    this.w.decision = decision(record);
    this.w.service.rulesChanged();
    if (record === 'never' && s) {
      this.forbidden.add(s);
      this.#whole(s, 'stop');
      note('held');
    }
    this.w.newTurn();
  }

  #noteMaybe(): void {
    const { w } = this;
    if (w.decision.record !== 'never') return;
    for (const s of w.sessions)
      if (w.service.openSessions().includes(s.meta.sessionId) && !w.transcribed.includes(s.meta.sessionId))
        this.maybe.add(s);
  }

  // After an accepted pause and a stop both files are as long as the clock says.
  #whole(s: Session, after: string): void {
    const { me, others } = s.sinks;
    if (!me || !others || this.#errors(s) > 0) return;
    const should = (this.elapsed.get(s) ?? 0) * 16;
    if (after === 'stop') this.ends.set(s, should);
    if (this.w.service.status().writing.includes(s.meta.sessionId)) {
      note(`written later after ${after}`);
      return;
    }
    for (const sink of [me, others])
      if (Math.abs(sink.samplesWritten() - should) > 1600)
        this.#fail(`after ${after} ${sink.c} has ${sink.samplesWritten()} samples instead of ${should}`);
    note(`clock checked at ${after}`);
  }

  #errors(s: Session): number {
    return (s.sinks.me?.errors ?? 0) + (s.sinks.others?.errors ?? 0);
  }

  #check(): void {
    const { w, state } = this;
    const status = w.service.status();
    const live = state === 'recording' || state === 'paused';
    if (!live) this.paused = this.asleep = false;

    if (this.broken) this.#fail(this.broken);
    if (w.mostCaptures > 1) this.#fail('two captures');
    if (live && w.decision.record === 'never') this.#fail('recording under a never-record decision');

    const running = w.sources.filter((s) => s.calls.includes('start') && !s.stopped);
    if ((live || running.length > 0) && !w.indicator) this.#fail('the indicator is off');
    if (!live && running.length === 0 && w.sources.every((s) => !s.starting) && w.indicator)
      this.#fail('the indicator is on');
    if (w.indicator !== status.indicator) this.#fail('the status lies about the indicator');

    const open = w.openSinks();
    const writing = status.writing.filter((id) => !live || id !== status.sessionId).length;
    if (open !== (live ? 2 : 0) + 2 * writing) this.#fail(`${open} open files`);
    const turn = w.mostInTurn;
    // With a disk error what was tried is tried once more.
    if (turn > (w.sessions.some((s) => this.#errors(s) > 0) ? 2 : 1))
      this.#fail(`${turn} appends in one turn`);
    for (const s of w.sessions) {
      const [a = 0, b = 0] = CHANNELS.map((c) => s.sinks[c]?.samplesWritten());
      const apart = this.#errors(s) > 0 || status.writing.includes(s.meta.sessionId);
      if (Math.abs(a - b) > (apart ? TUNING.append : 0)) this.#fail(`files of ${a} and ${b} samples`);
    }
    if (this.paused && state !== 'paused') this.#fail('a pause ended on its own');
    this.#noteMaybe();
    for (const s of this.forbidden)
      if (w.transcribed.includes(s.meta.sessionId)) this.#fail(`${s.meta.sessionId} is held and transcribed`);
  }

  // Whether the gaps explain the difference between real time and the files, and each silence in a file.
  gaps(): void {
    for (const s of this.w.sessions) {
      const end = this.ends.get(s);
      if (end === undefined || s.gapErrors > 0 || this.#errors(s) > 0) continue;
      const marks = [...new Map(s.gaps.map((g) => [g.gap, g])).values()];
      if (marks.some((g) => g.end === undefined)) this.#fail(`${s.meta.sessionId} has a gap without an end`);
      const real = (this.real.get(s) ?? 0) - end / 16;
      let told = 0;
      for (const g of marks) if (g.channel === 'both') told += (g.realMs ?? 0) - (g.written ?? 0) / 16;
      if (Math.abs(real - told) > 2 + marks.length)
        this.#fail(`${s.meta.sessionId} left out ${real} ms and says ${told}: ${JSON.stringify(marks)}`);
      if (told > 0) note('time left out');
      for (const c of CHANNELS) {
        const pcm = s.sinks[c]?.all() ?? new Int16Array();
        const known = new Uint8Array(pcm.length);
        for (const g of marks)
          if (g.channel === c || g.channel === 'both') known.fill(1, g.offset, g.offset + (g.written ?? 0));
        let run = 0;
        for (const [i, x] of pcm.entries()) {
          run = x === 0 && known[i] === 0 ? run + 1 : 0;
          if (run > 3200) this.#fail(`${s.meta.sessionId} ${c} is silent before ${i} and no gap says so`);
        }
        if (marks.some((g) => g.channel === c)) note('silence explained');
      }
    }
  }

  // Whether each file holds what was accepted at its place, and silence elsewhere.
  contents(): void {
    for (const s of this.w.sessions)
      for (const c of CHANNELS) {
        const sink = s.sinks[c];
        if (!sink) continue;
        const pcm = sink.all();
        const source = this.w.sources.find((x) => this.owner.get(x) === s);
        const whole = this.#errors(s) <= 1 && !sink.open;
        let at = 0;
        for (const { from, to, run } of this.accepted.get(s)?.[c] ?? []) {
          if (whole && to > pcm.length)
            this.#fail(`${s.meta.sessionId} ${c} lost ${to - pcm.length} samples`);
          for (; at < Math.min(from, pcm.length); at++)
            if (pcm[at] !== 0)
              this.#fail(`${s.meta.sessionId} ${c} holds audio at ${at} that was not accepted`);
          for (; at < Math.min(to, pcm.length); at++)
            if (pcm[at] !== sampleAt(source?.serial ?? -1, c, at, run))
              this.#fail(`${s.meta.sessionId} ${c} holds ${pcm[at]} at ${at}, run ${run}`);
          if (whole) note('range checked');
        }
        for (; at < pcm.length; at++)
          if (pcm[at] !== 0)
            this.#fail(`${s.meta.sessionId} ${c} holds audio at ${at} that was not accepted`);
      }
  }

  // Everything answers and time passes: nothing may be left over.
  async end(): Promise<void> {
    const { w } = this;
    this.#taking = this.state === 'recording' && !this.asleep ? this.current : undefined;
    this.#noteMaybe();
    w.failing = [];
    w.stopAnswers = 'ok';
    for (const s of w.sources) s.startFails();
    w.newTurn();
    w.service.stop();
    this.paused = false;
    await w.pass(30_000);
    while (w.stt.length > 0) {
      w.stt.shift()?.answer.resolve();
      await w.pass(10_000);
    }
    this.#check();
    if (w.captures() > 0) this.#fail('a capture is left');
    if (w.indicator) this.#fail('the indicator is left on');
    if (w.timers() > 0) this.#fail(`${w.timers()} timers are left`);
    if (w.service.openSessions().length > 0) this.#fail('a session is left open');
    for (const [s, end] of this.ends)
      for (const c of CHANNELS) {
        const n = s.sinks[c]?.samplesWritten() ?? 0;
        if (this.#errors(s) === 0 && Math.abs(n - end) > 1600)
          this.#fail(`${s.meta.sessionId} ${c} has ${n} samples in the end instead of ${end}`);
      }
    for (const s of w.sessions)
      if (s.held ? !this.forbidden.has(s) && !this.maybe.has(s) : this.forbidden.has(s))
        this.#fail(`${s.meta.sessionId} is held: ${s.held}`);
    this.contents();
    this.gaps();
  }
}

test(`${RUNS} random sequences of ${EVENTS} events from seed ${FIRST_SEED}`, async () => {
  const seeds = Array.from({ length: RUNS }, (_, i) => FIRST_SEED + i);
  for (const seed of [...FOUND, ...seeds]) {
    const run = new Run(seed);
    try {
      for (let i = 0; i < EVENTS; i++) await run.event();
      await run.end();
    } catch (e) {
      throw new Error(`seed ${seed}: ${(e as Error).message}`, { cause: e });
    }
  }
  if (FULL_SIZE) process.stderr.write(`${JSON.stringify([...seen].sort())}\n`);
  // The sequences must have been able to break what is checked.
  for (const [what, share] of [
    ['chunk', 5],
    ['range checked', 2],
    ['clock checked at pause', 0.2],
    ['clock checked at stop', 0.02],
    ['dropped in a sleep', 0.5],
    ['forbidden call', 0.3],
    ['blocked', 0.2],
    ['click in a sleep', 0.2],
    ['dark wake', 0.2],
    ['late from a sleep', 0.05],
    ['late from before a sleep', 0.05],
    ['disk error', 1],
    ['sleep', 1],
    ['held', 0.2],
    ['written later after stop', 0.5],
    ['written later after pause', 0.01],
    ['written in a pause', 0.005],
    ['time left out', 0.3],
    ['silence explained', 0.3],
  ] as const)
    expect([what, (seen.get(what) ?? 0) >= share * RUNS]).toEqual([what, true]);
});

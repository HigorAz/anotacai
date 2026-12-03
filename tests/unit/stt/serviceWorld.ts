import { join } from 'node:path';
import { Engine } from '../../../src/core/stt/engine.ts';
import { JOURNAL, Journal, type JournalDisk } from '../../../src/core/stt/journal.ts';
import type { PiecePrint, WorkerEvent, WorkerRequest } from '../../../src/core/stt/protocol.ts';
import { Segmenter } from '../../../src/core/stt/segmenter.ts';
import { type ServiceEvent, type SttPortHandlers, SttService } from '../../../src/core/stt/service.ts';
import type { Channel, Phrase } from '../../../src/shared/types.ts';
import { FakeDetector, type FakeModel, fakeModel, heard, settled } from './speech.ts';

/** The journals of all sessions, in memory. Failures and torn writes can be asked for. */
export class MemoryDisk implements JournalDisk {
  readonly files = new Map<string, Buffer>();
  readonly #paths = new Map<number, string>();
  #fd = 10;
  /** Called before each write; may throw. */
  onWrite: (path: string) => void = () => {};
  read(path: string): string {
    const file = this.files.get(path);
    if (!file) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return file.toString('utf8');
  }
  open(path: string): number {
    this.#paths.set(++this.#fd, path);
    if (!this.files.has(path)) this.files.set(path, Buffer.alloc(0));
    return this.#fd;
  }
  size(fd: number): number {
    return this.#of(fd).length;
  }
  lastByte(fd: number): number {
    return this.#of(fd).at(-1) ?? 0;
  }
  write(fd: number, bytes: Uint8Array, offset: number, length: number, position: number): number {
    this.onWrite(this.#paths.get(fd) ?? '');
    const before = this.#of(fd).subarray(0, position);
    this.files.set(
      this.#paths.get(fd) ?? '',
      Buffer.concat([before, bytes.subarray(offset, offset + length)]),
    );
    return length;
  }
  flush(): void {}
  truncate(fd: number, size: number): void {
    this.files.set(this.#paths.get(fd) ?? '', this.#of(fd).subarray(0, size));
  }
  close(fd: number): void {
    this.#paths.delete(fd);
  }
  #of(fd: number): Buffer {
    return this.files.get(this.#paths.get(fd) ?? '') ?? Buffer.alloc(0);
  }
}

/** A process: the real engine, with a fake model, behind two queues. */
export class FakeProcess {
  readonly engine: Engine;
  readonly got: WorkerRequest[] = [];
  readonly model: FakeModel;
  alive = true;
  silent = false; // hangs: takes everything, answers nothing
  readonly #world: World;
  readonly #handlers: SttPortHandlers;
  #lastIn = 0;
  #lastOut = 0;
  constructor(world: World, handlers: SttPortHandlers) {
    this.#world = world;
    this.#handlers = handlers;
    this.model = fakeModel(world.recognize);
    this.engine = new Engine({
      load: async () => {
        if (world.loadFails) throw new Error('no model');
        return this.model;
      },
      readWav: async function* () {},
      diarize: async () => [{ start: 0, end: 1, speaker: 'S1' }],
      emit: (e) => this.emit(e),
      ...(world.print && { print: async (samples: Float32Array) => world.print?.(samples) }),
    });
  }
  post(message: WorkerRequest): void {
    if (!this.alive) return;
    this.got.push(message);
    this.#lastIn = Math.max(this.#lastIn, this.#world.now + this.#world.delay());
    this.#world.at(this.#lastIn, () => {
      if (!this.alive) return;
      if (this.#world.beforeRequest(this, message)) this.engine.handle(message);
    });
  }
  emit(event: WorkerEvent | Record<string, unknown>): void {
    if (!this.alive || this.silent) return;
    this.#lastOut = Math.max(this.#lastOut, this.#world.now + this.#world.delay()) + this.#world.gap();
    this.#world.at(this.#lastOut, () => {
      if (this.alive && this.#world.beforeEvent(this, event as WorkerEvent)) this.#handlers.message(event);
    });
  }
  die(): void {
    if (!this.alive) return;
    this.alive = false;
    this.#world.at(this.#world.now + this.#world.delay(), () => this.#handlers.exit());
  }
  kill(): void {
    this.alive = false;
    this.#world.kills++;
  }
}

type Timer = { at: number; run: () => void; n: number };

/** Everything the service touches, on a clock that only moves when the test says so. */
export class World {
  now = 0;
  kills = 0;
  loadFails = false;
  readonly disk = new MemoryDisk();
  readonly processes: FakeProcess[] = [];
  readonly events: ServiceEvent[] = [];
  readonly sound = new Map<string, Record<Channel, Int16Array>>();
  readonly cutsOf = new Map<string, number[]>();
  readonly held = new Set<string>();
  readonly reads: { dir: string; channel: Channel; from: number; count: number }[] = [];
  recognize: (samples: Float32Array) => string | Promise<string> = heard;
  /** The voice print the process makes of a piece of a phrase; a process without it makes none. */
  print: ((samples: Float32Array) => number[] | undefined) | undefined;
  /** Whether the app takes voice prints, and what it was given: the phrase and the prints of its pieces. */
  takesPrints = false;
  readonly printsTaken: { sessionId: string; phrase: Phrase; prints: PiecePrint[] }[] = [];
  onPrints: () => void = () => {};
  printsWanted: (sessionId: string) => boolean = () => true;
  spawnFails = false;
  readFails: string | undefined;
  readDelay = () => 0;
  delay: () => number = () => 1;
  gap: () => number = () => 0; // between two things a process says, as a slow model would
  beforeRequest: (p: FakeProcess, m: WorkerRequest) => boolean = () => true;
  beforeEvent: (p: FakeProcess, e: WorkerEvent) => boolean = () => true;
  onEvent: (e: ServiceEvent) => void = () => {};
  service: SttService;
  #timers: Timer[] = [];
  #n = 0;

  /** How long the process stays without work: IDLE_MS when not given. */
  readonly idleMs: number | undefined;

  constructor(idleMs?: number) {
    this.idleMs = idleMs;
    this.service = this.start();
  }

  /** The app starts (again): another service on the same disk. */
  start(): SttService {
    this.service = new SttService({
      spawn: (handlers) => {
        if (this.spawnFails) throw Object.assign(new Error('x'), { code: 'EAGAIN' });
        const p = new FakeProcess(this, handlers);
        this.processes.push(p);
        return p;
      },
      audio: {
        length: async (dir, c) => {
          await this.#io();
          return this.sound.get(dir)?.[c].length ?? 0;
        },
        read: async (dir, channel, from, count) => {
          this.reads.push({ dir, channel, from, count });
          await this.#io();
          if (this.readFails) throw Object.assign(new Error('x'), { code: this.readFails });
          return (this.sound.get(dir)?.[channel] ?? new Int16Array()).slice(from, from + count);
        },
      },
      journal: (dir) => new Journal(dir, this.disk),
      cuts: (dir) => this.cutsOf.get(dir) ?? [],
      isHeld: (dir) => this.held.has(dir),
      emit: (e) => {
        this.events.push(e);
        this.onEvent(e);
      },
      after: (ms, then) => this.at(this.now + ms, then),
      ...(this.takesPrints && {
        voices: {
          wanted: (session: { sessionId: string }) => this.printsWanted(session.sessionId),
          heard: (session: { sessionId: string }, phrase: Phrase, prints: PiecePrint[]) => {
            this.printsTaken.push({ sessionId: session.sessionId, phrase, prints });
            this.onPrints();
          },
        },
      }),
      ...(this.idleMs !== undefined && { idleMs: this.idleMs }),
    });
    return this.service;
  }

  #io(): Promise<void> {
    const ms = this.readDelay();
    return ms === 0 ? Promise.resolve() : new Promise((done) => this.at(this.now + ms, done));
  }

  at(when: number, run: () => void): () => void {
    const timer = { at: Math.max(when, this.now), run, n: this.#n++ };
    this.#timers.push(timer);
    return () => {
      this.#timers = this.#timers.filter((t) => t !== timer);
    };
  }

  get waiting(): number {
    return this.#timers.length;
  }

  /** Runs everything due until then, in order. */
  async until(ms: number): Promise<void> {
    await settled(30);
    for (;;) {
      const next = this.#timers.reduce<Timer | undefined>(
        (a, b) => (a && (a.at < b.at || (a.at === b.at && a.n < b.n)) ? a : b),
        undefined,
      );
      if (!next || next.at > ms) break;
      this.#timers = this.#timers.filter((t) => t !== next);
      this.now = next.at;
      next.run();
      await settled(30);
    }
    this.now = Math.max(this.now, ms);
  }
  run = (ms: number): Promise<void> => this.until(this.now + ms);

  add(id: string, me: Int16Array, others: Int16Array = new Int16Array()): { sessionId: string; dir: string } {
    const dir = `/sessions/${id}`;
    this.sound.set(dir, { me, others });
    return { sessionId: id, dir };
  }
  journal(id: string): Journal {
    return new Journal(`/sessions/${id}`, this.disk);
  }
  text(id: string): string {
    // The path as the journal makes it: with `\` on Windows.
    return this.disk.files.get(join(`/sessions/${id}`, JOURNAL))?.toString('utf8') ?? '';
  }
  ofType<T extends ServiceEvent['type']>(type: T): Extract<ServiceEvent, { type: T }>[] {
    return this.events.filter((e): e is Extract<ServiceEvent, { type: T }> => e.type === type);
  }
  get last(): FakeProcess {
    const p = this.processes.at(-1);
    if (!p) throw new Error('no process');
    return p;
  }
}

/** What comes out when nothing goes wrong: start and end in samples, and the text. */
export function expected(pcm: Int16Array, cuts: readonly number[] = []): [number, number, string][] {
  const segmenter = new Segmenter(new FakeDetector(), 0);
  const places = [...cuts.filter((c) => c < pcm.length), pcm.length];
  const found = [];
  let at = 0;
  for (const place of places) {
    found.push(...segmenter.push(pcm.slice(at, place)), ...segmenter.close());
    at = place;
  }
  return found.map((s) => [s.start, s.end, heard(Float32Array.from(s.pcm, (v) => v / 32768))]);
}

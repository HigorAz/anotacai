import { z } from 'zod';
import type { Cipher } from '../secrets.ts';

// Voice memory (off by default): a voice print for each speaker the owner named, kept in app data, so that a
// later meeting can suggest the name of a voice that sounds like it. A print is biometric data of another person:
// with the switch off nothing is written, delete-all is never refused, and a print goes nowhere but its file.
// The file is encrypted with the cipher of the secrets (core/secrets.ts), and as there, without encryption
// nothing is written: there is no plain text fallback. Logs hold codes only. The caller gives the file
// (VoiceStore), the cipher and the switch.

/** A voice of one meeting: its label (S1, S2, ...) and its print from the embedding model. */
export type Voice = { speaker: string; print: number[] };
export type StoredVoice = { name: string; print: number[]; heard: number };
export type VoiceStore = {
  /** The file, or undefined when there is none. May throw. */
  read(): Uint8Array | undefined;
  /** Replaces the file in one step. May throw. */
  write(data: Uint8Array): void;
  /** Removes it and anything left of it. May throw. */
  remove(): void;
};
export type VoiceMemory = {
  /** The owner named a voice. Nothing happens while the switch is off. Never rejects. */
  remember(name: string, print: number[]): Promise<void>;
  /**
   * A name for each label whose voice is close to a remembered one; each name once, to the closest label.
   * `least` is how alike they must be: MATCH for a suggestion the owner confirms, RECOGNISE for a name that is
   * written without asking.
   */
  suggest(voices: Voice[], least?: number): Record<string, string>;
  deleteAll(): void;
  /** Voices it remembers; 0 while it is off. */
  count(): number;
  /** Prints in the file whatever the switch says, so that the owner can see them and delete them. Reads nothing. */
  kept(): number;
  /** The Speakers page is open: the file is read now if it was not, or could not be. */
  look(): void;
  /** There is a file that cannot be read now. It is kept, and read again when it is needed. */
  unreadable(): boolean;
  /** The last voice could not be stored: there is no encryption now, or it failed. */
  cannotStore(): boolean;
  /** Waits for the file to be read and for what was asked so far to be written. */
  settled(): Promise<void>;
};

/**
 * How long after a read that failed a suggestion may start the next one: RETRY_MS, twice that after the next
 * failure, and so on up to RETRY_MAX_MS. A naming or the page being opened tries at once.
 */
export const RETRY_MS = 30_000;
export const RETRY_MAX_MS = 10 * 60_000;
/**
 * The least time between two reads the page asks for. The page asks when it opens; one that asked in a loop
 * would have the file read, and the system's keychain called, as fast as it could.
 */
export const LOOK_MS = 1000;

/** The cosine a voice must reach to be suggested. CAM++ prints of one speaker are mostly above 0.6. */
export const MATCH = 0.6;
/**
 * The cosine a voice must reach for its name to be written without the owner confirming it (the owner, 2026-11-30:
 * a voice voice memory knows shows its name while it records, and keeps it). Higher than for a suggestion, since
 * nobody looks at it first. Measured on 2026-11-30: a voice heard for 6 s or more was 0.83 to
 * 0.97 alike to the print kept of the same person from another meeting, and at most 0.53 to anyone else's.
 */
export const RECOGNISE = 0.7;
const MAX_VOICES = 500;
const MAX_DIM = 1024;
/** How many namings a print is the mean of, at most: later ones still move it. */
const MAX_HEARD = 20;

const printSchema = z.array(z.number().finite()).min(1).max(MAX_DIM);
const fileSchema = z.strictObject({
  version: z.literal(1),
  voices: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(200),
        print: printSchema,
        heard: z.int().min(1).max(MAX_HEARD),
      }),
    )
    .max(MAX_VOICES),
});

/** The voices of a file, or undefined when it is not one. */
export function parseVoices(text: string): StoredVoice[] | undefined {
  try {
    const found = fileSchema.safeParse(JSON.parse(text));
    return found.success ? found.data.voices : undefined;
  } catch {
    return undefined;
  }
}

/** Of unit length, or undefined when it has no length or is not a print. */
function unit(print: number[]): number[] | undefined {
  if (!printSchema.safeParse(print).success) return undefined;
  const length = Math.hypot(...print);
  return length > 0 && Number.isFinite(length) ? print.map((v) => v / length) : undefined;
}

const cosine = (a: number[], b: number[]): number => a.reduce((sum, v, i) => sum + v * (b[i] ?? 0), 0);

/**
 * The file as it was written before it was encrypted: clear JSON. Read once, and written again encrypted as soon as
 * there is encryption. What the cipher writes never starts with a brace.
 */
function oldClearFile(data: Uint8Array): StoredVoice[] | undefined {
  const text = Buffer.from(data).toString('utf8');
  return text.trimStart().startsWith('{') ? parseVoices(text) : undefined;
}

/**
 * `idle`: not read yet. The file is read when it is first needed (a naming, a suggestion or a count while the
 * switch is on, or the Speakers page being open), so that someone who never uses voice memory and never opens that
 * page is never asked for the keychain. `ready`: the voices of the file, or none when there is no file. `kept`: there is a file that cannot be
 * read or decrypted now (the keychain may be locked, or it is damaged). It is never written over or deleted for
 * that: until it can be read, nothing is suggested or learned, and only delete-all removes it. A naming and the page
 * being opened read it again at once; a suggestion does too, after a wait that grows (RETRY_MS).
 */
type State = { state: 'idle' | 'loading' | 'kept' } | { state: 'ready'; voices: StoredVoice[] };

export function createVoiceMemory(deps: {
  store: VoiceStore;
  cipher: Cipher;
  on(): boolean;
  /** Codes only. */
  log?(code: string): void;
  /** What count and kept say may have changed: the file was read. */
  changed?(): void;
  /** Milliseconds of a clock that never goes back. */
  clock?(): number;
}): VoiceMemory {
  const log = (code: string) => deps.log?.(code);
  const clock = deps.clock ?? (() => performance.now());
  let now: State = { state: 'idle' };
  let lastTry = Number.NEGATIVE_INFINITY;
  /** How long a suggestion waits after the last read before it starts another. */
  let delay = 0;
  let storeFailed = false;
  /** Grows with each delete-all: what was read or asked before one is never written after it. */
  let generation = 0;
  let queue: Promise<void> = Promise.resolve();
  const inTurn = (work: () => Promise<void>): Promise<void> => {
    queue = queue.then(work).catch(() => log('voices: failed'));
    return queue;
  };
  const available = async (): Promise<boolean> => {
    try {
      return await deps.cipher.available();
    } catch {
      return false;
    }
  };

  /**
   * Encrypts and replaces the file, unless a delete-all came meanwhile. True when it was written. Without encryption,
   * or when encrypting or writing fails, nothing is written and cannotStore says so until a write succeeds.
   */
  async function put(voices: StoredVoice[], asked: number): Promise<boolean> {
    if (!(await available())) {
      log('voices: not written (no encryption)');
      storeFailed = true;
      return false;
    }
    try {
      const data = await deps.cipher.encrypt(JSON.stringify({ version: 1, voices }));
      if (asked !== generation) return false;
      deps.store.write(data);
    } catch (e) {
      storeFailed = true;
      throw e;
    }
    storeFailed = false;
    return true;
  }

  async function load(): Promise<void> {
    const asked = generation;
    lastTry = clock();
    const read = async (): Promise<State> => {
      let data: Uint8Array | undefined;
      try {
        data = deps.store.read();
      } catch {
        log('voices: not read (file)');
        return { state: 'kept' };
      }
      if (data === undefined) return { state: 'ready', voices: [] };
      const clear = oldClearFile(data);
      if (clear) {
        // Moved to encryption once. Without encryption, or when encrypting fails (a keychain prompt that was
        // refused), it stays as it was and is still used; the next write or start tries again.
        try {
          if (await put(clear, asked)) log('voices: encrypted');
        } catch {
          log('voices: not encrypted (failed)');
        }
        return { state: 'ready', voices: clear };
      }
      if (!(await available())) {
        log('voices: not read (no encryption)');
        return { state: 'kept' };
      }
      let voices: StoredVoice[] | undefined;
      let stale = false;
      try {
        const found = await deps.cipher.decrypt(Buffer.from(data));
        voices = parseVoices(found.text);
        stale = found.stale;
      } catch {
        log('voices: not read (not decrypted)');
        return { state: 'kept' };
      }
      if (!voices) {
        log('voices: not read (damaged)');
        return { state: 'kept' };
      }
      // Renewed under the current key when it can be; what was read is used either way.
      if (stale) await put(voices, asked).catch(() => log('voices: not renewed (failed)'));
      return { state: 'ready', voices };
    };
    const found = await read();
    if (asked !== generation) return;
    now = found;
    // A read that failed again waits twice as long before a suggestion starts the next one.
    delay = found.state === 'kept' ? (delay === 0 ? RETRY_MS : Math.min(RETRY_MAX_MS, delay * 2)) : 0;
    deps.changed?.();
  }

  /** Starts a read when the file is needed and none is going on. `now`: a kept file is tried without a wait. */
  let reading = false;
  const need = (at: 'now' | 'when-due'): void => {
    // One read at a time: what asks while one waits for its turn or runs gets its answer from that one.
    if (reading) return;
    const since = clock() - lastTry;
    const retry = now.state === 'kept' && since >= (at === 'now' ? LOOK_MS : delay);
    if (now.state !== 'idle' && !retry) return;
    if (now.state === 'idle') now = { state: 'loading' };
    lastTry = clock();
    reading = true;
    void inTurn(load).finally(() => {
      reading = false;
    });
  };
  const stored = (): StoredVoice[] => (now.state === 'ready' ? now.voices : []);

  return {
    remember(name, print) {
      const clean = name.trim();
      const given = unit(print);
      if (!deps.on() || clean === '' || clean.length > 200 || !given) return Promise.resolve();
      const asked = generation;
      return inTurn(async () => {
        if (now.state !== 'ready') await load(); // not read yet, or it may be readable now
        if (now.state !== 'ready' || asked !== generation) return;
        const voices = structuredClone(now.voices).filter(
          (v) => v.print.length === given.length || v.name !== clean,
        );
        const known = voices.find((v) => v.name === clean);
        if (known) {
          const mean = known.print.map((v, i) => v * known.heard + (given[i] ?? 0));
          known.print = unit(mean) ?? given;
          known.heard = Math.min(MAX_HEARD, known.heard + 1);
        } else {
          voices.push({ name: clean, print: given, heard: 1 });
          if (voices.length > MAX_VOICES) voices.shift();
        }
        try {
          if (await put(voices, asked)) now = { state: 'ready', voices };
        } catch {
          log('voices: not written (failed)');
        }
        deps.changed?.(); // the page says when it could not be stored
      });
    },
    suggest(voices, least = MATCH) {
      if (!deps.on()) return {};
      need('when-due');
      const known = stored();
      const pairs: { speaker: string; name: string; score: number }[] = [];
      for (const voice of voices) {
        const print = unit(voice.print);
        if (!print) continue;
        for (const k of known) {
          if (k.print.length !== print.length) continue;
          const score = cosine(print, k.print);
          if (score >= least) pairs.push({ speaker: voice.speaker, name: k.name, score });
        }
      }
      const out = new Map<string, string>();
      const named = new Set<string>();
      for (const { speaker, name } of pairs.sort((a, b) => b.score - a.score)) {
        if (out.has(speaker) || named.has(name)) continue;
        out.set(speaker, name);
        named.add(name);
      }
      return Object.fromEntries(out);
    },
    deleteAll() {
      generation++;
      deps.store.remove();
      now = { state: 'ready', voices: [] };
    },
    count() {
      if (!deps.on()) return 0;
      need('when-due');
      return stored().length;
    },
    kept: () => stored().length,
    look: () => need('now'),
    unreadable: () => now.state === 'kept',
    cannotStore: () => storeFailed,
    settled: async () => {
      let last: Promise<void> | undefined;
      while (last !== queue) {
        last = queue;
        await last;
      }
    },
  };
}

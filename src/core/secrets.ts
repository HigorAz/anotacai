import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** The encryption of the system. `stale` asks for the value to be written again under the current key. */
export type Cipher = {
  available(): Promise<boolean>;
  encrypt(text: string): Promise<Uint8Array>;
  decrypt(data: Buffer): Promise<{ text: string; stale: boolean }>;
};

export type SecretDisk = {
  platform: string;
  writeFile(
    path: string,
    data: Uint8Array,
    options: { mode: number; flag: string; flush: boolean },
  ): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>; // also when there is no such file
  sleep(ms: number): Promise<void>;
};

export type SecretOptions = { dir: string; cipher: Cipher; disk?: Partial<SecretDisk> };

/**
 * `unavailable`: the value is there but cannot be decrypted now. That may pass, so it is never a reason to
 * delete it. `unreadable`: the file itself cannot be read now.
 */
export type SecretRead =
  | { state: 'found'; text: string }
  | { state: 'absent' | 'unavailable' | 'unreadable' };

/**
 * `unavailable`: there is no encryption, so nothing was written. There is no plain text fallback.
 * `dropped`: it came too late, or was no longer wanted.
 */
export type SecretWrite = 'saved' | 'unavailable' | 'failed' | 'dropped';

/** What is asked and told in the turn in which the file changes. Nothing else touches it in between. */
export type Turn = {
  ready?(): boolean; // false: leave the file as it is. It also decides about a removal asked for later.
  done?(undo: () => Promise<boolean>): void | Promise<void>; // it is written or gone
};

const REAL_DISK: SecretDisk = {
  platform: process.platform,
  writeFile,
  rename,
  remove: (path) => rm(path, { force: true }),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** On Linux without a keyring Chromium encrypts with a fixed password, which is as good as none. */
export function encryptionUsable(platform: string, available: boolean, backend: string | undefined): boolean {
  if (platform !== 'linux') return available;
  return available && backend !== undefined && backend !== 'basic_text' && backend !== 'unknown';
}

const NAME = /^[a-z][a-z0-9-]{0,63}$/;

// On Windows a virus scanner or the search index holds a file open for a moment.
const BUSY = ['EBUSY', 'EPERM', 'EACCES'];
const WAITS = [20, 40, 80, 160, 200];

function checkName(name: string): void {
  if (!NAME.test(name)) throw new RangeError('not a name of a secret');
}

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? '';

/**
 * Encrypted files in one folder. No method rejects, except for a name that is not one. What changes a file
 * takes its turn; the encryption of the system, which may wait for the owner, is done outside of it. A write
 * that comes back after a newer one, or after a newer removal unless it has a `ready`, is dropped.
 */
export class SecretStore {
  readonly #dir: string;
  readonly #cipher: Cipher;
  readonly #disk: SecretDisk;
  readonly #changes = new Map<string, number>(); // how often a file changed
  readonly #written = new Map<string, number>(); // the last request that wrote it
  readonly #gone = new Map<string, number>(); // the last one that removed it
  #asked = 0;
  #last: Promise<unknown> = Promise.resolve();

  constructor({ dir, cipher, disk }: SecretOptions) {
    this.#dir = dir;
    this.#cipher = cipher;
    this.#disk = { ...REAL_DISK, ...disk };
  }

  /** `seen` is called in the turn in which the file is read, before it is decrypted. */
  async read(name: string, seen?: (there: boolean) => void): Promise<SecretRead> {
    checkName(name);
    let changes = 0;
    const data = await this.#inTurn(async () => {
      changes = this.#count(name);
      let found: Buffer | 'absent' | 'unreadable';
      try {
        found = await readFile(this.#path(name));
      } catch (e) {
        found = codeOf(e) === 'ENOENT' ? 'absent' : 'unreadable';
      }
      seen?.(found !== 'absent');
      return found;
    });
    if (typeof data === 'string') return { state: data };
    if (!(await this.#available())) return { state: 'unavailable' };
    try {
      const { text, stale } = await this.#cipher.decrypt(data);
      // Not waited for. It renews what was read and nothing newer.
      if (stale) this.#put(name, text, () => this.#count(name) === changes).catch(() => {});
      return { state: 'found', text };
    } catch {
      return { state: 'unavailable' }; // whatever the reason: keeping a file costs nothing
    }
  }

  async write(name: string, text: string, turn?: Turn): Promise<SecretWrite> {
    checkName(name);
    const asked = ++this.#asked;
    const wanted = () => {
      if (asked < (this.#written.get(name) ?? 0)) return false;
      return turn?.ready ? turn.ready() : asked > (this.#gone.get(name) ?? 0);
    };
    return this.#put(name, text, wanted, async () => {
      this.#written.set(name, asked);
      await turn?.done?.(() => this.#removed(this.#path(name)));
    });
  }

  /** True when the value is gone, with what a write that was cut off left of it. */
  async remove(name: string, turn?: Turn): Promise<boolean> {
    checkName(name);
    const asked = ++this.#asked;
    return this.#inTurn(async () => {
      if (turn?.ready?.() === false) return false;
      const left = await this.#removeLeft(name);
      const gone = (await this.#removed(this.#path(name))) && left;
      this.#gone.set(name, asked);
      this.#changes.set(name, this.#count(name) + 1);
      if (gone) await turn?.done?.(async () => true);
      return gone;
    });
  }

  #inTurn<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#last.then(work);
    this.#last = result.catch(() => {});
    return result;
  }

  #count(name: string): number {
    return this.#changes.get(name) ?? 0;
  }

  #path(name: string): string {
    return join(this.#dir, `${name}.bin`);
  }

  async #available(): Promise<boolean> {
    try {
      return await this.#cipher.available();
    } catch {
      return false;
    }
  }

  async #put(
    name: string,
    text: string,
    wanted: () => boolean,
    done?: () => Promise<void>,
  ): Promise<SecretWrite> {
    if (!(await this.#available())) return 'unavailable';
    let data: Uint8Array;
    try {
      data = await this.#cipher.encrypt(text);
    } catch {
      return 'failed';
    }
    return this.#inTurn(async () => {
      if (!wanted()) return 'dropped';
      const temp = join(this.#dir, `.${name}-${randomUUID()}.tmp`);
      try {
        await mkdir(this.#dir, { recursive: true });
        await chmod(this.#dir, 0o700); // also when the folder was there before
        await this.#removeLeft(name);
        await this.#disk.writeFile(temp, data, { mode: 0o600, flag: 'wx', flush: true });
        if (!wanted()) {
          await this.#removed(temp);
          return 'dropped';
        }
        await this.#retrying(() => this.#disk.rename(temp, this.#path(name)));
      } catch {
        await this.#removed(temp);
        return 'failed';
      }
      this.#changes.set(name, this.#count(name) + 1);
      await done?.();
      return 'saved';
    });
  }

  /** The temporary files of writes of this value that were cut off. They are encrypted too. */
  async #removeLeft(name: string): Promise<boolean> {
    const left = new RegExp(`^\\.${name}-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\\.tmp$`);
    let files: string[];
    try {
      files = await readdir(this.#dir);
    } catch (e) {
      return codeOf(e) === 'ENOENT';
    }
    let all = true;
    for (const file of files)
      if (left.test(file) && !(await this.#removed(join(this.#dir, file)))) all = false;
    return all;
  }

  async #removed(path: string): Promise<boolean> {
    try {
      await this.#retrying(() => this.#disk.remove(path));
      return true;
    } catch {
      return false;
    }
  }

  async #retrying(work: () => Promise<void>): Promise<void> {
    for (let i = 0; ; i++) {
      try {
        return await work();
      } catch (e) {
        const wait = WAITS[i];
        if (this.#disk.platform !== 'win32' || !BUSY.includes(codeOf(e)) || wait === undefined) throw e;
        await this.#disk.sleep(wait);
      }
    }
  }
}

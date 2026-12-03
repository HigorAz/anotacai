import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  type AuthClient,
  GraphAuth,
  type TokenCachePlugin,
  type TokenStore,
} from '../../../../src/core/calendar/graphAuth.ts';
import { SecretStore } from '../../../../src/core/secrets.ts';
import { sized } from '../../seeds.ts';

// Orders of sign-in, sign-out, close, other settings, restart, polls, refreshes and failures, on the real
// `SecretStore` with a disk in memory. Every step of the disk and every answer of the encryption is let go
// on its own, or never. Seeded: the seed of a failure is in its message.

const AUTH_URL =
  'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A49152&state=s';
const FIRST = Number(process.env.ORDERS_FIRST ?? 1);
const FULL_ORDERS = 24_000;
const ORDERS = Number(process.env.ORDERS ?? sized(FULL_ORDERS, 2_000));
const ACCOUNTS = ['ana', 'bia', 'caio'];
const FILE = 't.bin';
const REACHED = [
  'sign-in signed-in',
  'sign-in cancelled',
  'sign-in unknown',
  'the sign-in warns',
  'the sign-out warns',
  'sign-in written',
  'written otherwise',
  'removed',
  'not removed',
  'not encrypted',
  'not decrypted',
  'written again',
  'crash in a sign-in',
  'crash with steps waiting',
  'sign-in unsaved after 30 seconds',
  'ended with an encryption under way',
  'ended with a rename under way',
  'token of the saved sign-in',
  'token of a new sign-in',
];

/** The disk in memory. The world of the running order puts in what a step does. */
const fs = vi.hoisted(() => ({
  step: async (_kind: string, _path: string, _run: () => unknown): Promise<unknown> => undefined,
}));
vi.mock('node:fs/promises', () => ({
  mkdir: async () => {},
  chmod: async () => {},
  readdir: (path: string) => fs.step('readdir', path, () => {}),
  readFile: (path: string) => fs.step('readFile', path, () => {}),
  writeFile: (path: string, data: Uint8Array) => fs.step('writeFile', path, () => data),
  rename: (a: string, b: string) => fs.step('rename', a, () => b),
  rm: (path: string) => fs.step('rm', path, () => {}),
}));

const stray: unknown[] = [];
const onStray = (reason: unknown) => stray.push(reason);
beforeEach(() => {
  vi.useFakeTimers();
  process.on('unhandledRejection', onStray);
});
afterEach(() => {
  vi.useRealTimers();
  process.off('unhandledRejection', onStray);
});

function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

// The cache of MSAL as text.
const cacheOf = (account: string, n: number) =>
  JSON.stringify({
    Account: account === '' ? {} : { [account]: { home_account_id: account } },
    AccessToken: { x: { secret: `${account} ${n}` } },
  });
const accountIn = (text: string): string =>
  Object.values(JSON.parse(text).Account as Record<string, { home_account_id: string }>)[0]
    ?.home_account_id ?? '';

/** `kept`: a finished sign-in put it there, or it was there before. */
type Entry = { account: string; kept: boolean; signedOut: boolean };

function world(seed: number) {
  const next = random(seed);
  const chance = (p: number) => next() < p;
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
  const steps: string[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  const fail = (text: string) => problems.push(text);

  // The disk outlives the app.
  const files = new Map<string, Buffer>();
  let entry: Entry | undefined;
  let removable = true;
  let stales = 0; // values read under an old key
  let signedOutRename = false; // one was under way at a sign-out, whose removal comes after it

  // One life of the app.
  let run = 0;
  let clock = 0;
  let last: string | undefined; // account of the last finished sign-in, '' when signed out, undefined before
  let atStart: string | undefined; // the account saved when the run began
  let diskSteps: { kind: string; go(): void }[] = [];
  let cryptoSteps: { kind: string; go(ok: boolean): void }[] = [];
  let store: TokenStore;
  let auth: GraphAuth;
  let clients: FakeClient[] = [];
  let waiting: ((account: string | Error) => void) | undefined;
  let inBrowser = ''; // the account of the last sign-in that came back from the browser
  let deciding = false; // it has come back and its result is not known
  let clicked: Promise<unknown> | undefined; // the sign-in of the last click
  let decided: Promise<unknown> | undefined; // the one that came back
  let tokens: string[] = []; // given in this step
  let attempts: string[] = []; // accounts whose sign-in came back from the browser in this run
  const bounds = new Map<Promise<unknown>, { what: string; by: number }>(); // calls that are not answered

  function bound<T>(what: string, call: Promise<T>, ms: number): Promise<T> {
    const by = Math.min(clock + ms, bounds.get(call)?.by ?? Number.POSITIVE_INFINITY);
    const known = bounds.has(call);
    bounds.set(call, { what, by });
    if (!known) {
      const answered = () => bounds.delete(call);
      call.then(answered, answered);
    }
    return call;
  }

  const gone = () => Object.assign(new Error('gone'), { code: 'ENOENT' });

  fs.step = (kind, path, run_) => {
    const mine = run;
    const name = path.split(/[\\/]/).at(-1) ?? '';
    return new Promise((resolve, reject) => {
      const go = () => {
        if (mine !== run) return; // a step of a life that ended never happens
        try {
          resolve(act(kind, name, run_()));
        } catch (e) {
          reject(e);
        }
      };
      if (kind === 'readdir') go();
      else diskSteps.push({ kind, go });
    });
  };

  function act(kind: string, name: string, value: unknown): unknown {
    if (kind === 'readdir') return [...files.keys()];
    if (kind === 'readFile') {
      const data = files.get(name);
      if (!data) throw gone();
      return data;
    }
    if (kind === 'writeFile') files.set(name, Buffer.from(value as Uint8Array));
    if (kind === 'rename') {
      const data = files.get(name);
      if (!data) throw gone();
      overwrite(data.toString());
      files.delete(name);
      files.set(FILE, data);
    }
    if (kind === 'rm') {
      if (!removable && name === FILE) {
        seen.add('not removed');
        throw Object.assign(new Error('busy'), { code: 'EIO' });
      }
      if (name === FILE && entry) {
        seen.add('removed');
        erase();
      }
      files.delete(name);
    }
    return undefined;
  }

  function overwrite(text: string): void {
    const account = accountIn(text);
    const before = entry;
    seen.add(deciding && account === inBrowser ? 'sign-in written' : 'written otherwise');
    if (stales > 0) seen.add('written again');
    if (account === '') fail('a cache without an account was written');
    if (before?.kept && !before.signedOut && before.account !== account && !attempts.includes(account))
      if (last !== account) fail(`the saved sign-in of ${before.account} was overwritten by ${account}`);
    // A sign-in that has not finished yet does not keep what it writes, unless it was that account's before.
    const kept = last === account || (before?.kept === true && before.account === account);
    entry = { account, kept, signedOut: signedOutRename };
    signedOutRename = false;
  }

  function erase(): void {
    if (entry?.kept && !entry.signedOut) {
      const another = last !== undefined && last !== entry.account;
      if (!another) fail(`the saved sign-in of ${entry.account} was deleted, last is ${last}`);
    }
    entry = undefined;
  }

  function newStore(): void {
    const mine = run;
    const ask = <T>(kind: string, value: () => T): Promise<T> =>
      new Promise((resolve, reject) => {
        cryptoSteps.push({
          kind,
          go: (ok) => {
            if (mine !== run) return;
            if (!ok) seen.add(kind === 'encrypt' ? 'not encrypted' : 'not decrypted');
            if (ok) resolve(value());
            else reject(new Error(kind));
          },
        });
      });
    const secrets = new SecretStore({
      dir: '/secrets',
      cipher: {
        available: async () => true,
        encrypt: (text) => ask('encrypt', () => Buffer.from(text)),
        decrypt: (data) =>
          ask('decrypt', () => {
            const stale = chance(0.3);
            if (stale) stales++;
            return { text: data.toString(), stale };
          }),
      },
      disk: { platform: 'linux' },
    });
    store = {
      read: (...a) => secrets.read('t', ...a),
      write: (text, ...a) => secrets.write('t', text, ...a),
      remove: (...a) => secrets.remove('t', ...a),
    };
  }

  class FakeClient implements AuthClient {
    readonly plugin: TokenCachePlugin;
    memory = '';
    constructor(plugin: TokenCachePlugin) {
      this.plugin = plugin;
      clients.push(this);
    }
    async access(change?: string): Promise<void> {
      const tokenCache = {
        serialize: () => cacheOf(this.memory, 1),
        deserialize: (text: string) => {
          this.memory = text === '' ? '' : accountIn(text);
        },
      };
      await this.plugin.beforeCacheAccess({ cacheHasChanged: false, tokenCache });
      if (change !== undefined) this.memory = change;
      await this.plugin.afterCacheAccess({ cacheHasChanged: change !== undefined, tokenCache });
    }
    async silent(): Promise<string | undefined> {
      this.memory = '';
      await this.access();
      const account = this.memory;
      if (account !== '' && chance(0.3)) await this.access(account); // a refresh
      return account || undefined;
    }
    async interactive(
      open: (url: string) => Promise<void>,
    ): Promise<{ account?: string | undefined; token?: string }> {
      const ended = new Promise<string | Error>((resolve) => {
        waiting = resolve;
      });
      await Promise.resolve();
      await open(AUTH_URL);
      const account = await ended;
      if (account instanceof Error) throw account;
      attempts.push(account);
      await this.access(account);
      return account === '' ? { token: 'x' } : { account, token: 'x' };
    }
  }

  function newAuth(): void {
    auth = new GraphAuth({
      createClient: (plugin) => new FakeClient(plugin),
      store,
      open: async () => {},
      post: async () => {},
      // A sign-in counts from here on, though its result may still wait for an old file.
      onAccountChange: () => {
        if (!deciding) return;
        last = inBrowser;
        if (entry?.account === last) entry.kept = true;
        else seen.add('sign-in unsaved');
      },
    });
  }

  function start(): void {
    run++;
    vi.clearAllTimers();
    last = undefined;
    deciding = false;
    tokens = [];
    attempts = [];
    waiting = undefined;
    clients = [];
    diskSteps = [];
    cryptoSteps = [];
    bounds.clear();
    signedOutRename = false;
    if (entry) entry = { account: entry.account, kept: true, signedOut: false }; // what a start finds is saved
    atStart = entry?.account;
    newStore();
    newAuth();
  }

  const flush = async () => {
    for (let i = 0; i < 45; i++) await Promise.resolve();
  };
  const warned = (result: unknown) => {
    const { warning, text, deleted } = result as { warning?: string; text?: string; deleted?: boolean };
    return deleted === false || /earlier sign-in/.test(`${warning} ${text}`);
  };
  const mustWarn = (what: string, result: unknown) => {
    if (warned(result)) seen.add(`${what} warns`);
    if (last !== undefined && entry && entry.account !== last && !warned(result))
      fail(
        `${what} says nothing of the file of ${entry.account}, last is ${last}: ${JSON.stringify(result)}`,
      );
  };

  const SIGN_IN = 5 * 60_000 + 40_000;
  const BROWSER_DONE = 36_000; // 30 seconds to save it, 5 to remove another account's file
  const ENDED = 1000;
  const ENDED_FILE = 6000; // while a file changes

  function signIn(): void {
    const mine = run;
    const result = auth.signIn();
    const fresh = result !== clicked;
    clicked = result;
    if (!fresh) return;
    bound('a sign-in', result, SIGN_IN);
    const began = clock;
    result.then((r) => {
      if (mine !== run) return;
      seen.add(`sign-in ${r.state}`);
      if (r.state === 'signed-in' && !r.remembered && clock - began >= 30_000)
        seen.add('sign-in unsaved after 30 seconds');
      if (result === decided) deciding = false;
      if (r.state === 'signed-in') {
        last = inBrowser;
        if (entry?.account === last) entry.kept = true;
      }
      mustWarn('the sign-in', r);
    });
  }

  function poll(): void {
    const mine = run;
    bound('a token', auth.getToken(), 21_000).then(
      (token) => {
        if (mine === run && token !== undefined) tokens.push(token);
      },
      () => {},
    );
  }

  /** What is under way when a sign-in is ended from outside. */
  function ending(signedOut: boolean): void {
    const changing = diskSteps.some((s) => s.kind === 'writeFile' || s.kind === 'rename');
    if (!deciding) return;
    if (cryptoSteps.some((s) => s.kind === 'encrypt')) seen.add('ended with an encryption under way');
    if (diskSteps.some((s) => s.kind === 'rename')) seen.add('ended with a rename under way');
    if (decided && bounds.has(decided))
      bound('an ended sign-in', decided, signedOut || changing ? ENDED_FILE : ENDED);
  }

  async function pass(ms: number): Promise<void> {
    const fine = 500;
    for (let left = ms; left > 0; left -= fine) {
      clock += fine;
      await vi.advanceTimersByTimeAsync(fine);
      await flush();
      checkBounds();
    }
  }

  function checkBounds(): void {
    for (const [call, { what, by }] of bounds)
      if (clock > by) {
        fail(`${what} is stuck`);
        bounds.delete(call);
      }
  }

  async function step(): Promise<void> {
    const before = last;
    const action = pick([
      ...['signIn', 'finish', 'finish', 'disk', 'disk', 'disk', 'disk', 'disk', 'crypto', 'crypto', 'crypto'],
      ...['go', 'go', 'go', 'go', 'signIn', 'finish'],
      ...['poll', 'signOut', 'close', 'settings', 'restart', 'remove', 'time', 'refresh'],
    ]);
    if (action === 'signIn') signIn();
    if (action === 'finish' && waiting) {
      const how = next();
      const account = how < 0.1 ? '' : pick(ACCOUNTS);
      steps.push(`finish ${how < 0.2 && how >= 0.1 ? 'error' : account}`);
      inBrowser = account;
      deciding = true;
      decided = clicked;
      if (decided && bounds.has(decided)) bound('a sign-in that came back', decided, BROWSER_DONE);
      waiting(how >= 0.1 && how < 0.2 ? Object.assign(new Error(), { errorCode: 'x' }) : account);
      waiting = undefined;
    } else steps.push(action);
    if (action === 'disk') for (let i = pick([1, 1, 2, 5]); i > 0; i--) await oneDiskStep();
    if (action === 'crypto' && cryptoSteps.length > 0) {
      const [one] = cryptoSteps.splice(Math.floor(next() * cryptoSteps.length), 1);
      one?.go(chance(0.75));
    }
    if (action === 'go')
      for (let i = pick([2, 4, 8]); i > 0; i--) {
        if (chance(0.5)) cryptoSteps.shift()?.go(chance(0.85));
        await oneDiskStep();
      }
    if (action === 'poll') poll();
    if (action === 'signOut') {
      const mine = run;
      ending(true);
      last = '';
      deciding = false;
      if (entry) entry.signedOut = true;
      signedOutRename = diskSteps[0]?.kind === 'rename';
      bound('a sign-out', auth.signOut(), 6000).then((result) => {
        if (mine === run) mustWarn('the sign-out', result);
      });
      waiting = undefined;
    }
    if (action === 'close' || action === 'settings') {
      ending(false);
      auth.close();
      waiting = undefined;
      if (action === 'settings') newAuth();
    }
    if (action === 'restart') {
      if (deciding) seen.add('crash in a sign-in');
      if (diskSteps.length > 0) seen.add('crash with steps waiting');
      start();
    }
    if (action === 'remove') removable = chance(0.6);
    if (action === 'time') await pass(pick([1000, 6000, 31_000]));
    if (action === 'refresh') {
      const client = pick(clients);
      if (client && client.memory !== '') client.access(client.memory).catch(() => {});
    }
    await flush();
    checkTokens(before);
  }

  async function oneDiskStep(): Promise<void> {
    diskSteps.shift()?.go();
    await flush();
  }

  /** What was given in a step was the account's of before or after it. */
  function checkTokens(before: string | undefined): void {
    const allowed = [before, last].map((l) => l ?? atStart);
    for (const token of tokens.splice(0)) {
      seen.add(last === undefined ? 'token of the saved sign-in' : 'token of a new sign-in');
      if (!allowed.includes(token))
        fail(`a token of ${token} was used, last is ${last}, at the start ${atStart}`);
    }
  }

  async function play(): Promise<void> {
    if (chance(0.7)) {
      const account = pick(ACCOUNTS);
      files.set(FILE, Buffer.from(cacheOf(account, 0)));
      entry = { account, kept: true, signedOut: false };
    }
    start();
    const length = 8 + Math.floor(next() * 24);
    for (let i = 0; i < length && problems.length === 0; i++) await step();
    // What the encryption still holds is never answered; the disk answers in the end, or not.
    const disk = chance(0.5);
    for (let i = 0; i < 30 && disk && problems.length === 0; i++) {
      const before = last;
      await oneDiskStep();
      checkTokens(before);
    }
    if (bounds.size > 0 && problems.length === 0) {
      for (const _ of [1, 2, 3]) {
        clock += 130_000;
        await vi.advanceTimersByTimeAsync(130_000);
        await flush();
      }
      checkBounds();
    }
    vi.clearAllTimers();
  }
  return { play, problems, steps, seen };
}

test('no order of events hangs, loses a sign-in, brings back another account or keeps silent about one', async () => {
  const found: string[] = [];
  const kinds = new Map<string, number>();
  const seen = new Map<string, number>();
  for (let seed = FIRST; seed < FIRST + ORDERS; seed++) {
    const w = world(seed);
    await w.play();
    for (const s of w.seen) seen.set(s, (seen.get(s) ?? 0) + 1);
    for (const p of w.problems) {
      const kind = p.replace(/ana|bia|caio|undefined|:.*/g, '');
      kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
      if (found.length < 6) found.push(`seed ${seed}: ${p} after ${w.steps.join(', ')}`);
    }
  }
  expect([...[...kinds].map(([kind, n]) => `${n} x ${kind}`), ...found]).toEqual([]);
  expect(stray).toEqual([]);
  // Each of these was reached often enough to mean something. Fewer orders are only for a part of a run.
  // The bar is 50 in every 24,000 orders, scaled to the size that ran.
  const bar = Math.ceil((50 * ORDERS) / FULL_ORDERS);
  const rare = REACHED.filter((s) => (seen.get(s) ?? 0) < bar).map((s) => `${s}: ${seen.get(s)}`);
  if (ORDERS >= 1_000) expect(rare).toEqual([]);
}, 900_000);

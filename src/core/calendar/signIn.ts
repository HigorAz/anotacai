import type { SecretRead, SecretWrite, Turn } from '../secrets.ts';

// The sign-in to a calendar's account, whoever gives it: one attempt at a time, a saved sign-in that never takes
// the place of another account's, and a Keychain that may not answer. What is of one service alone (its
// addresses, its errors, its words, how its saved text names an account) comes in as a `SignInService`.

const SIGN_IN_MS = 5 * 60_000;

// ---- Errors ----

export type SignInKind =
  | 'cancelled' // by the owner
  | 'admin'
  | 'blocked'
  | 'account'
  | 'settings'
  | 'sign-in'
  | 'network'
  | 'locked' // the saved sign-in cannot be decrypted now
  | 'unknown';

/** The number is the service's own for the error, which names no person. */
export type SignInProblem = { kind: SignInKind; number?: string };

export type SignInWords = Record<SignInKind, string>;

/** What is of one service. */
export type SignInService = {
  /** The accounts a saved text holds. */
  accountsIn(text: string): Set<string>;
  /** The address to open, as it was checked, or undefined when it is not the service's sign-in page. */
  signInUrl(given: string): string | undefined;
  /** What an error of the service's client means. */
  problemOf(error: unknown): SignInProblem;
  /** Why there is no token, as the error the service's provider knows. */
  failure(problem: SignInProblem): SignInFailure;
  words: SignInWords;
  /** The answer "cancelled" for a page on this computer that waits for the browser, when one is needed. */
  cancelAnswer?(authUrl: string): { url: string; body: string } | undefined;
};

export const textOf = (words: SignInWords, { kind, number }: SignInProblem) =>
  words[kind] + (number ? ` (${number})` : '');

const OWNER_ACTS: readonly SignInKind[] = ['sign-in', 'admin', 'blocked', 'account'];

/** Why there is no token, in words that may be shown. Carries nothing of the error behind it. */
export class SignInFailure extends Error {
  readonly kind: SignInKind;
  readonly state: 'needs-auth' | 'error';
  constructor(problem: SignInProblem, words: SignInWords) {
    super(textOf(words, problem));
    this.kind = problem.kind;
    this.state = OWNER_ACTS.includes(problem.kind) ? 'needs-auth' : 'error';
  }
}

/** Stops a sign-in in words of our own. */
class SignInStop extends Error {}

// ---- The token cache ----

export type TokenCacheContext = {
  cacheHasChanged: boolean;
  tokenCache: { serialize(): string; deserialize(text: string): void };
};
export type TokenCachePlugin = {
  beforeCacheAccess(context: TokenCacheContext): Promise<void>;
  afterCacheAccess(context: TokenCacheContext): Promise<void>;
};

/** The place of the encrypted token cache. See `SecretStore`. */
export type TokenStore = {
  read(seen?: (there: boolean) => void): Promise<SecretRead>;
  write(text: string, turn?: Turn): Promise<SecretWrite>;
  remove(turn?: Turn): Promise<boolean>;
};

/** The only account of a text, undefined when there is none or it cannot be told. */
function onlyAccount(accounts: Set<string>): string | undefined {
  const [first, ...more] = accounts;
  return more.length === 0 ? first : undefined;
}

/**
 * The saved sign-in, and what is known of it while the app runs. All of it changes in the turn in which the
 * file does. It outlives a change of settings. Nothing is kept across restarts: then the file is all there is.
 */
class SavedSignIn {
  readonly #store: TokenStore;
  readonly #accountsIn: (text: string) => Set<string>;
  #there: boolean | undefined; // undefined: not looked yet
  #owner: string | undefined; // whose it is, undefined when that cannot be told
  #changes = 0;
  #current: string | undefined; // the account of the last finished sign-in, undefined after a sign-out
  #decided = false; // a sign-in or a sign-out has finished since the app started
  #unwanted = false; // a sign-out asked for its removal
  #foreign = false; // a sign-in that was cancelled wrote it

  constructor(store: TokenStore, accountsIn: (text: string) => Set<string>) {
    this.#store = store;
    this.#accountsIn = accountsIn;
  }

  /** The only account of a text, undefined when there is none or it cannot be told. */
  accountOf(text: string | undefined): string | undefined {
    return onlyAccount(text === undefined ? new Set() : this.#accountsIn(text));
  }

  /** Whether it may hold an account that is not the one signed in. */
  get other(): boolean {
    if (this.#there === false) return false;
    return this.#foreign || (this.#decided && (this.#owner === undefined || this.#owner !== this.#current));
  }

  /** Whether it is known to be of no use: another account's, or one that was signed out. */
  get useless(): boolean {
    return this.#unwanted || (this.#decided && this.#owner !== undefined && this.#owner !== this.#current);
  }

  get warning(): string {
    return this.#there ? WARNING : UNTOLD;
  }

  finished(account: string | undefined): void {
    this.#decided = true;
    this.#current = account;
  }

  async read(): Promise<SecretRead> {
    const changes = this.#changes;
    const seen = (there: boolean) => {
      this.#there = there;
    };
    const found = await this.#store.read(seen).catch((): SecretRead => ({ state: 'unreadable' }));
    if (changes !== this.#changes) return this.read(); // what was read may be old
    if (found.state === 'found') this.#owner = this.accountOf(found.text);
    return found;
  }

  /** Looks whose it is, unless that is known. */
  async look(): Promise<void> {
    if (this.#there !== false && this.#owner === undefined) await this.read();
  }

  /** Keeps what the client refreshed. A text without an account is no sign-in and never takes the place of one. */
  async refresh(text: string, wanted: () => boolean): Promise<void> {
    if (this.#accountsIn(text).size === 0) return;
    const done = async (undo: () => Promise<boolean>) => {
      this.#isThere(text);
      // Another account may have signed in while it was renamed.
      if (this.useless && (await undo())) this.#isGone();
    };
    await this.#store.write(text, { ready: wanted, done }).catch(() => {});
  }

  /**
   * Saves a new sign-in. `landed` is called in the turn. When it was cancelled while the file changed, the
   * file goes again, unless it is the account signed in, or may be what was there before.
   */
  async save(text: string, go: () => boolean, wanted: () => boolean, landed: () => void): Promise<void> {
    let before: 'nothing' | 'same' | 'other' | 'unknown' = 'unknown';
    const ready = () => {
      const other = this.#owner === this.accountOf(text) ? 'same' : 'other';
      before = this.#there === false ? 'nothing' : this.#owner === undefined ? 'unknown' : other;
      return go();
    };
    const done = async (undo: () => Promise<boolean>) => {
      this.#isThere(text);
      if (wanted()) return landed();
      const signedIn = this.#current === this.#owner;
      if (before === 'same' || signedIn) return;
      this.#foreign = true;
      if (before !== 'unknown' && (await undo())) this.#isGone();
    };
    await this.#store.write(text, { ready, done }).catch(() => {});
  }

  /** For what is useless, if it still is in its turn. */
  clean(): Promise<boolean> {
    return this.#remove(() => this.useless);
  }

  /** For a sign-out. */
  discard(): Promise<boolean> {
    this.finished(undefined);
    this.#unwanted = true;
    return this.#remove(() => true);
  }

  #remove(ready: () => boolean): Promise<boolean> {
    return this.#store.remove({ ready, done: () => this.#isGone() }).catch(() => false);
  }

  #isThere(text: string): void {
    this.#isGone();
    this.#there = true;
    this.#owner = this.accountOf(text);
  }

  #isGone(): void {
    this.#changes++;
    this.#there = false;
    this.#owner = undefined;
    this.#unwanted = false;
    this.#foreign = false;
  }
}

// What is known must not be lost when other settings make another `SignIn`.
const known = new WeakMap<TokenStore, SavedSignIn>();

function savedIn(store: TokenStore, service: SignInService): SavedSignIn {
  const found = known.get(store) ?? new SavedSignIn(store, (text) => service.accountsIn(text));
  known.set(store, found);
  return found;
}

/**
 * Keeps the tokens of one client, in memory and in the store. A new sign-in is `held`: nothing is
 * written until it counts. A `closed` one never writes again, whatever its client still does.
 */
class TokenCache implements TokenCachePlugin {
  readonly #saved: SavedSignIn;
  #state: 'held' | 'open' | 'closed';
  #text: string | undefined;
  #load: boolean;
  #loading: Promise<true> | undefined;
  #locked = false;

  constructor(saved: SavedSignIn, state: 'held' | 'open') {
    this.#saved = saved;
    this.#state = state;
    this.#load = state === 'open';
  }

  /** MSAL empties its memory before it looks for a token, so a client is given the tokens every time. */
  async beforeCacheAccess({ tokenCache }: TokenCacheContext): Promise<void> {
    if (this.#load) {
      this.#loading ??= this.#read();
      // The owner may be asked for the Keychain. The answer is used when it comes.
      if (!(await soon(this.#loading, LOOK_MS))) this.#locked = true;
    }
    if (this.#text === undefined) return;
    try {
      tokenCache.deserialize(this.#text);
    } catch {
      this.#text = undefined; // broken: the owner signs in again, with a new client
    }
  }

  async #read(): Promise<true> {
    const found = await this.#saved.read();
    this.#loading = undefined;
    if (!this.#load) return true; // closed meanwhile
    this.#locked = found.state === 'unavailable' || found.state === 'unreadable';
    if (this.#locked) return true; // read again at the next look
    this.#load = false;
    if (found.state === 'found' && !this.#saved.other) this.#text = found.text;
    return true;
  }

  /** Whether there is a saved sign-in that cannot be read now. */
  get locked(): boolean {
    return this.#locked;
  }

  get text(): string | undefined {
    return this.#text;
  }

  async afterCacheAccess({ cacheHasChanged, tokenCache }: TokenCacheContext): Promise<void> {
    if (!cacheHasChanged) return;
    this.#text = tokenCache.serialize();
    // Not waited for: the encryption may ask the owner, and the token is good without.
    const wanted = () => this.#state === 'open';
    if (wanted()) this.#saved.refresh(this.#text, wanted);
  }

  open(): void {
    this.#state = 'open';
  }

  /** While another sign-in is saved, nothing of this one is written over it. */
  hold(): void {
    if (this.#state === 'open') this.#state = 'held';
  }

  close(): void {
    this.#state = 'closed';
    this.#load = false;
    this.#text = undefined;
  }
}

// ---- Sign-in ----

/** What the browser brought. Without both parts it is no sign-in. */
export type SignedIn = { account?: string | undefined; token?: string | undefined };

/** The service's client, for one sign-in. Errors are its own. */
export type AuthClient = {
  /** A token without asking anything, undefined when no account is signed in. */
  silent(forceRefresh: boolean): Promise<string | undefined>;
  /** Ends when the owner has signed in. */
  interactive(openBrowser: (url: string) => Promise<void>): Promise<SignedIn>;
};

export type SignInOptions = {
  service: SignInService;
  createClient(plugin: TokenCachePlugin): AuthClient;
  store: TokenStore; // the same object for every `SignIn` of a run
  open(url: string): Promise<void>; // in the system browser
  post(url: string, body: string): Promise<void>; // a form, to this computer
  onAccountChange(): void | Promise<void>; // the events of the account before must go
};

/**
 * `remembered` is false when the sign-in could not be saved. Then `text` says what that means. There is a
 * `warning` as long as the saved file may hold another account.
 */
export type SignInResult = (
  | { state: 'signed-in'; remembered: true }
  | { state: 'signed-in'; remembered: false; text: string }
  | { state: SignInKind; text: string }
) & { warning?: string };

export type SignOutResult = { deleted: true } | { deleted: false; warning: string };

const NOT_SAVED = 'the sign-in could not be saved: you may have to sign in again when Anotaçaí restarts';
const WARNING = 'an earlier sign-in is still saved and may come back when Anotaçaí restarts';

const UNTOLD = 'it could not be told whether an earlier sign-in is still saved';

// For a disk, or a Keychain that asks the owner, that does not answer.
const LOOK_MS = 10_000;
const REMOVE_MS = 5000;
const SAVE_MS = 30_000;

/** The value, or undefined when it takes too long. */
async function soon<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

type Session = { client: AuthClient; cache: TokenCache };

const failed = (text: string): SignInResult => ({ state: 'unknown', text });

// Printable: it goes into a header.
const usable = (token: string | undefined) =>
  token !== undefined && /^[\x20-\x7e]*[\x21-\x7e][\x20-\x7e]*$/.test(token);

/** One click on sign in. */
class Attempt {
  readonly session: Session;
  readonly stopped: Promise<void>;
  result: Promise<SignInResult>;
  url: string | undefined; // the page in the browser, while it is waited for
  ended = false;
  finished = false; // it counts; only a sign-out takes it back
  saved = false;
  saving: Promise<void> | undefined;
  changing = false; // its turn to change the file has come
  settling: Promise<unknown> | undefined; // what decides about the file when it has ended
  stop = () => {};

  constructor(session: Session, cancelled: SignInResult) {
    this.session = session;
    this.result = Promise.resolve(cancelled);
    this.stopped = new Promise((resolve) => {
      this.stop = resolve;
    });
  }
}

/** Decides when the owner is asked: only in `signIn`, which only a click calls. */
export class SignIn {
  readonly #options: SignInOptions;
  readonly #service: SignInService;
  readonly #saved: SavedSignIn;
  #session: Session;
  #attempt: Attempt | undefined;
  #closed = false;

  constructor(options: SignInOptions) {
    this.#options = options;
    this.#service = options.service;
    this.#saved = savedIn(options.store, options.service);
    this.#session = this.#create(this.#saved.other ? 'held' : 'open');
  }

  #cancelled(): SignInResult {
    return { state: 'cancelled', text: this.#service.words.cancelled };
  }

  #create(state: 'held' | 'open'): Session {
    const cache = new TokenCache(this.#saved, state);
    return { client: this.#options.createClient(cache), cache };
  }

  /**
   * Undefined when no account is signed in. Rejects with a `SignInFailure` when there is another reason for
   * having no token. Opens nothing. `forceRefresh` is for a token that Graph refused.
   */
  async getToken(forceRefresh = false): Promise<string | undefined> {
    if (this.#closed) return undefined;
    const session = this.#session;
    let token: string | undefined;
    let problem: SignInProblem | undefined;
    try {
      token = await session.client.silent(forceRefresh);
      if (session.cache.locked) problem = { kind: 'locked' };
    } catch (error) {
      problem = this.#service.problemOf(error);
    }
    // Another account signed in, or this one out, while it was asked.
    if (session !== this.#session || this.#closed) return this.getToken();
    if (problem) throw this.#service.failure(problem);
    return token;
  }

  /** Only for a click of the owner. While the page is open, a second click opens it again. */
  signIn(): Promise<SignInResult> {
    if (this.#closed) return Promise.resolve(this.#withWarning(this.#cancelled()));
    if (this.#attempt) {
      const { result, url } = this.#attempt;
      if (url !== undefined) this.#options.open(url).catch(() => {});
      return result;
    }
    const attempt = new Attempt(this.#create('held'), this.#cancelled());
    this.#attempt = attempt;
    attempt.result = this.#run(attempt);
    return attempt.result;
  }

  async #run(attempt: Attempt): Promise<SignInResult> {
    const timer = setTimeout(() => this.#end(attempt), SIGN_IN_MS);
    let result: SignInResult;
    try {
      const signedIn = attempt.session.client.interactive(async (given) => {
        const url = this.#service.signInUrl(given);
        if (url === undefined) throw new SignInStop(this.#service.words.unknown);
        if (attempt.ended) throw new SignInStop(this.#service.words.cancelled);
        attempt.url = url;
        await this.#options.open(url).catch(() => {
          throw new SignInStop('the browser could not be opened');
        });
      });
      const brought = await Promise.race([signedIn, attempt.stopped]);
      // The owner is done: from here on nothing waits for the browser.
      clearTimeout(timer);
      attempt.url = undefined;
      result = attempt.ended || !brought ? this.#cancelled() : await this.#adopt(attempt, brought);
    } catch (error) {
      const problem = this.#service.problemOf(error);
      result =
        error instanceof SignInStop
          ? failed(error.message)
          : { state: problem.kind, text: textOf(this.#service.words, problem) };
    } finally {
      clearTimeout(timer);
    }
    // A file that is of no use may have stayed because it could not be removed then.
    if (!this.#closed && this.#saved.useless)
      await soon(Promise.race([this.#saved.clean(), attempt.stopped]), REMOVE_MS);
    if (attempt.settling) await soon(attempt.settling, REMOVE_MS);
    if (this.#attempt === attempt) this.#attempt = undefined;
    // It may have ended in the last steps.
    const stands = attempt.ended && result.state === 'signed-in' ? this.#cancelled() : result;
    return this.#withWarning(stands);
  }

  /** Stops an attempt, whatever it is doing. */
  #end(attempt: Attempt, settling?: Promise<unknown>): void {
    attempt.ended = true;
    attempt.settling = settling;
    if (this.#attempt === attempt) this.#attempt = undefined;
    const answer = attempt.url === undefined ? undefined : this.#service.cancelAnswer?.(attempt.url);
    if (answer) this.#options.post(answer.url, answer.body).catch(() => {});
    attempt.stop();
  }

  async #adopt(attempt: Attempt, brought: SignedIn): Promise<SignInResult> {
    const { text } = attempt.session.cache;
    const account = this.#saved.accountOf(text);
    // Decided before anything of the account before is touched.
    if (!brought.account || !text || account === undefined || !usable(brought.token))
      return failed(this.#service.words.unknown);
    // Until it is saved, polls go on with the account before, and that one no longer writes.
    this.#session.cache.hold();
    attempt.saving = this.#save(attempt, text, account);
    await soon(Promise.race([attempt.saving, attempt.stopped]), SAVE_MS);
    if (attempt.ended) return this.#cancelled();
    this.#finish(attempt, account);
    if (attempt.saved) return { state: 'signed-in', remembered: true };
    return { state: 'signed-in', remembered: false, text: NOT_SAVED };
  }

  async #save(attempt: Attempt, text: string, account: string): Promise<void> {
    await soon(this.#saved.look(), LOOK_MS);
    if (attempt.ended) return; // no question for the Keychain any more
    const go = () => {
      // A finished one counts already, without being saved.
      attempt.changing = !attempt.ended && !attempt.finished;
      return attempt.changing;
    };
    const wanted = () => !attempt.ended;
    await this.#saved.save(text, go, wanted, () => {
      attempt.saved = true;
      this.#finish(attempt, account);
    });
  }

  #finish(attempt: Attempt, account: string): void {
    if (attempt.finished) return;
    attempt.finished = true;
    this.#session = attempt.session;
    this.#session.cache.open();
    this.#saved.finished(account);
    this.#tell();
  }

  /** Forgets the account at once, and deletes what is saved of it when that can be done. */
  async signOut(): Promise<SignOutResult> {
    const removal = this.#saved.discard();
    if (this.#attempt) this.#end(this.#attempt, removal);
    this.#session.cache.close();
    this.#session = this.#create('held'); // empty: the file is not read again
    this.#tell();
    const deleted = await soon(removal, REMOVE_MS);
    return deleted ? { deleted } : { deleted: false, warning: this.#saved.warning };
  }

  /** For other settings: ends here, and what is saved stays. */
  close(): void {
    this.#closed = true;
    const attempt = this.#attempt;
    if (attempt && !attempt.finished) this.#end(attempt, attempt.changing ? attempt.saving : undefined);
    attempt?.stop();
    this.#session.cache.close();
    this.#session = this.#create('held'); // a client may keep tokens in memory too
  }

  #withWarning(result: SignInResult): SignInResult {
    return this.#saved.other ? { ...result, warning: this.#saved.warning } : result;
  }

  /** What the listener does with it is not a reason to leave a sign-in or a sign-out half done. */
  #tell(): void {
    try {
      Promise.resolve(this.#options.onAccountChange()).catch(() => {});
    } catch {
      // nothing to do here
    }
  }
}

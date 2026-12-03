import type { CalendarEvent, CalendarProvider, ProviderStatus } from '../../../shared/types.ts';
import { MalformedEventError, type NormalizedEvent, normalizeEventKitEvent } from '../event.ts';

/** Runs the Swift helper and gives its output, whatever its exit code: errors are JSON too. */
export type Helper = { run(args: string[]): Promise<string> };

type Failure = { state: 'needs-auth' | 'off' | 'error'; detail: string };

/** A listing that failed. An empty list would look like a free day. Carries no content of the answer. */
export class EventKitError extends Error {
  readonly state: Failure['state'];
  constructor({ state, detail }: Failure) {
    super(detail);
    this.name = 'EventKitError';
    this.state = state;
  }
}

const MISSING: Failure = { state: 'off', detail: 'calendar helper not found' };
const TIMED_OUT: Failure = { state: 'error', detail: 'calendar helper timed out' };
const FAILED: Failure = { state: 'error', detail: 'calendar helper failed' };
const UNREADABLE: Failure = { state: 'error', detail: 'calendar helper gave an unreadable answer' };
const BAD_WINDOW: Failure = { state: 'error', detail: 'calendar window is not valid' };
const NO_ACCESS: ReadonlyMap<unknown, Failure> = new Map([
  ['needs-auth', { state: 'needs-auth', detail: 'calendar access not granted yet' }],
  ['denied', { state: 'needs-auth', detail: 'calendar access denied in System Settings' }],
  ['restricted', { state: 'needs-auth', detail: 'calendar access restricted on this Mac' }],
]);

const OUTPUT_VERSION = 1;
// On its own line: the architecture test takes a quoted word after `from` for an import.
const SINCE = '--from';

type Fields = Record<string, unknown>;

export class EventKitProvider implements CalendarProvider {
  readonly id = 'eventkit';
  readonly #helper: Helper;
  readonly #now: (() => Date) | undefined;
  #skipped = 0;
  #listing: Failure | undefined; // why the last listing failed
  #lastSync: string | undefined;

  constructor(helper: Helper, now?: () => Date) {
    this.#helper = helper;
    this.#now = now;
  }

  async status(): Promise<ProviderStatus> {
    const answer = await this.#ask(['calendar', 'status']);
    const failure = isFailure(answer) ? answer : statusFailure(answer);
    // Access may have been granted since the last listing; a broken listing is still broken.
    const last = this.#listing?.state === 'error' ? this.#listing : undefined;
    const shown = failure ?? last;
    const detail = shown?.detail ?? skippedText(this.#skipped);
    return {
      state: shown?.state ?? 'ok',
      ...(detail && { detail }),
      attendeesKnown: shown === undefined,
      ...(this.#lastSync && { lastSync: this.#lastSync }),
    };
  }

  /** Rejects with an EventKitError when there is no list to give. */
  async listEvents(from: Date, to: Date): Promise<CalendarEvent[]> {
    // Not kept for the status: the caller is wrong, the helper is fine.
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new EventKitError(BAD_WINDOW);
    const args = ['calendar', 'events', SINCE, from.toISOString(), '--to', to.toISOString()];
    const answer = await this.#ask(args);
    const raw = isFailure(answer) ? answer : eventList(answer);
    if (isFailure(raw)) {
      this.#listing = raw;
      throw new EventKitError(raw);
    }
    const found: NormalizedEvent[] = [];
    for (const entry of raw) {
      try {
        found.push(normalizeEventKitEvent(entry));
      } catch (e) {
        // RangeError: a text too long for the link search. One event must not hide the others.
        if (!(e instanceof MalformedEventError || e instanceof RangeError)) throw e;
      }
    }
    this.#skipped = raw.length - found.length;
    this.#listing = undefined;
    this.#lastSync = this.#now?.().toISOString();
    return found;
  }

  async #ask(args: string[]): Promise<Fields | Failure> {
    let text: string;
    try {
      text = await this.#helper.run(args);
    } catch (e) {
      const code = fields(e)?.code;
      if (code === 'ENOENT') return MISSING;
      return code === 'timeout' ? TIMED_OUT : FAILED;
    }
    const answer = parse(text);
    if (!answer) return UNREADABLE;
    if (answer.error === undefined) return answer;
    if (typeof answer.error !== 'string') return UNREADABLE;
    return NO_ACCESS.get(answer.error) ?? FAILED;
  }
}

function fields(v: unknown): Fields | undefined {
  return typeof v === 'object' && v !== null ? (v as Fields) : undefined;
}

function parse(text: string): Fields | undefined {
  try {
    return fields(JSON.parse(text));
  } catch {
    return undefined;
  }
}

const FAILURES: ReadonlySet<unknown> = new Set([
  MISSING,
  TIMED_OUT,
  FAILED,
  UNREADABLE,
  ...NO_ACCESS.values(),
]);

// By identity: nothing the helper prints can pass for one of our own failures.
function isFailure(v: unknown): v is Failure {
  return FAILURES.has(v);
}

function statusFailure(answer: Fields): Failure | undefined {
  return answer.state === 'ok' ? undefined : (NO_ACCESS.get(answer.state) ?? UNREADABLE);
}

function eventList(answer: Fields): unknown[] | Failure {
  return answer.version === OUTPUT_VERSION && Array.isArray(answer.events) ? answer.events : UNREADABLE;
}

function skippedText(n: number): string | undefined {
  if (n === 0) return undefined;
  return n === 1 ? '1 event skipped' : `${n} events skipped`;
}

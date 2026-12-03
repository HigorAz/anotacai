import { appendFileSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Source } from '../core/calendar/service.ts';
import type { ClipboardImage } from '../core/liveImages.ts';
import type { DeleteFacts, DeletePlace } from '../core/recording/deleteRecording.ts';
import type { Cipher, SecretRead } from '../core/secrets.ts';
import type { SettingsService } from '../core/settings/service.ts';
import type { CalendarEvent } from '../shared/types.ts';
import type { TrayView } from './tray.ts';

// Used only under `__E2E__`, so none of this is in the app that ships.

/** A test build without a folder of its own would use the owner's data. */
export function e2eDir(): string {
  const dir = process.env.ANOTACAI_E2E_DIR;
  if (!dir) throw new Error('a test build needs ANOTACAI_E2E_DIR');
  return dir;
}

export function e2eEvents(): CalendarEvent[] {
  const file = process.env.ANOTACAI_E2E_EVENTS;
  return file ? JSON.parse(readFileSync(file, 'utf8')) : [];
}

/** The calendar of the Mac, from the file. It is always on, and the real one is never asked. */
export function e2eSource(events: CalendarEvent[]): Source {
  const provider = {
    id: 'eventkit' as const,
    status: async () => ({ state: 'ok' as const, attendeesKnown: true }),
    listEvents: async () => events,
  };
  return { provider, timeoutMs: 5000, close() {} };
}

export function e2eSettings(service: SettingsService): ReturnType<SettingsService['get']> {
  const view = service.get();
  const calendars = { ...view.settings.calendars, eventkit: true };
  return { ...view, settings: { ...view.settings, calendars } };
}

/** The addresses of feeds by their secrets, in memory: the test build never reaches the Keychain. */
export function e2eSecrets() {
  const given: Record<string, string> = JSON.parse(process.env.ANOTACAI_E2E_FEEDS ?? '{}');
  const held = new Map(Object.entries(given));
  return {
    async read(name: string): Promise<SecretRead> {
      const text = held.get(name);
      return text === undefined ? { state: 'absent' } : { state: 'found', text };
    },
    async write(name: string, text: string) {
      held.set(name, text);
      return 'saved' as const;
    },
    async remove(name: string) {
      held.delete(name);
      return true;
    },
  };
}

/**
 * The test build never reaches the Keychain, so its voice memory has no encryption: an old clear file is still read,
 * and nothing new is written, as in an app whose system has no encryption.
 */
export const e2eVoiceCipher: Cipher = {
  available: async () => false,
  encrypt: async () => {
    throw new Error('no encryption in the test build');
  },
  decrypt: async () => {
    throw new Error('no encryption in the test build');
  },
};

/**
 * The Google of a test: its sign-in page, its token endpoint and its calendar are one server on this computer,
 * named in ANOTACAI_E2E_GOOGLE. In place of the browser the address is fetched, and the server sends that
 * request on to the app's own page, as Google sends the browser. Undefined when the test names none.
 */
export function e2eGoogle() {
  const base = process.env.ANOTACAI_E2E_GOOGLE;
  const url = base === undefined ? null : URL.parse(base);
  if (url?.protocol !== 'http:' || url.hostname !== '127.0.0.1') return undefined;
  const { origin } = url;
  return {
    client: { clientId: '123456789012-e2e0e2e0e2e0e2e0.apps.googleusercontent.com', clientSecret: '' },
    test: {
      endpoints: { auth: `${origin}/auth`, token: `${origin}/token`, revoke: `${origin}/revoke` },
      origin,
      open: async (address: string) => {
        if (URL.parse(address)?.origin !== origin) throw new Error('a test build opens its own Google only');
        await fetch(address);
      },
    },
  };
}

/** Plain http to this computer, for the server of a test. Nothing else is ever reached. */
export const e2eFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.hostname !== '127.0.0.1') throw new Error('a test build fetches from 127.0.0.1 only');
  return fetch(url.href.replace(/^https:/, 'http:'), init);
};

/**
 * The first-run window of the test build: a microphone that counts the times it was asked and never reaches the
 * system's prompt, and the file naming the test's model, for the model process.
 */
export function e2eFirstRun() {
  let asked = 0;
  Object.assign(globalThis, { anotacaiMicAsks: () => asked });
  const model = process.env.ANOTACAI_E2E_MODEL;
  return {
    microphone: {
      status: () => (asked > 0 ? 'granted' : 'not-determined'),
      ask: async () => {
        asked++;
        return true;
      },
    },
    env: (model === undefined ? {} : { ANOTACAI_E2E_MODEL: model }) as Record<string, string>,
  };
}

export function e2eExpose(view: TrayView, service: SettingsService): void {
  Object.assign(globalThis, {
    anotacaiTray: view.tray,
    anotacaiText: view.text,
    anotacaiMenu: view.menu,
    anotacaiLoginChecked: view.loginChecked,
    anotacaiSettings: service,
  });
}

/** An error box would wait for a click, so the message goes to a file the test reads. */
export function e2eShowError(title: string, message: string): void {
  const file = process.env.ANOTACAI_E2E_ERRORS;
  if (file) appendFileSync(file, `${title}: ${message}\n`);
}

/**
 * The clock of the test build: from ANOTACAI_E2E_NOW on, running at the real pace, so that no test depends on the
 * time of day. Without it, the real clock.
 */
export function shiftedDate(Real: DateConstructor, start: string | undefined): DateConstructor {
  if (start === undefined) return Real;
  const at = Real.parse(start);
  if (Number.isNaN(at)) throw new Error('ANOTACAI_E2E_NOW is no time');
  const shift = at - Real.now();
  const Shifted = class extends Real {
    constructor(...args: []) {
      super(...((args.length > 0 ? args : [Real.now() + shift]) as []));
    }
    static override now(): number {
      return Real.now() + shift;
    }
  };
  return Shifted as DateConstructor;
}

export function e2eClock(): void {
  globalThis.Date = shiftedDate(Date, process.env.ANOTACAI_E2E_NOW);
}

/** With ANOTACAI_E2E_TONES_SEC, the tones that stand for both sides stop after that many seconds: a call that is over. */
export function e2eCapture(): { tonesForSec?: number } {
  const sec = Number(process.env.ANOTACAI_E2E_TONES_SEC ?? Number.NaN);
  return Number.isFinite(sec) && sec > 0 && sec <= 3600 ? { tonesForSec: sec } : {};
}

/**
 * With ANOTACAI_E2E_FAKE_STT, the transcription of the test build hears the test tones without a model. With
 * ANOTACAI_E2E_STT_IDLE_MS, its process ends after that many ms without work instead of minutes.
 */
export function e2eStt(): { fakeStt?: string; sttIdleMs?: number } {
  const idle = Number(process.env.ANOTACAI_E2E_STT_IDLE_MS ?? Number.NaN);
  return {
    ...(process.env.ANOTACAI_E2E_FAKE_STT && { fakeStt: join(import.meta.dirname, 'sttFake.js') }),
    ...(Number.isInteger(idle) && idle > 0 && idle <= 600_000 && { sttIdleMs: idle }),
  };
}

/**
 * Summaries in the test build: the API at ANOTACAI_E2E_CLAUDE_API, which must be on 127.0.0.1, and never a real
 * Claude Code. Without it nothing is reached at all.
 */
export function e2eClaude(): { apiFetch: typeof fetch; findCli: () => Promise<undefined> } {
  const base = process.env.ANOTACAI_E2E_CLAUDE_API;
  return {
    apiFetch: async (_input, init) => {
      const url = new URL('/v1/messages', base ?? 'http://invalid.invalid');
      if (url.hostname !== '127.0.0.1' || url.protocol !== 'http:')
        throw new Error('a test build sends to 127.0.0.1 only');
      return fetch(url.href, init);
    },
    findCli: async () => undefined,
  };
}

/**
 * The clipboard of the test build, for images pasted into the live notes: what the test put in
 * `anotacaiClipboard` (text, a PNG as base64, and how late it answers). The system's clipboard, which the owner uses meanwhile, is never
 * read or written.
 */
export function e2eClipboard(): ClipboardImage {
  type Held = { text?: string; png?: string; delayMs?: number };
  const held = (): Held => (globalThis as { anotacaiClipboard?: Held }).anotacaiClipboard ?? {};
  return {
    hasText: async () => (held().text ?? '') !== '',
    async imageBytes(limit) {
      // Its bytes as they are now; the answer comes `delayMs` later, as a large image's would.
      const { png, delayMs } = held();
      if (delayMs !== undefined && delayMs > 0 && delayMs <= 10_000)
        await new Promise((done) => setTimeout(done, delayMs));
      if (png === undefined) return undefined;
      const bytes = Buffer.from(png, 'base64');
      return bytes.length > limit ? 'too-large' : bytes;
    },
  };
}

/**
 * The Trash of the test build: an item goes into the folder `trash` of its own data folder, which the test reads,
 * never into the owner's Trash. Each keeps its name, after a number, as the system's Trash keeps one.
 */
export function e2eTrash(dir: string): (path: string) => Promise<void> {
  let count = 0;
  return async (path) => {
    const trash = join(dir, 'trash');
    mkdirSync(trash, { recursive: true, mode: 0o700 });
    renameSync(path, join(trash, `${++count}-${basename(path)}`));
  };
}

/**
 * The confirmation of a delete in the test build: what the test put in `anotacaiConfirm` ('delete' presses the
 * delete button; anything else, or nothing, is Cancel), never a system dialog. Each question is kept in
 * `anotacaiConfirmed` for the test to read.
 */
export async function e2eConfirm(facts: DeleteFacts, place: DeletePlace): Promise<boolean> {
  type Asked = DeleteFacts & { place: DeletePlace };
  const held = globalThis as { anotacaiConfirm?: unknown; anotacaiConfirmed?: Asked[] };
  held.anotacaiConfirmed = [...(held.anotacaiConfirmed ?? []), { ...facts, place }];
  return held.anotacaiConfirm === 'delete';
}

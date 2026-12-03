import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SecretRead } from '../../../src/core/secrets.ts';
import { createSettingsService } from '../../../src/core/settings/service.ts';
import type { RunningCalendar } from '../../../src/main/services/calendarService.ts';
import { event, feed } from '../core/calendar/providers/feeds.ts';

class Child extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  killed = 0;
  kill() {
    this.killed++;
    return true;
  }
}

const electron = vi.hoisted(() => ({
  app: undefined as unknown as EventEmitter,
  power: undefined as unknown as EventEmitter,
  clock: [] as (() => void)[],
  opened: [] as string[],
  children: [] as { args: string[]; child: unknown }[],
  open: async () => {},
}));
// No helper is started: what would run it answers to the test.
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: (_: string, args: string[]) => {
    const child = new Child();
    electron.children.push({ args, child });
    return child;
  },
}));
vi.mock('electron', () => ({
  get app() {
    return Object.assign(electron.app, { isPackaged: false, getAppPath: () => process.cwd() });
  },
  get powerMonitor() {
    return electron.power;
  },
  shell: {
    openExternal: (address: string) => {
      electron.opened.push(address);
      return electron.open();
    },
  },
  systemPreferences: { subscribeLocalNotification: (_: string, fn: () => void) => electron.clock.push(fn) },
}));
const { startCalendar } = await import('../../../src/main/services/calendarService.ts');

const WORKER = new URL('../../../src/main/services/feedWorker.ts', import.meta.url);
const HANG = new URL('./workers/hang.mjs', import.meta.url);
const ADDRESS = 'https://cal1.example.com/private-token.ics';

const workers: { gone: boolean }[] = [];
const note = (worker: Worker) => {
  const entry = { gone: false };
  workers.push(entry);
  worker.once('exit', () => {
    entry.gone = true;
  });
};
let running: RunningCalendar | undefined;
let logged: string[] = [];

beforeEach(() => {
  electron.app = new EventEmitter();
  electron.power = new EventEmitter();
  electron.clock = [];
  electron.opened = [];
  electron.children = [];
  electron.open = async () => {};
  workers.length = 0;
  logged = [];
  vi.spyOn(console, 'info').mockImplementation((line) => logged.push(line));
  process.on('worker', note);
});
afterEach(async () => {
  running?.close();
  running = undefined;
  process.off('worker', note);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await vi.waitFor(() => expect(workers.filter((w) => !w.gone)).toEqual([]), 5000);
});

function start(calendars: object, over: { worker?: URL; platform?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-calendar-'));
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ calendars }));
  const settings = createSettingsService({
    dir,
    loginItem: undefined,
    onChange: () => running?.service.settingsChanged(),
    onError: () => {},
    now: () => new Date(),
  });
  const read: string[] = [];
  running = startCalendar({
    settings,
    googleClient: { clientId: '', clientSecret: '' },
    secrets: {
      async read(name): Promise<SecretRead> {
        read.push(name);
        return name === 'feed-work' ? { state: 'found', text: ADDRESS } : { state: 'absent' };
      },
      write: async () => 'saved' as const,
      remove: async () => true,
    },
    feedWorker: over.worker ?? WORKER,
    agendaPath: join(dir, 'agenda.json'),
    onChange: () => {},
    platform: over.platform ?? 'darwin',
  });
  running.service.start();
  return { dir, settings, read, calendar: running };
}
const labels = () => running?.service.menu(new Date()).map((l) => l.label) ?? [];
const child = (i: number) => electron.children[i]?.child as Child;
function print(i: number, answer: unknown): void {
  child(i).stdout.emit('data', Buffer.from(JSON.stringify(answer)));
  child(i).emit('close', 0, null);
}

/** In the next minutes of the real clock. */
function soon() {
  const begin = new Date(Date.now() + 5 * 60_000);
  const stamp = (d: Date) => `${d.toISOString().replace(/[-:]|\.\d+/g, '')}`;
  return [`DTSTART:${stamp(begin)}`, `DTEND:${stamp(new Date(begin.getTime() + 30 * 60_000))}`];
}
const work = { feeds: [{ id: 'work', name: 'Work' }] };

test('a feed is read in the worker with the address of the secrets, and shows', async () => {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: URL) => {
    asked.push(String(url));
    return new Response(feed(event('SUMMARY:Standup', ...soon())));
  });
  const { dir, read } = start(work);
  await vi.waitFor(() => expect(labels().join()).toContain('Standup'), 8000);
  expect(asked).toEqual([ADDRESS]);
  expect(read).toEqual(['feed-work']);
  expect(workers).toHaveLength(1);
  await vi.waitFor(() => expect(existsSync(join(dir, 'agenda.json'))).toBe(true));
  expect(readFileSync(join(dir, 'agenda.json'), 'utf8')).toMatch(/"title":"Standup"/);
  // The pace is how slow this computer is (core/pace.ts): a number from 1 to 2, said once at the start.
  expect(logged[0]).toMatch(/^calendar: pace [12]\.\d\d$/);
  expect(logged.slice(1).filter((l) => !l.includes('attendee lists'))).toEqual(['calendar ics: ok']);
  expect(electron.children).toEqual([]);
}, 10_000);

test('what is wrong with a feed is said with its name, and its address nowhere', async () => {
  vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
  const { dir } = start(work);
  await vi.waitFor(() => expect(labels()).toContain('Calendar links: Work: HTTP 404'));
  const said = [JSON.stringify(running?.service.windowView(new Date())), ...labels(), ...logged];
  said.push(readFileSync(join(dir, 'settings.json'), 'utf8'));
  expect(said.join()).not.toMatch(/private-token|cal1\.example/);
});

test('the calendar of the Mac is asked through the helper, and for access only after a click', async () => {
  const { calendar, settings } = start({});
  await vi.waitFor(() => expect(labels()).toEqual(['Allow calendar...', 'Refresh now']));
  expect(electron.children).toEqual([]);
  calendar.click({ type: 'allow' });
  await vi.waitFor(() => expect(electron.children).toHaveLength(2));
  expect(settings.get().settings.calendars.eventkit).toBe(true);
  const commands = electron.children.map((c) => c.args.slice(0, 2).join(' ')).sort();
  expect(commands).toEqual(['calendar events', 'calendar request']);
});

test('on Windows there is no calendar of the Mac', async () => {
  start({ eventkit: true }, { platform: 'win32' });
  await vi.waitFor(() => expect(labels()).toEqual(['Refresh now']));
  expect(electron.children).toEqual([]);
  expect(electron.clock).toEqual([]);
});

test.each<[string, () => void]>([
  ['the computer wakes', () => electron.power.emit('resume')],
  ['the screen unlocks', () => electron.power.emit('unlock-screen')],
  ['the clock is set', () => electron.clock[0]?.()],
  ['the owner asks', () => running?.click({ type: 'refresh' })],
])('it is polled when %s', async (_, happen) => {
  start({ eventkit: true });
  await vi.waitFor(() => expect(electron.children).toHaveLength(1));
  print(0, { error: 'needs-auth' });
  await vi.waitFor(() => expect(labels()).toContain('Allow calendar...'));
  happen();
  await vi.waitFor(() => expect(electron.children).toHaveLength(2));
  expect(electron.children[1]?.args.slice(0, 2)).toEqual(['calendar', 'events']);
});

test('a click on a meeting opens its link, and only one that may be opened', async () => {
  const body = (link: string) => feed(event('SUMMARY:Standup', `LOCATION:${link}`, ...soon()));
  let text = body('https://zoom.us/j/123');
  vi.stubGlobal('fetch', async () => new Response(text));
  const { calendar } = start(work);
  await vi.waitFor(() => expect(labels()).toContain('Join Standup'), 8000);
  const join = () =>
    calendar.service.menu(new Date()).find((l) => l.label === 'Join Standup')?.action ?? {
      type: 'join' as const,
      eventId: 'none',
    };
  const action = join();
  calendar.click(action);
  expect(electron.opened).toEqual(['https://zoom.us/j/123']);
  electron.open = () => Promise.reject(new Error('https://zoom.us/j/123'));
  calendar.click(action);
  await vi.waitFor(() => expect(logged).toContain('calendar: a link was not opened'));
  expect(logged.join()).not.toContain('zoom');
  // The menu may be open while the meeting loses its link.
  text = body('http://zoom.us/j/123');
  await calendar.service.refresh(true);
  calendar.click(action);
  calendar.click({ type: 'join', eventId: 'none' });
  expect(electron.opened).toHaveLength(2);
}, 10_000);

test('quit during a poll leaves no process and no worker', async () => {
  vi.stubGlobal('fetch', async () => new Response(feed(['X-HANG:1'])));
  const { calendar } = start({ ...work, eventkit: true }, { worker: HANG });
  calendar.click({ type: 'allow' });
  await vi.waitFor(() => expect(workers).toHaveLength(1), 5000);
  await vi.waitFor(() => expect(electron.children).toHaveLength(1));
  expect(workers[0]?.gone).toBe(false);
  const before = performance.now();
  electron.app.emit('will-quit');
  expect(child(0).killed).toBe(1);
  await vi.waitFor(() => expect(workers[0]?.gone).toBe(true), 4000);
  expect(performance.now() - before).toBeLessThan(3000); // not by its own time, which is 5 s
  electron.power.emit('resume');
  running?.click({ type: 'refresh' });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(electron.children).toHaveLength(1);
}, 10_000);

test('quit while the owner is asked leaves no process', async () => {
  const { calendar } = start({});
  await vi.waitFor(() => expect(labels()).toContain('Allow calendar...'));
  calendar.click({ type: 'allow' });
  await vi.waitFor(() => expect(electron.children).toHaveLength(2));
  electron.app.emit('will-quit');
  expect(electron.children.map((c) => (c.child as Child).killed)).toEqual([1, 1]);
});

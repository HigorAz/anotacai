import { mkdtempSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  AGENDA_FILE,
  type AgendaSnapshot,
  agendaSnapshot,
  createSnapshotWriter,
} from '../../../../src/core/calendar/agendaSnapshot.ts';
import {
  MAX_AGENDA_EVENTS,
  parseAgenda,
  AGENDA_FILE as READ_FILE,
} from '../../../../src/core/claude/agendaFile.ts';
import type { CalendarEvent } from '../../../../src/shared/types.ts';
import { event } from './make.ts';

const AT = new Date('2026-11-25T12:00:00Z');
const UNTIL = new Date('2026-11-28T03:00:00Z');
const full: CalendarEvent = event('Standup', '2026-11-25T15:00:00-03:00', '2026-11-25T15:30:00-03:00', {
  organizer: { name: 'Ana Souza', email: 'ana@example.com' },
  attendees: [{ email: 'guest@realcompany.com' }],
  location: 'Room 1',
  bodyText: 'the invite',
  joinUrl: 'https://zoom.us/j/123?pwd=x',
  platform: 'zoom',
  copies: [
    {
      providerId: 'ics',
      calendarId: 'c',
      id: 'x',
      title: 'Other',
      start: '2026-11-25T15:00:00-03:00',
      end: '2026-11-25T15:30:00-03:00',
      attendees: [{ email: 'copy@realcompany.com' }],
      attendeesKnown: true,
    },
  ],
});

test('holds what the MCP server reads and nothing else', () => {
  expect(agendaSnapshot([full], { writtenAt: AT, until: UNTIL, now: AT })).toEqual({
    version: 1,
    writtenAt: '2026-11-25T12:00:00.000Z',
    until: '2026-11-28T03:00:00.000Z',
    events: [
      {
        id: full.id,
        title: 'Standup',
        start: full.start,
        end: full.end,
        isAllDay: false,
        organizer: { name: 'Ana Souza', email: 'ana@example.com' },
        location: 'Room 1',
        platform: 'zoom',
      },
    ],
  });
});

test.each(['https://zoom.us/j/123', 'Room 1; zoom.us/j/123', 'www.example.com', 'msteams://x'])(
  'a location with a link is left out: %s',
  (location) => {
    expect(
      agendaSnapshot([{ ...full, location }], { writtenAt: AT, until: UNTIL, now: AT }).events[0],
    ).not.toHaveProperty('location');
  },
);

test.each(['Room 1.2/B', 'Av. Paulista, 1000 - 3rd floor', 'Sala A/B'])('a place is kept: %s', (location) => {
  expect(
    agendaSnapshot([{ ...full, location }], { writtenAt: AT, until: UNTIL, now: AT }).events[0],
  ).toMatchObject({ location });
});

test.each(['a', 'a.', 'a-.', ':/'])('a long location of %s costs little', (piece) => {
  const location = piece.repeat(200_000);
  const before = performance.now();
  agendaSnapshot([{ ...full, location }], { writtenAt: AT, until: UNTIL, now: AT });
  expect(performance.now() - before).toBeLessThan(500);
});

test('at most 1000 events', () => {
  expect(
    agendaSnapshot(Array(1200).fill(full), { writtenAt: AT, until: UNTIL, now: AT }).events,
  ).toHaveLength(1000);
});

const snapshot = (title: string): AgendaSnapshot =>
  agendaSnapshot([{ ...full, title }], { writtenAt: AT, until: UNTIL, now: AT });

function setUp(disk: Parameters<typeof createSnapshotWriter>[0]['disk'] = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-agenda-'));
  const path = join(dir, AGENDA_FILE);
  const errors: string[] = [];
  const { write, writeNow } = createSnapshotWriter({ path, onError: (code) => errors.push(code), disk });
  const title = () => JSON.parse(readFileSync(path, 'utf8')).events[0].title;
  return { dir, path, write, writeNow, errors, title };
}

test('only the owner may read the file, also when it was open to others before', async () => {
  const w = setUp();
  writeFileSync(w.path, 'old', { mode: 0o666 });
  await w.write(snapshot('A'));
  expect(w.title()).toBe('A');
  if (process.platform !== 'win32') expect(statSync(w.path).mode & 0o777).toBe(0o600);
  expect(readdirSync(w.dir)).toEqual([AGENDA_FILE]);
});

test('of those that come while one is written only the last is', async () => {
  const written: string[] = [];
  const w = setUp({
    rename: async (from, to) => {
      written.push(JSON.parse(readFileSync(from, 'utf8')).events[0].title);
      writeFileSync(to, readFileSync(from));
      const { rmSync } = await import('node:fs');
      rmSync(from);
    },
  });
  await w.write(snapshot('A'));
  await Promise.all(['B', 'C', 'D'].map((t) => w.write(snapshot(t))));
  expect(written).toEqual(['A', 'D']);
  await w.write(snapshot('E'));
  expect(w.title()).toBe('E');
});

test('a write that fails leaves the old file whole, and the next one is tried', async () => {
  let fail = true;
  const { rename } = await import('node:fs/promises');
  const w = setUp({
    platform: 'darwin',
    rename: (from, to) =>
      fail ? Promise.reject(Object.assign(new Error('x'), { code: 'EIO' })) : rename(from, to),
  });
  writeFileSync(w.path, JSON.stringify(snapshot('Old')));
  await w.write(snapshot('A'));
  expect(w.title()).toBe('Old');
  expect(w.errors).toEqual(['EIO']);
  expect(readdirSync(w.dir)).toEqual([AGENDA_FILE]);
  fail = false;
  await w.write(snapshot('B'));
  expect(w.title()).toBe('B');
});

test('on Windows a file that is held for a moment is waited for, and no longer', async () => {
  const { rename } = await import('node:fs/promises');
  const waits: number[] = [];
  let busy = 2;
  const w = setUp({
    platform: 'win32',
    sleep: async (ms) => {
      waits.push(ms);
    },
    rename: (from, to) =>
      busy-- > 0 ? Promise.reject(Object.assign(new Error('x'), { code: 'EBUSY' })) : rename(from, to),
  });
  await w.write(snapshot('A'));
  expect(w.errors).toEqual([]);
  expect(w.title()).toBe('A');
  expect(waits).toEqual([20, 40]);
  busy = 100;
  await w.write(snapshot('B'));
  expect(w.errors).toEqual(['EBUSY']);
  expect(waits).toHaveLength(7);
});

test('elsewhere a file is not waited for', async () => {
  const waits: number[] = [];
  const w = setUp({
    platform: 'darwin',
    sleep: async (ms) => {
      waits.push(ms);
    },
    rename: () => Promise.reject(Object.assign(new Error('x'), { code: 'EBUSY' })),
  });
  await w.write(snapshot('A'));
  expect(w.errors).toEqual(['EBUSY']);
  expect(waits).toEqual([]);
});

test('with too many, those nearest to now are kept, and until says where what comes stops being whole', () => {
  const hour = (h: number, title: string) =>
    event(
      title,
      new Date(Date.parse('2026-11-25T12:00:00Z') + h * 3_600_000).toISOString(),
      new Date(Date.parse('2026-11-25T12:30:00Z') + h * 3_600_000).toISOString(),
    );
  const past = Array.from({ length: 600 }, (_, i) => hour(-1 - i / 100, `past${i}`));
  const ahead = Array.from({ length: 600 }, (_, i) => hour(i / 100, `ahead${i}`));
  const found = agendaSnapshot([...past, ...ahead], { writtenAt: AT, until: UNTIL, now: AT });
  const titles = found.events.map((e) => e.title);
  expect(titles.filter((t) => t.startsWith('ahead'))).toHaveLength(600);
  expect(titles.filter((t) => t.startsWith('past'))).toHaveLength(400);
  expect(titles).toContain('past0');
  expect(titles).not.toContain('past599');
  expect(found.until).toBe(UNTIL.toISOString());
  const more = Array.from({ length: 1200 }, (_, i) => hour(i / 100, `x${i}`));
  const cut = agendaSnapshot(more, { writtenAt: AT, until: UNTIL, now: AT });
  expect(cut.events).toHaveLength(1000);
  expect(cut.until).toBe(more[1000]?.start && new Date(more[1000].start).toISOString());
  expect(cut.events.map((e) => e.start)).toEqual([...cut.events.map((e) => e.start)].sort());
});

test('at quit the file is written before the call returns, and a write under way does not follow it', async () => {
  let go = () => {};
  const { rename } = await import('node:fs/promises');
  const w = setUp({
    rename: async (from, to) => {
      await new Promise<void>((resolve) => {
        go = resolve;
      });
      return rename(from, to);
    },
  });
  const late = w.write(snapshot('Late'));
  await new Promise((resolve) => setTimeout(resolve, 20));
  w.writeNow(snapshot('Quit'));
  expect(w.title()).toBe('Quit');
  if (process.platform !== 'win32') expect(statSync(w.path).mode & 0o777).toBe(0o600);
  go();
  await late;
  expect(w.title()).toBe('Quit');
  await w.write(snapshot('After'));
  expect(w.title()).toBe('Quit');
  expect(readdirSync(w.dir)).toEqual([AGENDA_FILE]);
});

test('what writes that were cut off left behind is removed at the start', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-agenda-'));
  const left = '.agenda-01234567-89ab-cdef-0123-456789abcdef.tmp';
  writeFileSync(join(dir, left), 'x');
  writeFileSync(join(dir, 'other.tmp'), 'x');
  createSnapshotWriter({ path: join(dir, AGENDA_FILE), onError: () => {} });
  // Waited for, not timed: on a loaded machine the removal took longer than the 50 ms this waited before.
  await expect.poll(() => readdirSync(dir), { timeout: 5000 }).toEqual(['other.tmp']);
});

test('a write at quit that fails leaves the old file and no temporary one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-agenda-'));
  const path = join(dir, AGENDA_FILE);
  writeFileSync(path, 'old');
  const errors: string[] = [];
  const { writeNow } = createSnapshotWriter({
    path,
    onError: (code) => errors.push(code),
    sync: {
      rename: () => {
        throw Object.assign(new Error('x'), { code: 'EIO' });
      },
    },
  });
  writeNow(snapshot('A'));
  expect(errors).toEqual(['EIO']);
  expect(readdirSync(dir)).toEqual([AGENDA_FILE]);
  expect(readFileSync(path, 'utf8')).toBe('old');
});

// ---- Fix round 2 ----

test.each([
  'mailto:ana@example.com',
  'javascript:alert(1)',
  'slack:open',
  'whatsapp:call',
  'gotomeeting:join?id=1',
  'ciscowebex:join',
  '192.168.1.10/meet',
  'zoom\u3002us/j/123',
  'https%3A%2F%2Fzoom.us%2Fj%2F123',
  'Room 2, tel:+5511999999999',
])('a location with a link of any form is left out: %s', (location) => {
  expect(
    agendaSnapshot([{ ...full, location }], { writtenAt: AT, until: UNTIL, now: AT }).events[0],
  ).not.toHaveProperty('location');
});

test.each([
  'Room 3: 2nd floor',
  'Lobby: 2nd floor',
  'Rooms A:1 and B:2',
  '10:30 in the lobby',
  'Sala 4:',
  'Floor 2: room 3',
  'Building A, 5th floor',
])('a place with a colon is kept: %s', (location) => {
  expect(
    agendaSnapshot([{ ...full, location }], { writtenAt: AT, until: UNTIL, now: AT }).events[0],
  ).toMatchObject({
    location,
  });
});

test('an event whose texts are no texts is left out and counted, the others are written', () => {
  const odd = [
    { ...full, id: 'a', location: 42 },
    { ...full, id: 'b', title: { text: 'x' } },
    { ...full, id: 'c', organizer: { name: 1 } },
    { ...full, id: 'd' },
  ] as unknown as CalendarEvent[];
  const found = agendaSnapshot(odd, { writtenAt: AT, until: UNTIL, now: AT });
  expect(found.events.map((e) => e.id)).toEqual(['d']);
  expect(found.skipped).toBe(3);
  expect(agendaSnapshot([full], { writtenAt: AT, until: UNTIL, now: AT })).not.toHaveProperty('skipped');
});

test.each(['EBUSY', 'EPERM'])(
  'on Windows the write at quit waits for a file held (%s), within a second',
  (code) => {
    const dir = mkdtempSync(join(tmpdir(), 'anotacai-agenda-'));
    const path = join(dir, AGENDA_FILE);
    const waits: number[] = [];
    let busy = 2;
    const errors: string[] = [];
    const { writeNow } = createSnapshotWriter({
      path,
      onError: (c) => errors.push(c),
      disk: { platform: 'win32' },
      sync: {
        sleep: (ms) => waits.push(ms),
        rename: (from, to) => {
          if (busy-- > 0) throw Object.assign(new Error('x'), { code });
          renameSync(from, to);
        },
      },
    });
    writeNow(snapshot('A'));
    expect(errors).toEqual([]);
    expect(JSON.parse(readFileSync(path, 'utf8')).events[0].title).toBe('A');
    expect(waits).toEqual([20, 40]);
    busy = 100;
    const again = createSnapshotWriter({
      path,
      onError: (c) => errors.push(c),
      disk: { platform: 'win32' },
      sync: {
        sleep: (ms) => waits.push(ms),
        rename: () => {
          throw Object.assign(new Error('x'), { code });
        },
      },
    });
    again.writeNow(snapshot('B'));
    expect(errors).toEqual([code]);
    expect(waits.slice(2).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1000);
    expect(readdirSync(dir)).toEqual([AGENDA_FILE]);
  },
);

test('elsewhere the write at quit does not wait', () => {
  const dir = mkdtempSync(join(tmpdir(), 'anotacai-agenda-'));
  const waits: number[] = [];
  const errors: string[] = [];
  const { writeNow } = createSnapshotWriter({
    path: join(dir, AGENDA_FILE),
    onError: (c) => errors.push(c),
    disk: { platform: 'darwin' },
    sync: {
      sleep: (ms) => waits.push(ms),
      rename: () => {
        throw Object.assign(new Error('x'), { code: 'EBUSY' });
      },
    },
  });
  writeNow(snapshot('A'));
  expect([errors, waits]).toEqual([['EBUSY'], []]);
});

test('what is written is what the MCP server reads, at its name and its size', () => {
  expect(AGENDA_FILE).toBe(READ_FILE);
  const odd = { ...full, id: 'odd', location: 1 } as unknown as CalendarEvent;
  const allDayToo = {
    ...full,
    id: 'day',
    isAllDay: true,
    start: '2026-11-25T00:00:00+00:00',
    end: '2026-11-26T00:00:00+00:00',
  };
  const many = Array.from({ length: 1500 }, (_, i) => ({ ...full, id: `e${i}` }));
  for (const events of [[full, allDayToo, odd], many, []]) {
    const written = agendaSnapshot(events, { writtenAt: AT, until: UNTIL, now: AT });
    const read = parseAgenda(`${JSON.stringify(written)}\n`);
    expect(read).toBeDefined();
    expect(read?.events).toEqual(written.events);
    expect(written.events.length).toBeLessThanOrEqual(MAX_AGENDA_EVENTS);
  }
});

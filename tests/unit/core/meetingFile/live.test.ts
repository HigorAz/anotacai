import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { normalizeEventKitEvent } from '../../../../src/core/calendar/event.ts';
import { createDigestRunner, meetingFileHook } from '../../../../src/core/claude/digestRunner.ts';
import { recentManual } from '../../../../src/core/display/namePrompt.ts';
import { parseMeeting, renderTranscript } from '../../../../src/core/meetingFile/format.ts';
import { createIndexKeeper } from '../../../../src/core/meetingFile/indexKeeper.ts';
import {
  createKeptDelivery,
  createMeetingFiles,
  deliverKept,
  KEPT_FILE,
  keptSessions,
  LANGUAGE_WRITE_MS,
  type LiveSession,
  type MeetingFilesDeps,
  type MeetingWarning,
  meetingPhrases,
  meetingsFolderOf,
  notDeliveredText,
  RENDER_MS,
  speakersOf,
} from '../../../../src/core/meetingFile/live.ts';
import { readOwnedSection } from '../../../../src/core/meetingFile/sections.ts';
import type { WriterIo } from '../../../../src/core/meetingFile/writer.ts';
import { realDisk } from '../../../../src/core/recording/disk.ts';
import { readManifest } from '../../../../src/core/recording/manifest.ts';
import {
  createSessionDir,
  holdSession,
  isHeld,
  markSession,
  releaseSession,
} from '../../../../src/core/recording/sessionDir.ts';
import { Journal, readJournal } from '../../../../src/core/stt/journal.ts';
import { markEchoedPhrases, mergeChannels } from '../../../../src/core/transcript/merge.ts';
import type { CalendarEvent, Phrase, SessionMeta, VocabEntry } from '../../../../src/shared/types.ts';

const STARTED = '2026-11-24T15:00:00-03:00';
const META: SessionMeta = {
  sessionId: '20261124-150000-a1b2c3',
  dir: '',
  startedAt: STARTED,
  title: 'Ad hoc call',
  source: 'adhoc',
  finished: false,
  transcribed: false,
};
const EVENT: CalendarEvent = {
  id: 'uid-1:2026-11-24T18:00:00Z',
  providerId: 'eventkit',
  calendarId: 'cal-1',
  seriesId: 'series-1',
  title: 'Client Cadence',
  start: '2026-11-24T15:00:00-03:00',
  end: '2026-11-24T15:30:00-03:00',
  isAllDay: false,
  status: 'confirmed',
  myResponse: 'accepted',
  organizer: { name: 'Ana Souza', email: 'ana@example.com' },
  attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }, { name: 'Bruno Lima' }],
  attendeesKnown: true,
  joinUrl: 'https://meet.example.com/abc',
  platform: 'teams',
};
const ECHOED = 'vamos revisar o contrato da empresa amanhã cedo';
// In the order the transcription makes them: each channel in time order.
const PHRASES: Phrase[] = [
  { channel: 'me', start: 2, end: 4, text: 'bom dia, o anotassai grava tudo' },
  { channel: 'others', start: 5, end: 8, text: 'we will send the report tomorrow' },
  { channel: 'others', start: 20, end: 26, text: ECHOED },
  { channel: 'me', start: 20.1, end: 25.9, text: ECHOED },
];
const VOCAB: VocabEntry[] = [{ term: 'Anotaçaí', mishearings: ['anotassai'] }];
// The phrases as the file should hold them: the vocabulary applied and the echo marked. The lines are what the real
// writer makes of them (format.test.ts checks the form of a line).
const KEPT: Phrase[] = [
  { ...(PHRASES[0] as Phrase), text: 'bom dia, o Anotaçaí grava tudo' },
  PHRASES[1] as Phrase,
  PHRASES[2] as Phrase,
  { ...(PHRASES[3] as Phrase), echo: true },
];
const FINAL_LINES = renderTranscript(STARTED, KEPT);
const FIRST_LINE = renderTranscript(STARTED, KEPT.slice(0, 1));

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0))
    rmSync(r, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** What the transcription gives at the end: the journal by time, echoes marked (core/stt/service.ts). */
const fromJournal = (dir: string): Phrase[] => markEchoedPhrases(mergeChannels(readJournal(dir)));

function world(
  options: {
    folder?: 'there' | 'missing';
    isDefault?: boolean;
    io?: Partial<WriterIo>;
    keepFails?: boolean;
    isHeld?: (dir: string) => boolean;
    vocab?: VocabEntry[];
    events?: CalendarEvent[];
    finished?: MeetingFilesDeps['finished'];
    filesChanged?: MeetingFilesDeps['filesChanged'];
    retitled?: MeetingFilesDeps['retitled'];
    leftOut?: MeetingFilesDeps['leftOut'];
    session?: MeetingFilesDeps['session'];
    /** The zone of the computer; São Paulo when not given. */
    zone?: string;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-live-'));
  roots.push(root);
  const folder = join(root, 'notes', 'meetings');
  if (options.folder !== 'missing') mkdirSync(folder, { recursive: true });
  const sessions = join(root, 'sessions');
  let now = 0;
  const day = { ms: Date.parse('2026-11-25T12:00:00Z') };
  const fronts = new Map<string, unknown>();
  let saves = 0; // of the front kept with the session
  const notes = new Map<string, { at: number; told: boolean }>();
  let timers: { at: number; then: () => void; live: boolean }[] = [];
  const warnings: MeetingWarning[] = [];
  const kept = new Map<string, string>();
  const deps: MeetingFilesDeps = {
    folder: () => ({ path: folder, isDefault: options.isDefault ?? false }),
    ...(options.io && { writerIo: options.io }),
    journal: (dir) => readJournal(dir),
    session:
      options.session ??
      ((dir) => {
        const m = readManifest(dir, realDisk);
        return m && { ...m, dir };
      }),
    event: (id) => (options.events ?? []).find((e) => e.id === id),
    vocabulary: () => options.vocab ?? VOCAB,
    summaries: () => 'ask',
    timeZone: () => options.zone ?? 'America/Sao_Paulo',
    isHeld: options.isHeld ?? isHeld,
    keep(dir, text) {
      if (options.keepFails) throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      kept.set(dir, text);
    },
    kept: (dir) => kept.get(dir),
    saveFront: (dir, saved) => {
      saves++;
      fronts.set(dir, structuredClone(saved));
    },
    savedFront: (dir) => structuredClone(fronts.get(dir)) as ReturnType<MeetingFilesDeps['savedFront']>,
    deliveryNote: (dir) => notes.get(dir),
    noteDelivery: (dir, note) => void notes.set(dir, note),
    now: () => day.ms,
    dropKept: (dir) => void kept.delete(dir),
    warn: (w) => void warnings.push(w),
    ...(options.finished && { finished: options.finished }),
    ...(options.filesChanged && { filesChanged: options.filesChanged }),
    ...(options.retitled && { retitled: options.retitled }),
    ...(options.leftOut && { leftOut: options.leftOut }),
    dirOf: (id) => join(sessions, id),
    after(ms, then) {
      const timer = { at: now + ms, then, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  };
  let files = createMeetingFiles(deps);

  function begin(over: Partial<SessionMeta> = {}, event?: CalendarEvent) {
    const meta = { ...META, ...over };
    const dir = createSessionDir(sessions, meta);
    const journal = new Journal(dir);
    const session: LiveSession = { ...meta, dir };
    files.started(session, event);
    return { dir, journal, id: meta.sessionId };
  }
  /** Time goes on by `ms`, running what comes due on the way and waiting for the writes. */
  async function pass(ms: number) {
    const end = now + ms;
    await files.settled();
    for (;;) {
      const due = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      due.live = false;
      due.then();
      await files.settled();
    }
    now = end;
    timers = timers.filter((t) => t.live);
  }
  const markdown = (): string[] =>
    existsSync(folder) ? readdirSync(folder).filter((n) => n.endsWith('.md')) : [];
  const theFile = (): string => {
    const names = markdown();
    expect(names).toHaveLength(1);
    return join(folder, names[0] ?? '');
  };
  return {
    root,
    folder,
    warnings,
    kept,
    fronts: (dir: string) => fronts.get(dir) as ReturnType<MeetingFilesDeps['savedFront']>,
    saves: () => saves,
    forgetFront: (dir: string) => void fronts.delete(dir),
    day,
    begin,
    pass,
    markdown,
    theFile,
    text: () => readFileSync(theFile(), 'utf8'),
    transcript: () => readOwnedSection(readFileSync(theFile(), 'utf8'), 'Transcript'),
    pending: () => timers.filter((t) => t.live).length,
    get files() {
      return files;
    },
    /** The app is gone without a word: a new one starts with nothing in memory. */
    crash() {
      timers = [];
      files = createMeetingFiles(deps);
    },
  };
}

describe('the one other person of a meeting of two, kept with the session', () => {
  // What EventKit gives of an invite, through the app's reader. The owner is Bia Lima, a guest of Ana Souza.
  const guests = (...more: { name: string; email: string }[]): CalendarEvent => invited(more);
  const invited = (more: { name: string; email: string }[], groupGuest?: boolean): CalendarEvent =>
    normalizeEventKitEvent({
      ...(groupGuest !== undefined && { groupGuest }),
      externalId: 'two@example.com',
      isRecurring: false,
      occurrenceStart: EVENT.start,
      title: 'Ana / Bia',
      start: EVENT.start,
      end: EVENT.end,
      isAllDay: false,
      status: 'confirmed',
      myStatus: 'accepted',
      iAmOrganizer: false,
      organizer: { name: 'Ana Souza', email: 'ana@example.com' },
      attendees: [
        { name: 'Ana Souza', email: 'ana@example.com' },
        { name: 'Bia Lima', email: 'bia@example.com' },
        ...more,
      ],
      calendarId: 'cal-1',
      calendarName: 'Work',
    });
  const start = (w: ReturnType<typeof world>, event: CalendarEvent) =>
    w.begin({ source: 'calendar', title: event.title, eventId: event.id }, event);

  test('it is kept from the start and through every later save, and is no key of the file', async () => {
    const two = guests();
    const w = world({ events: [two] });
    const { dir, journal, id } = start(w, two);
    expect(w.fronts(dir)?.other).toBe('Ana Souza');
    for (const p of PHRASES) journal.append(p);
    await w.pass(RENDER_MS);
    await w.files.finish(id, dir, fromJournal(dir));
    expect(w.saves()).toBeGreaterThan(1);
    expect(w.fronts(dir)).toMatchObject({ made: true, other: 'Ana Souza' });
    expect(w.text()).not.toMatch(/^other:/m);
    expect(Object.keys(parseMeeting(w.text()).front)).not.toContain('other');
  });

  test('a meeting of three, and a recording without an event, keep none', async () => {
    const three = guests({ name: 'Rui Lima', email: 'rui@example.com' });
    const w = world({ events: [three] });
    const meeting = start(w, three);
    await w.pass(0);
    expect(w.fronts(meeting.dir)).toMatchObject({ made: true });
    expect(w.fronts(meeting.dir)).not.toHaveProperty('other');
    const adhoc = world();
    const { dir } = adhoc.begin();
    await adhoc.pass(0);
    expect(adhoc.fronts(dir)).not.toHaveProperty('other');
  });

  test('after a crash it is what was kept at the start, also when the event has a third person by now', async () => {
    const two = guests();
    const events = [two];
    const w = world({ events });
    const { dir, journal, id } = start(w, two);
    for (const p of PHRASES) journal.append(p);
    // Gone before the file was made: the next run makes it, and keeps the front again as it does.
    expect(w.fronts(dir)).toMatchObject({ made: false, other: 'Ana Souza' });
    w.crash();
    events[0] = { ...guests({ name: 'Rui Lima', email: 'rui@example.com' }), id: two.id };
    await w.files.finish(id, dir, fromJournal(dir));
    expect(w.fronts(dir)).toMatchObject({ made: true, other: 'Ana Souza' });
  });

  test('after a crash a session that kept none gets none from the event as it is now', async () => {
    const three = guests({ name: 'Rui Lima', email: 'rui@example.com' });
    const events = [three];
    const w = world({ events });
    const { dir, journal, id } = start(w, three);
    for (const p of PHRASES) journal.append(p);
    expect(w.fronts(dir)).toMatchObject({ made: false });
    w.crash();
    events[0] = { ...guests(), id: three.id };
    await w.files.finish(id, dir, fromJournal(dir));
    expect(w.fronts(dir)).toMatchObject({ made: true });
    expect(w.fronts(dir)).not.toHaveProperty('other');
  });

  test('a guest that is a group address is kept as that, through every save and a crash, and gives no name', async () => {
    // The helper says that the one guest beside the owner's entry is a list.
    const team = [{ name: 'Team', email: 'team@example.com' }];
    const listed = invited(team, true);
    const events = [listed];
    const w = world({ events });
    const { dir, journal, id } = start(w, listed);
    for (const p of PHRASES) journal.append(p);
    expect(w.fronts(dir)).toMatchObject({ made: false, group: true });
    expect(w.fronts(dir)).not.toHaveProperty('other');
    // Gone before the file was made, and the event says no group by now: what was kept at the start stands.
    w.crash();
    events[0] = { ...invited(team), id: listed.id };
    await w.files.finish(id, dir, fromJournal(dir));
    expect(w.saves()).toBeGreaterThan(1);
    expect(w.fronts(dir)).toMatchObject({ made: true, group: true });
    // Beside the front, never in it: the file gets no such key.
    expect(w.fronts(dir)?.front).not.toHaveProperty('group');
  });

  test('both are still kept when the meeting was kept in app data and goes into the folder later', async () => {
    const two = guests();
    const listed = { ...invited([{ name: 'Team', email: 'team@example.com' }], true), id: 'listed' };
    for (const [event, kept] of [
      [two, { other: 'Ana Souza' }],
      [listed, { group: true }],
    ] as const) {
      const w = world({ folder: 'missing', events: [event] });
      const { dir, journal, id } = start(w, event);
      for (const p of PHRASES) journal.append(p);
      await w.files.finish(id, dir, fromJournal(dir));
      expect(w.kept.has(dir)).toBe(true);
      // The folder is there at the next launch: the file is made there, and the front is kept again.
      mkdirSync(w.folder, { recursive: true });
      w.crash();
      const before = w.saves();
      expect(await w.files.deliver(dir)).toBe(true);
      expect(w.saves()).toBeGreaterThan(before);
      expect(w.fronts(dir)).toMatchObject({ made: true, ...kept });
    }
  });

  test('an event without a group, and a recording without an event, keep no such word', async () => {
    const three = guests({ name: 'Rui Lima', email: 'rui@example.com' });
    const events = [three];
    const w = world({ events });
    const { dir, journal, id } = start(w, three);
    for (const p of PHRASES) journal.append(p);
    expect(w.fronts(dir)).not.toHaveProperty('group');
    // Nor after a crash from the event as it is now.
    w.crash();
    events[0] = { ...invited([{ name: 'Team', email: 'team@example.com' }], true), id: three.id };
    await w.files.finish(id, dir, fromJournal(dir));
    expect(w.fronts(dir)).toMatchObject({ made: true });
    expect(w.fronts(dir)).not.toHaveProperty('group');
    const adhoc = world();
    const made = adhoc.begin();
    await adhoc.pass(0);
    expect(adhoc.fronts(made.dir)).not.toHaveProperty('group');
  });
});

describe('the hour of a calendar meeting is the hour of this computer', () => {
  // The fault of 2026-12-02: a meeting at 13:00 here, invited from eight hours west, was filed as 0800.
  const from = (start: string, end: string): CalendarEvent => ({ ...EVENT, start, end });

  test('an invite made in another zone: the name of the file and its start and end say the hour here', async () => {
    const event = from('2026-11-24T10:00:00-08:00', '2026-11-24T10:30:00-08:00');
    const w = world({ events: [event] });
    const { dir } = w.begin({ source: 'calendar', title: event.title, eventId: event.id }, event);
    await w.pass(0);
    expect(w.markdown()).toEqual(['2026-11-24 1500 Client Cadence.md']);
    const { front } = parseMeeting(w.text());
    expect(front.start).toBe('2026-11-24T15:00:00-03:00');
    expect(front.end).toBe('2026-11-24T15:30:00-03:00');
    // The same instants as the invite's.
    expect(Date.parse(front.start)).toBe(Date.parse(event.start));
    expect(Date.parse(front.end ?? '')).toBe(Date.parse(event.end));
    // What is kept with the session says the same, so a later render gives the file the same name.
    expect(w.fronts(dir)?.front).toMatchObject({ start: front.start, end: front.end });
  });

  test('a time in UTC that is the day before here: the day of the file is the day here', async () => {
    const event = from('2026-11-25T01:00:00Z', '2026-11-25T02:00:00Z');
    const w = world({ events: [event] });
    w.begin({ source: 'calendar', title: event.title, eventId: event.id }, event);
    await w.pass(0);
    expect(w.markdown()).toEqual(['2026-11-24 2200 Client Cadence.md']);
    expect(parseMeeting(w.text()).front).toMatchObject({
      start: '2026-11-24T22:00:00-03:00',
      end: '2026-11-24T23:00:00-03:00',
    });
  });

  test('the zone of the computer decides, whatever it is', async () => {
    const w = world({ events: [EVENT], zone: 'Asia/Tokyo' });
    w.begin({ source: 'calendar', title: EVENT.title, eventId: EVENT.id }, EVENT);
    await w.pass(0);
    expect(w.markdown()).toEqual(['2026-11-25 0300 Client Cadence.md']);
    expect(parseMeeting(w.text()).front.start).toBe('2026-11-25T03:00:00+09:00');
  });

  test('a zone that cannot be read leaves the times as the invite has them', async () => {
    const event = from('2026-11-24T10:00:00-08:00', '2026-11-24T10:30:00-08:00');
    const w = world({ events: [event], zone: 'Nowhere/Nothing' });
    w.begin({ source: 'calendar', title: event.title, eventId: event.id }, event);
    await w.pass(0);
    expect(parseMeeting(w.text()).front).toMatchObject({ start: event.start, end: event.end });
  });

  test('an event of a whole day is a date and keeps it: not the evening before, west of UTC', async () => {
    // As the app's own reader makes it of what EventKit gives (every source writes a whole day as midnight UTC).
    const event = normalizeEventKitEvent({
      externalId: 'day@example.com',
      isRecurring: false,
      occurrenceStart: '2026-11-24',
      title: 'Client Cadence',
      start: '2026-11-24',
      end: '2026-11-25',
      isAllDay: true,
      status: 'confirmed',
      myStatus: 'accepted',
      iAmOrganizer: true,
      attendees: [],
      calendarId: 'cal-1',
      calendarName: 'Work',
    });
    expect(event).toMatchObject({ isAllDay: true, start: '2026-11-24T00:00:00+00:00' });
    const w = world({ events: [event] });
    w.begin({ source: 'calendar', title: event.title, eventId: event.id }, event);
    await w.pass(0);
    expect(w.markdown()).toEqual(['2026-11-24 0000 Client Cadence.md']);
    expect(parseMeeting(w.text()).front).toMatchObject({ start: event.start, end: event.end });
  });

  test('a time that is no time once written here (the last hours of the year 9999) stays as the invite has it', async () => {
    const event = from('9999-12-31T23:30:00-12:00', '9999-12-31T23:45:00-12:00');
    const w = world({ events: [event] });
    w.begin({ source: 'calendar', title: event.title, eventId: event.id }, event);
    await w.pass(0);
    expect(w.markdown()).toEqual(['9999-12-31 2330 Client Cadence.md']);
    expect(parseMeeting(w.text()).front).toMatchObject({ start: event.start, end: event.end });
  });
});

test('the file is made at the start with the frontmatter of the calendar event and every section', async () => {
  const w = world();
  w.begin({ source: 'calendar', title: EVENT.title, eventId: EVENT.id }, EVENT);
  await w.pass(0);
  expect(w.markdown()).toEqual(['2026-11-24 1500 Client Cadence.md']);
  const text = w.text();
  expect(parseMeeting(text).front).toEqual({
    id: META.sessionId,
    title: 'Client Cadence',
    start: '2026-11-24T15:00:00-03:00',
    end: '2026-11-24T15:30:00-03:00',
    recording_start: STARTED,
    source: 'calendar',
    organizer: { name: 'Ana Souza', email: 'ana@example.com' },
    attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }, { name: 'Bruno Lima' }],
    join_url: 'https://meet.example.com/abc',
    platform: 'teams',
    languages: [],
    speakers: [],
    summary: 'pending',
    calendar_event_id: EVENT.id,
    series_id: 'series-1',
  });
  expect(text.match(/^## .*$/gm)).toEqual(['## Summary', '## Action items', '## My notes', '## Transcript']);
  expect(w.transcript()).toBe('');
  expect(w.warnings).toEqual([]);
});

test('an ad hoc recording gets a file from the recording itself', async () => {
  const w = world();
  w.begin();
  await w.pass(0);
  expect(w.markdown()).toEqual(['2026-11-24 1500 Ad hoc call.md']);
  expect(parseMeeting(w.text()).front).toMatchObject({
    id: META.sessionId,
    title: 'Ad hoc call',
    start: STARTED,
    source: 'adhoc',
    attendees: [],
  });
  expect(parseMeeting(w.text()).front).not.toHaveProperty('calendar_event_id');
});

// Transcript times count from the start of the recording, so the file keeps that start (recording_start) for every
// source: with it the clock time of a line can be worked out. `start` keeps its meaning: the event's for a meeting.
const LATE = '2026-11-24T15:07:30-03:00';
const clockOf = (base: string, line: string): string => {
  const [h = 0, m = 0, sec = 0] = (/^\[(\d+):(\d\d):(\d\d)\]/.exec(line)?.slice(1) ?? []).map(Number);
  return new Date(Date.parse(base) + ((h * 60 + m) * 60 + sec) * 1000).toISOString();
};
test.each([
  ['an ad hoc recording', {}, undefined, LATE],
  ['a video', { link: 'https://www.example.com/watch?v=1', app: 'Google Chrome' }, undefined, LATE],
  ['an imported file', { source: 'import' as const }, undefined, LATE],
  [
    'a calendar meeting',
    { source: 'calendar' as const, title: EVENT.title, eventId: EVENT.id },
    EVENT,
    EVENT.start,
  ],
])(
  '%s keeps the start of its recording in the frontmatter, from the first write on',
  async (_name, over, event, start) => {
    const w = world();
    const { dir, journal, id } = w.begin({ ...over, startedAt: LATE }, event);
    await w.pass(0);
    expect(parseMeeting(w.text()).front).toMatchObject({ start, recording_start: LATE });
    journal.append({ channel: 'me', start: 1, end: 2, text: 'oi' });
    await w.files.finish(id, dir, fromJournal(dir));
    expect(parseMeeting(w.text()).front).toMatchObject({ start, recording_start: LATE });
    expect(w.transcript()).toBe('[00:00:01] Me: oi');
  },
);

test('a calendar meeting recorded 7 minutes late: its start in the file tells the clock time of a line, the event start does not', async () => {
  const w = world();
  const startedAt = '2026-11-24T15:07:00-03:00'; // the event starts at 15:00
  const { dir, journal, id } = w.begin(
    { source: 'calendar', eventId: EVENT.id, title: EVENT.title, startedAt },
    EVENT,
  );
  journal.append({ channel: 'me', start: 65, end: 66, text: 'vamos começar' }); // said at 15:08:05
  await w.files.finish(id, dir, fromJournal(dir));
  const { front } = parseMeeting(w.text());
  const line = w.transcript();
  expect(line).toBe('[00:01:05] Me: vamos começar');
  const said = new Date(Date.parse('2026-11-24T15:08:05-03:00')).toISOString();
  expect(clockOf(front.recording_start ?? '', line)).toBe(said);
  expect(Date.parse(said) - Date.parse(clockOf(front.start, line))).toBe(7 * 60 * 1000);
});

test('a file of an older version, without the start of its recording, gets it when its Transcript is written again', async () => {
  const w = world();
  const { dir, journal, id } = w.begin({ startedAt: LATE });
  await w.pass(0);
  // As an older version made it: no recording_start, and clock times in the Transcript.
  const old = w.text().replace(/^recording_start: .*\n/m, '');
  writeFileSync(
    w.theFile(),
    old.replace('<!-- /anotacai:transcript -->', '[15:07:31] Me: oi\n<!-- /anotacai:transcript -->'),
  );
  expect(parseMeeting(readFileSync(w.theFile(), 'utf8')).front).not.toHaveProperty('recording_start');
  w.crash();
  w.forgetFront(dir); // and no front kept with the session either
  journal.append({ channel: 'me', start: 1, end: 2, text: 'oi' });
  // Transcribe again, or the catch-up after a crash: the end is written from the session's manifest.
  await w.files.finish(id, dir, fromJournal(dir));
  expect(parseMeeting(w.text()).front.recording_start).toBe(LATE);
  expect(w.transcript()).toBe('[00:00:01] Me: oi');
});

test("a video's recording keeps the page it was watched on and the app, and reads them back", async () => {
  const w = world();
  w.begin({
    title: 'Keynote 2026 - YouTube',
    link: 'https://www.example.com/watch?v=1',
    app: 'Google Chrome',
  });
  await w.pass(0);
  const front = parseMeeting(w.text()).front;
  expect(front).toMatchObject({
    title: 'Keynote 2026 - YouTube',
    source: 'adhoc',
    link: 'https://www.example.com/watch?v=1',
    app: 'Google Chrome',
  });
  expect(w.text()).toMatch(/^link: https:\/\/www\.example\.com\/watch\?v=1$/m);
  expect(w.text()).toMatch(/^app: Google Chrome$/m);
});

test('the Transcript is rendered from the journal every 5 s while it records', async () => {
  const w = world();
  const { journal } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.pass(RENDER_MS - 1);
  expect(w.transcript()).toBe('');
  await w.pass(1);
  expect(w.transcript()).toBe(FIRST_LINE);
  journal.append(PHRASES[1] as Phrase);
  await w.pass(RENDER_MS);
  expect(w.transcript()).toBe(renderTranscript(STARTED, KEPT.slice(0, 2)));
  expect(w.pending()).toBe(1); // one timer at a time
});

test('the end renders it whole: channels merged, echoes marked and kept, vocabulary, languages', async () => {
  const w = world();
  const { journal, dir, id } = w.begin();
  for (const p of PHRASES) journal.append(p);
  await w.pass(RENDER_MS);
  await w.files.finish(id, dir, fromJournal(dir));
  expect(w.transcript()).toBe(FINAL_LINES);
  expect(parseMeeting(w.text()).front).toMatchObject({ languages: ['pt', 'en'], speakers: ['Me', 'Others'] });
  // Nothing more is written after the end.
  const after = w.text();
  journal.append({ channel: 'me', start: 40, end: 42, text: 'isso não entra mais' });
  await w.pass(RENDER_MS * 3);
  expect(w.text()).toBe(after);
  expect(w.pending()).toBe(0);
});

test('after a crash, finish from the journal gives the same file as the run without the crash', async () => {
  const whole = world();
  {
    const { journal, dir, id } = whole.begin(
      { source: 'calendar', eventId: EVENT.id, title: EVENT.title },
      EVENT,
    );
    for (const p of PHRASES) {
      journal.append(p);
      await whole.pass(RENDER_MS);
    }
    await whole.files.finish(id, dir, fromJournal(dir));
  }
  const cut = world({ events: [EVENT] });
  {
    const { journal, dir, id } = cut.begin(
      { source: 'calendar', eventId: EVENT.id, title: EVENT.title },
      EVENT,
    );
    journal.append(PHRASES[0] as Phrase);
    journal.append(PHRASES[1] as Phrase);
    await cut.pass(RENDER_MS);
    cut.crash();
    // The next run catches up from the journal: the rest of the phrases, then the end.
    const again = new Journal(dir);
    again.append(PHRASES[2] as Phrase);
    again.append(PHRASES[3] as Phrase);
    await cut.files.finish(id, dir, fromJournal(dir));
  }
  expect(cut.markdown()).toEqual(whole.markdown());
  expect(cut.text()).toBe(whole.text());
  expect(readOwnedSection(cut.text(), 'Transcript')).toBe(FINAL_LINES);
});

test('the owner edits My notes and a heading of their own while the transcript renders: both stay byte for byte', async () => {
  const w = world();
  const { journal, dir, id } = w.begin();
  await w.pass(0);
  const path = w.theFile();
  const mine =
    '## My notes\r\n\r\n- ask about the *contract*  \r\n- [ ] call Ana\r\n\r\n## Decisões\r\nKeep the price.\t\r\n\r\n';
  writeFileSync(path, w.text().replace('## My notes\n', mine));
  const ownerBody = (text: string) => text.slice(text.indexOf('## My notes'), text.indexOf('## Transcript'));
  const before = ownerBody(readFileSync(path, 'utf8'));
  for (const p of PHRASES) {
    journal.append(p);
    await w.pass(RENDER_MS);
    expect(ownerBody(w.text())).toBe(before);
  }
  await w.files.finish(id, dir, fromJournal(dir));
  expect(ownerBody(w.text())).toBe(before);
  expect(w.transcript()).toBe(FINAL_LINES);
});

test('a file the owner renames during the recording is still the one written', async () => {
  const w = world();
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.pass(RENDER_MS);
  const renamed = join(w.folder, 'Minha reunião.md');
  renameSync(w.theFile(), renamed);
  for (const p of PHRASES.slice(1)) journal.append(p);
  await w.pass(RENDER_MS);
  expect(w.markdown()).toEqual(['Minha reunião.md']);
  await w.files.finish(id, dir, fromJournal(dir));
  expect(w.markdown()).toEqual(['Minha reunião.md']);
  expect(readOwnedSection(readFileSync(renamed, 'utf8'), 'Transcript')).toBe(FINAL_LINES);
});

test('a held session writes nothing beyond what the owner typed, until the owner lifts the hold', async () => {
  const w = world();
  const { journal, dir, id } = w.begin();
  await w.pass(0);
  const path = w.theFile();
  writeFileSync(path, w.text().replace('## My notes\n', '## My notes\n\nnotes I typed\n'));
  const typed = readFileSync(path);
  holdSession(dir); // a never-record rule came while it recorded
  for (const p of PHRASES) {
    journal.append(p);
    await w.pass(RENDER_MS);
  }
  w.files.ended(id, true);
  await w.pass(RENDER_MS * 3);
  await w.files.finish(id, dir, fromJournal(dir));
  expect(readFileSync(path).equals(typed)).toBe(true);
  expect(w.pending()).toBe(0);
  // The owner keeps it: the catch-up writes it now.
  releaseSession(dir);
  await w.files.finish(id, dir, fromJournal(dir));
  expect(w.transcript()).toBe(FINAL_LINES);
  expect(w.text()).toContain('notes I typed');
});

test('a session held after lines were rendered loses them from the file', async () => {
  const w = world();
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.pass(RENDER_MS);
  expect(w.transcript()).not.toBe('');
  holdSession(dir); // the rule came after the recording, before its transcription
  await w.pass(RENDER_MS);
  expect(w.transcript()).toBe('');
  w.files.ended(id, true);
  await w.files.finish(id, dir, fromJournal(dir));
  expect(w.transcript()).toBe('');
  expect(parseMeeting(w.text()).front.languages).toEqual([]);
});

test('ended as held stops the rendering even before the disk says so', async () => {
  const w = world();
  const { journal, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.pass(RENDER_MS);
  w.files.ended(id, true);
  await w.pass(RENDER_MS);
  expect(w.transcript()).toBe('');
  expect(w.pending()).toBe(0);
});

test('a locked file on Windows is retried', async () => {
  let refusals = 0;
  const slept: number[] = [];
  const w = world({
    io: {
      platform: 'win32',
      async rename(from, to) {
        if (
          to.endsWith('.md') &&
          refusals < 2 &&
          existsSync(to) &&
          readFileSync(to, 'utf8').includes('## Transcript')
        ) {
          refusals++;
          throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        }
        await rename(from, to);
      },
      sleep: async (ms) => void slept.push(ms),
    },
  });
  const { journal } = w.begin();
  await w.pass(0);
  journal.append(PHRASES[0] as Phrase);
  await w.pass(RENDER_MS);
  expect(refusals).toBe(2);
  expect(slept).toEqual([50, 100]);
  expect(w.transcript()).toBe(FIRST_LINE);
  expect(w.warnings).toEqual([]);
});

test('missing folder: the transcript stays in app data and a warning is raised', async () => {
  const w = world({ folder: 'missing' });
  const { journal, dir, id } = w.begin();
  for (const p of PHRASES) journal.append(p);
  await w.pass(RENDER_MS * 2);
  expect(existsSync(w.folder)).toBe(false); // a folder the owner chose is never made
  expect(w.warnings).toEqual([{ code: 'folder-missing', sessionId: id, failure: 'folder-missing' }]);
  await w.files.finish(id, dir, fromJournal(dir));
  const kept = w.kept.get(dir) ?? '';
  expect(readOwnedSection(kept, 'Transcript')).toBe(FINAL_LINES);
  expect(parseMeeting(kept).front).toMatchObject({ id, languages: ['pt', 'en'] });
  expect(w.warnings.map((x) => x.code)).toEqual(['folder-missing', 'kept-in-app-data']);
  // Codes only: never the title.
  expect(JSON.stringify(w.warnings)).not.toContain(META.title);
});

test('a folder that comes back during the recording gets the file', async () => {
  const w = world({ folder: 'missing' });
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.pass(RENDER_MS);
  mkdirSync(w.folder, { recursive: true });
  await w.pass(RENDER_MS);
  expect(w.transcript()).toBe(FIRST_LINE);
  await w.files.finish(id, dir, fromJournal(dir));
  expect(w.kept.size).toBe(0);
});

test('the default folder is made when it is missing', async () => {
  const w = world({ folder: 'missing', isDefault: true });
  w.begin();
  await w.pass(0);
  expect(w.markdown()).toEqual(['2026-11-24 1500 Ad hoc call.md']);
  expect(w.warnings).toEqual([]);
});

test('a catch-up of an earlier run ends in the same writer: the file is made from the manifest', async () => {
  const w = world({ events: [EVENT] });
  const dir = createSessionDir(join(w.root, 'sessions'), {
    ...META,
    source: 'calendar',
    eventId: EVENT.id,
    title: EVENT.title,
    finished: true,
  });
  const journal = new Journal(dir);
  for (const p of PHRASES) journal.append(p);
  await w.files.finish(META.sessionId, dir, fromJournal(dir));
  expect(w.markdown()).toEqual(['2026-11-24 1500 Client Cadence.md']);
  expect(parseMeeting(w.text()).front).toMatchObject({
    id: META.sessionId,
    calendar_event_id: EVENT.id,
    attendees: EVENT.attendees,
    languages: ['pt', 'en'],
  });
  expect(w.transcript()).toBe(FINAL_LINES);
});

test('meetingPhrases applies the vocabulary to both channels and marks echoes after it', () => {
  const said = 'o anotassai grava tudo da reunião de hoje';
  const out = meetingPhrases(
    [
      { channel: 'others', start: 0, end: 6, text: said },
      { channel: 'me', start: 0.1, end: 5.9, text: said, echo: true },
      { channel: 'me', start: 10, end: 11, text: 'oi', echo: true },
    ],
    VOCAB,
  );
  expect(out.map((p) => [p.text, p.echo])).toEqual([
    ['o Anotaçaí grava tudo da reunião de hoje', undefined],
    ['o Anotaçaí grava tudo da reunião de hoje', true],
    ['oi', undefined],
  ]);
});

test('the start of each word follows the text through the vocabulary, the fillers and the echo marks', () => {
  const echoed = 'o anotassai grava tudo da reunião de hoje';
  const times = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5];
  const out = meetingPhrases(
    [
      { channel: 'others', start: 0, end: 6, text: echoed, words: times },
      // The microphone heard the same words through the speakers: marked, with its own times.
      { channel: 'me', start: 0.1, end: 5.9, text: echoed, words: times.map((t) => t + 0.25) },
      { channel: 'others', start: 7, end: 9, text: 'o power bi caiu', words: [0, 0.5, 1, 1.5] },
      // A filler of the other language, which a Portuguese meeting leaves out.
      { channel: 'others', start: 9.5, end: 10, text: 'yeah', words: [0.25] },
      { channel: 'me', start: 10, end: 11, text: 'oi', words: [0.25] },
      { channel: 'me', start: 12, end: 13, text: 'sem tempos' },
    ],
    [...VOCAB, { term: 'PowerBI', mishearings: ['power bi'] }],
    { language: 'pt' },
  );
  expect(out.map((p) => [p.text, p.echo, p.words])).toEqual([
    ['o Anotaçaí grava tudo da reunião de hoje', undefined, times],
    ['o Anotaçaí grava tudo da reunião de hoje', true, times.map((t) => t + 0.25)],
    ['o PowerBI caiu', undefined, [0, 0.5, 1.5]],
    ['oi', undefined, [0.25]],
    ['sem tempos', undefined, undefined],
  ]);
  expect(Object.hasOwn(out[4] ?? {}, 'words')).toBe(false);
});

test('a phrase that two voices share is shown as one phrase for each, cut after the vocabulary and the echo marks', () => {
  const heard = 'o anotassai grava tudo da reunião de hoje';
  const times = [0, 1, 2, 3, 4, 5, 6, 7];
  const out = meetingPhrases(
    [
      {
        channel: 'others',
        start: 0,
        end: 8,
        text: heard,
        words: times,
        speaker: 'Speaker 1',
        // The second voice begins at the word "tudo".
        voices: [
          { from: 0, speaker: 'Speaker 1' },
          { from: 3, speaker: 'Ana Souza' },
        ],
      },
      // The microphone heard all of it through the speakers: an echo of the whole phrase, across the two voices.
      { channel: 'me', start: 0.1, end: 7.9, text: heard },
      // A mishearing that runs across the change of voice is still found: the cut comes after the vocabulary.
      {
        channel: 'others',
        start: 10,
        end: 14,
        text: 'o power bi caiu',
        words: [0, 1, 2, 3],
        speaker: 'Ana Souza',
        voices: [
          { from: 0, speaker: 'Ana Souza' },
          { from: 2, speaker: 'Speaker 1' },
        ],
      },
      { channel: 'me', start: 11, end: 12, text: 'certo' },
    ],
    [...VOCAB, { term: 'PowerBI', mishearings: ['power bi'] }],
  );
  expect(
    out.map((p) => [p.start, p.channel === 'me' ? (p.echo ? 'echo' : 'Me') : p.speaker, p.text]),
  ).toEqual([
    [0, 'Speaker 1', 'o Anotaçaí grava'],
    [0.1, 'echo', 'o Anotaçaí grava tudo da reunião de hoje'],
    [3, 'Ana Souza', 'tudo da reunião de hoje'],
    [10, 'Ana Souza', 'o PowerBI'],
    [11, 'Me', 'certo'],
    [13, 'Speaker 1', 'caiu'],
  ]);
  for (const p of out) expect(p).not.toHaveProperty('voices');
});

/** The meetings the app is told of as finished. */
function told() {
  const starts: string[] = [];
  return { starts, finished: (meeting: { start: string }) => void starts.push(meeting.start) };
}

test('a finished file in the folder tells the app once, with the start of its meeting', async () => {
  const t = told();
  const w = world({ finished: t.finished });
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.pass(RENDER_MS * 3); // renders while it records tell nothing
  expect(t.starts).toEqual([]);
  await w.files.finish(id, dir, fromJournal(dir));
  expect(t.starts).toEqual([STARTED]);
});

test('the hook names the meeting by its id and its session folder, for the summary', async () => {
  const seen: unknown[] = [];
  const w = world({ finished: (meeting) => void seen.push(meeting) });
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.files.finish(id, dir, fromJournal(dir));
  expect(seen).toEqual([{ start: STARTED, id, dir }]);
});

test('a held session, a deleted file and a meeting kept in app data tell nothing', async () => {
  const t = told();
  const held = world({ finished: t.finished });
  const h = held.begin();
  h.journal.append(PHRASES[0] as Phrase);
  holdSession(h.dir);
  await held.files.finish(h.id, h.dir, fromJournal(h.dir));

  const gone = world({ finished: t.finished });
  const g = gone.begin();
  await gone.pass(0);
  rmSync(gone.theFile());
  await gone.files.finish(g.id, g.dir, fromJournal(g.dir));

  const away = world({ folder: 'missing', finished: t.finished });
  const a = away.begin();
  a.journal.append(PHRASES[0] as Phrase);
  await away.files.finish(a.id, a.dir, fromJournal(a.dir));
  expect(away.kept.has(a.dir)).toBe(true);
  expect(t.starts).toEqual([]);
  // Delivered later into the folder, it tells then.
  mkdirSync(away.folder, { recursive: true });
  expect(await away.files.deliver(a.dir)).toBe(true);
  expect(t.starts).toEqual([STARTED]);
});

test('a finished file reaches the daily digest and the index, through the hook the app gives', async () => {
  const daily = mkdtempSync(join(tmpdir(), 'anotacai-daily-'));
  roots.push(daily);
  let digest: ReturnType<typeof createDigestRunner> | undefined;
  const keeper = createIndexKeeper({ now: () => 0 });
  const hook = meetingFileHook({ keeper, digest: () => digest, now: () => new Date('2026-11-24T19:00:00Z') });
  const w = world({ finished: hook });
  digest = createDigestRunner({
    settings: () => ({ on: true, dailyFolder: daily, createFolder: false, meetingsFolder: w.folder }),
    zone: () => 'America/Sao_Paulo',
    index: (folder) => keeper.get(folder),
    tell: () => {},
    log: () => {},
  });
  expect((await keeper.get(w.folder)).meetings).toEqual([]); // held from before the recording
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.files.finish(id, dir, fromJournal(dir));
  await digest.meetingFinished(new Date('2026-11-24T19:00:00Z')); // waits for what the hook asked
  expect((await keeper.get(w.folder)).meetings.map((m) => m.id)).toEqual([id]);
  const note = readFileSync(join(daily, '2026-11-24.md'), 'utf8');
  expect(note).toContain('- 15:00 Ad hoc call');
});

test("the recent recordings follow the app's own file at once: made, stopped with no transcript, named, deleted", async () => {
  // The app's wiring (app.ts): the keeper is told by the meeting files, and the popover's list is built from it.
  // Its clock stands still, so only a tell builds the index again, never its 5 minutes.
  const keeper = createIndexKeeper({ now: () => 0 });
  const w = world({ filesChanged: () => keeper.changed() });
  const recent = async () =>
    recentManual(await keeper.get(w.folder), new Date('2026-11-24T19:00:00Z')).map((r) => r.title);
  expect(await recent()).toEqual([]); // held from before the recording, as the summaries ask for it at launch
  const { id } = w.begin();
  await w.pass(0);
  expect(w.markdown()).toHaveLength(1);
  expect(await recent()).toEqual(['Ad hoc call']);
  w.files.ended(id, false); // over with no transcript: nothing is finished, nothing tells of an end
  await w.pass(0);
  expect(await recent()).toEqual(['Ad hoc call']);
  expect((await w.files.rename(id, 'Call with the bank')).ok).toBe(true);
  expect(await recent()).toEqual(['Call with the bank']);
  const trash = join(w.root, 'trash');
  mkdirSync(trash);
  const moved = await w.files.trash(id, (path) => rename(path, join(trash, 'gone.md')));
  expect(moved.ok).toBe(true);
  expect(await recent()).toEqual([]);
});

test('a file the owner deletes during the recording is not made again, not even at the end', async () => {
  const w = world();
  const { journal, dir, id } = w.begin();
  await w.pass(0);
  rmSync(w.theFile());
  journal.append(PHRASES[0] as Phrase);
  await w.pass(RENDER_MS * 2);
  expect(w.markdown()).toEqual([]);
  // On disk as far as it goes: the journal stays in app data, and nothing waits to be delivered.
  expect(await w.files.finish(id, dir, fromJournal(dir))).toBe(true);
  expect(w.markdown()).toEqual([]);
  expect(w.kept.has(dir)).toBe(false);
  expect(w.warnings).toEqual([{ code: 'file-deleted', sessionId: id }]);
});

test('a hold that is lifted while the session is still known writes the end', async () => {
  const w = world();
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  holdSession(dir);
  await w.pass(RENDER_MS);
  expect(w.transcript()).toBe('');
  releaseSession(dir); // kept before the recording service said it ended
  for (const p of PHRASES.slice(1)) journal.append(p);
  await w.files.finish(id, dir, fromJournal(dir));
  expect(w.transcript()).toBe(FINAL_LINES);
});

test('the meetings folder is the one in the settings, or the default of the system, with its sync service', () => {
  expect(meetingsFolderOf({}, 'darwin', '/Users/ana')).toEqual({
    path: '/Users/ana/notes/meetings',
    isDefault: true,
  });
  expect(meetingsFolderOf({}, 'win32', 'C:\\Users\\ana')).toEqual({
    path: 'C:\\Users\\ana\\Anotacai\\meetings',
    isDefault: true,
  });
  expect(meetingsFolderOf({ meetingsFolder: '/Users/ana/Dropbox/notes' }, 'darwin', '/Users/ana')).toEqual({
    path: '/Users/ana/Dropbox/notes',
    isDefault: false,
    sync: 'Dropbox',
  });
  expect(
    meetingsFolderOf({ meetingsFolder: 'C:\\Users\\ana\\OneDrive\\meetings' }, 'win32', 'C:\\Users\\ana')
      .sync,
  ).toBe('OneDrive');
});

test('the end says whether it is on disk: in the folder, kept in app data, or neither', async () => {
  const there = world();
  const a = there.begin();
  a.journal.append(PHRASES[0] as Phrase);
  expect(await there.files.finish(a.id, a.dir, fromJournal(a.dir))).toBe(true);
  const missing = world({ folder: 'missing' });
  const b = missing.begin();
  b.journal.append(PHRASES[0] as Phrase);
  expect(await missing.files.finish(b.id, b.dir, fromJournal(b.dir))).toBe(true);
  expect(missing.kept.has(b.dir)).toBe(true);
  const nowhere = world({ folder: 'missing', keepFails: true });
  const c = nowhere.begin();
  c.journal.append(PHRASES[0] as Phrase);
  expect(await nowhere.files.finish(c.id, c.dir, fromJournal(c.dir))).toBe(false);
});

test('a meeting kept in app data goes into the folder once it is there again, and the copy goes after', async () => {
  const w = world({ folder: 'missing' });
  const { journal, dir, id } = w.begin();
  for (const p of PHRASES) journal.append(p);
  await w.files.finish(id, dir, fromJournal(dir));
  const copy = w.kept.get(dir);
  // Still missing at the next launch: nothing is made, the copy stays.
  w.crash();
  expect(await w.files.deliver(dir)).toBe(false);
  expect(w.kept.get(dir)).toBe(copy);
  mkdirSync(w.folder, { recursive: true });
  w.crash();
  expect(await w.files.deliver(dir)).toBe(true);
  expect(w.markdown()).toEqual(['2026-11-24 1500 Ad hoc call.md']);
  expect(w.transcript()).toBe(FINAL_LINES);
  expect(parseMeeting(w.text()).front).toMatchObject({
    id,
    languages: ['pt', 'en'],
    speakers: ['Me', 'Others'],
  });
  expect(w.kept.has(dir)).toBe(false);
  expect(await w.files.deliver(dir)).toBe(true); // nothing left to do
  expect(w.markdown()).toHaveLength(1);
});

test('a kept meeting whose file is in the folder already is written into it, never a second time', async () => {
  const w = world();
  const { journal, dir, id } = w.begin();
  await w.pass(0);
  const path = w.theFile();
  writeFileSync(path, w.text().replace('## My notes\n', '## My notes\n\nmine\n'));
  journal.append(PHRASES[0] as Phrase);
  // The end could not reach the folder then (it was away for a moment).
  const away = `${w.folder}-away`;
  renameSync(w.folder, away);
  await w.files.finish(id, dir, fromJournal(dir));
  renameSync(away, w.folder);
  expect(w.kept.has(dir)).toBe(true);
  // A copy that cannot be removed is delivered again at the next launch: still the same one file.
  for (let launch = 0; launch < 2; launch++) {
    w.crash();
    expect(await w.files.deliver(dir)).toBe(true);
  }
  expect(w.markdown()).toHaveLength(1);
  expect(w.transcript()).toBe(FIRST_LINE);
  expect(w.text()).toContain('mine');
});

test('a kept copy of the new form goes into an older file in the folder with the start of its recording', async () => {
  const w = world();
  const { journal, dir, id } = w.begin({ startedAt: LATE });
  await w.pass(0);
  // The file in the folder as an older version left it: no recording_start, a clock time in its Transcript.
  const path = w.theFile();
  writeFileSync(
    path,
    w
      .text()
      .replace(/^recording_start: .*\n/m, '')
      .replace('<!-- /anotacai:transcript -->', '[15:07:31] Me: old\n<!-- /anotacai:transcript -->'),
  );
  journal.append(PHRASES[0] as Phrase);
  const away = `${w.folder}-away`;
  renameSync(w.folder, away);
  await w.files.finish(id, dir, fromJournal(dir));
  renameSync(away, w.folder);
  const copy = w.kept.get(dir) ?? '';
  expect(parseMeeting(copy).front.recording_start).toBe(LATE);
  expect(parseMeeting(w.text()).front).not.toHaveProperty('recording_start');
  w.crash();
  expect(await w.files.deliver(dir)).toBe(true);
  expect(w.transcript()).toBe(FIRST_LINE);
  expect(parseMeeting(w.text()).front.recording_start).toBe(LATE);
});

test('a held recording that is kept after all has the start of its recording in its file', async () => {
  const w = world();
  const { journal, dir, id } = w.begin({ startedAt: LATE });
  holdSession(dir);
  await w.pass(RENDER_MS);
  // Made before the hold by an older version: without the key.
  writeFileSync(w.theFile(), w.text().replace(/^recording_start: .*\n/m, ''));
  journal.append(PHRASES[0] as Phrase);
  releaseSession(dir);
  await w.files.finish(id, dir, fromJournal(dir));
  expect(w.transcript()).toBe(FIRST_LINE);
  expect(parseMeeting(w.text()).front.recording_start).toBe(LATE);
});

test('a kept meeting of a held session is not delivered', async () => {
  const w = world({ folder: 'missing' });
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.files.finish(id, dir, fromJournal(dir));
  mkdirSync(w.folder, { recursive: true });
  holdSession(dir);
  expect(await w.files.deliver(dir)).toBe(false);
  expect(w.markdown()).toEqual([]);
  expect(w.kept.has(dir)).toBe(true);
});

test('a good end in the folder removes an older copy in app data', async () => {
  const w = world({ folder: 'missing' });
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.files.finish(id, dir, fromJournal(dir));
  mkdirSync(w.folder, { recursive: true });
  w.crash();
  expect(await w.files.finish(id, dir, fromJournal(dir))).toBe(true);
  expect(w.kept.has(dir)).toBe(false);
  expect(w.markdown()).toHaveLength(1);
});

test('a recording that ends without a transcript gets the last of its journal', async () => {
  const w = world();
  const { journal, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  w.files.ended(id, false); // no model: the end comes from a catch-up later
  await w.pass(0);
  expect(w.transcript()).toBe(FIRST_LINE);
  expect(w.pending()).toBe(0);
});

// Every place a render waits for the disk: the hold comes there.
const AWAITS = 4; // a read to find it, a flush, a read to compare, the rename
test.each(Array.from({ length: AWAITS }, (_, i) => i + 1))(
  'a hold that comes at disk step %i of a render leaves no transcript in the folder once that render is over',
  async (step) => {
    const at = { dir: '', calls: 0, armed: false, landed: false, written: 0 };
    const hit = () => {
      if (!at.armed || ++at.calls !== step) return;
      holdSession(at.dir);
      at.landed = true;
    };
    const w = world({
      io: {
        readFile: async (path) => {
          hit();
          return readFileSync(path);
        },
        rename: async (from, to) => {
          const after = at.landed;
          hit();
          await rename(from, to);
          if (after && readFileSync(to, 'utf8').includes('bom dia')) at.written++;
        },
        sync: async (file) => {
          hit();
          await file.sync();
        },
      },
    });
    const { journal, dir } = w.begin();
    at.dir = dir;
    await w.pass(0);
    journal.append(PHRASES[0] as Phrase);
    at.armed = true;
    await w.pass(RENDER_MS); // one render, and nothing else: no end, as after a crash
    expect(at.landed).toBe(true);
    expect(w.transcript()).toBe('');
    // Held before the change was made (the read that finds the file): nothing of the transcript is written.
    if (step === 1) expect(at.written).toBe(0);
  },
);

test('a catch-up after the event is gone still writes what the calendar said at the start', async () => {
  const w = world({ folder: 'missing' });
  const { journal, dir, id } = w.begin({ source: 'calendar', eventId: EVENT.id, title: EVENT.title }, EVENT);
  journal.append(PHRASES[0] as Phrase);
  await w.pass(RENDER_MS);
  w.crash(); // and the calendar no longer has the event (the world was made with none)
  mkdirSync(w.folder, { recursive: true });
  await w.files.finish(id, dir, fromJournal(dir));
  expect(parseMeeting(w.text()).front).toMatchObject({
    title: 'Client Cadence',
    end: EVENT.end,
    organizer: EVENT.organizer,
    attendees: EVENT.attendees,
    calendar_event_id: EVENT.id,
    series_id: 'series-1',
  });
});

test('a kept meeting that cannot be delivered is told once with its reason, and tried at most once a day', async () => {
  const w = world({ folder: 'missing' });
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.files.finish(id, dir, fromJournal(dir));
  mkdirSync(w.folder, { recursive: true });
  // Two files with its id: neither can be the one.
  const copy = w.kept.get(dir) ?? '';
  writeFileSync(join(w.folder, 'a.md'), copy);
  writeFileSync(join(w.folder, 'b.md'), copy);
  const told = () => w.warnings.filter((x) => x.code === 'not-delivered');
  w.crash();
  expect(await w.files.deliver(dir, { daily: true })).toBe(false);
  expect(told()).toEqual([{ code: 'not-delivered', sessionId: id, failure: 'duplicate-id' }]);
  // A day later it fails again: tried, and not told again.
  w.day.ms += 24 * 3600_000;
  w.crash();
  expect(await w.files.deliver(dir, { daily: true })).toBe(false);
  rmSync(join(w.folder, 'b.md'));
  // The same day: not tried again, so it still waits.
  w.crash();
  expect(await w.files.deliver(dir, { daily: true })).toBe(false);
  expect(w.kept.has(dir)).toBe(true);
  // A day later it is.
  w.day.ms += 24 * 3600_000;
  w.crash();
  expect(await w.files.deliver(dir, { daily: true })).toBe(true);
  expect(w.kept.has(dir)).toBe(false);
  expect(told()).toHaveLength(1);
});

test('one failure does not wait a day: the next try may come at once, and only the same reason twice waits', async () => {
  const w = world({ folder: 'missing' });
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.files.finish(id, dir, fromJournal(dir));
  w.crash();
  expect(await w.files.deliver(dir, { daily: true })).toBe(false); // folder-missing, once
  mkdirSync(w.folder, { recursive: true });
  const copy = w.kept.get(dir) ?? '';
  writeFileSync(join(w.folder, 'a.md'), copy);
  writeFileSync(join(w.folder, 'b.md'), copy);
  w.crash();
  expect(await w.files.deliver(dir, { daily: true })).toBe(false); // duplicate-id, another reason: tried
  expect(w.warnings.filter((x) => x.code === 'not-delivered')).toEqual([
    { code: 'not-delivered', sessionId: id, failure: 'duplicate-id' },
  ]);
  w.crash();
  expect(await w.files.deliver(dir, { daily: true })).toBe(false); // duplicate-id, the second time: tried
  rmSync(join(w.folder, 'b.md'));
  w.crash();
  expect(await w.files.deliver(dir, { daily: true })).toBe(false); // the same reason twice: waits a day
  w.crash();
  expect(await w.files.deliver(dir)).toBe(true); // a try that is not daily (the folder setting changed)
  expect(w.kept.has(dir)).toBe(false);
});

test('a kept meeting is delivered when its folder comes back: on a change of the folder setting and on the 6 h timer', async () => {
  const w = world({ folder: 'missing' });
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.files.finish(id, dir, fromJournal(dir));
  writeFileSync(join(dir, KEPT_FILE), w.kept.get(dir) ?? '');
  const asked: [string, unknown][] = [];
  let folder = w.folder;
  const spy = {
    deliver: (d: string, o?: { daily?: boolean }) => {
      asked.push([d, o]);
      return w.files.deliver(d, o);
    },
  };
  const kept = createKeptDelivery({ root: join(w.root, 'sessions'), files: spy, folder: () => folder });
  w.crash();
  await kept.timer(); // still missing
  expect(asked).toEqual([[dir, { daily: true }]]);
  await kept.settingsChanged(); // the same folder: nothing
  expect(asked).toHaveLength(1);
  mkdirSync(w.folder, { recursive: true }); // it comes back
  await kept.timer();
  expect(asked).toHaveLength(2);
  expect(w.transcript()).toBe(FIRST_LINE);
  // Another folder chosen: what is kept goes there at once, not daily.
  writeFileSync(join(dir, KEPT_FILE), w.kept.get(dir) ?? 'x');
  folder = join(w.root, 'elsewhere');
  await kept.settingsChanged();
  expect(asked.at(-1)).toEqual([dir, { daily: false }]);
});

test('a kept meeting still waiting for its folder is tried daily without a new notice', async () => {
  const w = world({ folder: 'missing' });
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.files.finish(id, dir, fromJournal(dir));
  for (let days = 0; days < 3; days++) {
    w.crash();
    expect(await w.files.deliver(dir, { daily: true })).toBe(false);
    w.day.ms += 24 * 3600_000;
  }
  expect(w.warnings.map((x) => x.code)).toEqual(['folder-missing', 'kept-in-app-data']);
});

test('keptSessions lists the sessions that hold a meeting kept in app data, and only them', () => {
  const root = mkdtempSync(join(tmpdir(), 'anotacai-kept-'));
  roots.push(root);
  const a = createSessionDir(root, { ...META, sessionId: '20261124-150000-aaaaaa' });
  createSessionDir(root, { ...META, sessionId: '20261124-150000-bbbbbb' });
  writeFileSync(join(a, KEPT_FILE), '---\n');
  mkdirSync(join(root, 'not-a-session'));
  expect(keptSessions(root)).toEqual([a]);
  expect(keptSessions(join(root, 'none'))).toEqual([]);
});

test('the notice of a kept meeting that cannot be delivered says why in plain words', () => {
  expect(notDeliveredText('duplicate-id')).toBe(
    'A meeting kept in Anotaçaí could not go into the meetings folder: two files there have its id.',
  );
  expect(notDeliveredText('marker-missing')).toBe(
    'A meeting kept in Anotaçaí could not go into the meetings folder: its file there was changed so that its Transcript cannot be found.',
  );
  expect(notDeliveredText(undefined)).toBe(
    'A meeting kept in Anotaçaí could not go into the meetings folder. It stays in Anotaçaí and is tried again tomorrow.',
  );
});

test('a hold that comes while a render looks for its file makes no new file', async () => {
  let asked = 0;
  let from = Number.POSITIVE_INFINITY;
  const w = world({ folder: 'missing', isHeld: () => ++asked >= from });
  const { journal } = w.begin();
  await w.pass(0); // no folder: no file
  mkdirSync(w.folder, { recursive: true });
  journal.append(PHRASES[0] as Phrase);
  from = asked + 2; // free when the render starts, held when it would make the file
  await w.pass(RENDER_MS);
  expect(w.markdown()).toEqual([]);
});

test('deliverKept delivers each kept meeting under the sessions folder once, daily, and says which wait', async () => {
  const w = world({ folder: 'missing' });
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.files.finish(id, dir, fromJournal(dir));
  writeFileSync(join(dir, KEPT_FILE), w.kept.get(dir) ?? '');
  const asked: [string, unknown][] = [];
  const files = {
    deliver: async (d: string, o?: { daily?: boolean }) => {
      asked.push([d, o]);
      return false;
    },
  };
  expect(await deliverKept(join(w.root, 'sessions'), files)).toEqual({ waiting: [dir] });
  expect(asked).toEqual([[dir, { daily: true }]]);
  mkdirSync(w.folder, { recursive: true });
  w.crash();
  expect(await deliverKept(join(w.root, 'sessions'), w.files)).toEqual({ waiting: [] });
  expect(w.transcript()).toBe(FIRST_LINE);
});

// A meeting kept in app data while the folder was away, its file still there: one delivery.
async function keptWhileAway(w: ReturnType<typeof world>) {
  const { journal, dir, id } = w.begin();
  await w.pass(0);
  journal.append(PHRASES[0] as Phrase);
  const away = `${w.folder}-away`;
  renameSync(w.folder, away);
  await w.files.finish(id, dir, fromJournal(dir));
  renameSync(away, w.folder);
  expect(w.kept.has(dir)).toBe(true);
  return { dir, id };
}

test.each(Array.from({ length: AWAITS }, (_, i) => i + 1))(
  'a hold that comes at disk step %i of a delivery leaves no transcript in the folder, and the copy stays',
  async (step) => {
    const at = { dir: '', calls: 0, armed: false, landed: false, written: 0 };
    const hit = () => {
      if (!at.armed || ++at.calls !== step) return;
      holdSession(at.dir);
      at.landed = true;
    };
    const w = world({
      io: {
        readFile: async (path) => {
          hit();
          return readFileSync(path);
        },
        rename: async (from, to) => {
          const after = at.landed;
          hit();
          await rename(from, to);
          if (after && readFileSync(to, 'utf8').includes('bom dia')) at.written++;
        },
        sync: async (file) => {
          hit();
          await file.sync();
        },
      },
    });
    const { dir } = await keptWhileAway(w);
    at.dir = dir;
    w.crash();
    at.armed = true;
    expect(await w.files.deliver(dir)).toBe(false);
    expect(at.landed).toBe(true);
    expect(w.transcript()).toBe('');
    expect(w.kept.has(dir)).toBe(true);
    if (step === 1) expect(at.written).toBe(0);
  },
);

test('a file made and deleted before a catch-up is not made by it: a recording that ended without a model', async () => {
  const w = world();
  const { journal, dir, id } = w.begin();
  journal.append(PHRASES[0] as Phrase);
  await w.pass(RENDER_MS);
  w.files.ended(id, false);
  await w.pass(0);
  rmSync(w.theFile());
  w.crash(); // the next launch catches it up once the model is there
  expect(await w.files.finish(id, dir, fromJournal(dir))).toBe(true);
  expect(w.markdown()).toEqual([]);
  expect(w.kept.has(dir)).toBe(false);
  expect(w.warnings).toEqual([{ code: 'file-deleted', sessionId: id }]);
});

test('a file deleted and then a crash: the catch-up does not make it again', async () => {
  const w = world();
  const { journal, dir, id } = w.begin();
  await w.pass(0);
  rmSync(w.theFile());
  journal.append(PHRASES[0] as Phrase);
  w.crash();
  expect(await w.files.finish(id, dir, fromJournal(dir))).toBe(true);
  expect(w.markdown()).toEqual([]);
  expect(w.warnings).toEqual([{ code: 'file-deleted', sessionId: id }]);
});

test('a kept meeting whose file was made and then deleted is not delivered into a new one', async () => {
  const w = world();
  const { dir, id } = await keptWhileAway(w);
  rmSync(w.theFile());
  w.crash();
  expect(await w.files.deliver(dir)).toBe(true);
  expect(w.markdown()).toEqual([]);
  expect(w.kept.has(dir)).toBe(false);
  expect(w.warnings.filter((x) => x.code === 'file-deleted')).toEqual([
    { code: 'file-deleted', sessionId: id },
  ]);
});

describe('rename: the owner names a manual recording', () => {
  test('during the stop: the file, the copies kept with the session and every later render keep the name', async () => {
    const told: [string, string][] = [];
    const w = world({ retitled: (dir, title) => void told.push([dir, title]) });
    const { journal, dir, id } = w.begin();
    for (const p of PHRASES) journal.append(p);
    await w.pass(RENDER_MS);
    expect(await w.files.rename(id, ' Call  with the bank ')).toMatchObject({ ok: true, changed: true });
    expect(w.markdown()).toEqual(['2026-11-24 1500 Call with the bank.md']);
    await w.pass(RENDER_MS);
    await w.files.finish(id, dir, fromJournal(dir));
    expect(w.markdown()).toEqual(['2026-11-24 1500 Call with the bank.md']);
    expect(parseMeeting(w.text()).front).toMatchObject({ id, title: 'Call with the bank', start: STARTED });
    expect(w.transcript()).toBe(FINAL_LINES);
    expect(w.fronts(dir)?.front.title).toBe('Call with the bank');
    expect(told).toEqual([[dir, 'Call with the bank']]);
  });

  test('a meeting keeps its name, and a name with nothing visible is not one', async () => {
    const w = world({ events: [EVENT] });
    const meeting = w.begin({ source: 'calendar', title: EVENT.title, eventId: EVENT.id }, EVENT);
    await w.pass(0);
    const before = w.markdown();
    expect(await w.files.rename(meeting.id, 'Another name')).toMatchObject({ ok: false, code: 'not-manual' });
    expect(w.markdown()).toEqual(before);
    const manual = world();
    const { id } = manual.begin();
    await manual.pass(0);
    expect(await manual.files.rename(id, ' \n ')).toMatchObject({ ok: false, code: 'invalid-field' });
    expect(manual.markdown()).toEqual(['2026-11-24 1500 Ad hoc call.md']);
  });

  test('a kept meeting with nothing else that says what it is: its own frontmatter decides, and a meeting is refused', async () => {
    const w = world({ folder: 'missing', events: [EVENT] });
    const { journal, dir, id } = w.begin(
      { source: 'calendar', title: EVENT.title, eventId: EVENT.id },
      EVENT,
    );
    for (const p of PHRASES) journal.append(p);
    await w.files.finish(id, dir, fromJournal(dir));
    const kept = w.kept.get(dir) ?? '';
    w.crash(); // nothing in memory of it
    w.forgetFront(dir);
    expect(await w.files.rename(id, 'Another name')).toMatchObject({ ok: false, code: 'not-manual' });
    expect(w.kept.get(dir)).toBe(kept);
  });

  test('a session folder that is gone does not undo the rename of the file', async () => {
    const w = world({
      retitled: () => {
        throw Object.assign(new Error('gone'), { code: 'ENOENT' });
      },
    });
    const { id } = w.begin();
    await w.pass(0);
    expect(await w.files.rename(id, 'Call with the bank')).toMatchObject({ ok: true, changed: true });
    expect(w.markdown()).toEqual(['2026-11-24 1500 Call with the bank.md']);
  });

  test('kept in app data: the kept file takes the name, and goes into the folder under it', async () => {
    const w = world({ folder: 'missing' });
    const { journal, dir, id } = w.begin();
    for (const p of PHRASES) journal.append(p);
    await w.files.finish(id, dir, fromJournal(dir));
    expect(w.kept.has(dir)).toBe(true);
    expect(await w.files.rename(id, 'Call with the bank')).toMatchObject({ ok: true });
    expect(parseMeeting(w.kept.get(dir) ?? '').front.title).toBe('Call with the bank');
    mkdirSync(w.folder, { recursive: true });
    expect(await w.files.deliver(dir)).toBe(true);
    expect(w.markdown()).toEqual(['2026-11-24 1500 Call with the bank.md']);
  });
});

describe('the main language of a recording in its file', () => {
  test('the one it started with is in the file from the start; an older session without one has none', async () => {
    const w = world();
    w.begin({ language: 'en' });
    await w.pass(0);
    expect(parseMeeting(w.text()).front.main_language).toBe('en');
    const old = world();
    old.begin();
    await old.pass(0);
    expect(parseMeeting(old.text()).front).not.toHaveProperty('main_language');
  });

  test('a change in the live window goes into the file and its kept front, and the end keeps it', async () => {
    const w = world();
    const { dir, journal, id } = w.begin({ language: 'pt' });
    await w.pass(0);
    w.files.language(id, 'en');
    await w.pass(LANGUAGE_WRITE_MS);
    expect(parseMeeting(w.text()).front.main_language).toBe('en');
    expect(w.fronts(dir)?.front.main_language).toBe('en');
    for (const p of PHRASES) journal.append(p);
    await w.files.finish(id, dir, fromJournal(dir));
    expect(parseMeeting(w.text()).front).toMatchObject({ main_language: 'en', speakers: ['Me', 'Others'] });
  });

  test('a catch-up after a crash writes the language of the last change, from the session', async () => {
    const w = world();
    const { dir, id } = w.begin({
      language: 'pt',
      languageChanges: [{ atSec: 40, language: 'auto' }],
    });
    await w.pass(0);
    w.crash();
    w.forgetFront(dir);
    await w.files.finish(id, dir, []);
    expect(parseMeeting(w.text()).front.main_language).toBe('auto');
  });

  test('a session whose manifest has a language this version does not know writes none', async () => {
    const w = world();
    w.begin({ language: 'fr' as never });
    await w.pass(0);
    expect(parseMeeting(w.text()).front).not.toHaveProperty('main_language');
  });

  test('nothing is written for a held recording', async () => {
    const w = world();
    const { dir, id } = w.begin({ language: 'pt' });
    await w.pass(0);
    holdSession(dir);
    w.files.language(id, 'en');
    await w.pass(LANGUAGE_WRITE_MS);
    expect(parseMeeting(w.text()).front.main_language).toBe('pt');
  });

  test('changes without end are written once after the last, and one right before the end is in the file', async () => {
    const w = world();
    const { dir, id } = w.begin({ language: 'pt' });
    await w.pass(0);
    const before = w.saves();
    // 1,001 changes that end on en, not on the pt it started with: the value checked is the one written.
    for (let i = 0; i <= 1000; i++) w.files.language(id, i % 2 === 0 ? 'en' : 'pt');
    await w.pass(LANGUAGE_WRITE_MS);
    expect(w.saves() - before).toBe(1);
    expect(parseMeeting(w.text()).front.main_language).toBe('en');
    // A change and at once the end: the end writes it.
    w.files.language(id, 'auto');
    w.files.ended(id, false);
    await w.files.finish(id, dir, []);
    expect(parseMeeting(w.text()).front.main_language).toBe('auto');
    expect(w.fronts(dir)?.front.main_language).toBe('auto');
  });
});

describe('fillers of the other language', () => {
  // As the transcription writes them: each channel in time order, the change of language between them.
  const BEFORE: Phrase[] = [
    { channel: 'me', start: 2, end: 4, text: 'bom dia, vamos começar' },
    { channel: 'others', start: 5, end: 5.4, text: 'Yeah.' }, // English filler, Português in force: out
    { channel: 'others', start: 8, end: 8.3, text: 'Né?' }, // Portuguese: stays
    { channel: 'others', start: 11, end: 11.3, text: 'Mm-hmm.' }, // out
  ];
  const AFTER: Phrase[] = [
    { channel: 'others', start: 40, end: 44, text: 'we can go on in English now' },
    { channel: 'me', start: 46, end: 46.3, text: 'Yeah.' }, // English in force: stays
    { channel: 'others', start: 50, end: 50.3, text: 'Né?' }, // Portuguese filler: out
    { channel: 'others', start: 53, end: 53.3, text: 'Tá.' }, // out
  ];
  const LINES = renderTranscript(STARTED, [BEFORE[0], BEFORE[2], AFTER[0], AFTER[1]] as Phrase[]);

  test('each line is judged by the language in force at its time, while it records and at the end', async () => {
    const counts: number[] = [];
    const w = world({ vocab: [], leftOut: (n) => void counts.push(n) });
    const { dir, journal, id } = w.begin({ language: 'pt' });
    for (const p of BEFORE) journal.append(p);
    // The owner changes the language in the live window at 30 s: the recording service writes it to session.json.
    markSession(dir, { languageChanges: [{ atSec: 30, language: 'en' }] });
    w.files.language(id, 'en');
    for (const p of AFTER) journal.append(p);
    await w.pass(RENDER_MS);
    expect(w.transcript()).toBe(LINES);
    expect(counts).toEqual([]); // counted at the end only
    await w.files.finish(id, dir, fromJournal(dir));
    expect(w.transcript()).toBe(LINES);
    expect(parseMeeting(w.text()).front.speakers).toEqual(['Me', 'Others']);
    expect(counts).toEqual([4]);
    // The journal keeps every phrase: nothing of it was dropped.
    expect(readJournal(dir)).toHaveLength(BEFORE.length + AFTER.length);
  });

  test('a catch-up after a crash reads the change from the session too', async () => {
    const w = world({ vocab: [] });
    const { dir, journal, id } = w.begin({ language: 'pt' });
    for (const p of BEFORE) journal.append(p);
    markSession(dir, { languageChanges: [{ atSec: 30, language: 'en' }] });
    for (const p of AFTER) journal.append(p);
    await w.pass(0);
    w.crash();
    w.forgetFront(dir);
    await w.files.finish(id, dir, fromJournal(dir));
    expect(w.transcript()).toBe(LINES);
  });

  test('under Automático and in a session of an older version every line is written', async () => {
    for (const over of [{ language: 'auto' as const }, {}]) {
      const w = world({ vocab: [] });
      const { dir, journal, id } = w.begin(over);
      for (const p of [...BEFORE, ...AFTER]) journal.append(p);
      await w.files.finish(id, dir, fromJournal(dir));
      expect(w.transcript().split('\n')).toHaveLength(8);
    }
  });

  test('a filler that went between two phrases of one speaker: the pause is measured across it', async () => {
    const w = world({ vocab: [] });
    const { dir, journal, id } = w.begin({ language: 'pt' });
    // 1.5 s from the end of the first to the filler, 1 s from it to the next: 3.5 s across, more than the
    // paragraph pause, so two lines. Then 1.5 s across a filler: one paragraph.
    const heard: Phrase[] = [
      { channel: 'me', start: 0, end: 2, text: 'vamos ver o primeiro ponto' },
      { channel: 'me', start: 3.5, end: 4.5, text: 'So.' },
      { channel: 'me', start: 5.5, end: 7, text: 'o cronograma' },
      { channel: 'me', start: 7.5, end: 7.8, text: 'Yeah.' },
      { channel: 'me', start: 8.5, end: 10, text: 'está atrasado' },
    ];
    for (const p of heard) journal.append(p);
    await w.files.finish(id, dir, fromJournal(dir));
    const lines = w.transcript();
    expect(lines.split('\n').map((l) => l.replace(/^\[\S+\] /, ''))).toEqual([
      'Me: vamos ver o primeiro ponto',
      'Me: o cronograma está atrasado',
    ]);
    // The times are those the real writer gives the phrases that are kept.
    expect(lines).toBe(renderTranscript(STARTED, [heard[0], heard[2], heard[4]] as Phrase[]));
  });
});

// A pause, a sleep or a stall: the audio files leave that time out, and the recording marks it (gaps.jsonl). What the
// owner reads counts real time since the start, so a line after a pause of five minutes is five minutes later (the
// owner, 2026-11-28).
describe('times through a pause', () => {
  const R = 16_000;
  // Ten seconds were recorded, then a pause of 300 s of which nothing is in the files.
  const pause = { channel: 'both', offset: 10 * R, realMs: 300_000, written: 0 };
  const said: Phrase[] = [
    { channel: 'others', start: 8, end: 9.9, text: 'before the pause.' },
    { channel: 'me', start: 10.1, end: 11, text: 'depois da pausa' },
    { channel: 'others', start: 10.5, end: 12, text: 'after it', words: [0, 0.5] },
  ];

  test('what was said after it is later by the time it took, and what was said before it is where it was', () => {
    const out = meetingPhrases(said, [], { clock: [pause] });
    expect(out.map((p) => [p.start, p.end, p.text])).toEqual([
      [8, 9.9, 'before the pause.'],
      [310.1, 311, 'depois da pausa'],
      [310.5, 312, 'after it'],
    ]);
    // The start of each word counts from the start of its phrase, so it is as it was.
    expect(out[2]?.words).toEqual([0, 0.5]);
  });

  test('the lines of the file say so, and a paragraph does not run across the pause', () => {
    const one: Phrase[] = [
      { channel: 'others', start: 8, end: 9.9, text: 'before the pause' },
      { channel: 'others', start: 10.1, end: 12, text: 'after it' },
    ];
    expect(renderTranscript(STARTED, meetingPhrases(one, [])).split('\n')).toEqual([
      '[00:00:08] Others: before the pause after it',
    ]);
    expect(renderTranscript(STARTED, meetingPhrases(one, [], { clock: [pause] })).split('\n')).toEqual([
      '[00:00:08] Others: before the pause',
      '[00:05:10] Others: after it',
    ]);
  });

  test('two pauses add up, and a mark of one channel alone, or a pause that is not over, moves nothing', () => {
    const marks = [
      pause,
      { channel: 'both', offset: 11 * R, realMs: 60_000, written: 0 },
      { channel: 'others', offset: 0, realMs: 5000, written: 0 },
      { channel: 'both', offset: 11.5 * R },
    ];
    expect(meetingPhrases(said, [], { clock: marks }).map((p) => p.start)).toEqual([8, 310.1, 310.5]);
    const later: Phrase[] = [{ channel: 'me', start: 11.2, end: 12, text: 'mais tarde' }];
    expect(meetingPhrases(later, [], { clock: marks })[0]?.start).toBeCloseTo(371.2, 6);
  });

  test.each([
    ['no marks', undefined],
    ['an empty list', []],
    ['something that is no list', 'x'],
    ['marks that are none', [null, 5, { channel: 'both' }, { channel: 'both', offset: 'x', realMs: 9 }]],
    // What gaps.jsonl can hold is whole and not negative (recording/gaps.ts): anything else is no mark.
    ['a mark that begins before the start', [{ channel: 'both', offset: -1, realMs: 9000 }]],
    ['a mark of a time no clock counts', [{ channel: 'both', offset: 0, realMs: 1e300 }]],
    ['a mark of a time that is not whole', [{ channel: 'both', offset: 0, realMs: 9000.5 }]],
    ['a mark that begins between two samples', [{ channel: 'both', offset: 0.5, realMs: 9000 }]],
  ])('with %s the times are those of the journal', (_name, clock) => {
    expect(meetingPhrases(said, [], { clock }).map((p) => p.start)).toEqual([8, 10.1, 10.5]);
  });

  test('a phrase two voices share is cut first and moved after: its parts are both later', () => {
    const shared: Phrase = {
      channel: 'others',
      start: 11,
      end: 15,
      text: 'a b c d',
      words: [0, 1, 2, 3],
      speaker: 'Speaker 1',
      voices: [
        { from: 0, speaker: 'Speaker 1' },
        { from: 2, speaker: 'Speaker 2' },
      ],
    };
    const out = meetingPhrases([shared], [], { clock: [pause] });
    expect(out.map((p) => [p.start, p.end, p.speaker, p.text])).toEqual([
      [311, 313, 'Speaker 1', 'a b'],
      [313, 315, 'Speaker 2', 'c d'],
    ]);
  });
});

test('the speakers key holds each name as the lines write it: one line, no colon, never the owner', () => {
  const said = (speaker: string | undefined, text = 'x'): Phrase => ({
    channel: 'others',
    start: 0,
    end: 1,
    text,
    ...(speaker !== undefined && { speaker }),
  });
  expect(
    speakersOf([
      { channel: 'me', start: 0, end: 1, text: 'oi' },
      said('Ana\nSouza: x'),
      said('Me'),
      said('  '),
      said(undefined),
      said('Bruno Lima', '  '),
    ]),
  ).toEqual(['Me', 'Ana Souza x', 'Me (other)', 'Others']);
});

test('the file of a session whose manifest cannot be read at the end still counts its pauses', async () => {
  const w = world({
    vocab: [],
    session() {
      throw new Error('session.json cannot be read');
    },
  });
  const { dir, journal, id } = w.begin();
  // A pause of five minutes, two seconds in, as the recording service notes it (recording/gaps.ts).
  const pause = { gap: 1, channel: 'both', reason: 'pause', offset: 32_000, realMs: 300_000, written: 0 };
  writeFileSync(join(dir, 'gaps.jsonl'), `${JSON.stringify({ ...pause, start: STARTED, end: STARTED })}\n`);
  journal.append({ channel: 'me', start: 1, end: 1.5, text: 'antes' });
  journal.append({ channel: 'me', start: 3, end: 4, text: 'depois' });
  await w.files.finish(id, dir, fromJournal(dir));
  expect(w.transcript().split('\n')).toEqual(['[00:00:01] Me: antes', '[00:05:03] Me: depois']);
});

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { summaryDecision } from '../../../src/core/claude/summaryRunner.ts';
import { buildIndex } from '../../../src/core/meetingFile/index.ts';
import { createIndexKeeper } from '../../../src/core/meetingFile/indexKeeper.ts';
import {
  createMeetingFiles,
  FRONT_FILE,
  type LiveSession,
  savedRuleFacts,
} from '../../../src/core/meetingFile/live.ts';
import { realDisk, replaceFile } from '../../../src/core/recording/disk.ts';
import { readManifest } from '../../../src/core/recording/manifest.ts';
import { createSessionDir, holdSession, isHeld } from '../../../src/core/recording/sessionDir.ts';
import { SecretStore } from '../../../src/core/secrets.ts';
import { createSettingsService } from '../../../src/core/settings/service.ts';
import { readJournal } from '../../../src/core/stt/journal.ts';
import { startDigest } from '../../../src/main/services/digestService.ts';
import { createHeld } from '../../../src/main/services/heldService.ts';
import { startSummaries } from '../../../src/main/services/summaryService.ts';
import type { CalendarEvent, MeetingFront, Rule, SessionMeta } from '../../../src/shared/types.ts';

// Final review finding 2: one rule by calendar alone made every meeting file unknown, so summaries, the digest
// and briefs were blocked for all of them. The saved front keeps the calendar; ad hoc and imports have none.

const PERSONAL: Rule = { id: 'personal', effect: 'block-summary', match: { calendarId: 'Personal' } };
const NOW = new Date();
const START = NOW.toISOString();

let root: string;
let meetings: string;
let sessions: string;
let data: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'anotacai-bycal-'));
  meetings = join(root, 'meetings');
  sessions = join(root, 'data', 'sessions');
  data = join(root, 'data');
  mkdirSync(meetings, { recursive: true });
  mkdirSync(sessions, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const event = (id: string, calendarId: string, title: string): CalendarEvent => ({
  id,
  providerId: 'graph',
  calendarId,
  title,
  start: START,
  end: new Date(NOW.getTime() + 1800_000).toISOString(),
  isAllDay: false,
  status: 'confirmed',
  myResponse: 'accepted',
  attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }],
  attendeesKnown: true,
});

/** Three meetings made as the app makes them: one ad hoc, one in calendar Work, one in calendar Personal. */
async function threeMeetings(): Promise<Record<'adhoc' | 'work' | 'personal', string>> {
  const files = createMeetingFiles({
    folder: () => ({ path: meetings, isDefault: false }),
    journal: readJournal,
    session(dir) {
      const m = readManifest(dir, realDisk);
      return m && { ...m, dir };
    },
    event: () => undefined,
    vocabulary: () => [],
    summaries: () => 'ask',
    timeZone: () => 'America/Sao_Paulo',
    isHeld,
    keep: () => {},
    kept: () => undefined,
    dropKept: () => {},
    // As src/main/meetingFiles.ts keeps them.
    saveFront: (dir, front) => replaceFile(realDisk, join(dir, FRONT_FILE), JSON.stringify(front)),
    savedFront: (dir) => JSON.parse(readFileSync(join(dir, FRONT_FILE), 'utf8')),
    deliveryNote: () => undefined,
    noteDelivery: () => {},
    now: () => NOW.getTime(),
    warn: () => {},
    after: () => () => {},
  });
  const ids = {
    adhoc: '20261124-100000-aaaaaa',
    work: '20261124-110000-bbbbbb',
    personal: '20261124-120000-cccccc',
  };
  const made = async (sessionId: string, title: string, ev?: CalendarEvent) => {
    const meta: SessionMeta = {
      sessionId,
      dir: '',
      startedAt: START,
      title,
      source: ev ? 'calendar' : 'adhoc',
      ...(ev && { eventId: ev.id }),
      finished: false,
      transcribed: false,
    };
    const dir = createSessionDir(sessions, meta);
    const session: LiveSession = { ...meta, dir };
    files.started(session, ev);
    expect(await files.finish(sessionId, dir, [{ channel: 'me', start: 1, end: 2, text: 'bom dia' }])).toBe(
      true,
    );
  };
  await made(ids.adhoc, 'Hallway chat');
  await made(ids.work, 'Work sync', {
    ...event('uid-w:1', 'Work', 'Work sync'),
    starred: true,
  } as CalendarEvent);
  await made(ids.personal, 'Dentist', event('uid-p:1', 'Personal', 'Dentist'));
  await files.settled();
  return ids;
}

function services(rules: Rule[] = [PERSONAL], setting: 'ask' | 'off' = 'ask') {
  const settings = createSettingsService({
    dir: data,
    loginItem: undefined,
    onChange: () => {},
    onError: () => {},
    now: () => new Date(),
  });
  settings.set({ meetingsFolder: meetings });
  settings.set({ rules, revision: settings.get().revision, summaries: setting });
  expect(settings.current().rules).toEqual(rules);
  const secrets = new SecretStore({
    dir: join(data, 'secrets'),
    cipher: {
      available: async () => true,
      encrypt: async (text) => Buffer.from(text),
      decrypt: async (bytes) => ({ text: Buffer.from(bytes).toString(), stale: false }),
    },
  });
  const summaries = startSummaries({
    settings,
    secrets,
    events: () => [],
    meetingsFolder: () => meetings,
    sessionsRoot: sessions,
    cutFile: join(data, 'summary-cut.json'),
    platform: process.platform,
    env: { HOME: root },
    tell: () => {},
    changed: () => {},
    log: () => {},
    index: (folder) => buildIndex(folder),
    test: { findCli: async () => undefined },
  });
  const daily = join(root, 'daily');
  const digest = startDigest({
    settings: settings.current,
    folders: () => ({ meetings, daily, makeDaily: true }),
    keeper: createIndexKeeper({ now: () => Date.now() }),
    sessionsRoot: sessions,
    events: () => [],
    tell: () => {},
  });
  return { summaries, digest, daily };
}

test('the saved front keeps the calendar of the event; an ad hoc session has none', async () => {
  const ids = await threeMeetings();
  expect(savedRuleFacts(sessions, ids.work)).toEqual({ calendarId: 'Work', starred: true });
  expect(savedRuleFacts(sessions, ids.personal)).toEqual({ calendarId: 'Personal' });
  expect(savedRuleFacts(sessions, ids.adhoc)).toEqual({});
  expect(savedRuleFacts(sessions, 'gone-session')).toBeUndefined();
  expect(savedRuleFacts(sessions, '../../etc')).toBeUndefined();
});

test('a block-summary rule by calendar asks only of the meetings of that calendar', async () => {
  const ids = await threeMeetings();
  const { summaries } = services();
  for (const id of Object.values(ids)) summaries.finished({ start: START, id, dir: join(sessions, id) });
  await summaries.settled();
  const asked = summaries.items().map((i) => i.id);
  expect(asked.toSorted()).toEqual([ids.adhoc, ids.work].toSorted());
});

test('the digest and the briefs keep the other meetings; only Personal is held from them', async () => {
  const ids = await threeMeetings();
  const { summaries, digest, daily } = services();
  const index = await buildIndex(meetings);
  const held = Object.fromEntries(index.meetings.map((m) => [m.id, summaries.heldNote(m)]));
  expect(held).toEqual({ [ids.adhoc]: false, [ids.work]: false, [ids.personal]: true });
  await digest.meetingFinished(NOW, START);
  const [day] = readdirSync(daily);
  const text = readFileSync(join(daily, day ?? ''), 'utf8');
  expect(text).toContain('Hallway chat');
  expect(text).toContain('Work sync');
  expect(text).not.toContain('Dentist');
});

const FILE: MeetingFront = {
  id: '20261124-110000-bbbbbb',
  title: 'Work sync',
  start: START,
  source: 'calendar',
  attendees: [],
  languages: [],
  speakers: [],
  summary: 'pending',
  calendar_event_id: 'uid-w:1',
};

test('the decision: an ad hoc or imported meeting is known to be in no calendar; an old file without facts is unknown', () => {
  const rules = [PERSONAL];
  const adhoc: MeetingFront = { ...FILE, source: 'adhoc' };
  delete adhoc.calendar_event_id;
  expect(summaryDecision({ front: adhoc, rules }).summary).toBe('ask');
  expect(summaryDecision({ front: adhoc, rules }).uncheckedRules).toEqual([]);
  expect(summaryDecision({ front: { ...FILE, source: 'import' }, rules }).summary).toBe('ask');
  expect(summaryDecision({ front: FILE, facts: { calendarId: 'Work' }, rules }).summary).toBe('ask');
  expect(summaryDecision({ front: FILE, facts: { calendarId: 'Personal' }, rules }).summary).toBe('block');
  // A file made before the calendar was kept: the rule cannot tell, and it fails closed as before.
  expect(summaryDecision({ front: FILE, rules }).summary).toBe('block');
});

test('a held recording the owner keeps enters the digest, and its summary is an offer needing a click, though its never-record rule still matches', async () => {
  const ids = await threeMeetings();
  const never: Rule = { id: 'never', effect: 'never-record', match: { titlePattern: 'dentist' } };
  // Summaries are on: still no summary without a click.
  const { summaries, digest, daily } = services([never], 'ask');
  const dir = join(sessions, ids.personal);
  holdSession(dir);
  const held = createHeld({
    root: sessions,
    service: { heldDecided: () => true, openSessions: () => [], on: () => () => {} },
    catchUp: () => {},
    emptyTranscript: async () => {},
    notify: () => {},
    changed: () => {},
    log: () => {},
  });
  const index = async () => (await buildIndex(meetings)).meetings.find((m) => m.id === ids.personal);
  const before = await index();
  expect(before && summaries.heldNote(before)).toBe(true);
  expect(await held.decide(ids.personal, 'keep')).toBe(true);
  const after = await index();
  expect(after && summaries.heldNote(after)).toBe(false); // the briefs take it, as the digest does
  await digest.meetingFinished(NOW, START);
  const [day] = readdirSync(daily);
  expect(readFileSync(join(daily, day ?? ''), 'utf8')).toContain('Dentist');
  summaries.finished({ start: START, id: ids.personal, dir });
  await summaries.settled();
  expect(summaries.items()).toEqual([{ id: ids.personal, title: 'Dentist', state: 'offer' }]);
  // A meeting under that rule the owner did not keep is not even offered.
  expect(summaryDecision({ front: { ...FILE, title: 'Dentist' }, rules: [never] }).summary).toBe('block');
  expect(summaryDecision({ front: { ...FILE, title: 'Dentist' }, rules: [never], kept: true })).toEqual({
    summary: 'ask',
    offer: true,
    uncheckedRules: [],
  });
});

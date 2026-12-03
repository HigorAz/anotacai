import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  createDigestRunner,
  DIGEST_AT,
  type DigestRunnerDeps,
  heldMeeting,
  localDay,
} from '../../../../src/core/claude/digestRunner.ts';
import { serializeMeeting } from '../../../../src/core/meetingFile/format.ts';
import { buildIndex } from '../../../../src/core/meetingFile/index.ts';
import type { RuleDecision } from '../../../../src/shared/types.ts';
import { FRONT } from '../meetingFile/samples.ts';

const ZONE = 'America/Sao_Paulo';
const DAY = '2026-11-24';
/** A time of that day in Sao Paulo (UTC-3). */
const local = (hhmm: string) => new Date(`${DAY}T${hhmm}:00-03:00`);

let root: string;
let meetings: string;
let daily: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'anotacai-digest-'));
  meetings = join(root, 'meetings');
  daily = join(root, 'daily');
  mkdirSync(meetings);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

function note(id: string, title: string, start: string): void {
  writeFileSync(
    join(meetings, `${id}.md`),
    serializeMeeting(
      { ...FRONT, id, title, start },
      {
        Summary: 'We agreed on the plan.',
        'Action items': '- [ ] Send the plan (Ana Souza)\n- [x] Book the room',
      },
    ),
  );
}

const dailyFile = (day = DAY) => join(daily, `${day}.md`);

function runner(over: Partial<DigestRunnerDeps> = {}) {
  const told: string[] = [];
  const logs: string[] = [];
  const settings = { on: true, dailyFolder: daily, createFolder: true, meetingsFolder: meetings };
  let zone = ZONE;
  const run = createDigestRunner({
    settings: () => settings,
    zone: () => zone,
    index: (dir) => buildIndex(dir),
    tell: (message) => told.push(message),
    log: (line) => logs.push(line),
    ...over,
  });
  return {
    run,
    told,
    logs,
    settings,
    setZone: (z: string) => {
      zone = z;
    },
  };
}

test('creates the daily file when missing, with the day of the meetings', async () => {
  note('m1', 'Client Cadence', `${DAY}T15:00:00-03:00`);
  const { run } = runner();
  await run.tick(local('09:00'));
  const text = readFileSync(dailyFile(), 'utf8');
  expect(text).toContain('<!-- anotacai:start -->');
  expect(text).toContain('15:00 Client Cadence: We agreed on the plan.');
  expect(text).toContain('open: Send the plan (Ana Souza)');
  expect(text).toContain('done: Book the room');
});

test('a folder the owner chose is not made when it is missing', async () => {
  note('m1', 'Client Cadence', `${DAY}T15:00:00-03:00`);
  const { run, logs, settings } = runner();
  settings.createFolder = false;
  await run.tick(local('09:00'));
  expect(existsSync(daily)).toBe(false);
  expect(logs).toEqual(['digest: not written (folder-missing)']);
});

test('a day without meetings makes no file, no folder and no log', async () => {
  const { run, logs, settings } = runner();
  await run.tick(local('19:00'));
  expect(existsSync(daily)).toBe(false);
  settings.createFolder = false;
  run.meetingFinished(local('19:00'));
  await run.tick(local('19:00'));
  expect(logs).toEqual([]);
});

test('second run replaces the block and leaves text above and below byte-identical, with CRLF', async () => {
  mkdirSync(daily);
  const above = '# Tuesday\r\n\r\nMy own words.\r\n\r\n';
  const below = '\r\n## Later\r\nMore words, by hand.\r\n';
  const old = '<!-- anotacai:start -->\r\nold text\r\n<!-- anotacai:end -->\r\n';
  writeFileSync(dailyFile(), above + old + below);
  note('m1', 'Client Cadence', `${DAY}T15:00:00-03:00`);
  const { run } = runner();
  await run.tick(local('09:00'));
  const text = readFileSync(dailyFile(), 'utf8');
  expect(text.startsWith(`${above}<!-- anotacai:start -->\r\n`)).toBe(true);
  expect(text.endsWith(`<!-- anotacai:end -->\r\n${below}`)).toBe(true);
  expect(text).toContain('Client Cadence');
  expect(text.replaceAll('\r\n', '')).not.toContain('\n');

  const first = readFileSync(dailyFile());
  note('m2', 'Second Meeting', `${DAY}T16:00:00-03:00`);
  run.meetingFinished(local('16:40'));
  await run.tick(local('16:40'));
  const second = readFileSync(dailyFile(), 'utf8');
  expect(second).not.toBe(first.toString('utf8'));
  expect(second.startsWith(`${above}<!-- anotacai:start -->\r\n`)).toBe(true);
  expect(second.endsWith(`<!-- anotacai:end -->\r\n${below}`)).toBe(true);
  expect(second).toContain('Second Meeting');
});

test('a file with one marker missing is left untouched and the owner told once', async () => {
  mkdirSync(daily);
  const broken = '# Tuesday\n\n<!-- anotacai:start -->\nhalf a block\n';
  writeFileSync(dailyFile(), broken);
  note('m1', 'Client Cadence', `${DAY}T15:00:00-03:00`);
  const { run, told, logs } = runner();
  await run.tick(local('09:00'));
  run.meetingFinished(local('16:00'));
  await run.tick(local('16:00'));
  await run.tick(local('18:00'));
  expect(readFileSync(dailyFile(), 'utf8')).toBe(broken);
  expect(told).toEqual([
    `The daily note ${DAY}.md was left as it is: One of the two digest markers in the file is missing.`,
  ]);
  expect(logs).toEqual(['digest: not written (marker-missing)']);
});

test('once the file is mended, the owner is told again of a later break', async () => {
  mkdirSync(daily);
  writeFileSync(dailyFile(), '<!-- anotacai:start -->\n');
  note('m1', 'Client Cadence', `${DAY}T15:00:00-03:00`);
  const { run, told } = runner();
  await run.tick(local('09:00'));
  writeFileSync(dailyFile(), 'mended\n');
  run.meetingFinished(local('10:00'));
  await run.tick(local('10:00'));
  writeFileSync(dailyFile(), '<!-- anotacai:end -->\n');
  run.meetingFinished(local('11:00'));
  await run.tick(local('11:00'));
  expect(told).toHaveLength(2);
});

/** The days written, by counting the writer's calls. */
function counting() {
  const days: string[] = [];
  const writer = () => ({
    write: async (day: string) => {
      days.push(day);
      return { ok: true as const, path: dailyFile(day), changed: false };
    },
  });
  return { days, writer };
}

test(`written at the start, at ${DIGEST_AT} once a day, and after a meeting file is finished`, async () => {
  const { days, writer } = counting();
  const { run } = runner({ writer });
  await run.tick(local('09:00'));
  await run.tick(local('09:01'));
  await run.tick(local('17:59'));
  expect(days).toEqual([DAY]);
  await run.tick(local('18:00'));
  await run.tick(local('18:01'));
  await run.tick(local('23:59'));
  expect(days).toEqual([DAY, DAY]);
  run.meetingFinished(local('23:59'));
  await run.tick(local('23:59'));
  expect(days).toEqual([DAY, DAY, DAY]);
  await run.tick(new Date('2026-11-25T18:00:00-03:00'));
  expect(days).toEqual([DAY, DAY, DAY, '2026-11-25']);
});

test(`slept through ${DIGEST_AT}: written once on waking that evening`, async () => {
  const { days, writer } = counting();
  const { run } = runner({ writer });
  await run.tick(local('17:00'));
  await run.tick(local('22:30'));
  await run.tick(local('22:31'));
  expect(days).toEqual([DAY, DAY]);
});

test('a finished meeting of another day writes that day too', async () => {
  const { days, writer } = counting();
  const { run } = runner({ writer });
  await run.tick(new Date('2026-11-25T00:20:00-03:00'));
  run.meetingFinished(new Date('2026-11-25T00:20:00-03:00'), '2026-11-24T23:30:00-03:00');
  await run.tick(new Date('2026-11-25T00:20:00-03:00'));
  expect(days).toEqual(['2026-11-25', '2026-11-25', DAY]);
});

test('a zone change moves the day', async () => {
  const at = new Date('2026-11-25T01:00:00Z');
  expect(localDay(at, ZONE)).toBe('2026-11-24');
  expect(localDay(at, 'Asia/Tokyo')).toBe('2026-11-25');
  const { days, writer } = counting();
  const { run, setZone } = runner({ writer });
  await run.tick(at);
  setZone('Asia/Tokyo');
  run.meetingFinished(at);
  await run.tick(at);
  expect(days).toEqual(['2026-11-24', '2026-11-25']);
});

test('off in the settings, nothing is written', async () => {
  note('m1', 'Client Cadence', `${DAY}T15:00:00-03:00`);
  const { run, settings } = runner();
  settings.on = false;
  await run.tick(local('19:00'));
  run.meetingFinished(local('19:00'));
  await run.tick(local('19:00'));
  expect(existsSync(daily)).toBe(false);
});

test('logs and what the owner is told never hold the text of a meeting', async () => {
  mkdirSync(daily);
  writeFileSync(dailyFile(), '<!-- anotacai:end -->\n');
  note('m1', 'Client Cadence', `${DAY}T15:00:00-03:00`);
  const { run, told, logs } = runner({ index: async () => Promise.reject(new Error('Client Cadence')) });
  await run.tick(local('09:00'));
  const { run: second, told: told2, logs: logs2 } = runner();
  await second.tick(local('09:00'));
  const all = [...told, ...logs, ...told2, ...logs2].join('\n');
  expect(all).not.toMatch(/Client Cadence|Ana Souza|plan/);
  expect(logs).toEqual(['digest: failed (unknown)']);
  expect(readdirSync(daily)).toEqual([`${DAY}.md`]);
});

test('a held meeting is left out of the digest entirely, its title and items included', async () => {
  note('m1', 'Client Cadence', `${DAY}T15:00:00-03:00`);
  note('m2', 'Board Review', `${DAY}T16:00:00-03:00`);
  const { run } = runner({ held: (m) => m.id === 'm2' });
  await run.tick(local('09:00'));
  const text = readFileSync(dailyFile(), 'utf8');
  expect(text).toContain('Client Cadence');
  expect(text).not.toContain('Board Review');
  expect(text.match(/Send the plan/g)).toHaveLength(1);
});

test('a day with only held meetings gets no block', async () => {
  note('m2', 'Board Review', `${DAY}T16:00:00-03:00`);
  const { run } = runner({ held: () => true });
  await run.tick(local('09:00'));
  expect(existsSync(dailyFile())).toBe(false);
});

const ASK: RuleDecision = {
  record: 'ask',
  alert: 'card',
  summary: 'ask',
  gongOnCall: false,
  uncheckedRules: [],
};
const front = { ...FRONT, id: '20261124-150000-a1b2c3', title: 'Board Review' };

test('held: the session is held, or a rule says never record or no summary', () => {
  const none = { sessionHeld: () => false, decide: () => ASK };
  expect(heldMeeting(front, none)).toBe(false);
  expect(heldMeeting(front, { ...none, sessionHeld: (id) => id === front.id })).toBe(true);
  expect(heldMeeting(front, { ...none, decide: () => ({ ...ASK, record: 'never' as const }) })).toBe(true);
  expect(heldMeeting(front, { ...none, decide: () => ({ ...ASK, summary: 'block' as const }) })).toBe(true);
});

test('held: the rules see the title and the people of the meeting file', () => {
  const seen: unknown[] = [];
  heldMeeting(front, {
    sessionHeld: () => false,
    decide: (ev) => {
      seen.push({ title: ev.title, attendees: ev.attendees, known: ev.attendeesKnown });
      return ASK;
    },
  });
  expect(seen).toEqual([{ title: 'Board Review', attendees: FRONT.attendees, known: true }]);
});

test('held: an id that is no session folder name is never looked up; the rules still count', () => {
  const asked: string[] = [];
  const deps = { sessionHeld: (id: string) => asked.push(id) > 0, decide: () => ASK };
  expect(heldMeeting({ ...front, id: '../../etc' }, deps)).toBe(false);
  expect(
    heldMeeting(
      { ...front, id: 'uid-1:2026' },
      { ...deps, decide: () => ({ ...ASK, record: 'never' as const }) },
    ),
  ).toBe(true);
  expect(asked).toEqual([]);
});

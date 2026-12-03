import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  type BriefRunnerDeps,
  briefToOpen,
  createBriefRunner,
  dueForBrief,
  ownerAddresses,
  withBriefs,
} from '../../../../src/core/claude/briefRunner.ts';
import { serializeMeeting } from '../../../../src/core/meetingFile/format.ts';
import { buildIndex } from '../../../../src/core/meetingFile/index.ts';
import type { CalendarEvent, RuleDecision } from '../../../../src/shared/types.ts';
import { event } from '../calendar/make.ts';
import { FRONT } from '../meetingFile/samples.ts';

const MIN = 60_000;
const START = Date.parse('2026-11-24T18:00:00Z');
const ZONE = 'America/Sao_Paulo';
const TITLE = 'Client Cadence';
const ana = { name: 'Ana Souza', email: 'ana@realcompany.com' };
const me = { name: 'Owner', email: 'me@example.com' };
const ev = (over: Partial<CalendarEvent> = {}): CalendarEvent =>
  event(TITLE, '2026-11-24T15:00:00-03:00', '2026-11-24T15:30:00-03:00', {
    id: 'uid-1:2026-11-24T18:00:00Z',
    seriesId: 's1',
    organizer: ana,
    attendees: [me, ana],
    bodyText: 'Agenda: the plan for next week',
    ...over,
  });
const at = (msBeforeStart: number) => new Date(START - msBeforeStart);
const ASK: RuleDecision = {
  record: 'ask',
  alert: 'card',
  summary: 'ask',
  gongOnCall: false,
  uncheckedRules: [],
};

let root: string;
let folder: string;
let briefs: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'anotacai-briefs-'));
  folder = join(root, 'meetings');
  briefs = join(folder, 'briefs');
  mkdirSync(folder);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const files = (): string[] => {
  try {
    return readdirSync(briefs).filter((n) => n.endsWith('.md'));
  } catch {
    return [];
  }
};
const text = (): string => readFileSync(join(briefs, files()[0] ?? 'none'), 'utf8');

/** A past note of the same series, with an open action item. */
function pastNote(): void {
  const front = { ...FRONT, id: 'past-1', title: 'Last Cadence', start: '2026-11-17T15:00:00-03:00' };
  writeFileSync(
    join(folder, '2026-11-17 1500 Last Cadence.md'),
    serializeMeeting({ ...front, series_id: 's1' }, { 'Action items': '- [ ] Send the plan (Ana Souza)' }),
  );
}

function runner(over: Partial<BriefRunnerDeps> = {}) {
  const logs: string[] = [];
  let changes = 0;
  const settings = { on: true, leadMin: 10, meetingsFolder: folder };
  let zone = ZONE;
  const run = createBriefRunner({
    settings: () => settings,
    zone: () => zone,
    owner: () => new Set([me.email]),
    decide: () => ASK,
    index: (dir) => buildIndex(dir),
    log: (line) => logs.push(line),
    changed: () => changes++,
    ...over,
  });
  return {
    run,
    logs,
    settings,
    changes: () => changes,
    setZone: (z: string) => {
      zone = z;
    },
  };
}

test('a brief is written 10 minutes before a shown meeting, not a moment sooner', async () => {
  const { run } = runner();
  await run.tick([ev()], at(10 * MIN + 1));
  expect(files()).toEqual([]);
  await run.tick([ev()], at(10 * MIN));
  expect(files()).toEqual(['2026-11-24 1500 Client Cadence.md']);
  expect(text()).toContain('## Invite');
});

test.skipIf(process.platform === 'win32')("a brief and the briefs folder are the owner's only", async () => {
  const { run } = runner();
  await run.tick([ev()], at(10 * MIN));
  const path = run.pathFor(ev().id) as string;
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(statSync(briefs).mode & 0o777).toBe(0o700);
});

test('written once per event, across ticks and a restart', async () => {
  const first = runner();
  await first.run.tick([ev()], at(10 * MIN));
  await first.run.tick([ev()], at(9 * MIN));
  await first.run.tick([ev()], at(MIN));
  const again = runner();
  await again.run.tick([ev()], at(5 * MIN));
  expect(files()).toHaveLength(1);
  expect(again.run.pathFor(ev().id)).toBe(join(briefs, '2026-11-24 1500 Client Cadence.md'));
});

test('slept through the 10-minute point: written late, once, while the meeting has not started', async () => {
  const { run } = runner();
  await run.tick([ev()], at(30 * MIN)); // the computer goes to sleep
  await run.tick([ev()], at(2 * MIN)); // and wakes
  await run.tick([ev()], at(MIN));
  expect(files()).toHaveLength(1);
});

test('woken after the start: no brief at all', async () => {
  const { run } = runner();
  await run.tick([ev()], at(30 * MIN));
  await run.tick([ev()], at(0));
  await run.tick([ev()], at(-5 * MIN));
  expect(files()).toEqual([]);
});

test('a zone change does not write a second brief', async () => {
  const first = runner();
  await first.run.tick([ev()], at(10 * MIN));
  first.setZone('Europe/Lisbon');
  await first.run.tick([ev()], at(9 * MIN));
  const restarted = runner();
  restarted.setZone('Asia/Tokyo');
  await restarted.run.tick([ev()], at(8 * MIN));
  expect(files()).toEqual(['2026-11-24 1500 Client Cadence.md']);
});

test('the lead time and the switch come from the settings', async () => {
  const off = runner();
  off.settings.on = false;
  await off.run.tick([ev()], at(5 * MIN));
  expect(files()).toEqual([]);
  const early = runner();
  early.settings.leadMin = 30;
  await early.run.tick([ev()], at(30 * MIN));
  expect(files()).toHaveLength(1);
});

test('a brief links the past notes of the series and their open items', async () => {
  pastNote();
  const { run } = runner();
  await run.tick([ev()], at(10 * MIN));
  expect(text()).toContain('## Past notes');
  expect(text()).toContain('Send the plan (Ana Souza)');
});

test.each<[string, Partial<RuleDecision>]>([
  ['never recorded', { record: 'never' }],
  ['without a summary', { summary: 'block' }],
])('a held meeting (%s) gets no brief content beyond the invite', async (_name, held) => {
  pastNote();
  const { run } = runner({ decide: () => ({ ...ASK, ...held }) });
  await run.tick([ev()], at(10 * MIN));
  const brief = text();
  expect(brief).toContain('## People');
  expect(brief).toContain('Agenda: the plan for next week');
  expect(brief).not.toContain('## Past notes');
  expect(brief).not.toContain('Last Cadence');
  expect(brief).not.toContain('Send the plan');
});

test('a moved meeting leaves the old brief alone', async () => {
  const { run } = runner();
  await run.tick([ev()], at(10 * MIN));
  const before = text();
  const moved = ev({ start: '2026-11-24T15:30:00-03:00', end: '2026-11-24T16:00:00-03:00' });
  await run.tick([moved], at(-20 * MIN));
  await runner().run.tick([moved], at(-20 * MIN)); // and after a restart
  expect(files()).toHaveLength(1);
  expect(text()).toBe(before);
});

test('a cancelled meeting leaves its brief alone, and one cancelled before gets none', async () => {
  const { run } = runner();
  await run.tick([ev()], at(10 * MIN));
  await run.tick([], at(9 * MIN));
  expect(files()).toHaveLength(1);
  const other = ev({ id: 'uid-2:2026-11-24T18:00:00Z', title: 'Other', status: 'cancelled' });
  await run.tick([other], at(8 * MIN));
  expect(files()).toHaveLength(1);
});

test('all-day events get no brief', async () => {
  const { run } = runner();
  await run.tick([ev({ isAllDay: true, start: '2026-11-24T18:00:00Z' })], at(5 * MIN));
  expect(files()).toEqual([]);
});

test('the card is told when a brief is there, and only then', async () => {
  const { run, changes } = runner();
  expect(run.pathFor(ev().id)).toBeUndefined();
  await run.tick([ev()], at(10 * MIN));
  expect(changes()).toBe(1);
  expect(run.pathFor(ev().id)).toBeDefined();
  await run.tick([ev()], at(9 * MIN));
  expect(changes()).toBe(1);
});

test('a failure is logged by its code only, once, and tried again later', async () => {
  rmSync(folder, { recursive: true });
  const { run, logs, settings } = runner();
  settings.leadMin = 30;
  await run.tick([ev()], at(30 * MIN));
  await run.tick([ev()], at(29 * MIN)); // too soon to try again
  await run.tick([ev()], at(24 * MIN)); // tried again, and failed the same way
  expect(logs).toEqual(['briefs: not written (folder-missing)']);
  mkdirSync(folder);
  await run.tick([ev()], at(20 * MIN)); // too soon
  expect(files()).toEqual([]);
  await run.tick([ev()], at(18 * MIN));
  expect(files()).toHaveLength(1);
  expect(logs.join('\n')).not.toContain(TITLE);
});

test('ticks while one is written are not lost and do not write twice', async () => {
  const { run } = runner();
  const a = ev();
  const b = ev({ id: 'uid-2:2026-11-24T18:00:00Z', title: 'Second Meeting' });
  await Promise.all([
    run.tick([a], at(10 * MIN)),
    run.tick([a, b], at(10 * MIN)),
    run.tick([a, b], at(10 * MIN)),
  ]);
  expect(files().sort()).toEqual(['2026-11-24 1500 Client Cadence.md', '2026-11-24 1500 Second Meeting.md']);
});

test('dueForBrief takes shown meetings between the lead point and the start', () => {
  const list = [
    ev(),
    ev({ id: 'later', start: '2026-11-24T16:00:00-03:00' }),
    ev({ id: 'gone', status: 'cancelled' }),
  ];
  expect(dueForBrief(list, at(10 * MIN), 10, new Set()).map((e) => e.id)).toEqual([ev().id]);
  expect(dueForBrief(list, at(10 * MIN), 10, new Set([ev().id]))).toEqual([]);
  expect(dueForBrief(list, at(0), 10, new Set())).toEqual([]);
});

test('the owner is the organizer of the meetings the owner organizes', () => {
  const mine = ev({ myResponse: 'organizer', organizer: { email: 'Me@Example.com' } });
  expect([...ownerAddresses([ev(), mine])]).toEqual(['me@example.com']);
  expect([...ownerAddresses([ev()])]).toEqual([]);
});

test('the card rows get a Brief link only for events with a brief', () => {
  const row = { key: 'k', eventId: 'e1' } as const;
  const view = { mode: 'card' as const, rows: [row, { ...row, key: 'k2', eventId: 'e2' }] };
  const marked = withBriefs(view as never, (id) => id === 'e2') as unknown as typeof view;
  expect(marked.rows.map((r) => 'brief' in r)).toEqual([false, true]);
});

test('only a file inside the briefs folder is opened', async () => {
  const { run } = runner();
  await run.tick([ev()], at(10 * MIN));
  const path = run.pathFor(ev().id) as string;
  // The real path is what is opened: the one that was checked. Read the system's way, as the app reads it: on
  // Windows the plain reading leaves a short name (RUNNER~1) in the temporary folder as it is.
  expect(await briefToOpen(path, briefs)).toBe(realpathSync.native(path));
  const outside = join(root, 'outside.md');
  writeFileSync(outside, 'x');
  expect(await briefToOpen(outside, briefs)).toBeUndefined();
  writeFileSync(join(folder, 'x.md'), 'x'); // one folder up, and there
  expect(await briefToOpen(join(briefs, '..', 'x.md'), briefs)).toBeUndefined();
  mkdirSync(join(briefs, 'sub'));
  writeFileSync(join(briefs, 'sub', 'x.md'), 'x'); // in a folder inside it
  expect(await briefToOpen(join(briefs, 'sub', 'x.md'), briefs)).toBeUndefined();
  expect(await briefToOpen(join(briefs, 'missing.md'), briefs)).toBeUndefined();
  expect(await briefToOpen(briefs, briefs)).toBeUndefined();
});

test('a folder with the name of a brief is not opened', async () => {
  mkdirSync(join(briefs, 'x.md'), { recursive: true });
  expect(await briefToOpen(join(briefs, 'x.md'), briefs)).toBeUndefined();
});

test.skipIf(process.platform === 'win32')(
  'a link in the briefs folder is not opened, wherever it points',
  async () => {
    mkdirSync(briefs);
    const outside = join(root, 'outside.md');
    writeFileSync(outside, 'x');
    const inside = join(briefs, 'real.md');
    writeFileSync(inside, 'x');
    symlinkSync(outside, join(briefs, 'out.md'));
    symlinkSync(inside, join(briefs, 'in.md'));
    expect(await briefToOpen(join(briefs, 'out.md'), briefs)).toBeUndefined();
    expect(await briefToOpen(join(briefs, 'in.md'), briefs)).toBeUndefined();
    expect(await briefToOpen(inside, briefs)).toBe(realpathSync.native(inside));
  },
);

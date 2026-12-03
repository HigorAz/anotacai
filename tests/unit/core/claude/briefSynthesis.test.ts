import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type BriefRunnerDeps, createBriefRunner } from '../../../../src/core/claude/briefRunner.ts';
import {
  createBriefSynthesis,
  type PastNote,
  SYNTHESIS_TIMEOUT_MS,
} from '../../../../src/core/claude/briefSynthesis.ts';
import { buildBriefPrompt } from '../../../../src/core/claude/prompt.ts';
import type { SummarizerBackend } from '../../../../src/core/claude/summarizer.ts';
import { SummaryError } from '../../../../src/core/claude/summaryError.ts';
import { serializeMeeting } from '../../../../src/core/meetingFile/format.ts';
import { buildIndex } from '../../../../src/core/meetingFile/index.ts';
import type { CalendarEvent, MeetingFront, RuleDecision } from '../../../../src/shared/types.ts';
import { event } from '../calendar/make.ts';
import { FRONT } from '../meetingFile/samples.ts';
import { blocks, CODE, fakeBackend, newCode } from './support.ts';

const MIN = 60_000;
const START = Date.parse('2026-11-24T18:00:00Z');
const ana = { name: 'Ana Souza', email: 'ana@realcompany.com' };
const me = { name: 'Owner', email: 'me@example.com' };
const ev = (over: Partial<CalendarEvent> = {}): CalendarEvent =>
  event('Client Cadence', '2026-11-24T15:00:00-03:00', '2026-11-24T15:30:00-03:00', {
    id: 'uid-1:2026-11-24T18:00:00Z',
    seriesId: 's1',
    organizer: ana,
    attendees: [me, ana],
    bodyText: 'Agenda: the plan for next week',
    ...over,
  });
const decision = (summary: RuleDecision['summary']): RuleDecision => ({
  record: 'ask',
  alert: 'card',
  summary,
  gongOnCall: false,
  uncheckedRules: [],
});
const PARAGRAPH = { summary: 'Last time the plan was sent; the date is still open.', actionItems: '' };

let root: string;
let folder: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'anotacai-synthesis-'));
  folder = join(root, 'meetings');
  mkdirSync(folder);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

/** A past note of the series, as the recording and the summary leave it. */
function pastNote(name: string, change: Partial<MeetingFront>, summary: string): void {
  const front: MeetingFront = {
    ...FRONT,
    id: name,
    title: name,
    start: '2026-11-17T15:00:00-03:00',
    series_id: 's1',
    summary: 'done',
    ...change,
  };
  writeFileSync(
    join(folder, `${name}.md`),
    serializeMeeting(front, {
      Summary: summary,
      'Action items': `- [ ] Item of ${name}\n- [x] Closed of ${name}`,
    }),
  );
}

const briefText = (): string => {
  const dir = join(folder, 'briefs');
  const [name] = readdirSync(dir);
  return readFileSync(join(dir, name ?? 'none'), 'utf8');
};

function runner(over: Partial<BriefRunnerDeps> = {}) {
  const asked: { ev: CalendarEvent; notes: PastNote[] }[] = [];
  const run = createBriefRunner({
    settings: () => ({ on: true, leadMin: 10, meetingsFolder: folder }),
    zone: () => 'America/Sao_Paulo',
    owner: () => new Set([me.email]),
    decide: () => decision('allow'),
    index: (dir) => buildIndex(dir),
    log: () => {},
    changed: () => {},
    synthesize: async (e, _d, notes) => {
      asked.push({ ev: e, notes });
      return PARAGRAPH.summary;
    },
    heldNote: () => false,
    ...over,
  });
  return { run, asked };
}

describe('the synthesis paragraph of a brief', () => {
  test('only when the decision of the meeting is allow', async () => {
    for (const summary of ['ask', 'block'] as const) {
      const { run, asked } = runner({ decide: () => decision(summary) });
      await run.tick([ev()], new Date(START - 10 * MIN));
      expect(asked).toEqual([]);
      expect(briefText()).not.toContain('## From Claude');
      rmSync(join(folder, 'briefs'), { recursive: true });
    }
    pastNote('Kept Cadence', {}, 'The plan was sent.');
    const { run, asked } = runner();
    await run.tick([ev()], new Date(START - 10 * MIN));
    await run.settled();
    expect(asked).toHaveLength(1);
    expect(briefText()).toContain(`## From Claude\n\n${PARAGRAPH.summary}`);
  });

  test('no call when there is no past note to draw on', async () => {
    const { run, asked } = runner();
    await run.tick([ev()], new Date(START - 10 * MIN));
    await run.settled();
    expect(asked).toEqual([]);
    expect(briefText()).toContain('## Invite');
  });

  test('each brief is written on time; its paragraph is added when it comes, unless the owner changed the brief', async () => {
    pastNote('Kept Cadence', {}, 'The plan was sent.');
    const second = ev({ id: 'uid-2:2026-11-24T18:00:00Z', title: 'Partner Cadence' });
    const answers: ((text: string) => void)[] = [];
    const { run } = runner({
      synthesize: () => new Promise<string>((resolve) => answers.push(resolve)),
    });
    // The tick ends with both briefs written while neither paragraph has come.
    const ticked = run.tick([ev(), second], new Date(START - 10 * MIN)).then(() => 'written');
    const waited = new Promise((resolve) => setTimeout(() => resolve('waited'), 1000));
    expect(await Promise.race([ticked, waited])).toBe('written');
    const dir = join(folder, 'briefs');
    const names = readdirSync(dir).sort();
    expect(names).toHaveLength(2);
    for (const name of names) expect(readFileSync(join(dir, name), 'utf8')).not.toContain('## From Claude');
    // Asked once the notes are read, after the briefs are written.
    await expect.poll(() => answers.length).toBe(2);
    // The owner writes in the second brief before its paragraph comes.
    const partner = join(dir, names.find((n) => n.includes('Partner')) ?? '');
    writeFileSync(partner, `${readFileSync(partner, 'utf8')}\nMy line.\n`);
    for (const answer of answers) answer(PARAGRAPH.summary);
    await run.settled();
    const client = join(dir, names.find((n) => n.includes('Client')) ?? '');
    expect(readFileSync(client, 'utf8')).toContain(`## From Claude\n\n${PARAGRAPH.summary}`);
    expect(readFileSync(partner, 'utf8')).not.toContain('## From Claude');
    expect(readFileSync(partner, 'utf8')).toContain('My line.');
  });

  test('never with past notes of block-summary or held meetings, or of meetings that were never summarized', async () => {
    pastNote('Kept Cadence', { start: '2026-11-17T15:00:00-03:00' }, 'The plan was sent.');
    pastNote('Blocked Cadence', { start: '2026-11-16T15:00:00-03:00' }, 'BLOCKED TEXT');
    pastNote('Held Cadence', { start: '2026-11-15T15:00:00-03:00' }, 'HELD TEXT');
    pastNote('Asked Cadence', { start: '2026-11-14T15:00:00-03:00', summary: 'off' }, 'NEVER SENT');
    const { run, asked } = runner({
      heldNote: (m) => m.title === 'Blocked Cadence' || m.title === 'Held Cadence',
    });
    await run.tick([ev()], new Date(START - 10 * MIN));
    await run.settled();
    expect(asked[0]?.notes).toEqual([
      {
        title: 'Kept Cadence',
        start: '2026-11-17T15:00:00-03:00',
        summary: 'The plan was sent.',
        openItems: ['Item of Kept Cadence'],
        languages: ['pt', 'en'],
      },
    ]);
    // The local brief still links them all, as before.
    expect(briefText()).toContain('Blocked Cadence');
  });

  test('a synthesis that fails leaves the brief without it, written all the same', async () => {
    const { run } = runner({
      synthesize: async () => {
        throw new SummaryError('network');
      },
    });
    await run.tick([ev()], new Date(START - 10 * MIN));
    expect(briefText()).toContain('## Invite');
    expect(briefText()).not.toContain('## From Claude');
  });
});

describe('createBriefSynthesis', () => {
  const notes: PastNote[] = [
    {
      title: 'Kept Cadence',
      start: '2026-11-17T15:00:00-03:00',
      summary: 'Sent.',
      openItems: ['Date'],
      languages: ['pt'],
    },
  ];
  const make = (
    over: Partial<Parameters<typeof createBriefSynthesis>[0]> = {},
    backend = fakeBackend(() => PARAGRAPH),
  ) => {
    const timers: (() => void)[] = [];
    const logs: string[] = [];
    const synthesize = createBriefSynthesis({
      setting: () => 'ask',
      backend: async () => backend,
      now: () => 0,
      after: (_ms, then) => {
        timers.push(then);
        return () => {};
      },
      log: (line) => logs.push(line),
      ...over,
    });
    return { synthesize, backend, timers, logs };
  };

  test('allow runs it and gives the paragraph; ask and block make no call', async () => {
    const { synthesize, backend } = make();
    expect(await synthesize(ev(), decision('allow'), notes)).toBe(PARAGRAPH.summary);
    expect(await synthesize(ev(), decision('ask'), notes)).toBeUndefined();
    expect(await synthesize(ev(), decision('block'), notes)).toBeUndefined();
    expect(backend.calls).toHaveLength(1);
    expect(backend.calls[0]?.system).toContain('Brazilian Portuguese');
  });

  test('summaries off is final: no call even when a rule allows', async () => {
    const { synthesize, backend } = make({ setting: () => 'off' });
    expect(await synthesize(ev(), decision('allow'), notes)).toBeUndefined();
    expect(backend.calls).toHaveLength(0);
  });

  test('a failure or a timeout gives none, with a code in the log', async () => {
    const failing = make(
      {},
      fakeBackend(() => Promise.reject(new SummaryError('bad-key'))),
    );
    expect(await failing.synthesize(ev(), decision('allow'), notes)).toBeUndefined();
    expect(failing.logs).toEqual(['briefs: no synthesis (bad-key)']);

    let seen: AbortSignal | undefined;
    const hanging: SummarizerBackend = {
      summarize: (_p, signal) => {
        seen = signal;
        return new Promise(() => {});
      },
    };
    vi.useFakeTimers();
    try {
      const slow = make(
        {
          after: (ms, then) => {
            const timer = setTimeout(then, ms);
            return () => clearTimeout(timer);
          },
        },
        hanging as never,
      );
      let result: string | undefined | 'waiting' = 'waiting';
      void slow.synthesize(ev(), decision('allow'), notes).then((r) => {
        result = r;
      });
      await vi.advanceTimersByTimeAsync(SYNTHESIS_TIMEOUT_MS - 1);
      expect(result).toBe('waiting');
      await vi.advanceTimersByTimeAsync(1);
      expect(result).toBeUndefined();
      expect(seen?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  test('no past note, no call', async () => {
    const { synthesize, backend } = make();
    expect(await synthesize(ev(), decision('allow'), [])).toBeUndefined();
    expect(backend.calls).toHaveLength(0);
  });
});

describe('buildBriefPrompt', () => {
  test('the invite never goes out: only the title, the time, the names and the past notes, each in its block', () => {
    const invite = 'Join https://meet.example.com/j/123?pwd=abc Passcode: 482913';
    const p = buildBriefPrompt(
      {
        ev: ev({
          bodyText: invite,
          location: 'Room 1',
          joinUrl: 'https://meet.example.com/j/123',
          attendees: [me, ana, { email: 'bruno@realcompany.com' }],
        }),
        notes: [0, 1].map(() => ({ title: 'T', start: 'S', summary: 'Sent.', openItems: ['Date', 'Room'] })),
      },
      newCode,
    );
    const b = blocks(p.user, CODE);
    expect(b.TITLE).toBe('Client Cadence');
    expect(b.ATTENDEES).toBe('Ana Souza\nOwner');
    expect(b.INVITE).toBeUndefined();
    expect(b['PAST 1 SUMMARY']).toBe('Sent.');
    expect(b['PAST 2 OPEN ACTION ITEMS']).toBe('Date\nRoom');
    const all = p.system + p.user;
    for (const secret of ['482913', 'pwd=abc', 'meet.example.com', 'realcompany.com', 'Room 1'])
      expect(all).not.toContain(secret);
    expect(p.system).toContain('English');
  });
});

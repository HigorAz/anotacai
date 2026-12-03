import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';
import { NO_ACCOUNTS } from '../../../src/core/calendar/accounts.ts';
import { buildAgenda } from '../../../src/core/calendar/agenda.ts';
import { agendaViewOf, type CalendarView } from '../../../src/core/calendar/view.ts';
import { announceEntries } from '../../../src/core/recording/announce.ts';
import { popoverModel } from '../../../src/renderer/popover/model.ts';
import { Popover, RecordingButtons } from '../../../src/renderer/popover/Popover.tsx';
import type { PopoverView } from '../../../src/shared/ipc.ts';
import type { CalendarEvent } from '../../../src/shared/types.ts';
import { event } from '../core/calendar/make.ts';

const ZONE = 'America/Sao_Paulo';
const ZOOM = 'https://zoom.us/j/123';
const iso = (time: string, day = '24') => `2026-11-${day}T${time}:00-03:00`;
const clock = (time: string) => new Date(iso(time));
const at = (title: string, start: string, end: string, over: Partial<CalendarEvent> = {}, day = '24') =>
  event(title, iso(start, day), iso(end, day), over);

function viewOf(
  events: CalendarEvent[],
  time: string,
  over: {
    recording?: boolean;
    stale?: boolean;
    calendar?: Partial<CalendarView>;
    noRecord?: string[];
    summaries?: PopoverView['summaries'];
    live?: boolean;
    recent?: PopoverView['recent'];
    recordingNow?: PopoverView['recordingNow'];
    languages?: PopoverView['languages'];
    announce?: PopoverView['announce'];
  } = {},
): PopoverView {
  const agenda = buildAgenda(events, clock(time), ZONE, over.stale ?? false);
  return {
    calendar: {
      agenda: agendaViewOf(agenda),
      providers: [{ id: 'eventkit', state: 'ok', attendeesKnown: true, lastSync: '2026-11-24T13:00:00Z' }],
      actions: { allow: false, accounts: NO_ACCOUNTS },
      ...over.calendar,
    },
    now: clock(time).toISOString(),
    recording: over.recording ?? false,
    noRecord: over.noRecord ?? [],
    recordHotkey: '⌃⌥R',
    platform: 'darwin',
    summaries: over.summaries ?? [],
    ...(over.live && { live: true }),
    ...(over.recordingNow && { recordingNow: over.recordingNow }),
    recent: over.recent ?? [],
    ...(over.languages && { languages: over.languages }),
    ...(over.announce && { announce: over.announce }),
  };
}

const model = (events: CalendarEvent[], time: string, over: Parameters<typeof viewOf>[2] = {}) =>
  popoverModel(viewOf(events, time, over), clock(time), ZONE);
const html = (events: CalendarEvent[], time: string, over: Parameters<typeof viewOf>[2] = {}) =>
  renderToStaticMarkup(
    <Popover
      model={model(events, time, over)}
      onJoin={() => {}}
      onRecord={() => {}}
      onSettings={() => {}}
      onSummary={() => {}}
      onLive={() => {}}
      onStop={() => {}}
      onPause={() => {}}
      onNever={() => {}}
    />,
  );

const standup = at('Team Stand-Up', '09:15', '09:30', { joinUrl: ZOOM, platform: 'zoom' });
const client = at('Client Cadence', '15:00', '16:00', { joinUrl: ZOOM, platform: 'zoom' });
const partner = at('Partner Cadence', '15:00', '15:30');

describe('popoverModel', () => {
  test('a row for each meeting of today that is not over, with its time and buttons', () => {
    expect(model([standup, client], '08:00').today).toEqual([
      {
        id: standup.id,
        time: '09:15',
        title: 'Team Stand-Up',
        overlap: false,
        running: false,
        join: true,
        rec: false,
      },
      {
        id: client.id,
        time: '15:00',
        title: 'Client Cadence',
        overlap: false,
        running: false,
        join: true,
        rec: false,
      },
    ]);
    expect(model([standup, client], '10:00').today.map((r) => r.title)).toEqual(['Client Cadence']);
  });

  test('a row without a link has no Join; Rec only while recording can start', () => {
    const [row] = model([partner], '08:00').today;
    expect(row).toMatchObject({ join: false, rec: false });
    expect(model([partner], '08:00', { recording: true }).today[0]).toMatchObject({ join: false, rec: true });
  });

  test('no Rec for a meeting a never-record rule covers, while the others have it', () => {
    const rows = model([standup, client], '08:00', { recording: true, noRecord: [client.id] }).today;
    expect(rows.map((r) => [r.title, r.rec])).toEqual([
      ['Team Stand-Up', true],
      ['Client Cadence', false],
    ]);
  });

  test('the never-record switch is on each row that may be recorded; the series one only for a series', () => {
    const weekly = at('Weekly', '11:00', '11:30', { seriesId: 'uid-w' });
    const rows = model([standup, weekly, client], '08:00', { recording: true, noRecord: [client.id] }).today;
    expect(rows.map((r) => [r.title, r.never ?? false, r.series ?? false])).toEqual([
      ['Team Stand-Up', true, false],
      ['Weekly', true, true],
      ['Client Cadence', false, false],
    ]);
    expect(model([weekly], '08:00').today[0]?.never).toBeUndefined(); // nothing to stop without recording
    const shown = html([standup, weekly], '08:00', { recording: true });
    expect(shown.match(/>Never record this meeting</g)).toHaveLength(2);
    expect(shown.match(/>Never record this series</g)).toHaveLength(1);
  });

  test('meetings that collide are marked', () => {
    expect(model([standup, client, partner], '08:00').today.map((r) => [r.title, r.overlap])).toEqual([
      ['Team Stand-Up', false],
      ['Client Cadence', true],
      ['Partner Cadence', true],
    ]);
  });

  test('a running meeting is marked', () => {
    expect(model([standup], '09:20').today[0]).toMatchObject({ running: true });
  });

  test('free until the next meeting, or for the rest of today; nothing while one runs', () => {
    expect(model([standup, client], '10:00').free).toBe('free until 15:00');
    expect(model([standup], '10:00').free).toBe('free for the rest of today');
    expect(model([at('Tomorrow', '09:00', '09:30', {}, '25')], '10:00').free).toBe(
      'free for the rest of today',
    );
    expect(model([standup], '09:20').free).toBeUndefined();
  });

  test('nothing is said to be free while what is in the calendar is not known', () => {
    expect(model([], '10:00', { calendar: { providers: [] } }).free).toBeUndefined();
    const unsynced = { providers: [{ id: 'eventkit' as const, state: 'ok' as const, attendeesKnown: true }] };
    expect(model([], '10:00', { calendar: unsynced }).free).toBeUndefined();
    expect(model([standup, client], '10:00', { stale: true }).free).toBeUndefined();
    expect(model([], '10:00').free).toBe('free for the rest of today');
  });

  test('tomorrow: how many, and its rows', () => {
    const tomorrow = [at('Early', '08:00', '08:30', {}, '25'), at('Late', '17:00', '17:30', {}, '25')];
    const m = model([standup, ...tomorrow], '08:00');
    expect(m.tomorrow.map((r) => [r.time, r.title])).toEqual([
      ['08:00', 'Early'],
      ['17:00', 'Late'],
    ]);
  });

  test('a stale calendar says since when, in the local time', () => {
    expect(model([standup], '08:00').stale).toBeUndefined();
    const stale = model([standup], '08:00', {
      stale: true,
      calendar: { staleSince: '2026-11-24T10:42:00Z' },
    });
    expect(stale.stale).toBe('Not up to date since 07:42');
    expect(model([standup], '08:00', { stale: true }).stale).toBe('Not up to date');
  });

  test('before any calendar answered, and without any calendar', () => {
    const waiting = model([], '08:00', {
      calendar: { providers: [{ id: 'eventkit', state: 'ok', attendeesKnown: true }] },
    });
    expect(waiting.notice).toBe('Waiting for the calendar...');
    expect(model([], '08:00', { calendar: { providers: [] } }).notice).toBe(
      'No calendar is set up. Add one in Settings.',
    );
    expect(model([], '08:00').notice).toBe('No more meetings today');
    expect(model([standup], '08:00').notice).toBeUndefined();
  });

  test('all-day events show as such, first', () => {
    const day = { ...event('Holiday', '2026-11-24', '2026-11-25'), isAllDay: true };
    expect(model([standup, day], '08:00').today.map((r) => [r.time, r.title, r.join, r.rec])).toEqual([
      ['All day', 'Holiday', false, false],
      ['09:15', 'Team Stand-Up', true, false],
    ]);
  });

  test('titles from strangers are cleaned and cut', () => {
    const odd = at(`‮Secret\n${'x'.repeat(80)}`, '09:15', '09:30');
    const [row] = model([odd], '08:00').today;
    expect(row?.title).toMatch(/^Secret x+…$/);
    expect(Array.from(row?.title ?? '')).toHaveLength(50);
  });

  test('the record line is there only while recording can start', () => {
    expect(model([], '08:00').recordNow).toBeUndefined();
    expect(model([], '08:00', { recording: true }).recordNow).toEqual({
      label: 'Start recording now',
      hotkey: '⌃⌥R',
    });
  });

  test('the live window is offered only while a recording runs', () => {
    expect(model([], '08:00').live).toBeUndefined();
    expect(model([], '08:00', { live: true }).live).toBe('Live transcript and notes');
  });
});

describe('Popover', () => {
  test('today with free until, Join on rows with a link, no Rec while recording is not there', () => {
    const shown = html([standup, client, partner], '08:00');
    expect(shown).toContain('Today');
    expect(shown).toContain('free until 09:15');
    expect(shown.match(/>Join</g)).toHaveLength(2);
    expect(shown).not.toContain('>Rec<');
    expect(shown).not.toContain('Start recording now');
    expect(shown).toContain('Settings');
  });

  test('Rec on every row and the record line while recording can start', () => {
    const shown = html([standup, client, partner], '08:00', { recording: true });
    expect(shown.match(/>Rec</g)).toHaveLength(3);
    expect(shown).toContain('Start recording now');
    expect(shown).toContain('⌃⌥R');
  });

  test('a line opens the live window while a recording runs', () => {
    expect(html([], '08:00')).not.toContain('Live transcript and notes');
    expect(html([], '08:00', { live: true })).toContain('Live transcript and notes');
  });

  test('the overlap marker, the running marker and the stale marker', () => {
    expect(html([client, partner], '08:00')).toMatch(/aria-label="overlaps another meeting"/);
    expect(html([standup], '09:20')).toMatch(/aria-label="now"/);
    expect(html([standup], '08:00', { stale: true })).toContain('Not up to date');
  });

  /** Each row of the page as its own piece of markup. */
  const rowsOf = (page: string) => page.match(/<li class="row[^"]*">.*?<\/li>/gs) ?? [];

  test('one filled button at most: Join of the first meeting that is on, and no other', () => {
    // Nothing is on at 08:00: every Join is a quiet button.
    expect(html([standup, client, partner], '08:00', { recording: true })).not.toContain('class="go"');
    // The stand-up is on at 09:20: its Join is the filled one, the later meeting's is not.
    const on = rowsOf(html([standup, client], '09:20', { recording: true }));
    expect(on.map((row) => row.includes('<button type="button" class="go">Join</button>'))).toEqual([
      true,
      false,
    ]);
    expect(on.map((row) => row.includes('>Join<'))).toEqual([true, true]);
    // Two meetings on at once, both with a link: still one filled button, the first one's.
    const overlap = at('Second Call', '09:10', '09:40', { joinUrl: ZOOM, platform: 'zoom' });
    const both = rowsOf(html([overlap, standup], '09:20', { recording: true }));
    expect(both.map((row) => row.startsWith('<li class="row running">'))).toEqual([true, true]);
    expect(both.map((row) => row.includes('class="go"'))).toEqual([true, false]);
    // A meeting that is on without a link has no Join: the filled button goes to the one that has.
    const noLink = at('In the room', '09:00', '10:00');
    const mixed = rowsOf(html([noLink, standup], '09:20', { recording: true }));
    expect(mixed.map((row) => row.includes('class="go"'))).toEqual([false, true]);
  });

  test('recording is marked by the style sheet on its buttons, never by a typed dot', () => {
    const shown = html([standup, client, partner], '08:00', { recording: true });
    expect(shown.match(/<button type="button" class="rec">Rec<\/button>/g)).toHaveLength(3);
    expect(shown).toMatch(/<button type="button" class="rec"><span>Start recording now<\/span><kbd>/);
    expect(shown).not.toContain('\u25cf Start');
    // The dot itself: a rule of the style sheet for that class, in the recording colour.
    const css = readFileSync(join(import.meta.dirname, '../../../src/renderer/shared/style.css'), 'utf8');
    const rule = /button\.rec::before,[^{]*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toContain('background: var(--rec);');
    expect(rule).toContain('border-radius: 50%;');
  });

  test('tomorrow shows its count and is folded', () => {
    const shown = html([standup, at('Early', '08:00', '08:30', {}, '25')], '08:00');
    expect(shown).toContain('Tomorrow <span class="chip">1</span>');
    expect(shown).not.toContain('Early');
  });

  test('a title is text, never markup', () => {
    const shown = html([at('<img src=x onerror=alert(1)>', '09:15', '09:30')], '08:00');
    expect(shown).not.toContain('<img');
    expect(shown).toContain('&lt;img');
  });
});

describe('summaries in the popover', () => {
  test('an ask is one line with Yes and Not this one; a failure says why and can be tried again', () => {
    const shown = html([], '08:00', {
      summaries: [
        { id: 'rec-1', title: 'Weekly Plan', state: 'ask' },
        { id: 'rec-2', title: 'Client Cadence', state: 'running' },
        { id: 'rec-3', title: 'Partner Sync', state: 'failed', message: 'Claude took too long to answer.' },
      ],
    });
    expect(shown).toContain('Summarize Weekly Plan?');
    expect(shown).toContain('Summarizing Client Cadence...');
    expect(shown).toContain('Partner Sync was not summarized. Claude took too long to answer.');
    expect(shown.match(/>Yes</g)).toHaveLength(1);
    expect(shown.match(/>Try again</g)).toHaveLength(1);
    expect(shown.match(/>Not this one</g)).toHaveLength(2);
  });

  test('with summaries off, recent meetings are offered with Summarize, at most three', () => {
    const shown = html([], '08:00', {
      summaries: ['a', 'b', 'c', 'd'].map((id) => ({ id, title: `Meeting ${id}`, state: 'offer' as const })),
    });
    expect(shown.match(/>Summarize</g)).toHaveLength(3);
    expect(shown).toContain('Meeting a');
    expect(shown).not.toContain('Meeting d');
    expect(shown).not.toContain('Meeting a?');
  });

  test('none, no section', () => {
    expect(html([], '08:00')).not.toContain('Summar');
  });
});

test('recent manual recordings each have Rename; with none there is no such section', () => {
  const recent = [
    {
      id: 'rec-2',
      title: 'Call with the bank',
      stamp: '2026-11-26 1556',
      start: '2026-11-26T15:56:32-03:00',
    },
  ];
  const shown = html([], '16:00', { recent });
  expect(shown).toContain('Recent recordings');
  expect(shown).toContain('2026-11-26 1556');
  expect(shown).toContain('Call with the bank');
  expect(shown).toMatch(/<button type="button">Rename<\/button>/);
  expect(html([], '16:00')).not.toContain('Recent recordings');
});

describe('a recording that runs, in the popover', () => {
  // 13:47 in the zone of the window.
  const on = (state: 'recording' | 'paused' | 'stopping', title = 'Team Stand-Up') => ({
    state,
    title,
    startedAt: '2026-11-24T16:47:12.000Z',
  });
  const busy = (state: Parameters<typeof on>[0] = 'recording') => ({
    recording: true,
    recordingNow: on(state),
  });

  test('nothing of it while no recording runs', () => {
    expect(model([standup], '08:00', { recording: true }).recording).toBeUndefined();
    expect(html([standup], '08:00', { recording: true })).not.toContain('recording-bar');
  });

  test('while it records: what it is, since when, Pause and Stop', () => {
    expect(model([standup], '08:00', busy()).recording).toEqual({
      state: 'recording',
      text: 'Recording Team Stand-Up',
      since: 'since 13:47',
      actions: ['pause', 'stop'],
    });
  });

  test('paused: Resume and Stop; being finished: nothing to press', () => {
    expect(model([], '08:00', busy('paused')).recording).toMatchObject({
      state: 'paused',
      text: 'Paused Team Stand-Up',
      actions: ['resume', 'stop'],
    });
    expect(model([], '08:00', busy('stopping')).recording).toMatchObject({
      state: 'stopping',
      text: 'Finishing Team Stand-Up',
      actions: [],
    });
  });

  test('a recording with no title, or with no start that can be read', () => {
    const bare = { recording: true, recordingNow: { state: 'recording' as const, title: '' } };
    expect(model([], '08:00', bare).recording).toEqual({
      state: 'recording',
      text: 'Recording',
      actions: ['pause', 'stop'],
    });
    const odd = { recording: true, recordingNow: { ...on('recording'), startedAt: 'yesterday' } };
    expect(model([], '08:00', odd).recording?.since).toBeUndefined();
  });

  // Before, the popover of a running recording still said "Start recording now" and had Rec on every row.
  test('nothing offers to start another one: no record line and no Rec, in any of its states', () => {
    for (const state of ['recording', 'paused', 'stopping'] as const) {
      const m = model([standup, client], '08:00', busy(state));
      expect(m.recordNow).toBeUndefined();
      expect(m.today.map((r) => r.rec)).toEqual([false, false]);
      const shown = html([standup, client], '08:00', busy(state));
      expect(shown).not.toContain('Start recording now');
      expect(shown).not.toMatch(/<button[^>]*class="rec"/);
    }
  });

  test('the never-record switches stay: they are about the meetings, not about this recording', () => {
    const m = model([standup, client], '08:00', busy());
    expect(m.today.map((r) => r.never)).toEqual([true, true]);
    expect(html([standup, client], '08:00', busy()).match(/Never record this meeting/g)).toHaveLength(2);
  });

  test('the bar is a status with its buttons, above Today; red by its class, never by a typed dot', () => {
    const shown = html([standup], '08:00', busy());
    const bar = /<div class="recording-bar recording" role="status">.*?<\/div>/.exec(shown)?.[0] ?? '';
    expect(bar).toContain('<span class="what">Recording Team Stand-Up</span>');
    expect(bar).toContain('<span class="time">since 13:47</span>');
    expect(
      [...bar.matchAll(/<button type="button" data-recording="(\w+)">(\w+)<\/button>/g)].map((m) =>
        m.slice(1),
      ),
    ).toEqual([
      ['pause', 'Pause'],
      ['stop', 'Stop'],
    ]);
    expect(bar).not.toMatch(/[●⏺🔴]/u);
    expect(shown.indexOf('recording-bar')).toBeLessThan(shown.indexOf('<h1>Today</h1>'));
    expect(html([standup], '08:00', busy('paused'))).toContain('class="recording-bar paused"');
  });

  test('Copy notice is in the bar while it records or is paused, never while it is being finished', () => {
    const announce = announceEntries('auto', undefined, true);
    const shown = html([standup], '08:00', { ...busy(), announce });
    const bar = /<div class="recording-bar recording" role="status">.*?<\/div>/.exec(shown)?.[0] ?? '';
    expect(
      [...bar.matchAll(/<button type="button" data-announce="(\w+)">([^<]+)<\/button>/g)].map((m) =>
        m.slice(1),
      ),
    ).toEqual([
      ['pt', 'Copy notice PT'],
      ['en', 'Copy notice EN'],
    ]);
    expect(model([], '08:00', { ...busy('paused'), announce }).announce).toEqual(announce);
    expect(model([], '08:00', { ...busy('stopping'), announce }).announce).toBeUndefined();
    expect(model([], '08:00', { recording: true, announce }).announce).toBeUndefined();
    const one = html([], '08:00', { ...busy(), announce: announceEntries('en', 'en', true) });
    expect(one).toContain('<button type="button" data-announce="en">Copied</button>');
  });

  test('its title is text, never markup', () => {
    const shown = html([], '08:00', { recording: true, recordingNow: on('recording', '<b>x</b>') });
    expect(shown).toContain('Recording &lt;b&gt;x&lt;/b&gt;');
  });
});

describe('the main language beside Rec', () => {
  const standup = at('Standup', '15:00', '15:30', { joinUrl: ZOOM });
  const languages = { adhoc: 'auto' as const, events: { [standup.id]: 'en' as const } };
  test('each Rec and Start recording now show the language their recording would start with', () => {
    const m = model([standup], '15:05', { recording: true, languages });
    expect(m.today[0]).toMatchObject({ rec: true, language: 'en' });
    expect(m.recordNow?.language).toBe('auto');
    const shown = html([standup], '15:05', { recording: true, languages });
    expect(shown).toMatch(
      /value="en"[^>]*name="language">EN<\/button><\/span><\/span><button type="button" class="rec">Rec/,
    );
    expect(shown).toMatch(/value="auto"[^>]*name="language">Auto<\/button>/);
  });
  test('none while a recording runs, and none where Rec is not offered', () => {
    const busy = model([standup], '15:05', {
      recording: true,
      languages,
      recordingNow: { state: 'recording', title: 'Standup', startedAt: iso('15:01') },
    });
    expect(busy.today[0]).not.toHaveProperty('language');
    expect(model([standup], '15:05', { languages }).today[0]).not.toHaveProperty('language');
  });
});

test('the Pause and the Resume of the bar say which of the two was pressed', () => {
  const pressed: string[] = [];
  const press = (actions: ('pause' | 'resume' | 'stop')[]) => {
    const buttons = RecordingButtons({
      actions,
      onStop: () => pressed.push('stop'),
      onPause: (action) => pressed.push(action),
    }) as unknown as { props: { children: { props: { onClick(): void } }[] } };
    for (const button of buttons.props.children) button.props.onClick();
  };
  press(['pause', 'stop']);
  press(['resume', 'stop']);
  expect(pressed).toEqual(['pause', 'stop', 'resume', 'stop']);
});

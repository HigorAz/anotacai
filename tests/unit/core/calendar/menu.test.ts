import { expect, test } from 'vitest';
import { NO_ACCOUNTS } from '../../../../src/core/calendar/accounts.ts';
import { buildAgenda } from '../../../../src/core/calendar/agenda.ts';
import { calendarMenu, joinAddress, type MenuState, openable } from '../../../../src/core/calendar/menu.ts';
import type { CalendarEvent } from '../../../../src/shared/types.ts';
import { allDay, event } from './make.ts';

const NOW = new Date('2026-11-25T12:00:00Z'); // 09:00 in Sao Paulo
const ZONE = 'America/Sao_Paulo';
const ZOOM = 'https://zoom.us/j/123';
const at = (title: string, from: string, to: string, over: Partial<CalendarEvent> = {}) =>
  event(title, `2026-11-25T${from}:00-03:00`, `2026-11-25T${to}:00-03:00`, over);

function lines(events: CalendarEvent[], over: Partial<MenuState> = {}) {
  return calendarMenu({
    agenda: buildAgenda(events, NOW, ZONE, false),
    now: NOW,
    timeZone: ZONE,
    providers: [],
    actions: { allow: false, accounts: NO_ACCOUNTS },
    notices: [],
    ...over,
  });
}
const labels = (...args: Parameters<typeof lines>) => lines(...args).map((l) => l.label);

test('what is still to come today, with its time, and nothing else', () => {
  expect(
    labels([
      at('Over', '08:00', '09:00'),
      at('Running', '08:30', '09:30'),
      at('Later', '15:00', '15:30'),
      allDay('Holiday', '2026-11-25', '2026-11-26'),
      event('Tomorrow', '2026-11-26T09:00:00-03:00', '2026-11-26T09:30:00-03:00'),
    ]),
  ).toEqual(['08:30  Running', '15:00  Later', 'Refresh now']);
});

test('at most 8 meetings', () => {
  const many = Array.from({ length: 12 }, (_, i) => at(`M${i}`, `${10 + i}:00`, `${10 + i}:30`));
  expect(labels(many)).toEqual([
    ...many.slice(0, 8).map((e, i) => `${10 + i}:00  ${e.title}`),
    'Refresh now',
  ]);
});

test('times are those of the owner', () => {
  const utc = event('Call', '2026-11-25T18:00:00Z', '2026-11-25T18:30:00Z');
  expect(labels([utc])).toEqual(['15:00  Call', 'Refresh now']);
});

test('a meeting with a link can be clicked, one without or with one that may not be opened cannot', () => {
  const found = lines([
    at('Zoom', '15:00', '15:30', { joinUrl: ZOOM }),
    at('Room', '16:00', '16:30'),
    at('Odd', '17:00', '17:30', { joinUrl: 'javascript:alert(1)' }),
    at('Plain', '18:00', '18:30', { joinUrl: 'http://zoom.us/j/1' }),
    at('Fake', '19:00', '19:30', { joinUrl: 'https://evil.example.com/j/1', platform: 'zoom' }),
  ]);
  expect(found.map((l) => l.action?.type)).toEqual([
    'join',
    undefined,
    undefined,
    undefined,
    undefined,
    'refresh',
  ]);
});

test('the meeting to join now is on top', () => {
  const found = lines([
    at('Running', '08:30', '09:30', { joinUrl: ZOOM }),
    at('Later', '15:00', '15:30', { joinUrl: ZOOM }),
  ]);
  expect(found[0]).toEqual({
    label: 'Join Running',
    action: { type: 'join', eventId: 'Running:2026-11-25T08:30:00-03:00' },
  });
  expect(labels([at('Later', '15:00', '15:30', { joinUrl: ZOOM })])).not.toContain('Join Later');
  expect(labels([at('Soon', '09:15', '09:45', { joinUrl: ZOOM })])[0]).toBe('Join Soon');
});

test('titles of strangers are one short line, and mark no key', () => {
  const [label = ''] = labels([at(`Q&A ‮${'x'.repeat(200)}\nsecond`, '15:00', '15:30')]);
  expect(label).toMatch(/^15:00 {2}Q&&A x+…$/);
  expect(label.length).toBeLessThan(70);
  expect(labels([at('', '15:00', '15:30')])[0]).toBe('15:00  (No title)');
});

test('a provider with something to say has a line, in the times of the owner', () => {
  const providers: MenuState['providers'] = [
    { id: 'eventkit', state: 'ok', attendeesKnown: true },
    {
      id: 'graph',
      state: 'error',
      detail: 'Microsoft asked to wait until 2026-11-25T15:05:00.000Z',
      attendeesKnown: false,
    },
    {
      id: 'ics',
      state: 'error',
      detail: 'A&B: HTTP 404, showing its last copy, from 2026-11-25T11:00:00.000Z',
      attendeesKnown: false,
    },
  ];
  expect(lines([], { providers })).toEqual([
    { label: 'Microsoft 365: Microsoft asked to wait until 2026-11-25 12:05' },
    { label: 'Calendar links: A&&B: HTTP 404, showing its last copy, from 2026-11-25 08:00' },
    { label: 'Refresh now', action: { type: 'refresh' } },
  ]);
  const long = [
    { id: 'ics' as const, state: 'error' as const, detail: 'x'.repeat(500), attendeesKnown: false },
  ];
  expect(labels([], { providers: long })[0]).toHaveLength(140);
});

test('what the owner can do, and what was said last', () => {
  expect(
    lines([], {
      actions: {
        allow: true,
        accounts: {
          google: {
            connect: true,
            own: false,
            full: false,
            list: [
              { id: 'main', name: 'ana@example.com', calendarId: 'google', state: 'ok' },
              { id: 'w1', name: 'R&D <bia@example.org>', calendarId: 'google-w1', state: 'needs-auth' },
            ],
          },
          graph: {
            connect: true,
            own: false,
            full: false,
            list: [{ id: 'main', name: 'Microsoft account', calendarId: 'graph', state: 'needs-auth' }],
          },
        },
      },
      notices: ['Something happened'],
    }),
  ).toEqual([
    { label: 'Something happened' },
    { label: 'Allow calendar...', action: { type: 'allow' } },
    // Only the accounts that need a sign-in, each by its name; nothing signs out from the menu.
    {
      label: 'Sign in to Google again (R&&D <bia@example.org>)...',
      action: { type: 'sign-in', account: 'google', id: 'w1' },
    },
    {
      label: 'Sign in to Microsoft again (Microsoft account)...',
      action: { type: 'sign-in', account: 'graph', id: 'main' },
    },
    { label: 'Refresh now', action: { type: 'refresh' } },
  ]);
});

test('a click opens the meeting of its line, while it is there', () => {
  const agenda = buildAgenda(
    [at('A', '15:00', '15:30', { joinUrl: ZOOM }), at('B', '16:00', '16:30')],
    NOW,
    ZONE,
    false,
  );
  expect(joinAddress(agenda, 'A:2026-11-25T15:00:00-03:00')).toBe(ZOOM);
  expect(joinAddress(agenda, 'B:2026-11-25T16:00:00-03:00')).toBeUndefined();
  expect(joinAddress(agenda, 'gone')).toBeUndefined();
});

test('a click opens a Teams meeting in the desktop app only when that setting is on', () => {
  const teams = 'https://teams.microsoft.com/l/meetup-join/abc';
  const agenda = buildAgenda(
    [at('T', '15:00', '15:30', { joinUrl: teams, platform: 'teams' })],
    NOW,
    ZONE,
    false,
  );
  const id = 'T:2026-11-25T15:00:00-03:00';
  expect(joinAddress(agenda, id)).toBe(teams);
  expect(joinAddress(agenda, id, { teamsDesktop: false })).toBe(teams);
  expect(joinAddress(agenda, id, { teamsDesktop: true })).toBe(teams.replace('https:', 'msteams:'));
});

test.each([
  ['https://zoom.us/j/1', true],
  ['msteams://teams.microsoft.com/l/meetup-join/1', true],
  ['http://zoom.us/j/1', false],
  ['file:///Applications/Calculator.app', false],
  ['javascript:alert(1)', false],
  ['x-apple.systempreferences:x', false],
  ['zoommtg://zoom.us/join', false],
  ['not an address', false],
  [undefined, false],
])('%s may be opened: %s', (address, yes) => {
  expect(openable(address)).toBe(yes ? address : undefined);
});

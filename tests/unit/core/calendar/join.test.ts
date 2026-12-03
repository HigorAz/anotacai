import { describe, expect, test } from 'vitest';
import { buildAgenda } from '../../../../src/core/calendar/agenda.ts';
import { joinUrlFor, pickJoinTarget } from '../../../../src/core/calendar/join.ts';
import { detectJoinLink } from '../../../../src/core/calendar/links.ts';
import type { CalendarEvent } from '../../../../src/shared/types.ts';
import { allDay, event } from './make.ts';
import { pick, seeded } from './random.ts';

const LINK = 'https://example.zoom.us/j/123456789';
const at = (title: string, start: string, end: string, over: Partial<CalendarEvent> = {}) =>
  event(title, `2026-11-24T${start}:00-03:00`, `2026-11-24T${end}:00-03:00`, { joinUrl: LINK, ...over });
const clock = (time: string) => new Date(`2026-11-24T${time}-03:00`);

/** The agenda was built at `built`, which may be long before the hotkey is pressed. */
function target(events: CalendarEvent[], time: string, built = time): string | undefined {
  const agenda = buildAgenda(events, clock(built), 'America/Sao_Paulo', false);
  return pickJoinTarget(agenda, clock(time))?.title;
}

describe('pickJoinTarget', () => {
  test('picks the running meeting over the upcoming one', () => {
    const events = [at('Running', '14:00', '15:00'), at('Next', '14:50', '15:30')];
    expect(target(events, '14:49:00')).toBe('Running');
  });

  test('returns undefined when nothing is near', () => {
    expect(target([], '14:00:00')).toBeUndefined();
    expect(target([at('Past', '10:00', '11:00'), at('Later', '15:00', '15:30')], '14:00:00')).toBeUndefined();
  });

  test.each([
    ['14:45:00', 'Next'],
    ['14:44:59', undefined],
    ['14:44:59.999', undefined],
    ['14:59:59', 'Next'],
    ['15:00:00', 'Next'], // now running
    ['15:29:59', 'Next'],
    ['15:30:00', undefined],
  ])('the next one counts from 15 minutes before: %s gives %s', (time, title) => {
    expect(target([at('Next', '15:00', '15:30')], time)).toBe(title);
  });

  test('a running meeting without a link leaves the next one', () => {
    const events = [at('Room', '14:00', '15:00', { joinUrl: undefined }), at('Next', '14:50', '15:30')];
    expect(target(events, '14:40:00')).toBe('Next');
  });

  test('of several running, the one that started last', () => {
    const events = [
      at('Old', '13:00', '16:00'),
      at('New', '14:30', '15:00'),
      at('No link', '14:40', '15:00', { joinUrl: undefined }),
    ];
    expect(target(events, '14:45:00')).toBe('New');
    expect(target(events.toReversed(), '14:45:00')).toBe('New');
  });

  test('ties go by title, running or next', () => {
    const events = [at('B', '15:00', '15:30'), at('A', '15:00', '15:30')];
    expect(target(events, '15:10:00')).toBe('A');
    expect(target(events, '14:50:00')).toBe('A');
  });

  test('the earliest of the next that has a link', () => {
    const events = [
      at('Third', '14:12', '14:30'),
      at('Second', '14:10', '14:30'),
      at('First', '14:05', '14:30', { joinUrl: undefined }),
    ];
    expect(target(events, '14:00:00')).toBe('Second');
  });

  test('the earliest, whatever the order of the lists', () => {
    const [a, b] = [at('A', '14:05', '14:30'), at('B', '14:10', '14:30')];
    const agenda = { current: [], next: [b], today: [b, a], tomorrow: [], stale: false };
    expect(pickJoinTarget(agenda, clock('14:00:00'))?.title).toBe('A');
  });

  test('all-day events are never joined', () => {
    const day = { ...allDay('Offsite', '2026-11-24', '2026-11-25'), joinUrl: LINK };
    expect(target([day], '14:00:00')).toBeUndefined();
    const soon = { ...allDay('Offsite', '2026-11-25', '2026-11-26'), joinUrl: LINK };
    expect(pickJoinTarget(buildAgenda([soon], clock('20:50:00'), 'UTC', false), clock('20:50:00'))).toBe(
      undefined,
    );
  });

  test('a link that cannot be opened counts as none', () => {
    const events = [at('Bad', '14:00', '15:00', { joinUrl: 'file:///etc/hosts' })];
    expect(target(events, '14:10:00')).toBeUndefined();
  });

  test('works on an agenda built long before', () => {
    const events = [at('Morning', '09:00', '10:00'), at('Afternoon', '15:00', '16:00')];
    expect(target(events, '15:10:00', '08:00:00')).toBe('Afternoon');
    expect(target(events, '14:50:00', '08:00:00')).toBe('Afternoon');
  });

  test('the agenda is not changed', () => {
    const agenda = buildAgenda(
      [at('B', '15:00', '16:00'), at('A', '14:00', '15:30')],
      clock('15:10:00'),
      'UTC',
      false,
    );
    const before = structuredClone(agenda);
    pickJoinTarget(agenda, clock('15:10:00'));
    expect(agenda).toEqual(before);
  });
});

describe('joinUrlFor', () => {
  const url = (joinUrl: string | undefined, teamsDesktop = true) =>
    joinUrlFor(event('M', '2026-11-24T15:00:00Z', '2026-11-24T16:00:00Z', { joinUrl }), { teamsDesktop });
  const rest = [
    '//teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=%7b%22Tid%22%3a%22x%22%7d',
    '//teams.microsoft.com/meet/123456?p=AbC',
    '//gov.teams.microsoft.com/l/meetup-join/19%3ax/0',
    '//teams.cloud.microsoft/meet/123',
    '//teams.live.com/meet/123?p=x',
    '//teams.microsoft.com/L/MEETUP-JOIN/19%3ax/0',
  ];

  test.each(rest)('Teams link becomes msteams: only when the setting is on: %s', (r) => {
    expect(url(`https:${r}`)).toBe(`msteams:${r}`);
    expect(url(`https:${r}`, false)).toBe(`https:${r}`);
    expect(url(`HTTPS:${r}`)).toBe(`msteams:${r}`);
  });

  test.each([
    'https://teams.microsoft.com/',
    'https://teams.microsoft.com/l/channel/19%3ax/General',
    'https://teams.microsoft.com/l/meetup-join/',
    'https://teams.microsoft.com/l/meetup-joined/x',
    'https://teams.microsoft.com/v2/?x=/l/meetup-join/x',
    'https://example.com/l/meetup-join/19%3ax/0',
    'https://teams.microsoft.com.example.com/l/meetup-join/x',
    'https://notteams.microsoft.com/l/meetup-join/x',
    'https://example.com/?u=https://teams.microsoft.com/l/meetup-join/x',
    'https://teams.live.com/l/meetup-join/x',

    'https://nam.safelinks.protection.outlook.com/?url=https%3A%2F%2Fteams.microsoft.com%2Fmeet%2F1',
    LINK,
  ])('any other https link stays as it is: %s', (joinUrl) => {
    expect(url(joinUrl)).toBe(joinUrl);
    expect(url(joinUrl, false)).toBe(joinUrl);
  });

  test.each([
    undefined,
    '',
    ' ',
    'not a link',
    'http://teams.microsoft.com/l/meetup-join/x',
    'msteams://teams.microsoft.com/l/meetup-join/x',
    'zoommtg://zoom.us/join?confno=1',
    'file:///etc/hosts',
    'javascript:alert(1)',
    'javascript://teams.microsoft.com/l/meetup-join/x%0aalert(1)',
    'data:text/html,x',
    'smb://example.com/share',
    'anotacai://record-start',
    'https://',
    'https://user:secret@teams.microsoft.com/l/meetup-join/x',
    'https://teams.microsoft.com@example.com/l/meetup-join/x',
    'https://:secret@teams.microsoft.com/l/meetup-join/x',
    'https://teams.microsoft.com:8443/l/meetup-join/x',
    'https://example.com:8080/x',
    'https://10.0.0.1/x',
    'https://0x7f.1/x',
    'https://2130706433/x',
    'https://[::1]/x',
    'https://xn--tems-lra.example.com/l/meetup-join/x',
    'https://te\u0430ms.microsoft.com/l/meetup-join/x',
    'https://localhost/x',
    'https://intranet/x',
    'https://printer.local/x',
    'https://teams.microsoft.com./l/meetup-join/x',
  ])('never opened: %s', (joinUrl) => {
    expect(url(joinUrl)).toBeUndefined();
    expect(url(joinUrl, false)).toBeUndefined();
  });

  test.each<[CalendarEvent['platform'], string, boolean]>([
    ['teams', 'https://teams.microsoft.com/l/meetup-join/x', true],
    ['teams', 'https://teams.cloud.microsoft/meet/1', true],
    ['teams', 'https://example.org/l/meetup-join/x', false],
    ['teams', 'https://teams.microsoft.com.example.org/l/meetup-join/x', false],
    ['teams', 'https://example.zoom.us/j/1', false],
    ['zoom', 'https://example.zoom.us/j/1', true],
    ['zoom', 'https://zoom.us.example.org/j/1', false],
    ['zoom', 'https://notzoom.us/j/1', false],
    ['meet', 'https://meet.google.com/abc-defg-hij', true],
    ['meet', 'https://sites.google.com/abc-defg-hij', false],
    ['webex', 'https://a.webex.com/meet/ana', true],
    ['webex', 'https://webex.example.org/meet/ana', false],
    ['other', 'https://call.example.org/x', true],
    [undefined, 'https://call.example.org/x', true],
  ])('a meeting of %s opens %s: %s', (platform, joinUrl, opens) => {
    const ev = event('M', '2026-11-24T15:00:00Z', '2026-11-24T16:00:00Z', { joinUrl, platform });
    expect(joinUrlFor(ev, { teamsDesktop: false })).toBe(opens ? joinUrl : undefined);
  });

  test('every link the calendar finds can be opened, and only its scheme may change', () => {
    for (const given of [...rest.map((r) => `https:${r}`), LINK]) {
      const found = detectJoinLink({ joinUrl: given })?.url ?? '';
      expect(found).not.toBe('');
      expect(url(found)?.replace(/^msteams:/, 'https:')).toBe(found);
    }
  });

  test('property: only https and msteams come out, and msteams only from a Teams host', () => {
    const parts = [
      'https:',
      'http:',
      'msteams:',
      'file:',
      '//',
      '/',
      '\\',
      '@',
      ':',
      '#',
      '?',
      ' ',
      '\n',
      '\t',
    ].concat([
      'teams.microsoft.com',
      'example.com',
      'l/meetup-join/',
      'meet/1',
      'x',
      '%2f',
      '..',
      '&amp;',
      '‮',
      '\0',
    ]);
    let opened = 0;
    let teams = 0;
    for (let seed = 1; seed <= 20000; seed++) {
      const random = seeded(seed);
      const start = random() < 0.5 ? 'https://teams.microsoft.com/' : '';
      const given =
        start + Array.from({ length: 1 + Math.floor(random() * 5) }, () => pick(random, parts)).join('');
      const out = url(given);
      if (out === undefined) continue;
      opened++;
      expect(out, JSON.stringify(given)).toMatch(/^(?:https|msteams):\/\/[^\s\p{Cc}\p{Cf}]+$/u);
      expect(URL.parse(out)?.username, JSON.stringify(given)).toBe('');
      if (!out.startsWith('msteams:')) continue;
      teams++;
      expect(out, JSON.stringify(given)).toMatch(
        /^msteams:\/\/teams\.microsoft\.com\/(?:l\/meetup-join|meet)\/./i,
      );
    }
    expect(opened).toBeGreaterThan(1000);
    expect(teams).toBeGreaterThan(100);
  });
});

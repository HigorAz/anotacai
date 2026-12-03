import { describe, expect, test } from 'vitest';
import { buildAgenda } from '../../../../src/core/calendar/agenda.ts';
import { normalizeEventKitEvent, normalizeGraphEvent } from '../../../../src/core/calendar/event.ts';
import { applyFilters, DEFAULT_FILTERS } from '../../../../src/core/calendar/filters.ts';
import { mergeEvents } from '../../../../src/core/calendar/merge.ts';
import { matchRules } from '../../../../src/core/rules/rules.ts';
import type { CalendarEvent } from '../../../../src/shared/types.ts';
import { allDay, event } from './make.ts';
import { pick, seeded } from './random.ts';

const TEAMS = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc/0';
const ZOOM = 'https://example.zoom.us/j/123456789';
const ZOOM2 = 'https://example.zoom.us/j/987654321';
const SAFE = 'https://nam.safelinks.protection.outlook.com/?url=';
const WEBEX = 'https://a.webex.com/a/j.php?MTID=';
const OTHER = 'https://call.example.com/room';
const at = (title: string, start: string, end: string, over: Partial<CalendarEvent> = {}) =>
  event(title, `2026-11-24T${start}:00-03:00`, `2026-11-24T${end}:00-03:00`, over);
/** What a merged event keeps of another copy. */
const copyOf = (e: CalendarEvent) => ({
  providerId: e.providerId,
  calendarId: e.calendarId,
  id: e.id,
  title: e.title,
  start: e.start,
  end: e.end,
  ...(e.organizer && { organizer: e.organizer }),
  attendees: e.attendees,
  attendeesKnown: e.attendeesKnown,
  ...(e.joinUrl !== undefined && { joinUrl: e.joinUrl }),
});
const ids = (events: CalendarEvent[]) => events.map((e) => e.id);

/** Two copies of one meeting in different providers, with different ids. */
const pair = (a: Partial<CalendarEvent>, b: Partial<CalendarEvent>): [CalendarEvent[], CalendarEvent[]] => [
  [at('Standup', '09:00', '09:30', { id: 'a', providerId: 'eventkit', calendarId: 'ek', ...a })],
  [at('Standup', '09:00', '09:30', { id: 'b', providerId: 'graph', calendarId: 'gr', ...b })],
];

test('dedupes across providers', () => {
  const graph = normalizeGraphEvent({
    iCalUId: 'one@example.com',
    subject: 'Standup',
    start: { dateTime: '2026-11-24T12:00:00', timeZone: 'UTC' },
    end: { dateTime: '2026-11-24T12:30:00', timeZone: 'UTC' },
    attendees: [{ emailAddress: { name: 'Ana Souza', address: 'ana@example.com' } }],
    onlineMeeting: { joinUrl: TEAMS },
    responseStatus: { response: 'accepted' },
  });
  const kit = (externalId: string) =>
    normalizeEventKitEvent({
      externalId,
      isRecurring: false,
      occurrenceStart: '2026-11-24T09:00:00-03:00',
      title: 'Standup',
      start: '2026-11-24T09:00:00-03:00',
      end: '2026-11-24T09:30:00-03:00',
      isAllDay: false,
      status: 'confirmed',
      calendarId: 'ek',
      calendarName: 'Work',
    });
  expect(graph.id).toBe(kit('one@example.com').id);
  for (const uid of ['one@example.com', 'another@example.com']) {
    const merged = mergeEvents([[kit(uid)], [graph]]);
    expect(merged).toEqual([{ ...graph, copies: [copyOf(kit(uid))] }]);
  }
});

describe('the same id', () => {
  test('twice in one list, or in two lists, is one event', () => {
    const a = at('Standup', '09:00', '09:30');
    expect(mergeEvents([[a, { ...a }]])).toEqual([a]);
    expect(mergeEvents([[a], [{ ...a }]])).toEqual([a]);
  });

  test('is one event even when title, time and calendar differ', () => {
    const a = at('Standup', '09:00', '09:30', { id: 'x', joinUrl: ZOOM });
    const b = at('Moved', '15:00', '15:30', { id: 'x', calendarId: 'other' });
    expect(mergeEvents([[b], [a]])).toEqual([{ ...a, copies: [copyOf(b)] }]);
  });

  test('cancelled in any copy wins, and the agenda hides it', () => {
    const a = at('Standup', '09:00', '09:30', { joinUrl: ZOOM });
    const merged = mergeEvents([[a], [{ ...a, joinUrl: undefined, status: 'cancelled' }]]);
    expect(merged).toEqual([{ ...a, status: 'cancelled' }]);
    expect(applyFilters(merged, DEFAULT_FILTERS)).toEqual([]);
  });

  test('tentative in another copy changes nothing', () => {
    const a = at('Standup', '09:00', '09:30', { joinUrl: ZOOM });
    expect(mergeEvents([[a], [{ ...a, joinUrl: undefined, status: 'tentative' }]])).toEqual([a]);
  });
});

describe('the kept copy', () => {
  const base = at('Standup', '09:00', '09:30');
  const copy = (over: Partial<CalendarEvent>) => ({ ...base, ...over });

  test.each<[string, Partial<CalendarEvent>, Partial<CalendarEvent>]>([
    [
      'a join link before known attendees',
      { providerId: 'ics', joinUrl: ZOOM, attendeesKnown: false },
      { providerId: 'eventkit', attendeesKnown: true },
    ],
    [
      'known attendees before provider order',
      { providerId: 'ics', attendeesKnown: true },
      { providerId: 'eventkit', attendeesKnown: false },
    ],
    ['eventkit before graph', { providerId: 'eventkit' }, { providerId: 'graph' }],
    ['graph before ics', { providerId: 'graph' }, { providerId: 'ics' }],
    ['eventkit before ics', { providerId: 'eventkit' }, { providerId: 'ics' }],
  ])('prefers %s, whatever the order', (_, better, worse) => {
    const good = copy({ ...better, location: 'good' });
    const bad = copy({ ...worse, location: 'bad' });
    expect(mergeEvents([[good], [bad]])[0]?.location).toBe('good');
    expect(mergeEvents([[bad], [good]])[0]?.location).toBe('good');
  });

  test('when nothing else differs, goes by id and then by what it says, never by the order given', () => {
    const [a, b] = [copy({ id: 'a', calendarId: 'one' }), copy({ id: 'b', calendarId: 'two' })];
    for (const lists of [[[a, b]], [[b, a]], [[a], [b]], [[b], [a]]]) {
      expect(ids(mergeEvents(lists))).toEqual(['a']);
    }
    const [c, d] = [copy({ location: 'first' }), copy({ location: 'second' })];
    expect(mergeEvents([[c, d]])).toEqual(mergeEvents([[d, c]]));
  });

  test('id comes before anything else an event says', () => {
    const a = Object.assign({ calendarId: '' }, copy({ id: 'a', calendarId: 'two' }));
    const b = Object.assign({ calendarId: '' }, copy({ id: 'b', calendarId: 'one' }));
    expect(ids(mergeEvents([[b, a]]))).toEqual(['a']);
  });

  test('prefers the link of a known platform to another, so a stranger cannot replace it', () => {
    const [a, b] = pair({ joinUrl: OTHER }, { joinUrl: ZOOM });
    expect(mergeEvents([a, b])).toMatchObject([{ id: 'b', joinUrl: ZOOM }]);
  });

  test('never takes attendees from another copy', () => {
    const [a, b] = pair(
      { joinUrl: ZOOM, attendees: [], attendeesKnown: false },
      { attendees: [{ name: 'Ana Souza', email: 'ana@example.com' }], attendeesKnown: true },
    );
    const [kept] = mergeEvents([a, b]);
    expect(kept).toMatchObject({ id: 'a', attendees: [], attendeesKnown: false });
  });

  test('does not change what was given', () => {
    const lists = pair({ myResponse: 'unknown' }, { myResponse: 'declined' });
    const before = structuredClone(lists);
    mergeEvents(lists);
    expect(lists).toEqual(before);
  });
});

describe('my response', () => {
  type R = CalendarEvent['myResponse'];
  const cases: [R, R, R][] = [
    ['unknown', 'declined', 'declined'],
    ['none', 'declined', 'declined'],
    ['unknown', 'accepted', 'accepted'],
    ['unknown', 'tentative', 'tentative'],
    ['unknown', 'organizer', 'organizer'],
    ['unknown', 'none', 'unknown'],
    ['none', 'accepted', 'none'],
    ['none', 'unknown', 'none'],
    ['accepted', 'declined', 'accepted'],
    ['tentative', 'declined', 'tentative'],
    ['organizer', 'declined', 'organizer'],
    ['declined', 'accepted', 'declined'],
  ];
  test.each(cases)('kept copy %s, other copy %s: %s', (kept, other, result) => {
    const [a, b] = pair({ myResponse: kept, joinUrl: ZOOM }, { myResponse: other, joinUrl: ZOOM });
    expect(mergeEvents([a, b])).toMatchObject([{ id: 'a', myResponse: result }]);
    const sameId = b.map((e) => ({ ...e, id: 'a' }));
    expect(mergeEvents([sameId, a])).toMatchObject([{ id: 'a', myResponse: result }]);
  });

  test('declined wins over accepted when the kept copy does not know', () => {
    const [a, b] = pair({ myResponse: 'unknown', joinUrl: ZOOM }, { myResponse: 'accepted', joinUrl: ZOOM });
    const c = at('Standup', '09:00', '09:30', {
      id: 'c',
      calendarId: 'feed',
      myResponse: 'declined',
      joinUrl: ZOOM,
    });
    expect(mergeEvents([a, b, [c]])).toMatchObject([{ id: 'a', myResponse: 'declined' }]);
  });

  describe('of a copy that is only alike by title', () => {
    const shown = (a: R, b: R, over: Partial<CalendarEvent> = {}) =>
      applyFilters(mergeEvents(pair({ myResponse: a, ...over }, { myResponse: b })), DEFAULT_FILTERS);

    test.each<[R, R]>([
      ['declined', 'unknown'],
      ['declined', 'none'],
      ['declined', 'accepted'],
      ['unknown', 'declined'],
      ['none', 'declined'],
      ['accepted', 'declined'],
    ])('%s and %s: the one that was not declined is shown, as it was', (a, b) => {
      const other = a === 'declined' ? b : a;
      expect(shown(a, b).map((e) => e.myResponse)).toEqual([other]);
      expect(shown(a, b, { joinUrl: ZOOM }).map((e) => e.myResponse)).toEqual([other]);
    });

    test.each<[R, R, R[]]>([
      ['unknown', 'accepted', ['unknown']],
      ['unknown', 'tentative', ['unknown']],
      ['none', 'accepted', ['none']],
      ['accepted', 'unknown', ['accepted']],
      ['declined', 'declined', []],
      ['tentative', 'accepted', ['tentative', 'accepted']],
      ['accepted', 'tentative', ['accepted', 'tentative']],
      ['organizer', 'tentative', ['organizer', 'tentative']],
    ])('%s and %s show %j', (a, b, expected) => {
      expect(shown(a, b).map((e) => e.myResponse)).toEqual(expected);
    });

    test('with the same link, title and another start it is not shared either', () => {
      const later = { start: '2026-11-24T09:10:00-03:00', joinUrl: ZOOM };
      const merged = mergeEvents(
        pair({ myResponse: 'unknown', joinUrl: ZOOM }, { myResponse: 'declined', ...later }),
      );
      expect(merged.map((e) => e.myResponse)).toEqual(['unknown', 'declined']);
    });
  });
});

describe('the same join link', () => {
  const titles = (url: string | undefined, other: string | undefined, over: Partial<CalendarEvent> = {}) =>
    mergeEvents(pair({ title: 'Standup', joinUrl: url }, { title: 'Team Stand-Up', joinUrl: other, ...over }))
      .length;

  test.each([
    ['equal', ZOOM, ZOOM],
    ['host in another case', ZOOM, 'https://EXAMPLE.Zoom.us/j/123456789'],
    ['percent escapes in another case', TEAMS, TEAMS.replace('%3a', '%3A')],
    ['another password', `${ZOOM}?pwd=abc`, `${ZOOM}?pwd=xyz`],
    ['another Zoom host', `${ZOOM}?pwd=abc`, 'https://us02web.zoom.us/j/123456789'],
    ['Zoom in the browser', ZOOM, 'https://us02web.zoom.us/wc/join/123456789'],
    ['Zoom in the browser, the other way', ZOOM, 'https://us02web.zoom.us/wc/123456789/join'],
    ['a Zoom name', 'https://example.zoom.us/my/ana', 'https://example.zoom.us/my/ana?utm_source=x'],
    ['Meet in another case', 'https://meet.google.com/abc-defg-hij', 'https://meet.google.com/ABC-defg-HIJ/'],
    ['Teams context', TEAMS, `${TEAMS}?context=%7b%22Tid%22%3a%22x%22%7d`],
    ['the other Teams host', TEAMS, TEAMS.replace('teams.microsoft.com', 'teams.cloud.microsoft')],
    ['Teams not encoded', TEAMS, TEAMS.replace('%3a', ':')],
    ['Teams in Safe Links', TEAMS, `${SAFE}${encodeURIComponent(TEAMS)}`],
    [
      'Teams meeting id',
      'https://teams.microsoft.com/meet/123?p=x',
      'https://teams.cloud.microsoft/meet/123',
    ],
    [
      'a Teams meeting id, encoded',
      'https://teams.microsoft.com/meet/%31%32?p=x',
      'https://teams.microsoft.com/meet/12',
    ],
    ['an encoded slash, in another case', TEAMS.replace('abc', 'a%2Fb'), TEAMS.replace('abc', 'a%2fb')],
    ['Teams for governments', TEAMS.replace('teams.microsoft.com', 'gov.teams.microsoft.us'), TEAMS],
    ['Teams for defence', TEAMS.replace('teams.microsoft.com', 'dod.teams.microsoft.us'), TEAMS],
    ['Webex meeting', `${WEBEX}m1a`, `${WEBEX}m1a&extra=1`],
    ['Webex room', 'https://a.webex.com/meet/ana', 'https://A.webex.com/join/Ana'],
    ['utm parameters, elsewhere', OTHER, `${OTHER}?utm_source=mail&UTM_campaign=x`],
    ['an empty parameter, elsewhere', `${OTHER}?a=1`, `${OTHER}?&a=1&`],
    ['click ids, elsewhere', OTHER, `${OTHER}?fbclid=1&gclid=2&msclkid=3&mc_cid=4&mc_eid=5`],
    ['escapes in another case, elsewhere', `${OTHER}%3a`, `${OTHER}%3A`],
    ['utm parameters', `${ZOOM}?pwd=abc`, `${ZOOM}?utm_source=mail&pwd=abc&UTM_campaign=x`],
    ['an empty parameter', `${ZOOM}?pwd=abc`, `${ZOOM}?&pwd=abc&`],
    ['click ids', ZOOM, `${ZOOM}?fbclid=1&gclid=2&msclkid=3&mc_cid=4&mc_eid=5`],
    [
      'the account Google Calendar adds',
      'https://meet.google.com/abc-defg-hij',
      'https://meet.google.com/abc-defg-hij?authuser=1&hs=122&pli=1',
    ],
  ])('merges with other titles: %s', (_, a, b) => {
    expect(titles(a, b)).toBe(1);
  });

  test.each([
    ['another meeting', ZOOM, 'https://example.zoom.us/j/987654321'],
    ['another meeting elsewhere', ZOOM, 'https://us02web.zoom.us/j/1234567890'],
    ['another Meet code', 'https://meet.google.com/abc-defg-hij', 'https://meet.google.com/abc-defg-hik'],
    ['another Teams thread', TEAMS, TEAMS.replace('abc', 'abd')],
    ['digits that go on', ZOOM, 'https://example.zoom.us/wc/123456789abc/join'],
    ['a Teams thread in another case', TEAMS, TEAMS.replace('abc', 'ABC')],
    ['another message of a Teams thread', TEAMS, TEAMS.replace('/0', '/1')],
    ['another Teams meeting id', 'https://teams.microsoft.com/meet/1', 'https://teams.microsoft.com/meet/2'],
    [
      'a Teams id of the consumer service',
      'https://teams.live.com/meet/1',
      'https://teams.microsoft.com/meet/1',
    ],
    ['another Webex meeting', `${WEBEX}m1a`, `${WEBEX}m1b`],
    ['a Webex meeting of another site', `${WEBEX}m1a`, `${WEBEX.replace('//a.', '//b.')}m1a`],
    [
      'another part of an encoded path',
      TEAMS.replace('abc', 'a%2Fb'),
      `${TEAMS.replace('abc/0', 'a/b%2F0')}`,
    ],
    ['another Webex room', 'https://a.webex.com/meet/ana', 'https://a.webex.com/meet/bruno'],
    ['a Webex room of another site', 'https://a.webex.com/meet/ana', 'https://b.webex.com/meet/ana'],
    ['an escape that is broken', `${TEAMS}`, TEAMS.replace('%3a', '%zz')],
    ['path in another case', 'https://example.zoom.us/my/ana', 'https://example.zoom.us/my/ANA'],
    ['another part of one page', 'https://example.com/#/room/1', 'https://example.com/#/room/2'],
    ['authuser outside Meet', 'https://example.com/x?authuser=1', 'https://example.com/x?authuser=2'],
    ['a name that only ends like tracking', `${OTHER}?my_utm_x=1`, OTHER],
    ['no links', undefined, undefined],
    ['not an address', 'nonsense', 'nonsense'],
  ])('does not merge other titles: %s', (_, a, b) => {
    expect(titles(a, b)).toBe(2);
  });

  test.each([
    ['overlaps', '09:29', '10:00', 1],
    ['starts when the other ends', '09:30', '10:00', 2],
    ['ends when the other starts', '08:30', '09:00', 2],
    ['holds the other', '08:00', '12:00', 1],
    ['has no length and starts inside', '09:10', '09:10', 1],
  ])(
    'with the same title, when the times overlap; with another title, never: the other %s',
    (_, start, end, count) => {
      const time = (t: string) => `2026-11-24T${t}:00-03:00`;
      const other = { start: time(start), end: time(end) };
      expect(titles(ZOOM, ZOOM, other)).toBe(2);
      expect(titles(ZOOM, ZOOM, { ...other, title: ' standup ' })).toBe(count);
      expect(
        mergeEvents(pair({ title: '', joinUrl: ZOOM }, { title: '', joinUrl: ZOOM, ...other })),
      ).toHaveLength(2);
    },
  );

  test('two events without length at one time merge', () => {
    const now = { end: '2026-11-24T09:00:00-03:00', joinUrl: ZOOM };
    expect(mergeEvents(pair({ ...now, title: 'X' }, { ...now, title: 'Y' }))).toHaveLength(1);
  });

  test('a run of meetings in one room is not chained into one', () => {
    const room = (id: string, start: string, end: string) =>
      at(id, start, end, { id, calendarId: id, joinUrl: ZOOM });
    const run = [room('A', '09:00', '10:00'), room('B', '09:30', '11:00'), room('C', '10:30', '11:30')];
    expect(ids(mergeEvents([run]))).toEqual(['A', 'B', 'C']);
  });
});

describe('the same title and start', () => {
  test.each([
    ['spaces and case', ' Standup​ ', 'STANDUP'],
    ['composed and decomposed letters', 'Reunião', 'Reunião'],
  ])('merges without a link: %s', (_, a, b) => {
    expect(mergeEvents(pair({ title: a }, { title: b }))).toHaveLength(1);
  });

  test('merges when the ends differ and the offsets are written differently', () => {
    const b = { start: '2026-11-24T12:00:00Z', end: '2026-11-24T13:00:00Z' };
    expect(mergeEvents(pair({}, b))).toHaveLength(1);
  });

  const count = (a: string | undefined, b: string | undefined) =>
    mergeEvents(pair({ joinUrl: a }, { joinUrl: b })).length;

  test.each([
    ['Zoom', ZOOM, ZOOM2],
    ['Meet', 'https://meet.google.com/abc-defg-hij', 'https://meet.google.com/abc-defg-hik'],
    ['Teams threads', TEAMS, TEAMS.replace('abc', 'abd')],
    ['Teams ids', 'https://teams.microsoft.com/meet/1', 'https://teams.cloud.microsoft/meet/2'],
    ['Webex meetings', `${WEBEX}m1a`, `${WEBEX}m1b`],
    ['Webex rooms', 'https://a.webex.com/meet/ana', 'https://a.webex.com/join/bruno'],
    ['other addresses', OTHER, `${OTHER}2`],
  ])('different links of one kind stay two: %s', (_, a, b) => {
    expect(count(a, b)).toBe(2);
    expect(count(b, a)).toBe(2);
  });

  test.each([
    ['Zoom and Teams', ZOOM, TEAMS],
    ['a Teams thread and a Teams id', TEAMS, 'https://teams.microsoft.com/meet/1'],
    ['a Zoom number and a Zoom name', ZOOM, 'https://example.zoom.us/my/ana'],
    ['a Teams address that is broken', TEAMS, TEAMS.replace('%3a', '%zz')],
    ['Zoom and another address', ZOOM, OTHER],
    ['the same Zoom number', ZOOM, `${ZOOM}?pwd=abc`],
    ['Zoom and none', ZOOM, undefined],
    ['Teams and none', TEAMS, undefined],
    ['Meet and none', 'https://meet.google.com/abc-defg-hij', undefined],
    ['Webex and none', `${WEBEX}m1a`, undefined],
  ])('links that cannot be compared leave it to title and start: %s', (_, a, b) => {
    expect(count(a, b)).toBe(1);
    expect(count(b, a)).toBe(1);
  });

  test('a meeting without a link takes one of a known platform, never another address', () => {
    expect(mergeEvents(pair({}, { joinUrl: ZOOM }))).toMatchObject([{ id: 'b', joinUrl: ZOOM }]);
    const linkless = mergeEvents(pair({}, { joinUrl: OTHER }));
    expect(linkless.map((e) => [e.id, e.joinUrl])).toEqual([
      ['a', undefined],
      ['b', OTHER],
    ]);
    const [a, b] = pair({}, { joinUrl: OTHER, id: 'a' }); // the same id
    expect(mergeEvents([a, b])).toMatchObject([{ id: 'a', joinUrl: OTHER }]);
  });

  test('the links of copies already in it keep others out, also when merged again', () => {
    const copy = (id: string, joinUrl: string, over: Partial<CalendarEvent> = {}) =>
      at('Standup', '09:00', '09:30', { id, calendarId: id, joinUrl, ...over });
    const all = [
      copy('a', ZOOM, { providerId: 'eventkit' }),
      copy('b', TEAMS),
      copy('c', TEAMS.replace('abc', 'x')),
    ];
    const merged = mergeEvents([all]);
    expect(ids(merged)).toEqual(['a', 'c']);
    expect(mergeEvents([merged])).toEqual(merged);
  });

  test('a shorter copy of the same id elsewhere does not shorten the meeting', () => {
    const a = at('Standup', '09:00', '10:00', {
      id: 'a',
      calendarId: 'ek',
      providerId: 'eventkit',
      joinUrl: ZOOM,
    });
    const short = { ...a, calendarId: 'gr', providerId: 'graph' as const, end: '2026-11-24T09:10:00-03:00' };
    const b = at('Standup', '09:30', '10:30', { id: 'b', joinUrl: ZOOM });
    expect(mergeEvents([[a, short, b]])).toMatchObject([{ id: 'a', end: b.end }]);
  });

  test('an end that came from another copy makes no new overlap', () => {
    // e6 and e1 have title and start in common; only with the end of e1 would e6 reach e2.
    const e2 = at('Standup', '09:45', '10:30', {
      id: 'e2',
      calendarId: 'y',
      providerId: 'eventkit',
      joinUrl: ZOOM,
      myResponse: 'tentative',
    });
    const e6 = at('Standup', '09:15', '09:15', {
      id: 'e6',
      calendarId: 'y',
      providerId: 'graph',
      joinUrl: ZOOM,
      myResponse: 'none',
    });
    const e1 = at('Standup', '09:15', '10:00', { id: 'e1', calendarId: 'x', providerId: 'eventkit' });
    const merged = mergeEvents([[e1, e2, e6]]);
    expect(
      merged.map((e) => [e.id, e.end.slice(11, 16), e.copies?.map((c) => [c.id, c.end.slice(11, 16)])]),
    ).toEqual([
      [
        'e6',
        '10:00',
        [
          ['e1', '10:00'],
          ['e6', '09:15'],
        ],
      ],
      ['e2', '10:30', undefined],
    ]);
    expect(mergeEvents([merged])).toEqual(merged);
  });

  test('the earliest start and the latest end are kept, of copies that overlap', () => {
    const times = (a: Partial<CalendarEvent>, b: Partial<CalendarEvent>) =>
      mergeEvents(pair(a, b)).map((e) => [e.id, e.start, e.end]);
    const t = (time: string) => `2026-11-24T${time}:00-03:00`;
    const late = { end: t('10:00') };
    expect(times({}, late)).toEqual([['a', t('09:00'), t('10:00')]]);
    expect(times(late, {})).toEqual([['a', t('09:00'), t('10:00')]]);
    const call = { joinUrl: ZOOM };
    expect(times({ ...call, title: 'X' }, { ...call, ...late })).toEqual([['a', t('09:00'), t('10:00')]]);
    const early = { start: t('08:45'), end: t('09:15') };
    expect(times(call, { ...call, ...early })).toEqual([['a', t('08:45'), t('09:30')]]);
    expect(times({ ...call, ...early }, call)).toEqual([['a', t('08:45'), t('09:30')]]);
    const around = { start: t('08:45'), end: t('10:00') };
    expect(times(call, { ...call, ...around })).toEqual([['a', t('08:45'), t('10:00')]]);
    expect(times({}, { id: 'a', ...around })).toEqual([['a', t('08:45'), t('10:00')]]);
    // The same instants, written in another way, change nothing.
    const same = { start: '2026-11-24T12:00:00Z', end: '2026-11-24T12:30:00Z' };
    expect(times({}, same)).toEqual([['a', t('09:00'), t('09:30')]]);
    // Copies of one id at times that do not overlap: one of them is out of date.
    for (const [start, end] of [
      ['15:00', '15:30'],
      ['07:00', '07:30'],
    ] as const) {
      expect(times({}, { id: 'a', start: t(start), end: t(end) })).toEqual([['a', t('09:00'), t('09:30')]]);
    }
  });

  test('a start that came from another copy makes no new match', () => {
    const kept = at('Standup', '10:00', '11:00', {
      id: 'k',
      calendarId: 'ek',
      providerId: 'eventkit',
      joinUrl: ZOOM,
    });
    const early = at('Standup', '09:30', '10:15', { id: 'c', calendarId: 'x', joinUrl: ZOOM });
    const other = at('Standup', '09:30', '09:45', { id: 'd', calendarId: 'y' }); // like `early` only
    const before = at('Standup', '09:15', '09:45', { id: 'e', calendarId: 'z', joinUrl: ZOOM }); // overlaps `early` only
    for (const given of [
      [kept, early, other, before],
      [before, other, early, kept],
    ]) {
      const merged = mergeEvents([given]);
      expect(merged.map((e) => [e.id, e.start.slice(11, 16), e.end.slice(11, 16)])).toEqual([
        ['e', '09:15', '09:45'],
        ['d', '09:30', '09:45'],
        ['k', '09:30', '11:00'],
      ]);
      expect(mergeEvents([merged])).toEqual(merged);
    }
  });

  test('a link that is no address neither keeps two apart nor joins two others', () => {
    const copy = (id: string, joinUrl: string, over: Partial<CalendarEvent> = {}) =>
      at('Standup', '09:00', '09:30', { id, calendarId: id, joinUrl, ...over });
    expect(mergeEvents([[copy('a', 'nonsense'), copy('b', ZOOM)]])).toMatchObject([{ id: 'b' }]);
    const bad = copy('a', 'nonsense', { providerId: 'eventkit' });
    expect(ids(mergeEvents([[bad, copy('b', ZOOM), copy('c', ZOOM2)]]))).toEqual(['b', 'c']);
  });

  test('another start stays two', () => {
    expect(mergeEvents(pair({}, { start: '2026-11-24T09:01:00-03:00' }))).toHaveLength(2);
  });

  test.each(['', '(No title)', '​', '(no TITLE)'])('without a title stays two: "%s"', (title) => {
    expect(mergeEvents(pair({ title }, { title }))).toHaveLength(2);
  });

  test('all-day events merge by date', () => {
    const a = { ...allDay('Offsite', '2026-11-24', '2026-11-25'), id: 'a', calendarId: 'x' };
    expect(mergeEvents([[a], [{ ...a, id: 'b', calendarId: 'y' }]])).toHaveLength(1);
  });
});

describe('what never merges', () => {
  test('two meetings in one calendar with the same title, start and link', () => {
    const a = at('1:1', '09:00', '09:30', { id: 'a', joinUrl: ZOOM });
    expect(ids(mergeEvents([[a, { ...a, id: 'b' }]]))).toEqual(['a', 'b']);
    expect(ids(mergeEvents([[a], [{ ...a, id: 'b' }]]))).toEqual(['a', 'b']);
  });

  test('two meetings in one calendar, seen once more elsewhere, in any order', () => {
    const a = at('1:1', '09:00', '09:30', { id: 'a', providerId: 'graph' });
    const b = { ...a, id: 'b' };
    const c = { ...a, id: 'c', providerId: 'eventkit' as const, calendarId: 'ek' };
    for (const lists of [[[a, b], [c]], [[c], [a, b]], [[a, c, b]]]) {
      const merged = mergeEvents(lists);
      expect(ids(merged)).toEqual(['b', 'c']);
      expect(mergeEvents([merged])).toEqual(merged);
    }
  });

  test('the closest match takes the copy', () => {
    const one = at('1:1', '09:00', '09:30', { id: 'a1', providerId: 'eventkit', joinUrl: TEAMS });
    const two = { ...one, id: 'a2', joinUrl: ZOOM };
    const copy = { ...two, id: 'b2', providerId: 'graph' as const, calendarId: 'gr' };
    for (const first of [
      [one, two],
      [two, one],
    ]) {
      const merged = mergeEvents([first, [copy]]);
      expect(merged.map((e) => [e.id, e.copies?.length ?? 0])).toEqual([
        ['a1', 0],
        ['a2', 1],
      ]);
    }
  });

  test.each([
    ['the same start', '09:30', 'D'],
    ['the same title', '09:00', 'C'],
  ])('in one room, a copy goes to the meeting with %s', (_, start, title) => {
    const room = { providerId: 'eventkit' as const, calendarId: 'ek', joinUrl: ZOOM };
    const one = at('A', '09:00', '10:30', { ...room, id: 'a' });
    const two = at('C', start, '10:30', { ...room, id: 'c' });
    const copy = at(title, start, '10:30', { id: 'd', joinUrl: ZOOM });
    for (const list of [
      [one, two],
      [two, one],
    ]) {
      const into = mergeEvents([list, [copy]]).filter((e) => e.copies);
      expect(ids(into)).toEqual(['c']);
    }
  });

  test('the same link at times that overlap says more than the same start', () => {
    const own = { providerId: 'eventkit' as const, calendarId: 'ek' };
    const start = at('Standup', '09:30', '10:30', { ...own, id: 'a', joinUrl: TEAMS });
    const link = at('Standup', '09:00', '10:00', { ...own, id: 'b', joinUrl: ZOOM });
    const copy = at('Standup', '09:30', '10:00', { id: 'c', joinUrl: ZOOM });
    expect(ids(mergeEvents([[start, link, copy]]).filter((e) => e.copies))).toEqual(['b']);
  });

  test('only the kept copy says when the meeting itself is, not another entry of its calendar', () => {
    const own = { id: 'k', providerId: 'eventkit' as const, calendarId: 'ek', joinUrl: ZOOM };
    const twice = [at('Standup', '09:00', '10:30', own), at('Standup', '10:00', '11:00', own)];
    const other = at('Standup', '10:00', '11:00', { id: 'x' });
    for (const given of [
      [...twice, other],
      [other, ...twice.toReversed()],
    ]) {
      const merged = mergeEvents([given]);
      expect(merged.map((e) => [e.id, e.start.slice(11, 16), e.end.slice(11, 16)])).toEqual([
        ['k', '09:00', '11:00'],
        ['x', '10:00', '11:00'],
      ]);
      expect(merged[0]?.copies?.map((c) => [c.start.slice(11, 16), c.kept])).toEqual([
        ['09:00', true],
        ['10:00', undefined],
      ]);
      expect(mergeEvents([merged])).toEqual(merged);
    }
  });

  test('an event merged into another brings its originals, not the times it got by merging', () => {
    const call = { joinUrl: ZOOM };
    const b = at('X', '09:30', '10:00', { id: 'b', calendarId: 'gr', providerId: 'graph', ...call });
    const c = at('X', '09:15', '09:45', { id: 'b', calendarId: 'feed', ...call });
    const a = at('Standup', '09:30', '10:00', { id: 'a', calendarId: 'ek', providerId: 'eventkit', ...call });
    const all = mergeEvents([[a, b, c]]);
    expect(
      all.map((e) => [
        e.id,
        e.start.slice(11, 16),
        e.copies?.map((x) => [x.id, x.start.slice(11, 16), x.kept]),
      ]),
    ).toEqual([
      [
        'a',
        '09:15',
        [
          ['a', '09:30', true],
          ['b', '09:30', undefined],
          ['b', '09:15', undefined],
        ],
      ],
    ]);
    expect(mergeEvents([mergeEvents([[b, c]]), [a]])).toEqual(all);
  });

  test('moved twice by others, it is still held once as it was', () => {
    const call = { joinUrl: ZOOM };
    const k = at('Standup', '09:00', '09:30', { id: 'k', calendarId: 'ek', providerId: 'eventkit', ...call });
    const b = at('X', '09:00', '10:00', { id: 'b', calendarId: 'gr', providerId: 'graph', ...call });
    const c = at('Standup', '08:45', '09:15', { id: 'c', calendarId: 'feed', ...call });
    const [one, ...more] = mergeEvents([[c, b, k]]);
    expect(more).toEqual([]);
    expect([one?.start, one?.end]).toEqual([c.start, b.end]);
    expect(one?.copies).toEqual([{ ...copyOf(k), kept: true }, copyOf(b), copyOf(c)]);
  });

  test('one calendar name in two providers is two calendars', () => {
    expect(mergeEvents(pair({ calendarId: 'x' }, { calendarId: 'x' }))).toHaveLength(1);
  });

  test('an all-day event and a timed one', () => {
    const timed = { start: '2026-11-24T00:00:00Z', end: '2026-11-24T01:00:00Z', joinUrl: ZOOM };
    expect(mergeEvents(pair({ ...timed, isAllDay: true }, timed))).toHaveLength(2);
  });

  test('a cancelled meeting and a live one with another id', () => {
    const merged = mergeEvents(pair({ status: 'cancelled', joinUrl: ZOOM }, {}));
    expect(ids(applyFilters(merged, DEFAULT_FILTERS))).toEqual(['b']);
  });

  test('not even with the same link and start', () => {
    for (const [a, b] of [
      ['cancelled', 'confirmed'],
      ['confirmed', 'cancelled'],
    ] as const) {
      const call = { joinUrl: ZOOM };
      const merged = mergeEvents(pair({ status: a, ...call }, { status: b, ...call }));
      expect(merged.map((e) => [e.id, e.status])).toEqual([
        ['a', a],
        ['b', b],
      ]);
      expect(mergeEvents(pair({ status: a, ...call }, { status: b, ...call, id: 'a' }))).toMatchObject([
        { status: 'cancelled' },
      ]);
    }
  });

  test('a copy goes to the live one of two meetings rather than the cancelled one', () => {
    const room = { providerId: 'eventkit' as const, calendarId: 'ek', joinUrl: ZOOM };
    const old = at('Standup', '09:00', '09:30', { ...room, id: 'a', status: 'cancelled' });
    const now = at('Standup', '09:00', '09:30', { ...room, id: 'b' });
    const copy = at('Standup', '09:00', '09:30', { id: 'c', joinUrl: ZOOM });
    const merged = mergeEvents([[old, now], [copy]]);
    expect(merged.map((e) => [e.id, e.status, e.copies?.length ?? 0])).toEqual([
      ['a', 'cancelled', 0],
      ['b', 'confirmed', 1],
    ]);
  });

  test('two cancelled copies with different ids do', () => {
    expect(mergeEvents(pair({ status: 'cancelled' }, { status: 'cancelled' }))).toHaveLength(1);
  });
});

describe('copies', () => {
  test('say themselves whether their title is whole, through merges and the agenda', () => {
    const [[a], [b]] = pair({}, { titleCut: true }) as [[CalendarEvent], [CalendarEvent]];
    const never = { id: 'n', effect: 'never-record' as const, match: { titlePattern: 'bonus' } };
    for (const [first, second] of [
      [a, b],
      [
        { ...a, titleCut: true as const },
        { ...b, titleCut: undefined },
      ],
    ] as [CalendarEvent, CalendarEvent][])
      for (const lists of [
        [[first], [second]],
        [[second], [first]],
        [mergeEvents([[first], [second]]), [second]],
      ]) {
        const [merged] = mergeEvents(lists);
        const flags = [merged, ...(merged?.copies ?? [])].map((c) => [c?.id, c?.titleCut === true]);
        expect(flags).toEqual([
          ['a', first.titleCut === true],
          ['b', second.titleCut === true],
        ]);
        expect(matchRules(merged, [never]).uncheckedRules).toEqual(['n']);
      }
    // Two copies that differ in that only are two, also when one got the times of the other.
    const same = { ...a, calendarId: 'ek' };
    const agenda = buildAgenda([same, { ...same, titleCut: true }], new Date(a.start), 'UTC', false);
    const [shown] = agenda.today;
    expect([shown, ...(shown?.copies ?? [])].filter((c) => c?.titleCut)).toHaveLength(1);
    const longer = { ...b, titleCut: undefined, end: '2026-11-24T10:00:00-03:00' };
    const moved = mergeEvents([[{ ...a, titleCut: true }], [longer]]);
    expect(moved[0]?.copies?.find((c) => c.kept)?.titleCut).toBe(true);
  });

  test('lists every other calendar once, in a fixed order, and survives a second merge', () => {
    const [a, b] = pair({}, {});
    const c = at('Standup', '09:00', '09:30', { id: 'c', calendarId: 'feed' });
    const merged = mergeEvents([[c], b, a, [{ ...c }]]);
    expect(merged).toEqual([
      {
        ...a[0],
        copies: [...b.map(copyOf), copyOf(c)],
      },
    ]);
    expect(mergeEvents([merged])).toEqual(merged);
  });

  test('a chosen calendar shows its meeting even when the kept copy is from another', () => {
    const merged = mergeEvents(pair({}, {}));
    const shown = (calendarIds: string[]) => applyFilters(merged, { ...DEFAULT_FILTERS, calendarIds });
    expect(ids(shown(['gr']))).toEqual(['a']);
    expect(ids(shown(['ek']))).toEqual(['a']);
    expect(shown(['other'])).toEqual([]);
  });

  test('copies of one id, in any order, name each calendar and keep the id', () => {
    const a = at('Standup', '09:00', '09:30', { id: 'x', providerId: 'graph', calendarId: 'gr' });
    const b = { ...a, providerId: 'eventkit' as const, calendarId: 'ek' };
    for (const lists of [[[a], [b]], [[b], [a]], [[a, b]]]) {
      expect(mergeEvents(lists)).toEqual([{ ...b, copies: [copyOf(a)] }]);
    }
  });

  test('the agenda gathers the calendars of copies that were not merged before', () => {
    const now = new Date('2026-11-24T12:00:00Z');
    const a = at('Standup', '09:00', '09:30', { id: 'x', calendarId: 'one', joinUrl: ZOOM });
    const refs = (events: CalendarEvent[]) =>
      buildAgenda(events, now, 'UTC', false).today.map((e) => [
        e.id,
        e.calendarId,
        e.copies?.map((x) => x.calendarId),
      ]);
    const b = { ...a, calendarId: 'two', joinUrl: undefined };
    const c = {
      ...b,
      calendarId: 'three',
      copies: [copyOf({ ...b, providerId: 'graph', calendarId: 'gr' })],
    };
    const expected = [['x', 'one', ['gr', 'three', 'two']]];
    expect(refs([a, b, c])).toEqual(expected);
    expect(refs([c, b, a])).toEqual(expected);
    expect(refs([a, { ...a }])).toEqual([['x', 'one', undefined]]);
  });

  test('a never-record rule on a calendar holds from merge to agenda, whichever copy is kept', () => {
    const now = new Date('2026-11-24T12:00:00Z');
    const [a, b] = pair({}, {});
    const decisions = (lists: CalendarEvent[][], calendarId: string) => {
      const shown = applyFilters(mergeEvents(lists), DEFAULT_FILTERS);
      const rules = [
        { id: 'a', effect: 'auto-record' as const, match: { titlePattern: '*' } },
        { id: 'n', effect: 'never-record' as const, match: { calendarId } },
      ];
      return buildAgenda(shown, now, 'UTC', false).today.map((e) => matchRules(e, rules).record);
    };
    for (const lists of [
      [a, b],
      [b, a],
    ]) {
      expect(decisions(lists, 'ek')).toEqual(['never']);
      expect(decisions(lists, 'gr')).toEqual(['never']);
      expect(decisions(lists, 'other')).toEqual(['auto']);
    }
  });

  test('a chain of merges keeps the original copies, not merged ones, and the same ones in any order', () => {
    const guest = { name: 'Ana Souza', email: 'ana@example.com' };
    const a = at('Standup', '09:00', '09:30', {
      id: 'a',
      calendarId: 'a',
      providerId: 'graph',
      attendees: [guest],
    });
    const b = at('Stand-Up', '09:00', '09:30', {
      id: 'a',
      calendarId: 'b',
      attendeesKnown: false,
      organizer: guest,
    });
    const c = at('Standup', '09:00', '09:30', { id: 'c', calendarId: 'c', providerId: 'eventkit' });
    const all = [{ ...c, copies: [copyOf(a), copyOf(b)] }];
    expect(mergeEvents([[a, b, c]])).toEqual(all);
    expect(mergeEvents([mergeEvents([[a, b]]), [c]])).toEqual(all);
    expect(mergeEvents([mergeEvents([[c]]), mergeEvents([[b], [a]])])).toEqual(all);
    expect(mergeEvents([all])).toEqual(all);
    for (const kept of mergeEvents([mergeEvents([[a, b]]), [c]])[0]?.copies ?? []) {
      expect(kept).not.toHaveProperty('copies');
    }
  });

  test('a copy of the same calendar that says the same is not kept, one that differs is', () => {
    const a = at('Standup', '09:00', '09:30', { id: 'a', joinUrl: ZOOM });
    expect(mergeEvents([[a, { ...a, location: 'Room' }]])[0]).not.toHaveProperty('copies');
    expect(mergeEvents([[a, { ...a, joinUrl: undefined }]])).toEqual([a]);
    const other = { ...a, joinUrl: undefined, title: 'Salary review' };
    expect(mergeEvents([[a, other]])).toEqual([{ ...a, copies: [copyOf(other)] }]);
  });

  test('a rule about a title or guest of a copy that was not kept still holds', () => {
    const now = new Date('2026-11-24T12:00:00Z');
    const guest = { name: 'Ana Souza', email: 'ana@example.com' };
    const [a, b] = pair(
      { title: 'Standup', joinUrl: ZOOM },
      { title: 'Salary review', joinUrl: ZOOM, attendees: [guest] },
    );
    const [shown] = buildAgenda(applyFilters(mergeEvents([a, b]), DEFAULT_FILTERS), now, 'UTC', false).today;
    expect(shown).toMatchObject({ title: 'Standup', attendees: [] });
    for (const match of [{ titlePattern: 'salary' }, { attendeeEmail: 'ana@example.com' }]) {
      expect(matchRules(shown, [{ id: 'n', effect: 'never-record', match }]).record).toBe('never');
    }
    expect(matchRules(shown, [], 'ana@example.com').gongOnCall).toBe(true);
  });

  test('the agenda keeps it', () => {
    const now = new Date('2026-11-24T12:00:00Z');
    const agenda = buildAgenda(mergeEvents(pair({}, {})), now, 'UTC', false);
    expect(agenda.today[0]?.copies).toHaveLength(1);
  });
});

test('nothing in, nothing out; the result is in time order', () => {
  expect(mergeEvents([])).toEqual([]);
  expect(mergeEvents([[], []])).toEqual([]);
  const late = at('Late', '15:00', '16:00');
  const early = at('Early', '08:00', '09:00');
  expect(mergeEvents([[late], [early]])).toEqual([early, late]);
});

// ---- Properties, on small pools so that copies are common ----

const PROVIDERS = ['eventkit', 'graph', 'ics'] as const;
const LINKS = [undefined, undefined, ZOOM, TEAMS, `${ZOOM}?utm_source=x`, OTHER];
const KEY = (e: Pick<CalendarEvent, 'providerId' | 'calendarId'>) => `${e.providerId}/${e.calendarId}`;

/** One list per provider. */
function lists(random: () => number, uniqueIds: boolean): CalendarEvent[][] {
  let n = 0;
  return PROVIDERS.map((providerId) =>
    Array.from({ length: Math.floor(random() * 7) }, () => {
      const start = 9 * 60 + 15 * Math.floor(random() * 4);
      const end = start + 15 * Math.floor(random() * 4);
      const time = (m: number) =>
        `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      const joinUrl = pick(random, LINKS);
      return at(pick(random, ['Standup', 'Cadence', '(No title)']), time(start), time(end), {
        id: uniqueIds ? `e${n++}` : `e${Math.floor(random() * 8)}`,
        providerId,
        calendarId: pick(random, ['x', 'y']),
        attendeesKnown: random() < 0.5,
        status: pick(random, ['confirmed', 'confirmed', 'tentative', 'cancelled'] as const),
        myResponse: pick(random, [
          'accepted',
          'declined',
          'tentative',
          'none',
          'organizer',
          'unknown',
        ] as const),
        ...(joinUrl !== undefined && { joinUrl }),
      });
    }),
  );
}

function shuffled<T>(random: () => number, list: T[]): T[] {
  return list
    .map((x) => ({ x, key: random() }))
    .sort((a, b) => a.key - b.key)
    .map(({ x }) => x);
}

const SEEDS = Array.from({ length: 400 }, (_, i) => i + 1);

test('property: merging again changes nothing', () => {
  for (const seed of SEEDS) {
    const once = mergeEvents(lists(seeded(seed), seed % 2 === 0));
    expect(mergeEvents([once]), `seed ${seed}`).toEqual(once);
  }
});

test('property: neither the order of the lists nor the order inside them matters', () => {
  for (const seed of SEEDS) {
    const random = seeded(seed);
    const given = lists(random, seed % 2 === 0);
    const expected = mergeEvents(given);
    for (let i = 0; i < 4; i++) {
      const mixed = shuffled(random, given).map((list) => shuffled(random, list));
      expect(mergeEvents(mixed), `seed ${seed}`).toEqual(expected);
      expect(mergeEvents([shuffled(random, given.flat())]), `seed ${seed}`).toEqual(expected);
    }
  }
});

test('property: an event only goes into one that a listed rule matches, outside its calendar', () => {
  // The rules once more, written from the rulings.
  const link = (e: CalendarEvent) => e.joinUrl?.replace('?utm_source=x', '');
  const from = (e: CalendarEvent) => Date.parse(e.start);
  const until = (e: CalendarEvent) =>
    Math.max(Date.parse(e.end), from(e) + (e.end === e.start ? 300_000 : 0));
  const matches = (a: CalendarEvent, b: CalendarEvent) => {
    const sameLink = link(a) !== undefined && link(a) === link(b);
    const sameTitle = a.title === b.title && a.title !== '(No title)';
    const overlap = from(a) < until(b) && from(b) < until(a);
    const moved = [link(a), link(b)].includes(undefined) && [link(a), link(b)].includes(OTHER);
    return (
      (sameLink && from(a) === from(b)) ||
      (sameTitle && ((sameLink && overlap) || (from(a) === from(b) && !moved)))
    );
  };
  let gone = 0;
  for (const seed of SEEDS) {
    const given = lists(seeded(seed), true).flat();
    const merged = mergeEvents([given]);
    const kept = new Set(ids(merged));
    for (const e of given.filter((x) => !kept.has(x.id))) {
      gone++;
      const into = merged.filter((m) => m.copies?.some((c) => c.id === e.id));
      expect(into.length, `seed ${seed} ${e.id}`).toBe(1);
      for (const m of into) {
        expect(KEY(m)).not.toBe(KEY(e));
        // Reached from the kept one, if need be over other copies of the same meeting.
        const copies = given.filter((x) => m.copies?.some((c) => c.id === x.id));
        const reached = new Set(given.filter((x) => x.id === m.id)); // as it was, without the later end
        for (const x of reached) for (const y of copies) if (matches(x, y)) reached.add(y);
        expect(reached.has(e), `seed ${seed} ${e.id}`).toBe(true);
      }
    }
    for (const key of new Set(given.map(KEY))) {
      const shown = merged.filter((m) => [m, ...(m.copies ?? [])].some((c) => KEY(c) === key));
      expect(shown.length, `seed ${seed} ${key}`).toBe(given.filter((e) => KEY(e) === key).length);
    }
  }
  expect(gone).toBeGreaterThan(400);
});

test('property: an answer only comes from the same id, or the same link and start, a cancellation from the same id', () => {
  const link = (e: CalendarEvent) => e.joinUrl?.replace('?utm_source=x', '');
  const shares = (a: CalendarEvent, b: CalendarEvent) =>
    a.id === b.id || (link(a) !== undefined && link(a) === link(b) && a.start === b.start);
  for (const seed of SEEDS) {
    const given = lists(seeded(seed), true).flat();
    const merged = mergeEvents([given]);
    for (const m of merged) {
      const own = given.filter((e) => e.id === m.id);
      const sources = given.filter((e) => own.some((o) => shares(o, e)));
      expect(
        sources.some((e) => e.myResponse === m.myResponse),
        `seed ${seed} ${m.id}`,
      ).toBe(true);
      expect(m.status).toBe(own[0]?.status);
      for (const c of m.copies ?? []) {
        const copy = given.find((e) => e.id === c.id);
        expect(copy?.status === 'cancelled').toBe(m.status === 'cancelled');
      }
    }
    // Whatever was neither cancelled nor declined, nor shares with one that was declined, is still shown.
    const hidden = (e: CalendarEvent) => e.myResponse === 'declined' || e.status === 'cancelled';
    const declined = (e: CalendarEvent) =>
      given.some((y) => shares(e, y) && y.myResponse === 'declined' && y.status === e.status);
    for (const e of given.filter(
      (x) => x.status !== 'cancelled' && !given.some((y) => shares(x, y) && hidden(y)) && !declined(x),
    )) {
      const m = merged.find((x) => [x, ...(x.copies ?? [])].some((c) => c.id === e.id));
      expect(m && !hidden(m), `seed ${seed} ${e.id}`).toBe(true);
    }
  }
});

test('property: of different ids the earliest start and the latest end are kept', () => {
  for (const seed of SEEDS) {
    const given = lists(seeded(seed), true).flat();
    for (const m of mergeEvents([given])) {
      const all = given.filter((e) => [m, ...(m.copies ?? [])].some((c) => c.id === e.id));
      expect(Date.parse(m.start), `seed ${seed}`).toBe(Math.min(...all.map((e) => Date.parse(e.start))));
      expect(Date.parse(m.end), `seed ${seed}`).toBe(Math.max(...all.map((e) => Date.parse(e.end))));
    }
  }
});

test('property: two links with comparable, different keys never merge', () => {
  // Each entry: the kind and key a person reads from the address, and spellings of it.
  const rooms: [string, string[]][] = [
    ...['123456789', '987654321'].map((n): [string, string[]] => [
      `zoom ${n}`,
      [
        `https://example.zoom.us/j/${n}`,
        `https://us02web.zoom.us/j/${n}?pwd=x`,
        `https://zoom.us/wc/join/${n}`,
      ],
    ]),
    ...['abc', 'abd'].map((t): [string, string[]] => [
      `thread ${t}`,
      [
        TEAMS.replace('abc', t),
        TEAMS.replace('abc', t).replace('%3a', ':'),
        `${SAFE}${encodeURIComponent(TEAMS.replace('abc', t))}`,
      ],
    ]),
    ...['1', '2'].map((n): [string, string[]] => [
      `teams ${n}`,
      [`https://teams.microsoft.com/meet/${n}`, `https://teams.cloud.microsoft/meet/${n}?p=x`],
    ]),
    ...['abc-defg-hij', 'abc-defg-hik'].map((c): [string, string[]] => [
      `meet ${c}`,
      [`https://meet.google.com/${c}`, `https://meet.google.com/${c}?authuser=1`],
    ]),
    ...['m1a', 'm1b'].map((m): [string, string[]] => [`webex ${m}`, [`${WEBEX}${m}`]]),
    ['none', ['nonsense']],
  ];
  let mixed = 0;
  for (let seed = 1; seed <= 2000; seed++) {
    const random = seeded(seed);
    const room = new Map<string, string>();
    // Many calendars, so that only the links keep the meetings apart.
    const given = Array.from({ length: 6 }, (_, i) => {
      const [name, spellings] = pick(random, rooms);
      room.set(`c${i}`, name);
      return at(pick(random, ['Standup', 'Standup', 'Cadence']), '09:00', '09:30', {
        id: `e${i}`,
        providerId: pick(random, PROVIDERS),
        calendarId: `c${i}`,
        attendeesKnown: random() < 0.5,
        joinUrl: pick(random, spellings),
      });
    });
    const once = mergeEvents([given]);
    expect(mergeEvents([once]), `seed ${seed}`).toEqual(once);
    for (const m of once) {
      const names = new Set([m, ...(m.copies ?? [])].map((c) => room.get(c.calendarId) ?? ''));
      names.delete('none');
      const kinds = [...names].map((n) => n.split(' ')[0]);
      expect(new Set(kinds).size, `seed ${seed} ${[...names]}`).toBe(kinds.length);
      if (names.size > 1) mixed++;
    }
    // And the same room under one title always ends up as one.
    for (const title of ['Standup', 'Cadence']) {
      for (const name of new Set(room.values())) {
        if (name === 'none') continue;
        const same = given.filter((e) => e.title === title && room.get(e.calendarId) === name);
        const holders = once.filter((m) =>
          [m, ...(m.copies ?? [])].some((c) => same.some((e) => e.id === c.id)),
        );
        expect(holders.length, `seed ${seed} ${name}`).toBe(Math.min(1, same.length));
      }
    }
  }
  expect(mixed).toBeGreaterThan(500);
});

test('property: every id survives or was merged by its own copy, and the kept one is a copy given', () => {
  const same = (e: CalendarEvent) => {
    const { copies: _, myResponse: __, status: ___, start: ____, end: _____, ...rest } = e;
    return JSON.stringify(rest);
  };
  for (const seed of SEEDS) {
    const given = lists(seeded(seed), false).flat();
    const merged = mergeEvents([given]);
    for (const m of merged) {
      const copies = given.filter((e) => e.id === m.id);
      expect(copies.some((e) => same(e) === same(m))).toBe(true);
      const all = given.filter((e) => [m, ...(m.copies ?? [])].some((c) => c.id === e.id));
      expect(all.some((e) => e.start === m.start) && all.some((e) => e.end === m.end)).toBe(true);
      expect(m.status === 'cancelled').toBe(copies.some((e) => e.status === 'cancelled'));
    }
    const found = new Set(merged.flatMap((m) => [m.id, ...(m.copies ?? []).map((c) => c.id)]));
    expect([...found].sort()).toEqual([...new Set(ids(given))].sort());
  }
});

test('a large feed merges within the test timeout', () => {
  const feed = (providerId: 'graph' | 'ics') =>
    Array.from({ length: 2000 }, (_, i) => {
      const start = new Date(Date.UTC(2026, 10, 24) + i * 60_000).toISOString();
      return event(`M${i}`, start, start, { id: `${providerId}${i}`, providerId, joinUrl: `${ZOOM}${i}` });
    });
  expect(mergeEvents([feed('graph'), feed('ics')])).toHaveLength(2000);
});

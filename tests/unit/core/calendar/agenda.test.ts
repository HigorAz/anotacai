import { expect, test } from 'vitest';
import { agendaAt, buildAgenda } from '../../../../src/core/calendar/agenda.ts';
import { allDay, event } from './make.ts';

const SP = 'America/Sao_Paulo';
const at = (title: string, start: string, end: string) =>
  event(title, `2026-11-${start}:00-03:00`, `2026-11-${end}:00-03:00`);
const now = (time: string) => new Date(`2026-11-${time}:00-03:00`);
const titles = (list: { title: string }[]) => list.map((e) => e.title);

const standup = at('Standup', '24T09:15', '24T09:30');
const client = at('Client', '24T15:00', '24T16:00');
const partner = at('Partner', '24T15:03', '24T16:00');
const early = at('Early', '25T08:00', '25T09:00');
const day = [early, partner, client, standup];

test('current is running now, next is the group that starts next', () => {
  const a = buildAgenda(day, now('24T09:20'), SP, false);
  expect(titles(a.current)).toEqual(['Standup']);
  expect(titles(a.next)).toEqual(['Client', 'Partner']);
  expect(titles(a.today)).toEqual(['Standup', 'Client', 'Partner']);
  expect(titles(a.tomorrow)).toEqual(['Early']);
  expect(a.freeUntil).toBeUndefined();
});

test('freeUntil is the next start when nothing is running', () => {
  expect(buildAgenda(day, now('24T10:00'), SP, false).freeUntil).toBe('2026-11-24T15:00:00-03:00');
  expect(buildAgenda([], now('24T10:00'), SP, false)).toEqual({
    current: [],
    next: [],
    today: [],
    tomorrow: [],
    stale: false,
  });
});

test('a meeting runs from its start up to, not including, its end', () => {
  expect(titles(buildAgenda(day, now('24T09:15'), SP, false).current)).toEqual(['Standup']);
  expect(titles(buildAgenda(day, now('24T09:30'), SP, false).current)).toEqual([]);
  expect(titles(buildAgenda(day, now('24T09:15'), SP, false).next)).toEqual(['Client', 'Partner']);
});

test('one that already started leaves the next group', () => {
  const a = buildAgenda(day, now('24T15:01'), SP, true);
  expect(titles(a.current)).toEqual(['Client']);
  expect(titles(a.next)).toEqual(['Partner']);
  expect(a.stale).toBe(true);
});

test('tomorrow holds only tomorrow in the local zone', () => {
  // 02:30 UTC on the 26th is still the 25th in Sao Paulo, and 02:30 UTC on the 25th is still the 24th.
  const utc = (title: string, d: string) =>
    event(title, `2026-11-${d}T02:30:00+00:00`, `2026-11-${d}T02:45:00+00:00`);
  const a = buildAgenda(
    [utc('in', '26'), utc('out', '25'), at('after', '26T00:00', '26T01:00'), early],
    now('24T10:00'),
    SP,
    false,
  );
  expect(titles(a.tomorrow)).toEqual(['Early', 'in']);
  expect(titles(a.today)).toEqual(['out']);
  expect(buildAgenda([client], now('24T10:00'), SP, false).tomorrow).toEqual([]);
});

test('the local date decides even far from UTC', () => {
  const e = event('Tokyo', '2026-11-24T16:00:00+00:00', '2026-11-24T16:30:00+00:00');
  expect(titles(buildAgenda([e], new Date('2026-11-24T10:00:00Z'), 'Asia/Tokyo', false).tomorrow)).toEqual([
    'Tokyo',
  ]);
});

test('an event spanning midnight appears today', () => {
  const over = at('Over', '23T23:00', '24T01:00');
  expect(titles(buildAgenda([over], now('24T00:30'), SP, false).today)).toEqual(['Over']);
  expect(titles(buildAgenda([over], now('24T10:00'), SP, false).today)).toEqual(['Over']);
  const a = buildAgenda([over], now('23T10:00'), SP, false);
  expect([titles(a.today), titles(a.tomorrow)]).toEqual([['Over'], []]);
});

test('an event ending at midnight does not appear on the next day', () => {
  expect(buildAgenda([at('Late', '23T23:00', '24T00:00')], now('24T10:00'), SP, false).today).toEqual([]);
  expect(titles(buildAgenda([at('Zero', '24T00:00', '24T00:00')], now('24T10:00'), SP, false).today)).toEqual(
    ['Zero'],
  );
});

test('all-day events are listed on their own dates, never current or next', () => {
  const events = [
    client,
    allDay('Holiday', '2026-11-24', '2026-11-25'),
    allDay('Trip', '2026-11-23', '2026-11-26'),
    allDay('Later', '2026-11-25', '2026-11-26'),
  ];
  for (const zone of [SP, 'Asia/Tokyo', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    const noon = new Date(
      new Date('2026-11-24T12:00:00Z').getTime() - (zone === 'Pacific/Kiritimati' ? 14 : 0) * 3_600_000,
    );
    const a = buildAgenda(events, noon, zone, false);
    expect(titles(a.today.filter((e) => e.isAllDay)), zone).toEqual(['Trip', 'Holiday']);
    expect(titles(a.tomorrow.filter((e) => e.isAllDay)), zone).toEqual(['Trip', 'Later']);
    expect([...a.current, ...a.next].filter((e) => e.isAllDay)).toEqual([]);
  }
  expect(titles(buildAgenda(events, now('24T10:00'), SP, false).today)).toEqual([
    'Trip',
    'Holiday',
    'Client',
  ]);
});

test('all-day events come first on their day, even east of UTC', () => {
  const night = event('Night', '2026-11-23T16:00:00+00:00', '2026-11-23T16:30:00+00:00'); // 01:00 in Tokyo
  const a = buildAgenda(
    [night, allDay('Holiday', '2026-11-24', '2026-11-25')],
    new Date('2026-11-24T03:00:00Z'),
    'Asia/Tokyo',
    false,
  );
  expect(titles(a.today)).toEqual(['Holiday', 'Night']);
});

test('an event without length is next before its start and current for 5 minutes after', () => {
  const zero = at('Zero', '24T15:00', '24T15:00');
  const show = (time: string) => {
    const a = buildAgenda([zero], now(time), SP, false);
    return [titles(a.current), titles(a.next)];
  };
  expect(show('24T14:59')).toEqual([[], ['Zero']]);
  expect(show('24T15:00')).toEqual([['Zero'], []]);
  expect(show('24T15:04')).toEqual([['Zero'], []]);
  expect(show('24T15:05')).toEqual([[], []]);
});

test('one event per id, the best copy first', () => {
  const copy = (calendarId: string, over = {}) => ({ ...client, calendarId, attendeesKnown: false, ...over });
  const kept = (...copies: ReturnType<typeof copy>[]) => {
    const a = buildAgenda(copies, now('24T10:00'), SP, false);
    expect([a.next.length, a.today.length]).toEqual([1, 1]);
    return a.next[0]?.calendarId;
  };
  const link = { joinUrl: 'https://acme.zoom.us/j/1' };
  expect(kept(copy('a'), copy('b'))).toBe('a');
  expect(kept(copy('a'), copy('b', { attendeesKnown: true }))).toBe('b');
  expect(kept(copy('a', { attendeesKnown: true }), copy('b', link))).toBe('b');
  expect(kept(copy('a', link), copy('b', { ...link, attendeesKnown: true }), copy('c', link))).toBe('b');
});

test('times are rewritten in the local zone and ids are kept', () => {
  const e = event('Far', '2026-11-24T20:30:00+05:30', '2026-11-24T21:00:00+05:30');
  expect(buildAgenda([e], now('24T10:00'), SP, false).next).toEqual([
    { ...e, start: '2026-11-24T12:00:00-03:00', end: '2026-11-24T12:30:00-03:00' },
  ]);
});

test('daylight saving: local dates hold on the short and the long day', () => {
  const ny = 'America/New_York';
  const on = (d: string, t: string) => event(d, `${d}T${t}:00Z`, `${d}T${t}:30Z`);
  // Midnight to midnight on 8 March 2026 is 05:00Z to 04:00Z.
  const a = buildAgenda(
    [on('2026-03-08', '04:59'), on('2026-03-09', '03:59'), on('2026-03-09', '04:01')],
    new Date('2026-03-08T12:00:00Z'),
    ny,
    false,
  );
  expect(titles(a.today)).toEqual(['2026-03-09']);
  expect(a.today[0]?.start).toBe('2026-03-08T23:59:00-04:00');
  expect(a.tomorrow).toHaveLength(1);
  const b = buildAgenda([on('2026-11-02', '04:30')], new Date('2026-11-01T12:00:00Z'), ny, false);
  expect(titles(b.today)).toEqual(['2026-11-02']);
});

test('agendaAt recomputes current and next for a later clock', () => {
  const a = buildAgenda(day, now('24T09:00'), SP, false);
  expect(titles(agendaAt(a, now('24T09:20')).current)).toEqual(['Standup']);
  expect(titles(agendaAt(a, now('24T15:10')).current)).toEqual(['Client', 'Partner']);
  expect(titles(agendaAt(a, now('24T17:00')).next)).toEqual(['Early']);
  expect(agendaAt(a, now('25T10:00'))).toEqual({ current: [], next: [] });
});

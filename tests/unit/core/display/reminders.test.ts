import { describe, expect, test } from 'vitest';
import { buildAgenda } from '../../../../src/core/calendar/agenda.ts';
import { applyFilters, DEFAULT_FILTERS } from '../../../../src/core/calendar/filters.ts';
import { mergeEvents } from '../../../../src/core/calendar/merge.ts';
import { dueReminders, type Reminder, reminderCard } from '../../../../src/core/display/reminders.ts';
import type { Agenda, CalendarEvent } from '../../../../src/shared/types.ts';
import { sized } from '../../seeds.ts';
import { allDay, event } from '../calendar/make.ts';
import { pick, seeded } from '../calendar/random.ts';

// Seeds of the lagging copies property: 200 with ANOTACAI_SEEDS set, 80 otherwise.
const LAGGED = sized(200, 80);

const LINK = 'https://teams.microsoft.com/meet/123';
const iso = (time: string) => `2026-11-24T${time.length === 5 ? `${time}:00` : time}-03:00`;
const at = (title: string, start: string, end: string, over: Partial<CalendarEvent> = {}) =>
  event(title, iso(start), iso(end), over);
const clock = (time: string) => new Date(iso(time));
const agendaOf = (events: CalendarEvent[], time = '14:00', zone = 'America/Sao_Paulo') =>
  buildAgenda(events, clock(time), zone, false);

function due(events: CalendarEvent[], time: string, fired = new Set<string>(), lead = 60): string[] {
  return dueReminders(agendaOf(events), clock(time), lead, fired).map((r) => r.event.title);
}

/** Polls like the service would: every reminder given is noted as fired. */
function poll(agenda: Agenda, times: string[], fired = new Set<string>(), lead = 60): string[] {
  return times.map((time) => {
    const found = dueReminders(agenda, clock(time), lead, fired);
    for (const key of found.flatMap((r) => r.keys)) fired.add(key);
    return found.map((r) => r.event.title).join(' + ');
  });
}

const standup = at('Standup', '15:00', '15:30');

/** What is remembered once an event reminded at its start. */
function firedAt(e: CalendarEvent): Set<string> {
  const agenda: Agenda = { current: [], next: [], today: [e], tomorrow: [], stale: false };
  return new Set(dueReminders(agenda, new Date(e.start), 60, new Set()).flatMap((r) => r.keys));
}
const reminderOf = (e: CalendarEvent): Reminder => ({ event: e, start: e.start, keys: [...firedAt(e)] });
const KEY = (e: CalendarEvent) => `${e.id}@${Date.parse(e.start)}`;

describe('dueReminders', () => {
  test('fires once per event at 60 s', () => {
    expect(poll(agendaOf([standup]), ['14:58:59', '14:59:00', '14:59:01', '15:00:00', '15:04:00'])).toEqual([
      '',
      'Standup',
      '',
      '',
      '',
    ]);
    expect(due([standup], '14:58:59.999')).toEqual([]);
  });

  test.each([
    [600, '14:49:59', '14:50:00'],
    [0, '14:59:59', '15:00:00'],
  ])('a lead of %i s', (lead, early, exact) => {
    expect(due([standup], early, new Set(), lead)).toEqual([]);
    expect(due([standup], exact, new Set(), lead)).toEqual(['Standup']);
  });

  test('does not fire for a filtered event', () => {
    const hidden = [
      at('Declined', '15:00', '15:30', { myResponse: 'declined' }),
      at('Cancelled', '15:00', '15:30', { status: 'cancelled' }),
    ];
    expect(due(applyFilters([...hidden, standup], DEFAULT_FILTERS), '14:59:00')).toEqual(['Standup']);
  });

  test('all-day events never remind', () => {
    const utc = (time: string) => new Date(`2026-11-24T${time}Z`);
    const agenda = buildAgenda(
      [allDay('Offsite', '2026-11-24', '2026-11-25')],
      utc('00:00:00'),
      'UTC',
      false,
    );
    for (const time of ['00:00:00', '00:04:00']) {
      expect(dueReminders(agenda, utc(time), 60, new Set())).toEqual([]);
    }
  });

  test.each([
    ['15:04:59', ['Standup']],
    ['15:05:00', ['Standup']],
    ['15:05:00.001', []],
    ['15:20:00', []],
  ])('fires late after wake if the meeting has not started more than 5 min ago: %s', (time, titles) => {
    expect(due([standup], time)).toEqual(titles);
  });

  test('not once the meeting is over', () => {
    const short = at('Short', '15:00', '15:02');
    expect(due([short], '15:01:59')).toEqual(['Short']);
    expect(due([short], '15:02:00')).toEqual([]);
    expect(due([at('No length', '15:00', '15:00')], '15:04:00')).toEqual(['No length']);
  });

  test('a meeting already reminded does not remind again in any way', () => {
    const fired = firedAt(standup);
    const other = at('Other', '15:00:30', '15:30');
    expect(due([standup, other], '14:59:30', fired)).toEqual(['Other']);
    expect(due([standup], '15:03:00', fired)).toEqual([]);
  });

  test('a clock set backwards never fires a second time', () => {
    const times = ['14:59:00', '14:30:00', '14:58:59', '14:59:00', '15:00:00', '14:59:30'];
    expect(poll(agendaOf([standup]), times)).toEqual(['Standup', '', '', '', '', '']);
  });

  test('a rescheduled meeting reminds again, a repeated poll or another time zone does not', () => {
    const fired = new Set<string>();
    expect(poll(agendaOf([standup]), ['14:59:00'], fired)).toEqual(['Standup']);
    for (const zone of ['UTC', 'Asia/Tokyo', 'America/Sao_Paulo']) {
      expect(poll(agendaOf([standup], '14:59', zone), ['14:59:20'], fired)).toEqual(['']);
    }
    const moved = { ...standup, start: iso('16:00'), end: iso('16:30') };
    expect(poll(agendaOf([moved]), ['14:59:30', '15:58:59', '15:59:00', '15:59:10'], fired)).toEqual([
      '',
      '',
      'Standup',
      '',
    ]);
  });

  test.each([
    ['15:05:00', '15:04', []],
    ['15:05:01', '15:04:01', ['Standup']],
    ['14:55:00', '14:54', []],
    ['14:54:59', '14:53:59', ['Standup']],
  ])('moved to %s after it fired', (start, time, titles) => {
    const moved = { ...standup, start: iso(start), end: iso('16:00') };
    expect(due([moved], time, firedAt(standup))).toEqual(titles);
  });

  test('one meeting seen in two calendars reminds once, whichever copy is shown', () => {
    const a = { ...standup, id: 'a', providerId: 'eventkit' as const, calendarId: 'ek' };
    const b = { ...standup, id: 'b:@x', providerId: 'graph' as const, calendarId: 'gr' };
    const versions = [[[a], [b]], [[b]], [[a]], [[b], [a]], [[{ ...b, joinUrl: LINK }], [a]]].map((lists) =>
      agendaOf(mergeEvents(lists)),
    );
    for (const first of versions) {
      const fired = new Set<string>();
      poll(first, ['14:59:00'], fired);
      for (const later of versions) {
        if (first.today[0]?.copies) expect(poll(later, ['14:59:10'], fired)).toEqual(['']);
      }
    }
    const seenAlone = firedAt(b);
    expect(due(mergeEvents([[a], [b]]), '14:59:30', seenAlone)).toEqual([]);
    expect(firedAt({ ...a, copies: [b] }).size).toBe(2);
  });

  test('moved away and back again it has fired at both times', () => {
    const moved = { ...standup, start: iso('16:00'), end: iso('16:30') };
    for (const order of [
      [standup, moved],
      [moved, standup],
    ]) {
      const fired = new Set(order.flatMap((e) => [...firedAt(e)]));
      expect(due([standup], '14:59:30', fired)).toEqual([]);
      expect(due([moved], '15:59:30', fired)).toEqual([]);
    }
  });

  test('another meeting whose id only looks alike still reminds', () => {
    const fired = firedAt({ ...standup, id: 'a@b' });
    for (const id of ['a', 'b', 'a@', 'a@b@']) {
      expect(due([{ ...standup, id }], '14:59:30', fired)).toEqual(['Standup']);
    }
  });

  test('a change of title or end does not remind again', () => {
    const fired = firedAt(standup);
    const changed = { ...standup, title: 'Stand-Up', end: iso('16:00') };
    expect(due([changed], '14:59:30', fired)).toEqual([]);
  });

  test('two events at one time have their own keys', () => {
    expect(poll(agendaOf([standup, at('Cadence', '15:00', '16:00')]), ['14:59:00', '14:59:01'])).toEqual([
      'Cadence + Standup',
      '',
    ]);
  });

  test('a meeting that appears later at the same time as a reminded one still reminds', () => {
    const fired = firedAt(standup);
    expect(due([standup, at('Cadence', '15:00', '16:00')], '14:59:30', fired)).toEqual(['Cadence']);
  });

  test('in time order, whatever the order of the lists', () => {
    const [a, b] = [at('A', '15:00', '15:30'), at('B', '15:00:30', '15:30')];
    const agenda: Agenda = { current: [], next: [b], today: [b, a], tomorrow: [], stale: false };
    expect(dueReminders(agenda, clock('14:59'), 60, new Set()).map((r) => r.event.title)).toEqual(['A', 'B']);
  });

  test('overlapping meetings due within the same 60 s come together', () => {
    const agenda = agendaOf([standup, at('Half', '15:00:30', '15:30'), at('Full', '15:01', '15:30')]);
    expect(poll(agenda, ['14:59:00', '14:59:30', '15:00:00'])).toEqual(['Standup + Half + Full', '', '']);
  });

  test('one due more than 60 s later comes on its own', () => {
    const agenda = agendaOf([standup, at('Later', '15:01:01', '15:30')]);
    expect(poll(agenda, ['14:59:00', '15:00:00', '15:00:01'])).toEqual(['Standup', '', 'Later']);
  });

  test('a meeting that starts when the due one is over does not come early', () => {
    const agenda = agendaOf([at('Short', '15:00', '15:00:30'), at('After', '15:00:30', '15:30')]);
    expect(poll(agenda, ['14:59:00', '14:59:30'])).toEqual(['Short', 'After']);
  });

  test('a late one after wake brings one due in a moment', () => {
    const agenda = agendaOf([at('Late', '14:56', '15:30'), at('Soon', '15:01:30', '15:30')]);
    expect(poll(agenda, ['14:59:30'])).toEqual(['Late + Soon']);
  });

  test('nothing is early when nothing is due', () => {
    expect(due([standup, at('Cadence', '15:00:30', '16:00')], '14:58:30')).toEqual([]);
  });

  test('works on an agenda built long before, past midnight', () => {
    const early = event('Early', '2026-11-25T00:30:00-03:00', '2026-11-25T01:00:00-03:00');
    const agenda = agendaOf([standup, early], '08:00');
    const seen = dueReminders(agenda, new Date('2026-11-25T00:29:00-03:00'), 60, new Set());
    expect(seen.map((r) => r.event.title)).toEqual(['Early']);
  });

  test('an event in several lists of the agenda comes once', () => {
    const agenda = agendaOf([standup], '15:00');
    expect([agenda.current.length, agenda.today.length]).toEqual([1, 1]);
    expect(dueReminders(agenda, clock('15:00'), 60, new Set())).toHaveLength(1);
  });

  test('neither the agenda nor the fired keys change', () => {
    const agenda = agendaOf([standup]);
    const before = structuredClone(agenda);
    const fired = new Set<string>(['x']);
    dueReminders(agenda, clock('14:59:30'), 60, fired);
    expect(agenda).toEqual(before);
    expect([...fired]).toEqual(['x']);
  });

  describe('a meeting that was moved, with a copy that lags', () => {
    const call = { joinUrl: LINK, platform: 'teams' as const };
    const own = at('Standup', '15:30', '16:30', { id: 'a', providerId: 'eventkit', ...call });
    const old = (id: string, start = '15:00', end = '16:00') =>
      at('Standup', start, end, { id, providerId: 'ics', calendarId: 'feed', ...call });
    /** Every minute, with the agenda built anew, as [time, start, keys]. */
    function day(lists: CalendarEvent[][], from: string, until = '19:00'): string[] {
      const fired = new Set<string>();
      const seen: string[] = [];
      for (let ms = clock(from).getTime(); ms <= clock(until).getTime(); ms += 30_000) {
        const now = new Date(ms);
        const agenda = buildAgenda(mergeEvents(lists), now, 'America/Sao_Paulo', false);
        for (const r of dueReminders(agenda, now, 60, fired)) {
          for (const key of r.keys) fired.add(key);
          const local = new Date(ms - 3 * 3_600_000).toISOString().slice(11, 16);
          seen.push(`${local} for ${r.start.slice(11, 16)}`);
        }
      }
      return seen;
    }

    test.each([
      ['same id', 'a'],
      ['other id, same link and title', 'b'],
    ])('reminds before each start: %s', (_, id) => {
      const expected = ['14:59 for 15:00', '15:29 for 15:30'];
      expect(day([[own], [old(id)]], '14:00')).toEqual(expected);
      expect(day([[old(id)], [own]], '14:00')).toEqual(expected);
      // The other way round: the kept copy is the one that lags.
      const lags = { ...own, start: iso('15:00'), end: iso('16:00') };
      expect(day([[lags], [old(id, '15:30', '16:30')]], '14:00')).toEqual(expected);
    });

    test('started after the first start was too long ago', () => {
      for (const id of ['a', 'b']) expect(day([[own], [old(id)]], '15:06')).toEqual(['15:29 for 15:30']);
    });

    test('moved out of reach, either copy kept', () => {
      const expected = ['14:59 for 15:00', '17:59 for 18:00'];
      const late = { ...own, start: iso('18:00'), end: iso('18:30') };
      expect(day([[late], [old('a')]], '14:00')).toEqual(expected);
      expect(
        day([[{ ...own, start: iso('15:00'), end: iso('15:30') }], [old('a', '18:00', '18:30')]], '14:00'),
      ).toEqual(expected);
    });

    test('moved to another day, either copy kept, on both days', () => {
      const on = (date: string, over: Partial<CalendarEvent>) =>
        event('Standup', `${date}T15:00:00-03:00`, `${date}T15:30:00-03:00`, { id: 'a', ...over });
      for (const [first, second] of [
        ['2026-11-24', '2026-11-26'],
        ['2026-11-26', '2026-11-24'],
        ['2026-11-25', '2026-11-24'],
      ] as const) {
        const merged = mergeEvents([
          [on(first, { providerId: 'eventkit' })],
          [on(second, { providerId: 'ics', calendarId: 'feed' })],
        ]);
        for (const date of [first, second]) {
          const now = new Date(`${date}T14:59:00-03:00`);
          const found = dueReminders(
            buildAgenda(merged, now, 'America/Sao_Paulo', false),
            now,
            60,
            new Set(),
          );
          expect(found.map((r) => [r.event.id, r.start])).toEqual([['a', `${date}T15:00:00-03:00`]]);
        }
      }
    });

    test('of starts that are one, the later still reminds when the earlier is too long ago', () => {
      const soon = { ...own, start: iso('15:03'), end: iso('16:00') };
      expect(day([[soon], [old('a')]], '15:06')).toEqual(['15:06 for 15:03']);
    });

    test('starts up to 5 minutes apart are one, over 5 are two', () => {
      const at5 = { ...own, start: iso('15:05'), end: iso('16:00') };
      expect(day([[at5], [old('a')]], '14:00')).toEqual(['14:59 for 15:00']);
      const at6 = { ...own, start: iso('15:06'), end: iso('16:00') };
      expect(day([[at6], [old('a')]], '14:00')).toEqual(['14:59 for 15:00', '15:05 for 15:06']);
    });

    test('a start whose copy is over does not remind', () => {
      const short = old('a', '15:00', '15:02');
      const longer = { ...own, start: iso('14:30'), end: iso('16:30') };
      expect(day([[longer], [short]], '15:02')).toEqual([]);
      expect(day([[longer], [short]], '15:01')).toEqual(['15:01 for 15:00']);
    });

    test('two starts due at once are one reminder that remembers both', () => {
      const agenda = agendaOf(mergeEvents([[{ ...own, start: iso('15:08') }], [old('a')]]));
      const fired = new Set<string>();
      const found = dueReminders(agenda, clock('14:58'), 600, fired);
      expect(found.map((r) => r.start)).toEqual([iso('15:00')]);
      for (const r of found) for (const key of r.keys) fired.add(key);
      expect(dueReminders(agenda, clock('15:08'), 600, fired)).toEqual([]);
    });

    test('another meeting due with the second start comes together with it', () => {
      const other = at('Other', '15:30:30', '16:00');
      const agenda = agendaOf(mergeEvents([[own, other], [old('b')]]));
      expect(dueReminders(agenda, clock('15:29'), 60, firedAt(old('b'))).map((r) => r.event.title)).toEqual([
        'Standup',
        'Other',
      ]);
    });

    test('a copy that went away or came back reminds no second time', () => {
      for (const id of ['a', 'b']) {
        const fired = new Set<string>();
        const both = agendaOf(mergeEvents([[own], [old(id)]]));
        expect(poll(both, ['14:59:00', '15:29:00'], fired)).toEqual(['Standup', 'Standup']);
        expect(poll(agendaOf([own]), ['15:29:30'], fired)).toEqual(['']);
        expect(poll(agendaOf([old(id)]), ['15:01:00'], fired)).toEqual(['']);
        expect(poll(both, ['15:30:00'], fired)).toEqual(['']);
      }
    });

    test('the card says when a calendar shows another start, and each reminder has its own key', () => {
      const agenda = agendaOf(mergeEvents([[own], [old('a')]]));
      const row = (time: string) => {
        const found = dueReminders(agenda, clock(time), 60, new Set());
        return reminderCard(found, agenda, clock(time), { teamsDesktop: false, recordingAllowed: () => true })
          .rows[0];
      };
      const times = { start: iso('15:00'), end: iso('16:30'), otherStarts: [iso('15:30')] };
      expect(row('14:59:00')).toMatchObject({
        ...times,
        dueStart: iso('15:00'),
        key: `a@${Date.parse(iso('15:00'))}`,
      });
      expect(row('15:29:00')).toMatchObject({
        ...times,
        dueStart: iso('15:30'),
        key: `a@${Date.parse(iso('15:30'))}`,
      });
      expect(row('15:29:00')?.buttons.at(-1)?.effects).toEqual([
        { type: 'dismiss', key: `a@${Date.parse(iso('15:30'))}` },
      ]);
    });

    test('other starts up to 5 minutes apart are shown as one', () => {
      const e = { ...own, copies: ['15:35', '15:40', '15:41'].map((t) => ({ ...own, start: iso(t) })) };
      const [row] = reminderCard([reminderOf(e)], agendaOf([]), clock('15:29'), {
        teamsDesktop: false,
        recordingAllowed: () => true,
      }).rows;
      expect(row?.otherStarts).toEqual([iso('15:40')]);
      const f = { ...own, copies: ['15:36', '15:41', '15:42'].map((t) => ({ ...own, start: iso(t) })) };
      const [other] = reminderCard([reminderOf(f)], agendaOf([]), clock('15:29'), {
        teamsDesktop: false,
        recordingAllowed: () => true,
      }).rows;
      expect(other?.otherStarts).toEqual([iso('15:36'), iso('15:42')]);
    });

    test('a meeting overlaps another by the longest of the copies that start with it', () => {
      const e = {
        ...old('a', '15:00', '15:00:20'),
        copies: [{ ...own, start: iso('15:02'), end: iso('16:00') }],
      };
      expect(due([e, at('Other', '15:00:50', '16:00')], '14:59')).toEqual(['Standup', 'Other']);
    });

    test('reminders are in the order of the starts that are due, not of those shown', () => {
      const agenda = agendaOf(mergeEvents([[own, at('Other', '15:29:30', '16:00')], [old('b')]]));
      const found = dueReminders(agenda, clock('15:29'), 60, firedAt(old('b')));
      expect(found.map((r) => r.event.title)).toEqual(['Other', 'Standup']);
    });

    test('a meeting that collides with the start that is due is listed', () => {
      const other = at('Other', '15:33', '16:00');
      const agenda = agendaOf(mergeEvents([[own, other], [old('b')]]));
      const found = dueReminders(agenda, clock('15:29'), 60, firedAt(old('b')));
      const { rows } = reminderCard(found, agenda, clock('15:29'), {
        teamsDesktop: false,
        recordingAllowed: () => true,
      });
      expect(rows.map((r) => [r.title, r.isDue])).toEqual([
        ['Standup', true],
        ['Other', false],
      ]);
    });
  });

  test('property: polled without a gap over 5 minutes, every meeting reminds exactly once', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const random = seeded(seed);
      const base = Date.parse(iso('15:00'));
      const time = (s: number) => new Date(base + s * 1000).toISOString();
      const events = Array.from({ length: 5 }, (_, i) => {
        const start = 10 * Math.floor(random() * 60);
        return event(`M${i}`, time(start), time(start + pick(random, [0, 300, 1800])), { id: `m${i}` });
      });
      const fired = new Set<string>();
      const seen: string[] = [];
      for (let now = -300; now < 1200; now += 1 + Math.floor(random() * 290)) {
        const agenda = buildAgenda(events, new Date(base - 600_000), 'UTC', false);
        const found = dueReminders(agenda, new Date(base + now * 1000), 60, fired);
        for (const { event: e, keys } of found) {
          for (const key of keys) fired.add(key);
          seen.push(e.id);
          const wait = Date.parse(e.start) - base - now * 1000;
          expect(wait, `seed ${seed}`).toBeLessThanOrEqual(120_000);
          expect(wait, `seed ${seed}`).toBeGreaterThanOrEqual(-300_000);
        }
      }
      expect(seen.sort(), `seed ${seed}`).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
    }
  });

  test('property: with copies that lag up to 3 hours, every start any copy names reminds, each once', () => {
    let twice = 0;
    for (let seed = 1; seed <= LAGGED; seed++) {
      const random = seeded(seed);
      const base = Date.parse(iso('09:00'));
      const time = (s: number) => new Date(base + s * 1000).toISOString();
      const from = -300 + Math.floor(random() * 3600); // the app may start late
      const given = Array.from({ length: 4 }, (_, i) => {
        const start = 60 * Math.floor(random() * 120);
        const length = pick(random, [0, 300, 1800, 3600, 7200]);
        const one = event(`M${i}`, time(start), time(start + length), {
          id: `m${i}`,
          providerId: pick(random, ['eventkit', 'graph'] as const),
          joinUrl: `https://teams.microsoft.com/meet/${i}`,
        });
        if (random() < 0.2) return [one];
        const lag = start + 60 * Math.floor((random() - 0.5) * 360);
        const lagLength = pick(random, [0, 300, 1800, 7200]);
        const id = pick(random, [`m${i}`, `x${i}`]);
        return [one, { ...one, id, calendarId: 'feed', start: time(lag), end: time(lag + lagLength) }];
      }).flat();
      const fired = new Set<string>();
      const seen: { ids: string[]; at: number; start: number }[] = [];
      for (let now = from; now < 5 * 3600; now += 1 + Math.floor(random() * 290)) {
        const when = new Date(base + now * 1000);
        for (const r of dueReminders(
          buildAgenda(mergeEvents([given]), when, 'UTC', false),
          when,
          60,
          fired,
        )) {
          for (const key of r.keys) fired.add(key);
          const ids = [r.event, ...(r.event.copies ?? [])].map((e) => e.id);
          const starts = new Set(r.keys.map((key) => Number(key.slice(key.lastIndexOf('@') + 1))));
          expect(Math.min(...starts)).toBe(Date.parse(r.start));
          for (const start of starts) seen.push({ ids, at: when.getTime(), start });
        }
      }
      const first = base + (from + 60) * 1000;
      for (const e of given) {
        const start = Date.parse(e.start);
        if (start < first) continue; // before the app ran, or too close to its start to say
        const hits = seen.filter((r) => r.ids.includes(e.id) && Math.abs(r.start - start) <= 300_000);
        expect(hits.length, `seed ${seed} ${e.id} ${e.start}`).toBeGreaterThan(0);
      }
      for (const r of seen) {
        expect(r.start - r.at, `seed ${seed}`).toBeLessThanOrEqual(120_000);
        expect(r.at - r.start, `seed ${seed}`).toBeLessThanOrEqual(300_000);
        const again = seen.filter((x) => x !== r && x.ids.some((id) => r.ids.includes(id)));
        for (const x of again) expect(Math.abs(x.start - r.start), `seed ${seed}`).toBeGreaterThan(300_000);
        twice += again.length;
      }
    }
    expect(twice).toBeGreaterThan(LAGGED);
  });
});

describe('reminderCard', () => {
  const opts = { teamsDesktop: false, recordingAllowed: () => true };
  const linked = { ...standup, joinUrl: LINK, platform: 'teams' as const };
  const card = (events: CalendarEvent[], time: string, o = opts) => {
    const agenda = agendaOf(events);
    return reminderCard(dueReminders(agenda, clock(time), 60, new Set()), agenda, clock(time), o);
  };
  const rows = (events: CalendarEvent[], time: string) =>
    card(events, time).rows.map((r) => [r.title, r.isDue]);

  test('a row with everything', () => {
    expect(card([linked], '14:59:00')).toEqual({
      rows: [
        {
          key: KEY(standup),
          eventId: standup.id,
          title: 'Standup',
          start: iso('15:00'),
          end: iso('15:30'),
          dueStart: iso('15:00'),
          isDue: true,
          buttons: [
            {
              id: 'join',
              label: 'Join',
              enabled: true,
              effects: [
                { type: 'open-url', url: LINK },
                { type: 'dismiss', key: KEY(standup) },
              ],
            },
            {
              id: 'join-and-record',
              label: 'Join and record',
              enabled: true,
              effects: [
                { type: 'open-url', url: LINK },
                { type: 'start-recording', eventId: standup.id },
                { type: 'dismiss', key: KEY(standup) },
              ],
            },
            {
              id: 'dismiss',
              label: 'Dismiss',
              enabled: true,
              effects: [{ type: 'dismiss', key: KEY(standup) }],
            },
          ],
        },
      ],
    });
  });

  test.each([
    ['link, recording allowed', linked, true, [true, true, true]],
    ['link, recording not allowed', linked, false, [true, false, true]],
    ['no link', standup, true, [false, false, true]],
    ['a link that may not be opened', { ...standup, joinUrl: 'file:///x' }, true, [false, false, true]],
  ])('%s', (_, e, allowed, enabled) => {
    const [row] = card([e], '14:59:00', { ...opts, recordingAllowed: () => allowed }).rows;
    expect(row?.buttons.map((b) => b.enabled)).toEqual(enabled);
    for (const b of row?.buttons ?? []) expect(b.effects.length > 0).toBe(b.enabled);
  });

  test('recording is asked for each meeting', () => {
    const other = { ...at('Cadence', '15:00', '16:00'), joinUrl: LINK };
    const { rows } = card([linked, other], '14:59:00', {
      ...opts,
      recordingAllowed: (e?: CalendarEvent) => e?.title === 'Cadence',
    });
    expect(rows.map((r) => r.buttons[1]?.enabled)).toEqual([true, false]);
  });

  test('Teams opens the desktop app when that is on', () => {
    const [row] = card([linked], '14:59:00', { ...opts, teamsDesktop: true }).rows;
    expect(row?.buttons[0]?.effects[0]).toEqual({
      type: 'open-url',
      url: LINK.replace('https:', 'msteams:'),
    });
  });

  test('overlap produces one card with two rows', () => {
    expect(rows([standup, at('Cadence', '15:00', '16:00')], '14:59:00')).toEqual([
      ['Cadence', true],
      ['Standup', true],
    ]);
  });

  test('lists every colliding meeting, due or not, with its own buttons', () => {
    const events = [linked, at('Soon', '15:04', '15:30'), at('Not', '15:10', '15:30')];
    expect(rows(events, '14:59:00')).toEqual([
      ['Standup', true],
      ['Soon', false],
    ]);
    const [, soon] = card(events, '14:59:00').rows;
    expect(soon?.buttons.at(-1)?.effects).toEqual([{ type: 'dismiss', key: soon?.key }]);
  });

  test('meetings that only collide with each other are not listed', () => {
    const events = [standup, at('Other', '17:00', '17:30'), at('Another', '17:00', '17:30')];
    expect(rows(events, '14:59:00')).toEqual([['Standup', true]]);
  });

  test('a colliding meeting that is over or all day is left out, one that is running is not', () => {
    const events = [
      at('Over', '14:57', '14:58'),
      at('Running', '14:58', '15:30'),
      allDay('Offsite', '2026-11-24', '2026-11-25'),
      at('Due', '15:00', '15:30'),
    ];
    const agenda = agendaOf(events);
    const only = dueReminders(agenda, clock('14:59'), 60, new Set()).filter((r) => r.event.title === 'Due');
    const { rows } = reminderCard(only, agenda, clock('14:59'), opts);
    expect(rows.map((r) => [r.title, r.isDue])).toEqual([
      ['Running', false],
      ['Due', true],
    ]);
  });

  test('a due meeting that left the agenda meanwhile still has its row, once', () => {
    const now = clock('14:59');
    const [only] = reminderCard([reminderOf(standup)], agendaOf([]), now, opts).rows;
    expect(only?.title).toBe('Standup');
    expect(reminderCard([reminderOf(standup)], agendaOf([{ ...standup }]), now, opts).rows).toHaveLength(1);
  });

  test('two due meetings that do not collide are both listed', () => {
    const events = [at('Late', '14:54', '15:30'), at('Soon', '15:00', '15:30')];
    expect(rows(events, '14:59:00')).toEqual([
      ['Late', true],
      ['Soon', true],
    ]);
  });

  test('titles from strangers are cleaned, and the host of an unknown link is shown', () => {
    const odd = at('  Pay‮ now ', '15:00', '15:30', {
      joinUrl: 'https://call.example.com/x',
      platform: 'other',
    });
    expect(card([odd], '14:59:00').rows[0]).toMatchObject({ title: 'Pay now', linkHost: 'call.example.com' });
    expect(card([at('​', '15:00', '15:30')], '14:59:00').rows[0]?.title).toBe('(No title)');
    expect(card([linked], '14:59:00').rows[0]).not.toHaveProperty('linkHost');
  });

  test('no rows when nothing is due', () => {
    expect(card([standup], '14:00:00')).toEqual({ rows: [] });
  });
});

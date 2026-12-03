import { expect } from 'vitest';
import { inProcess } from '../../../../../src/core/calendar/providers/ics.ts';
import { sized } from '../../../seeds.ts';
import { day, event, feed, NOW } from './feeds.ts';
import { hostileEvent } from './hostileEvent.ts';

// No single event may fail its feed, or take another event from it.

const [from, to] = day('2026-11-24');
const DAY = 86_400_000;
const options = {
  calendarId: 'x',
  from,
  to,
  keepFrom: new Date(from.getTime() - DAY),
  keepTo: new Date(to.getTime() + 14 * DAY),
  now: new Date(NOW),
  timeZone: 'America/Sao_Paulo',
};
const zone = (id: string) => [
  'BEGIN:VTIMEZONE',
  `TZID:${id}`,
  'BEGIN:STANDARD',
  'DTSTART:19700101T000000',
  'TZOFFSETFROM:-0500',
  'TZOFFSETTO:-0500',
  'END:STANDARD',
  'END:VTIMEZONE',
];

/** The other events, of all kinds, all on the day that is asked for. One of each dear kind, as they are read so often. */
const ORDINARY = Array.from({ length: 50 }, (_, i): string[] => {
  const uid = `UID:o${i}`;
  const time = `T${String(8 + (i % 10)).padStart(2, '0')}${String(i).padStart(2, '0')}00`;
  const on = (date: string) => `${date}${time}`;
  const kinds = [
    event(uid, `DTSTART:${on('20261124')}Z`, 'DURATION:PT1H'),
    event(uid, `DTSTART;TZID=America/Sao_Paulo:${on('20261124')}`, 'DURATION:PT1H'),
    event(uid, `DTSTART;TZID=Office:${on('20261124')}`, 'DURATION:PT1H'),
    event(uid, `DTSTART:${on('20261124')}`, 'DURATION:PT1H'),
    event(uid, 'DTSTART;VALUE=DATE:20261124'),
    event(uid, `DTSTART:${on('20261101')}Z`, 'RRULE:FREQ=DAILY', `EXDATE:${on('20261123')}Z`),
    event(uid, `DTSTART:${on('20261101')}Z`, `RDATE:${on('20261124')}Z`),
    [
      ...event(uid, `DTSTART:${on('20261103')}Z`, 'RRULE:FREQ=WEEKLY'),
      ...event(uid, `RECURRENCE-ID:${on('20261124')}Z`, 'DTSTART:20261124T201500Z'),
    ],
    event(
      uid,
      `DTSTART:${on('20261124')}Z`,
      'ORGANIZER;CN=Ana Souza:mailto:ana@example.com',
      'ATTENDEE;CN=Ana Souza:mailto:ana@example.com',
      'DESCRIPTION:Join https://zoom.us/j/123',
    ),
    event(uid, `DTSTART;TZID=Late:${on('20261124')}`, 'DURATION:PT1H'),
  ];
  return kinds[i < kinds.length ? i : ([0, 3, 4, 8][i % 4] ?? 0)] ?? [];
});

// On processor time, so a busy machine does not count.
const read = inProcess(() => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
});
export async function others(hostile: string[][], isFirst = true): Promise<string[]> {
  const [before, after] = isFirst ? [hostile, []] : [[], hostile];
  const text = feed(zone('Office'), ...before, ...ORDINARY, ...after, zone('Late'));
  const { events } = await read(text, options, new AbortController().signal);
  // A body is left out when there is too much in all: that hides nothing.
  return events
    .filter((e) => /^o\d+:/.test(e.id))
    .map(({ bodyText, textCut, ...e }) => JSON.stringify(e))
    .sort();
}
const alone = await others([]);

/** The other events are there with it, and the same. */
export async function leavesAlone(hostile: string[], name: string, isFirst = true): Promise<void> {
  const found = await others([hostile], isFirst).catch((error: unknown) => error);
  if (String(found) === String(alone)) return;
  expect(found, `${name}: ${hostile.join('\n').slice(0, 500)}`).toEqual(alone);
}

// CI minutes are short: there one of 8 is read (1,500 of the 12,000). ANOTACAI_SEEDS, set to anything, reads them all.
const STEP = sized(1, 8);

/** A part of the 10,000 made up events and the 2,000 aimed at time, one at a time. Each part is a file: these run at once. */
export async function partOfAll(part: number, parts: number): Promise<void> {
  for (let i = part; i < 12_000; i += parts * STEP) {
    const kind = i >= 10_000 ? 'time' : i % 40 === 0 ? 'limit' : 'field';
    await leavesAlone(hostileEvent(i + 1, kind), `${kind} ${i + 1}`, i % 2 === 0);
  }
}
